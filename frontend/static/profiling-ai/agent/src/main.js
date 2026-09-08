import { Agent, OpenAIChatCompletionsModel, run, tool } from '@openai/agents';
import OpenAI from 'openai';
import { z } from 'zod';

const MAX_TURNS = 4;
const SNAP_HOT = 8;
const SNAP_BYTES = 12 * 1024;

const SYSTEM =
  '你是昇启AI平台助手。用中文回答。平台只有两项能力：AI负载分析（浏览器本地解析 Profiling）和显存计算（内嵌 Memory Planner）。' +
  '当前页面写在提示开头。在负载分析页：只根据快照或工具结果里的数字，不要编造算子或耗时。' +
  '每轮提问都会附上「当前快照」（若已导入）：数据集概览、当前树选中范围的模块/热算子、整份文件热算子、以及各 chunk 模块合计。' +
  '用户问整体 / 全文件 / 整份 Profiling 时，用 overview、modules（未指定 chunk 的合计）、hotOpsFile、chunkModules，不要只用当前层或当前 chunk。' +
  '能直接根据快照回答就不要调用工具。' +
  '仅在快照不够时用工具：更多热算子 get_hot_ops（整体传 scope=file）；按名/shape 搜 search_ops（整体同样传 scope=file）；其它 chunk/层 get_module_breakdown 或 get_hot_ops；chunk 对比 compare_chunks。' +
  '其它能力：list_skills → activate_skill(id)。显存计算用 activate_skill("kv-cache") 再 skill_detect，请用户看中间「显存计算」页；不要编造显存数字。' +
  '不要调用 get_overview。引用数字时带上范围（哪个 chunk / 层）。没有 Profiling 数据就请用户先导入。' +
  '用中文 Markdown 回答：可用标题、粗体、列表和表格；算子名用行内代码。';

let catalog = [];
const activeSkills = {};

function sid() {
  return (window.paeReadSid && window.paeReadSid()) || '';
}

function currentPage() {
  if (typeof window.paePage === 'function') return window.paePage() || 'home';
  return 'profiling-ai';
}

function queryApi() {
  const frame = document.getElementById('frame-profiling');
  try {
    const w = frame && frame.contentWindow;
    if (w && w.PA && w.PA.query) return w.PA.query;
  } catch (e) { /* not ready */ }
  return window.PA && window.PA.query;
}

function j(fn, args) {
  const api = queryApi();
  if (!api) return JSON.stringify({ error: '查询层未加载' });
  try {
    return JSON.stringify(fn.call(api, args || {}));
  } catch (err) {
    return JSON.stringify({ error: String(err && err.message ? err.message : err) });
  }
}

function slimMod(m) {
  if (!m || m.error) return m;
  return {
    scope: m.scope, chunkK: m.chunkK, total: m.total,
    items: (m.items || []).slice(0, 8).map((x) => ({
      key: x.key, label: x.label, dur: x.dur, pct: x.pct, n: x.n,
    })),
  };
}

function slimHot(h) {
  if (!h || h.error) return h;
  return {
    scope: h.scope, nGroups: h.nGroups, totalDur: h.totalDur,
    ops: (h.ops || []).map((o) => ({
      name: o.name, shapes: o.shapes, count: o.count, dur: o.durTotal,
    })),
  };
}

function slimOv(ov) {
  if (!ov || ov.error) return ov;
  const ranges = ov.ranges;
  return {
    name: ov.name, form: ov.form, confidence: ov.confidence, model: ov.model,
    layers: ov.layers, stages: ov.stages, chunks: ov.chunks,
    currentScope: ov.currentScope, selection: ov.selection,
    warnings: (ov.warnings || []).slice(0, 4),
    rangeN: Array.isArray(ranges) ? ranges.length : 0,
  };
}

