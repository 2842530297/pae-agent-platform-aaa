/**
 * mock-gateway.mjs — 本地可复现的 Chat Completions 模拟网关。
 * 关键约束：答复只能依据「网关实际收到的上下文」推导（快照/工具结果/历史消息），
 * 绝不把被测事实写死在回复里。流式与非流式都支持，并记录每个请求供指标提取。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, '..', '..', '..');
const AGENT_DIST = path.join(REPO, 'frontend', 'agent', 'dist', 'agent.bundle.js');
const FIXTURES = path.join(__dirname, '..', 'fixtures');

export const CATALOG = {
  items: [
    { id: 'profiling-query', name: 'Profiling 本地查询', description: '查询本地 Profiling：热算子、模块、chunk、多卡、通信。', handler: 'local', status: 'ready', tools: ['get_overview', 'get_module_breakdown', 'get_hot_ops', 'search_ops', 'compare_chunks', 'list_cards', 'get_comm', 'compare_cards', 'compare_card_chunks', 'get_op_instances', 'align_op', 'get_host_apis', 'search_host_apis', 'compare_host_apis'], hint: '#workload-analysis' },
    { id: 'kv-calculator', name: '显存计算', description: '本地 KV Cache 计算器。', handler: 'local', status: 'ready', tools: ['get_memory_context', 'estimate_memory', 'skill_detect'], hint: '#kv-calculator' },
    { id: 'vllm-scheduler', name: '调度仿真', description: '本地调度 what-if。', handler: 'local', status: 'ready', tools: ['get_scheduler_context', 'simulate_scheduler', 'skill_detect'], hint: '#vllm-scheduler' },
    { id: 'host-analysis', name: 'Host分析', description: 'Host 线程分析。', handler: 'local', status: 'ready', tools: ['get_host_context', 'skill_detect'], hint: '#host-analysis' },
    { id: 'community-daily', name: '社区日报最近 PR', description: '按模型或特性读取 PR。', handler: 'local', status: 'ready', tools: ['search_community_prs'], hint: '#community-daily' },
    { id: 'web-fetch', name: '网页抓取', description: '抓取公网页面。', handler: 'local', status: 'ready', tools: ['fetch_url', 'read_fetch'], hint: '' },
  ],
};

export const SKILL_MD = {
  'profiling-query': '# profiling-query\n\n查询本地 Profiling。慢卡/瓶颈先读 references/triage.md。数字只能来自工具结果。',
  'kv-calculator': '# kv-calculator\n\n用 get_memory_context / estimate_memory。数字只能来自 estimate_memory 的 gib/pool/concurrency。',
  'vllm-scheduler': '# vllm-scheduler\n\n用 get_scheduler_context / simulate_scheduler。数字只能来自 metrics。',
  'host-analysis': '# host-analysis\n\n用 get_host_context。数字只能来自该 tool。',
  'community-daily': '# community-daily\n\nPR 编号、标题和链接只引用 search_community_prs。',
  'web-fetch': '# web-fetch\n\n内容只能来自 fetch_url / read_fetch。',
  'usage-guide': '# usage-guide\n\n按案例讲使用场景。',
};

/* ---------------- 上下文推导（mock 模型核心） ---------------- */

function concatText(msgs) {
  return msgs.map((m) => {
    const c = m.content;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) return c.map((p) => (p && p.text) || '').join('');
    return '';
  }).join('\n');
}

function lastUserText(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== 'user') continue;
    const c = typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.map((p) => p.text || '').join('') : '');
    if (c && c.indexOf('【前情摘要') !== 0 && c.indexOf('（前情摘要') !== 0) return c;
  }
  return '';
}

function toolNames(body) {
  const out = new Set();
  for (const t of body.tools || []) {
    if (t && t.function && t.function.name) out.add(t.function.name);
  }
  return out;
}