function buildSnapshot() {
  const api = queryApi();
  if (!api) return { error: '查询层未加载' };
  const ov = slimOv(api.get_overview({}));
  const snap = {
    overview: ov,
    modules: slimMod(api.get_module_breakdown({})),
    hotOps: slimHot(api.get_hot_ops({ topN: SNAP_HOT })),
    hotOpsFile: slimHot(api.get_hot_ops({ topN: SNAP_HOT, scope: 'file' })),
  };
  const nChunk = ov && ov.chunks ? +ov.chunks : 0;
  if (nChunk > 1) {
    const lim = Math.min(nChunk, 6);
    snap.chunkModules = [];
    for (let k = 1; k <= lim; k++) snap.chunkModules.push(slimMod(api.get_module_breakdown({ chunkK: k })));
    if (nChunk > lim) snap.chunkModulesOmitted = nChunk - lim;
  }
  let s = JSON.stringify(snap);
  while (s.length > SNAP_BYTES && snap.hotOps && snap.hotOps.ops && snap.hotOps.ops.length > 3) {
    snap.hotOps.ops.pop();
    snap.hotOps.truncated = true;
    s = JSON.stringify(snap);
  }
  return snap;
}

function findSkill(id) {
  if (activeSkills[id]) return activeSkills[id];
  return catalog.find((c) => c.id === id) || null;
}

async function activateSkill(skillId) {
  const id = String(skillId || '').trim();
  if (!id) return JSON.stringify({ error: '缺少 id' });
  const found = findSkill(id);
  function finishLocal(body) {
    if (!found && !body) return JSON.stringify({ error: '未找到 Skill: ' + id });
    const skill = found ? { ...found } : {};
    skill.id = id;
    if (body) skill.body = body;
    activeSkills[id] = skill;
    return JSON.stringify({
      ok: true, id, name: skill.name || id, handler: skill.handler,
      tools: skill.tools || [], status: skill.status,
    });
  }
  try {
    const r = await fetch('/skills/' + encodeURIComponent(id) + '/SKILL.md');
    const text = await r.text();
    if (r.ok && text) return finishLocal(text);
  } catch (e) { /* fall through */ }
  return finishLocal();
}

function detectSkill(args) {
  const id = String((args && (args.skill_id || args.id)) || '').trim();
  const found = findSkill(id);
  if (!found) return JSON.stringify({ error: '未找到 Skill: ' + id });
  return JSON.stringify({
    ok: true,
    skill_id: id,
    handler: found.handler,
    hint: found.hint || '',
    message: found.description || '',
  });
}

function systemWithSnap(snap) {
  let extra = '';
  const page = currentPage();
  extra += '\n当前页面：' + page + '。';
  if (page === 'kv-cache') extra += '用户正在看显存计算。用 activate_skill("kv-cache") 与 skill_detect，不要编造 GiB 数字。';
  if (page === 'home') extra += '用户在工作台。可介绍两项能力，或请用户打开对应页。';
  const ids = Object.keys(activeSkills);
  if (ids.length) extra += '\n已激活 Skill：' + ids.join(', ') + '。';
  extra += '\n目录中的 Skill：' + (catalog.length ? catalog.map((c) => c.id).join(', ') : '（尚未加载）') + '。';
  extra += '\n扩展能力：list_skills → activate_skill(id) → 只用该 Skill 返回的 tools。解析只在浏览器本地完成。';
  let budget = 6000;
  for (const id of ids) {
    const sk = activeSkills[id];
    if (!sk || !sk.body) continue;
    const chunk = String(sk.body).slice(0, Math.min(4000, budget));
    extra += '\n\n## Skill ' + (sk.name || id) + '\n' + chunk;
    budget -= chunk.length;
    if (budget <= 0) break;
  }
  return SYSTEM + extra + '\n\n## 当前快照\n```json\n' + JSON.stringify(snap) + '\n```';
}