function toolResults(msgs) {
  return msgs.filter((m) => m.role === 'tool').map((m) => {
    let obj = null;
    try { obj = JSON.parse(String(m.content || '')); } catch (e) { obj = null; }
    return { content: String(m.content || ''), obj };
  });
}

function lastToolResultObj(msgs, name) {
  const rs = toolResults(msgs);
  for (let i = rs.length - 1; i >= 0; i--) {
    const o = rs[i].obj;
    if (o && o != null) {
      const s = rs[i].content;
      if (!name || s.indexOf('"' + name + '"') >= 0 || (o && o.q)) {
        // 近似：工具结果里含该工具名标记（结果 JSON 顶层无 name 字段，用 q 或内容判定）
        return { content: s, obj: o };
      }
    }
  }
  return null;
}

function snapshotFromSystem(msgs) {
  for (const m of msgs) {
    if (m.role !== 'system') continue;
    const c = typeof m.content === 'string' ? m.content : '';
    const m2 = c.match(/## 当前快照\n```json\n([\s\S]*?)\n```/);
    if (m2) {
      try { return JSON.parse(m2[1]); } catch (e) { return null; }
    }
  }
  return null;
}

const PAD = '这是平台助手在本地模拟网关下生成的补充说明文字，仅用于展示长会话的上下文预算与摘要行为，不包含任何测量数字或事实断言。';

let PAD_TARGET_BOOST = 0;

function padAnswer(text, target) {
  let out = text;
  while (out.length < target + PAD_TARGET_BOOST) out += '。' + PAD;
  return out;
}

function findNumberNear(text, name) {
  // 在上下文中找 "name" 邻近的时长（带单位或 dur/durUs 字段），避免误取 shapes 里的数字。
  const idx = text.indexOf(name);
  if (idx < 0) return null;
  const around = text.slice(Math.max(0, idx), idx + 700);
  const m1 = around.match(/"durUs"\s*:\s*(\d+(?:\.\d+)?)/);
  if (m1) return { v: m1[1], unit: 'us' };
  const m2 = around.match(/"dur(?:Total)?"\s*:\s*"([\d.]+)(us|ms|s)"/);
  if (m2) return { v: m2[1], unit: m2[2] };
  const m3 = around.match(/[=:：]\s*([\d.]+)(us|ms|s)\b/);
  if (m3) return { v: m3[1], unit: m3[2] };
  const m4 = around.match(/([\d.]+)(us|ms|s)\b/);
  if (m4) return { v: m4[1], unit: m4[2] };
  return null;
}

function plan(msgs, body) {
  const tools = toolNames(body);
  const user = lastUserText(msgs);
  const text = concatText(msgs);
  const snap = snapshotFromSystem(msgs);
  const snapshotJson = snap ? JSON.stringify(snap) : '';
  PAD_TARGET_BOOST = /详细说明/.test(user) ? 1800 : 0;

  // 0) 语义摘要请求（可选语义摘要的 mock 实现，内容仍来自收到的上下文）
  const sysText = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  if (sysText.indexOf('【语义摘要请求】') >= 0) {
    const src = msgs.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    const known = ['uniq_early_op', 'secret_recall_op', 'alpha_op', 'beta_op', 'persist_op', 'gamma_op'];
    const parts = [];
    for (const k of known) {
      const f = findNumberNear(src, k);
      if (f) parts.push(k + '=' + f.v + (f.unit || ''));
    }
    const gen = src.match(/[A-Za-z_][A-Za-z0-9_]*(?:op|AiCore|Kernel|hcom|Hccl|MatMul|Flash|Rms)[A-Za-z0-9_]*/g) || [];
    for (const g of Array.from(new Set(gen)).slice(0, 3)) {
      const f = findNumberNear(src, g);
      if (f && !parts.some((p) => p.indexOf(g) === 0)) parts.push(g + '=' + f.v + (f.unit || ''));
    }
    return { kind: 'answer', text: '【语义摘要 mock】' + (parts.length ? '事实: ' + parts.join('；') : '（未在上下文中找到可提取事实）') + '；约束: 保留原始单位与来源范围。', from: 'semantic' };
  }

  // 1) 显存
  if (/(显存|kv\b|GiB|\bgib\b|内存|available_kv)/i.test(user)) {
    const hasRes = toolResults(msgs).some((r) => /available_kv|"gib"/.test(r.content));
    if (hasRes) {
      const r = toolResults(msgs).filter((x) => /available_kv/.test(x.content)).pop();
      const m = r.content.match(/"available_kv"\s*:\s*([\d.]+)/);
      return { kind: 'answer', text: padAnswer('显存估算结果：每 rank 可用 KV 约 ' + (m ? m[1] : 'N/A') + ' GiB（数字来自 estimate_memory 工具结果）。', 900), from: 'tool' };
    }
    if (tools.has('estimate_memory')) return { kind: 'tool', name: 'estimate_memory', args: { input_len: 8192, output_len: 1024 } };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'kv-calculator' } };
  }
  // 2) 调度
  if (/(调度|TTFT|TPOT|mnbt|mns|max.num.seqs|max.num.batched)/i.test(user)) {
    const hasRes = toolResults(msgs).some((r) => /ttft|tpot/i.test(r.content));
    if (hasRes) {
      const r = toolResults(msgs).filter((x) => /ttft|tpot/i.test(x.content)).pop();
      const ttft = r.content.match(/"ttft[^"]*"\s*:\s*"?([\d.]+)/i);
      const tpot = r.content.match(/"tpot[^"]*"\s*:\s*"?([\d.]+)/i);
      return { kind: 'answer', text: padAnswer('仿真指标（来自 simulate_scheduler）：TTFT=' + (ttft ? ttft[1] : 'N/A') + '，TPOT=' + (tpot ? tpot[1] : 'N/A') + '。', 900), from: 'tool' };
    }
    if (tools.has('simulate_scheduler')) return { kind: 'tool', name: 'simulate_scheduler', args: {} };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'vllm-scheduler' } };
  }
  // 3) Host
  if (/(host|ftrace|线程)/i.test(user)) {
    if (toolResults(msgs).some((r) => /top|format/.test(r.content))) {
      return { kind: 'answer', text: padAnswer('Host 分析摘要见 get_host_context 工具结果。', 600), from: 'tool' };
    }
    if (tools.has('get_host_context')) return { kind: 'tool', name: 'get_host_context', args: {} };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'host-analysis' } };
  }
  // 4) 调用实例（大回包上限场景）
  if (/(实例|instances|每一次调用)/i.test(user)) {
    const hasRes = toolResults(msgs).some((r) => /"instances"/.test(r.content));
    if (hasRes) {
      const r = toolResults(msgs).filter((x) => /"instances"/.test(x.content)).pop();
      const n = (r.content.match(/"index"/g) || []).length;
      const dur = r.content.match(/"durUs"\s*:\s*(\d+)/);
      return { kind: 'answer', text: padAnswer('已列出算子调用实例：上下文中共 ' + n + ' 条记录，首条 durUs=' + (dur ? dur[1] : 'N/A') + '（数字来自 get_op_instances）。', 800), from: 'tool' };
    }
    if (tools.has('get_op_instances')) {
      return { kind: 'tool', name: 'get_op_instances', args: { q: 'npu_mla_prolog_v3', cards: ['rank0', 'rank1', 'rank2', 'rank3', 'rank4', 'rank5', 'rank6', 'rank7'], limit: 30 } };
    }
    return { kind: 'tool', name: 'activate_skill', args: { id: 'profiling-query' } };
  }
  // 5) 概览查两次（去重场景）
  if (/(再查一次|再确认|查两次)/i.test(user)) {
    const count = toolResults(msgs).filter((r) => /"model"/.test(r.content) && /"form"/.test(r.content)).length;
    if (count >= 2) {
      const r = toolResults(msgs).filter((x) => /"model"/.test(x.content) && /"form"/.test(x.content)).pop();
      const m = r.content.match(/"model"\s*:\s*"([^"]+)"/);
      return { kind: 'answer', text: padAnswer('概览模型为 ' + (m ? m[1] : 'N/A') + '（第 ' + count + ' 次结果）。', 500), from: 'tool' };
    }
    if (tools.has('get_overview')) return { kind: 'tool', name: 'get_overview', args: {} };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'profiling-query' } };
  }
  // 6) 概览
  if (/(概览|数据集是什么|模型是什么)/i.test(user)) {
    if (snapshotJson) {
      const m = snapshotJson.match(/"model"\s*:\s*"([^"]+)"/);
      if (m) return { kind: 'answer', text: padAnswer('当前数据集的模型是 ' + m[1] + '（来自提示中的当前快照）。', 500), from: 'snapshot' };
    }
    if (tools.has('get_overview')) return { kind: 'tool', name: 'get_overview', args: {} };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'profiling-query' } };
  }
  // 7) 通信
  if (/(通信)/i.test(user)) {
    if (toolResults(msgs).some((r) => /hcom|Hccl/i.test(r.content))) {
      const r = toolResults(msgs).filter((x) => /hcom|Hccl/i.test(x.content)).pop();
      const names = r.content.match(/"name"\s*:\s*"([^"]+)"/g) || [];
      return { kind: 'answer', text: padAnswer('通信核包括：' + names.slice(0, 3).join('、') + '（来自 get_comm）。', 600), from: 'tool' };
    }
    if (tools.has('get_comm')) return { kind: 'tool', name: 'get_comm', args: { topN: 10 } };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'profiling-query' } };
  }
  // 8) 快慢卡
  if (/(快慢卡|哪张卡慢|卡.*(对比|差异)|对比.*卡)/i.test(user)) {
    if (toolResults(msgs).some((r) => /"dragUs"/.test(r.content))) {
      const r = toolResults(msgs).filter((x) => /"dragUs"/.test(x.content)).pop();
      const slow = r.content.match(/"card"\s*:\s*"([^"]+)"/);
      const drag = r.content.match(/"dragUs"\s*:\s*(\d+)/);
      return { kind: 'answer', text: padAnswer('按 chunk 统计：慢卡 ' + (slow ? slow[1] : 'N/A') + '，dragUs=' + (drag ? drag[1] : 'N/A') + '（来自 compare_card_chunks）。', 700), from: 'tool' };
    }
    if (tools.has('compare_card_chunks')) return { kind: 'tool', name: 'compare_card_chunks', args: {} };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'profiling-query' } };
  }
  // 9) 热算子
  if (/(热算子|最耗时|top\b|耗时最高|慢的算子)/i.test(user)) {
    if (snapshotJson) {
      const m = snapshotJson.match(/"hotOps"\s*:\s*\{[\s\S]*?"ops"\s*:\s*\[\s*\{[^}]*?"name"\s*:\s*"([^"]+)"[^}]*?"dur"\s*:\s*"([^"]+)"/);
      if (m) return { kind: 'answer', text: padAnswer('最耗时算子是 ' + m[1] + '（' + m[2] + '，来自提示中的当前快照）。', 500), from: 'snapshot' };
    }
    if (toolResults(msgs).some((r) => /"durUs"/.test(r.content))) {
      const r = toolResults(msgs).filter((x) => /"durUs"/.test(x.content)).pop();
      const nm = r.content.match(/"name"\s*:\s*"([^"]+)"/);
      const du = r.content.match(/"durUs"\s*:\s*(\d+)/);
      return { kind: 'answer', text: padAnswer('最耗时算子是 ' + (nm ? nm[1] : 'N/A') + '（' + (du ? du[1] + 'us' : 'N/A') + '，来自 get_hot_ops）。', 500), from: 'tool' };
    }
    if (tools.has('get_hot_ops')) return { kind: 'tool', name: 'get_hot_ops', args: { topN: 20, scope: 'current' } };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'profiling-query' } };
  }
  // 10) chunk
  if (/(chunk|分块)/i.test(user)) {
    if (toolResults(msgs).some((r) => /"items"/.test(r.content))) {
      const r = toolResults(msgs).filter((x) => /"items"/.test(x.content)).pop();
      const first = r.content.match(/"key"\s*:\s*"([^"]+)"/);
      return { kind: 'answer', text: padAnswer('chunk 模块拆分首项：' + (first ? first[1] : 'N/A') + '（来自 get_module_breakdown）。', 500), from: 'tool' };
    }
    if (tools.has('get_module_breakdown')) return { kind: 'tool', name: 'get_module_breakdown', args: { chunkK: 2 } };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'profiling-query' } };
  }
  // 11) 早期回忆
  if (/(最早|第一个问题|之前问过|刚才)/i.test(user)) {
    const known = ['uniq_early_op', 'secret_recall_op', 'alpha_op', 'beta_op', 'persist_op', 'gamma_op'];
    const nonSystem = msgs.filter((m) => m.role !== 'system');
    const nonSystemText = concatText(nonSystem);
    let firstHit = null;
    for (const m of nonSystem) {
      const c = typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.map((p) => p.text || '').join('') : '');
      for (const k of known) {
        if (c.indexOf(k) >= 0) {
          const f = findNumberNear(nonSystemText, k);
          firstHit = { name: k, f };
          break;
        }
      }
      if (firstHit) break;
    }
    if (!firstHit) {
      // 通用动态输入：找最早出现的算子形标识符及其邻近数值（模拟范围：仅依据收到的上下文）
      const gen = nonSystemText.match(/[A-Za-z_][A-Za-z0-9_]*(?:op|AiCore|Kernel|hcom|Hccl|MatMul|Flash|Rms)[A-Za-z0-9_]*/g) || [];
      for (const g of Array.from(new Set(gen))) {
        const f = findNumberNear(nonSystemText, g);
        if (f) { firstHit = { name: g, f }; break; }
      }
    }
    if (firstHit) {
      const f = firstHit.f;
      return {
        kind: 'answer',
        text: padAnswer('较早问过的算子是 ' + firstHit.name + '，耗时 ' + (f ? f.v + (f.unit || '') : 'N/A') + '（取自上下文）。', 700),
        from: f ? 'history' : 'none',
      };
    }
    return { kind: 'answer', text: padAnswer('在上下文中没有找到早期轮次的算子记录。', 400), from: 'none' };
  }
  // 12) 具体算子名（通用动态识别：算子形标识符，含已知名单优先）
  const opMatch = user.match(/[A-Za-z_][A-Za-z0-9_]{2,}(?:op|AiCore|Kernel|hcom|Hccl|MatMul|Flash|Rms|prolog|npu_)/i)
    || user.match(/(alpha_op|beta_op|gamma_op|uniq_early_op|secret_recall_op|persist_op)/i);
  if (opMatch) {
    const op = opMatch[0] || opMatch[1];
    const f = findNumberNear(text, op);
    if (f) {
      // 只有当数字来自工具/快照/历史时才引用；这里数字确实来自上下文
      return { kind: 'answer', text: padAnswer(op + ' 的耗时是 ' + f.v + (f.unit || 'us') + '（取自上下文）。', 500), from: 'context' };
    }
    const searched = toolResults(msgs).some((r) => (r.obj && r.obj.q === op));
    if (searched) {
      return { kind: 'answer', text: padAnswer('在当前数据组的工具结果中未找到算子 ' + op + '。', 400), from: 'tool' };
    }
    if (tools.has('search_ops')) return { kind: 'tool', name: 'search_ops', args: { q: op, topN: 10 } };
    return { kind: 'tool', name: 'activate_skill', args: { id: 'profiling-query' } };
  }
  // 13) 兜底：基于上下文回答
  if (snapshotJson) {
    const m = snapshotJson.match(/"group_name"\s*:\s*"([^"]+)"/);
    return { kind: 'answer', text: padAnswer('当前数据组：' + (m ? m[1] : '未知') + '。上下文已就绪，可以继续提问（摘要/快照均来自网关收到的上下文）。', 600), from: 'snapshot' };
  }
  return { kind: 'answer', text: padAnswer('已收到提问，但当前上下文没有可引用的测量数字。', 400), from: 'none' };
}

/* ---------------- 渲染（SSE / JSON） ---------------- */

function sse(frame) {
  return 'data: ' + JSON.stringify(frame) + '\n\n';
}

function render(planResult, body, seq) {
  const stream = !!body.stream;
  const callId = 'call_mock_' + (Date.now() % 100000) + '_' + seq;
  if (planResult.kind === 'tool') {
    const tc = [{
      id: callId,
      type: 'function',
      function: { name: planResult.name, arguments: JSON.stringify(planResult.args || {}) },
    }];
    if (stream) {
      const lines = [
        sse({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: planResult.name, arguments: '' } }] }, finish_reason: null }] }),
        sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(planResult.args || {}) } }] }, finish_reason: null }] }),
        sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
        'data: [DONE]\n\n',
      ];
      return { lines, kind: 'tool', name: planResult.name };
    }
    return {
      lines: null,
      json: { choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: tc }, finish_reason: 'tool_calls' }] },
      kind: 'tool', name: planResult.name,
    };
  }
  const content = planResult.text || '';
  if (stream) {
    const chunk = Math.max(8, Math.floor(content.length / 12));
    const lines = [];
    for (let i = 0; i < content.length; i += chunk) {
      lines.push(sse({ choices: [{ index: 0, delta: { content: content.slice(i, i + chunk) }, finish_reason: null }] }));
    }
    lines.push(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
    lines.push('data: [DONE]\n\n');
    return { lines, kind: 'answer', content };
  }
  return { lines: null, json: { choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }, kind: 'answer', content };
}