function makeTools() {
  const q = () => queryApi();
  const list = [
    tool({
      name: 'get_module_breakdown',
      description: '模块耗时拆分。当前范围已在快照中；传入 chunkK 可看快照未覆盖的 chunk。',
      parameters: z.object({ chunkK: z.number().int().positive().optional().nullable() }),
      execute: async ({ chunkK }) => j(q().get_module_breakdown, { chunkK }),
    }),
    tool({
      name: 'get_hot_ops',
      description: '耗时最高的算子。当前范围 Top8 与整份文件 Top8 已在快照中。整体 Profiling 传 scope=file。',
      parameters: z.object({
        topN: z.number().int().min(1).max(50).optional().nullable(),
        scope: z.enum(['current', 'file']).optional().nullable(),
      }),
      execute: async ({ topN, scope }) => j(q().get_hot_ops, { topN: topN || 20, scope: scope || 'current' }),
    }),
    tool({
      name: 'search_ops',
      description: '按算子 Name 或 Input Shapes 子串搜索当前范围内的算子。',
      parameters: z.object({
        q: z.string(),
        topN: z.number().int().min(1).max(50).optional().nullable(),
        scope: z.enum(['current', 'file']).optional().nullable(),
      }),
      execute: async ({ q: needle, topN, scope }) => j(q().search_ops, { q: needle, topN: topN || 20, scope: scope || 'current' }),
    }),
    tool({
      name: 'compare_chunks',
      description: '比较两个 chunk 的模块耗时差。默认比较 chunk 1 与 2。',
      parameters: z.object({
        a: z.number().int().positive().optional().nullable(),
        b: z.number().int().positive().optional().nullable(),
      }),
      execute: async ({ a, b }) => j(q().compare_chunks, { a: a || 1, b: b || 2 }),
    }),
    tool({
      name: 'list_skills',
      description: '列出平台 skills/ 中可激活的 Skill 及各自 tool 名称。',
      parameters: z.object({}),
      execute: async () => JSON.stringify({
        items: catalog.map((c) => ({
          id: c.id, name: c.name, description: c.description,
          handler: c.handler, status: c.status, tools: c.tools,
        })),
        active: Object.keys(activeSkills),
      }),
    }),
    tool({
      name: 'activate_skill',
      description: '按 id 激活 Skill：把 SKILL.md 读进上下文，并启用该 Skill 声明的 tool_call。',
      parameters: z.object({ id: z.string() }),
      execute: async ({ id }) => activateSkill(id),
    }),
    tool({
      name: 'skill_detect',
      description: '读取 Skill 入口。显存计算（kv-cache）返回内嵌工具链接 hint，不访问服务器。',
      parameters: z.object({ skill_id: z.string() }),
      execute: async ({ skill_id }) => detectSkill({ skill_id }),
    }),
  ];
  return list;
}

function apiBase() {
  const origin = typeof window !== 'undefined' && window.location && window.location.origin
    ? window.location.origin
    : '';
  return origin + '/api/v1/profiling-openai';
}