/* ---------------- HTTP 服务 ---------------- */

export function startGateway(opts) {
  const o = opts || {};
  const port = o.port || 0;
  const log = o.log || [];
  /** 真模型模式：把 Chat Completions 请求原样转发到该代理（密钥只在其服务端），其余保持 mock。 */
  const realProxy = o.realProxy ? String(o.realProxy).replace(/\/+$/, '') : null;
  let seq = 0;
  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const u = new URL(url, 'http://127.0.0.1');
    const pathname = u.pathname;
    const collect = (cb) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => cb(Buffer.concat(chunks).toString('utf8')));
    };
    const json = (code, obj, extra) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...(extra || {}) });
      res.end(JSON.stringify(obj));
    };

    if (req.method === 'GET' && pathname === '/api/v1/profiling-openai/status') {
      if (realProxy) {
        (async () => {
          try {
            const fwd = await fetch(realProxy + pathname, {
              method: 'GET',
              headers: { 'X-PAE-Session': req.headers['x-pae-session'] || '' },
              signal: AbortSignal.timeout(10000),
            });
            const body = await fwd.text();
            res.writeHead(fwd.status, { 'Content-Type': fwd.headers.get('content-type') || 'application/json' });
            res.end(body);
          } catch (e) {
            json(502, { ok: false, configured: false, error: 'upstream unreachable' });
          }
        })();
        return;
      }
      return json(200, { ok: true, configured: true, model: 'mock-model' });
    }
    if (req.method === 'GET' && pathname === '/skills/catalog.json') {
      return json(200, CATALOG);
    }
    const skillMd = pathname.match(/^\/skills\/([^/]+)\/SKILL\.md$/);
    if (req.method === 'GET' && skillMd) {
      const body = SKILL_MD[skillMd[1]] || '# ' + skillMd[1];
      res.writeHead(200, { 'Content-Type': 'text/markdown' });
      return res.end(body);
    }
    if (req.method === 'GET' && pathname === '/api/v1/community-daily/prs') {
      return json(200, { items: [], total: 0 });
    }
    if (req.method === 'POST' && pathname === '/api/v1/web-fetch') {
      return json(200, { ok: false, error: 'web_fetch_mock_unavailable' });
    }
    if (req.method === 'POST' && pathname === '/api/v1/profiling-openai/chat/completions') {
      if (realProxy) {
        return collect(async (raw) => {
          let body;
          try { body = JSON.parse(raw); } catch (e) { return json(400, { error: { message: 'bad json' } }); }
          const msgs = Array.isArray(body.messages) ? body.messages : [];
          const reqLog = {
            seq,
            t0: Date.now(),
            stream: !!body.stream,
            nMessages: msgs.length,
            totalChars: concatText(msgs).length,
            systemChars: 0,
            messagesText: concatText(msgs),
            msgList: msgs.map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 4000) })),
            tools: toolNames(body),
            maxToolMessageChars: Math.max(0, ...msgs.filter((m) => m.role === 'tool').map((m) => String(m.content || '').length)),
            respContent: '',
            respToolCalls: [],
            success: false,
            upstream: realProxy,
          };
          seq += 1;
          try {
            const fwd = await fetch(realProxy + pathname, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-PAE-Session': req.headers['x-pae-session'] || '',
                'X-PAE-User': req.headers['x-pae-user'] || '',
              },
              body: raw,
              signal: AbortSignal.timeout(180000),
            });
            const text = await fwd.text();
            reqLog.durationMs = Date.now() - reqLog.t0;
            reqLog.success = fwd.ok;
            if (!fwd.ok) reqLog.upstreamBody = String(text).slice(0, 600);
            if (!body.stream) {
              try {
                const d = JSON.parse(text);
                const c = d && d.choices && d.choices[0];
                reqLog.respContent = (c && c.message && c.message.content) || '';
                reqLog.respToolCalls = Array.isArray(c && c.message && c.message.tool_calls)
                  ? c.message.tool_calls.map((tc) => tc.function && tc.function.name).filter(Boolean)
                  : [];
              } catch (e) { /* ignore */ }
            } else {
              const content = [];
              const tools = [];
              for (const line of text.split('\n')) {
                if (line.indexOf('data: ') !== 0) continue;
                const payload = line.slice(6).trim();
                if (payload === '[DONE]') continue;
                try {
                  const d = JSON.parse(payload);
                  const c = d && d.choices && d.choices[0];
                  if (c && c.delta) {
                    if (typeof c.delta.content === 'string') content.push(c.delta.content);
                    if (Array.isArray(c.delta.tool_calls)) {
                      for (const tc of c.delta.tool_calls) {
                        if (tc.function && typeof tc.function.name === 'string' && tc.function.name) tools.push(tc.function.name);
                      }
                    }
                  }
                } catch (e) { /* ignore */ }
              }
              reqLog.respContent = content.join('');
              reqLog.respToolCalls = Array.from(new Set(tools));
            }
            if (o.onRequest) { try { o.onRequest(reqLog); } catch (e) { /* ignore */ } }
            log.push(reqLog);
            const media = fwd.headers.get('content-type') || 'application/json';
            const extra = body.stream ? { 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' } : {};
            res.writeHead(fwd.status, { 'Content-Type': media, ...extra });
            return res.end(text);
          } catch (e) {
            reqLog.success = false;
            reqLog.error = String((e && e.message) || e);
            if (o.onRequest) { try { o.onRequest(reqLog); } catch (e2) { /* ignore */ } }
            log.push(reqLog);
            return json(502, { error: { message: 'upstream chat unreachable: ' + reqLog.error } });
          }
        });
      }
      return collect(async (raw) => {
        let body;
        try { body = JSON.parse(raw); } catch (e) { return json(400, { error: { message: 'bad json' } }); }
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        // 可复现的延迟：提问带「慢一点」且尚无工具结果时，首个模型请求延迟 1500ms
        // （用于「流式期间切组」场景）。
        const firstTurn = !msgs.some((m) => m.role === 'tool');
        if (firstTurn && /慢一点/.test(lastUserText(msgs) || '')) {
          // 异步延迟：让驱动进程能并发执行「切组」操作（忙等会冻结同进程驱动）。
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        const reqLog = {
          seq: seq,
          stream: !!body.stream,
          nMessages: msgs.length,
          totalChars: concatText(msgs).length,
          systemChars: (msgs.find((m) => m.role === 'system') || { content: '' }).content ? concatText([msgs.find((m) => m.role === 'system')]).length : 0,
          messagesText: concatText(msgs),
          tools: toolNames(body),
          toolMessageChars: msgs.filter((m) => m.role === 'tool').map((m) => String(m.content || '').length),
          maxToolMessageChars: Math.max(0, ...msgs.filter((m) => m.role === 'tool').map((m) => String(m.content || '').length)),
          answeredFrom: null,
          toolCallName: null,
          finalContent: null,
        };
        seq += 1;
        const p = plan(msgs, body);
        reqLog.answeredFrom = p.from || null;
        if (p.kind === 'tool') reqLog.toolCallName = p.name;
        if (p.kind === 'answer') reqLog.finalContent = p.text;
        const r = render(p, body, seq);
        if (o.onRequest) { try { o.onRequest(reqLog, p); } catch (e) { /* ignore */ } }
        log.push(reqLog);
        if (r.lines) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          res.write(r.lines.join(''));
          return res.end();
        }
        return json(200, r.json);
      });
    }
    if (req.method === 'GET' && pathname === '/') {
      const page = fs.readFileSync(path.join(__dirname, 'harness-page.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(page);
    }
    if (req.method === 'GET' && pathname === '/prod') {
      const page = fs.readFileSync(path.join(__dirname, 'harness-prod.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(page);
    }
    if (req.method === 'GET' && pathname === '/agent/md.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end('window.PA=window.PA||{};window.PA.md={render:function(t){return String(t||"");}};');
    }
    if (req.method === 'GET' && pathname === '/lib/synthetic-profiling.mjs') {
      const file = path.join(__dirname, 'synthetic-profiling.mjs');
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(file));
    }
    const queryJs = pathname.match(/^\/query\/([^/]+\.js)$/);
    if (req.method === 'GET' && queryJs) {
      const file = path.join(REPO, 'frontend', 'query', queryJs[1]);
      if (fs.existsSync(file)) {
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(file));
      }
      return json(404, { error: 'query js not found' });
    }
    const wlJs = pathname.match(/^\/workload-analysis\/js\/([^/]+\.js)$/);
    if (req.method === 'GET' && wlJs) {
      const file = path.join(REPO, 'frontend', 'workload-analysis', 'js', wlJs[1]);
      if (fs.existsSync(file)) {
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(file));
      }
      return json(404, { error: 'workload js not found' });
    }
    if (req.method === 'GET' && /^\/agent\/bundle-/.test(pathname)) {
      const name = pathname.replace('/agent/bundle-', '');
      let file = null;
      if (name === 'new.js') file = AGENT_DIST;
      else if (name === 'old.js') file = path.join(FIXTURES, 'agent.bundle.0.3.9.js');
      if (file && fs.existsSync(file)) {
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(file));
      }
      return json(404, { error: 'bundle not found: ' + name });
    }
    return json(404, { error: 'not found', path: pathname });
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

export function stopGateway(gw) {
  try { gw.server.close(); } catch (e) { /* ignore */ }
}