function makeAgent() {
  const client = new OpenAI({
    apiKey: 'browser',
    baseURL: apiBase(),
    dangerouslyAllowBrowser: true,
    defaultHeaders: { 'X-PAE-Session': sid() },
  });
  return new Agent({
    name: 'ProfilingAnalyst',
    instructions: systemWithSnap(buildSnapshot()),
    model: new OpenAIChatCompletionsModel(client, 'profiling'),
    tools: makeTools(),
  });
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

async function loadCatalog() {
  try {
    const r = await fetch('/skills/catalog.json');
    const d = await r.json();
    if (!r.ok || !d.items) return;
    catalog = d.items;
    const hasLocal = catalog.some((c) => c.id === 'profiling-query');
    if (hasLocal) await activateSkill('profiling-query');
  } catch (e) { /* catalog optional */ }
}

function ensureChatInputStyle() {
  if (document.getElementById('pae-chat-input-style')) return;
  const st = document.createElement('style');
  st.id = 'pae-chat-input-style';
  st.textContent = [
    '#chatMount .pae-chat-form textarea:placeholder-shown {',
    '  color:var(--placeholder)!important;-webkit-text-fill-color:var(--placeholder)!important;',
    '}',
    '#chatMount .pae-chat-form textarea:not(:placeholder-shown) {',
    '  color:var(--input-fg)!important;-webkit-text-fill-color:var(--input-fg)!important;',
    '}',
    '#chatMount .pae-chat-form textarea::placeholder,',
    '#chatMount .pae-chat-form textarea::-webkit-input-placeholder {',
    '  color:var(--placeholder)!important;opacity:1!important;-webkit-text-fill-color:var(--placeholder)!important;',
    '}',
  ].join('\n');
  document.head.appendChild(st);
}

function mount() {
  if (typeof document === 'undefined') return;
  if (document.documentElement.classList.contains('pae-embed')) return;
  const host = document.getElementById('chatMount');
  if (!host || host.getAttribute('data-pae-chat')) return;
  ensureChatInputStyle();
  host.setAttribute('data-pae-chat', '1');

  const wrap = el('div', 'pae-chat');
  const hint = el('div', 'pae-chat-hint', '可问负载分析或显存计算。Profiling 数据留在本机，模型只看到聚合结果。');
  const log = el('div', 'pae-chat-log');
  const form = el('div', 'pae-chat-form');
  const box = document.createElement('textarea');
  box.placeholder = '例如：当前 chunk 最耗时的 10 个算子？';
  box.disabled = true;
  const send = el('button', 'primary', '发送');
  send.type = 'button';
  send.disabled = true;
  form.appendChild(box);
  form.appendChild(send);
  wrap.appendChild(hint);
  wrap.appendChild(log);
  wrap.appendChild(form);
  host.appendChild(wrap);

  let ready = false;
  let busy = false;
  let configured = null;

  function add(cls, text) {
    const m = el('div', 'pae-chat-msg ' + cls, text);
    log.appendChild(m);
    log.scrollTop = log.scrollHeight;
    return m;
  }

  function syncInput() {
    const on = configured !== false && !busy;
    box.disabled = !on;
    send.disabled = !on;
    if (configured === false) {
      hint.textContent = '未配置 OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL，对话不可用。';
    } else if (!ready) {
      hint.textContent = '可问显存计算，或先在「AI负载分析」导入 Profiling 再问热算子。数据留在本机。';
    } else {
      hint.textContent = '可询问热算子、模块耗时、chunk 对比，或显存计算。查询在浏览器完成。';
    }
  }

  async function checkCfg() {
    try {
      const r = await fetch('/api/v1/profiling-openai/status', {
        headers: { 'X-PAE-Session': sid() },
      });
      const d = await r.json();
      configured = !!(r.ok && d.configured);
    } catch (e) {
      configured = false;
    }
    syncInput();
  }

  async function ask() {
    const text = String(box.value || '').trim();
    if (!text || busy || configured === false) return;
    box.value = '';
    add('user', text);
    busy = true;
    syncInput();
    const pending = add('tool', '正在分析…');
    try {
      const agent = makeAgent();
      const result = await run(agent, text, { maxTurns: MAX_TURNS });
      const out = String(result.finalOutput || '').trim() || '（没有生成回答）';
      pending.className = 'pae-chat-msg md';
      const md = window.PA && window.PA.md;
      if (md && md.render) pending.innerHTML = md.render(out);
      else pending.textContent = out;
      (result.newItems || []).forEach((item) => {
        const raw = item && item.rawItem;
        if (raw && raw.type === 'function_call') {
          log.insertBefore(el('div', 'pae-chat-msg tool', '已查询 ' + (raw.name || '数据')), pending);
        }
      });
    } catch (err) {
      pending.className = 'pae-chat-msg err';
      pending.textContent = String(err && err.message ? err.message : err);
    } finally {
      busy = false;
      syncInput();
      log.scrollTop = log.scrollHeight;
    }
  }

  send.onclick = () => { ask(); };
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      ask();
    }
  });

  window.PA = window.PA || {};
  window.PA.agent = {
    setReady(on) {
      ready = !!on;
      syncInput();
    },
    setScope(label) {
      const elScope = document.getElementById('chatScope');
      if (elScope) elScope.textContent = label || '';
    },
  };
  checkCfg();
  loadCatalog();
}

function start() {
  if (document.documentElement.classList.contains('pae-embed')) return;
  if (document.getElementById('chatMount')) {
    mount();
    return;
  }
  const ob = new MutationObserver(() => {
    if (document.getElementById('chatMount')) {
      ob.disconnect();
      mount();
    }
  });
  ob.observe(document.documentElement, { childList: true, subtree: true });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
