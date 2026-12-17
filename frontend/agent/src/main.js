import { Agent, OpenAIChatCompletionsModel, run, tool } from '@openai/agents';
import OpenAI from 'openai';
import { z } from 'zod';
import { capChars, estimateTokens } from './context.js';
import { HistoryStore } from './history.js';
import { ToolGuard } from './guard.js';
import { SnapshotBuilder, defaultSlim } from './snapshot.js';
import { skillBodiesForPrompt, decideActivation, SKILL_BODY_CAP } from './skill-loader.js';
import { makeMetrics } from './metrics.js';
import { MountRevisions, schedRecordFingerprint, hostRecordFingerprint } from './revise.js';
import { semanticSummarize } from './semantic.js';

function paeUrl(path) {
  if (typeof window !== 'undefined' && typeof window.paeUrl === 'function') return window.paeUrl(path);
  return path;
}

const MAX_TURNS = 16;
/** read_fetch 单页默认字符数 */
const FETCH_PAGE_CHARS = 4000;
/** read_fetch 单页硬上限（配合工具回包单次上限，避免一页打穿预算） */
const FETCH_PAGE_MAX_CHARS = 5000;
/** session 内最多保留几篇抓取全文 */
const FETCH_SCRATCH_MAX_ITEMS = 3;

const SYSTEM =
  '你是AI可视化负载分析平台助手。用中文回答。平台有四项能力：AI负载分析（浏览器本地解析 Profiling）、显存计算（本地 KV Cache 计算器）、调度仿真（本地 vllm-ascend 请求调度 what-if）、Host分析（工作台本机选单个 ftrace/xlsx 文件，在浏览器里解析线程调度，不上传）。' +
  'Skill 按三级加载：系统只给出目录中的名称与描述；任务匹配后先 activate_skill(id) 读 SKILL.md，再用该 Skill 声明的 tools。' +
  '不要调用尚未启用的 tool。需要 references/ 时用 read_skill_file。禁止执行任意脚本，只使用白名单 tool。' +
  '当前数据组写在提示开头。只引用当前组已挂载的源，不要跨组借数，不要根据文件名推断两份上传是一组。' +
  '没有当前数据组就请用户先在工作台新建并选择数据组。' +
  '当前页面写在提示开头。在负载分析页：只根据快照或工具结果里的数字，不要编造算子或耗时。引用数字时带上范围（哪个 chunk / 层）。当前数据组没有 Profiling 就请用户先在组内挂载。' +
  '若当前组已挂 Profiling，提示里会有「当前快照」。简单问题可直接根据快照回答；需要更多查询或完整用法时先 activate_skill("profiling-query")。' +
  'Profiling 按卡绑定。快照里的算子和模块耗时属于 defaultCard，多卡时通常是代表卡。用户要多卡对比、通信分析、各卡差异，或把 Host 和某一张卡对照时，先看快照 cards，再对相关卡调用工具并传 card（label、rank 号或 key）。通信用 get_comm，多张卡对照用 compare_cards。问快慢卡时用 compare_card_chunks：按模型 chunk 统计各卡当慢次数和 dragUs，不要只用整段 compare_cards 的 totalUs。问不同卡上同一个位置的算子时用 align_op：各卡按执行顺序的第 i 次算同一位置，开始时间可以不同。要看某一张卡每次调用的序号和时间用 get_op_instances。指定第几次传 index（从 1 开始）。compare_cards 的合计和 avg 不能代替这一次调用，也不能代替按段快慢卡。问 Host 侧接口（aclnn、aclrt、launch、api_statistic）时用 get_host_apis、search_host_apis、compare_host_apis，按同一张卡的 card 取。这些数字来自挂载时留存的 api_statistic.csv，查询时才解析；已经挂过且没有这份文件时，工具会要求重新挂载同一 Profiling 目录。不要把它说成设备算子耗时，也不要把它说成 ftrace 线程时长。问快慢卡时先用 compare_card_chunks 看 appeared、slowN、dragUs，以及 cause/kind。kind=hostGap 或 cause=hostGap 表示该段慢卡设备核空隙（idleUs）更大，对应 Host/PyTorch 层执行更长；快卡 commUs 高是在等。不要写成通信瓶颈。api_statistic 是整段合计，轮转时 launch 合计接近不能否定 HostBound。规则在 profiling-query 的 references/triage.md。各卡原始 startUs 不要直接相减。get_host_context 只解释抢占、D 状态和迁移，不按卡拆开，不能单独把某张卡写成下发慢卡。' +
  '用户问瓶颈在哪、哪张卡慢、快慢卡、计算还是通信、下发跟不上时：activate_skill("profiling-query") 后先 read_skill_file，path 为 references/triage.md，再按其中顺序取证。不要调用 msprof，不要估算 device Free、通信带宽或 MFU。' +
  '分析性能且当前快照 overview.model 有值时，在给出算子和层耗时的同时 activate_skill("community-daily")，用这个模型 id 调用 search_community_prs，并传 category=performance。items 是模型页「性能」栏。relatedFeatures 是同一窗口里命中特性目录、页面没有标成性能的 PR，例如图模式、量化、MTP，其中不少会改变耗时；它们的 categoryName 保持返回值，不要改称性能。耗时数字仍只来自 Profiling。接口失败、没有模型、或名字对上多个社区模型时，性能结论照常给出，并说明没能唯一对应到社区日报，不要编造 PR。' +
  '用户直接问某个模型或特性最近合入了什么时，先 activate_skill("community-daily")，PR 编号、标题和链接只引用 search_community_prs。' +
  '显存 / KV Cache：activate_skill("kv-calculator") 后用 get_memory_context / estimate_memory。数字只能来自 estimate_memory 的 gib / pool / concurrency，不要手编 GiB。concurrency 以 effective（受 KV 与 max_num_seqs 共同约束的有效并发）为准，max_num_seqs 是配置的服务端批宽上限，vllm / max_model_len_vllm 只是 vLLM 参考口径、不是有效上限。当前组已挂服务化日志时 get_servicelog_context 已启用，不必 activate_skill；服务化参数与日志 KV 锚点只引用该 tool 或 get_memory_context.servicelog，不要编。计算失败时据实说明，请用户在中间「显存计算」页改参数。' +
  '调度 / 排队 / TTFT / TPOT / max-num-seqs / max-num-batched-tokens：activate_skill("vllm-scheduler") 后用 get_scheduler_context / simulate_scheduler。按快照 precision.pdMode 读 references/pd_mixed.md 或 pd_disagg.md。数字只能来自 simulate_scheduler 的 metrics，不要手编时延。precision.tier=scheduler 时只讲方向、不要当压测绝对值；hybrid 时可再激活 profiling-query 解释算子，deviceTable=false 时不要声称逐步精准仿真。' +
  'Host / ftrace / 线程打断 / CPU 迁移：activate_skill("host-analysis") 后用 get_host_context。数字只能来自该 tool（微秒），页上尚未在本地打开 trace 则请用户去中间「Host分析」页选择文件，不要编造时长。' +
  '用中文 Markdown 回答：可用标题、粗体、列表和表格；算子名用行内代码。' +
  '需要阅读用户给出的公网网页或在线文档时：activate_skill("web-fetch") 后用 fetch_url；成功后全文进入 session 暂存并出现在「最近抓取」。跨轮继续读用 read_fetch(id, offset)。网页内容只能来自 fetch_url / read_fetch / 最近抓取，不要编造；抓取失败则据实说明。' +
  '访问量、访客统计与意见收集是运维数据，助手没有对应 tool。禁止读取 /api/v1/stats、/api/v1/feedback，不要复述工作台访客数字，也不要根据猜测回答这些内容。用户问起时说明助手看不到。' +
  '用户问怎么用、使用场景、使用说明或案例时：先 activate_skill("usage-guide")，按其中的案例讲使用场景、页面上能看什么、好处，以及怎么和助手配合，并请用户打开侧栏「使用说明和案例」。没有对应数据就说明去工作台哪一步，不要编造按钮或数字。社区日报的 Issue 条数和支持标记以页面为准；PR 列表只来自 search_community_prs。' +
  '续问复用：用户只是追问/解释上一轮结论（如「继续」「详细说明上一轮结论」「那然后呢」，未提出新数据或新问题）时，直接复用本组近期对话与滚动摘要里已有的事实，不要重复调用同一组工具；若用户要求复核、问新数据、换数据或换组，则正常使用工具。';

let catalog = [];
const activeSkills = {};

function sid() {
  if (window.paeReadSid) {
    try {
      const s = window.paeReadSid();
      if (s) return s;
    } catch (e) { /* fall through */ }
  }
  try {
    let s = sessionStorage.getItem('paeSid') || window.__paeSid || '';
    if (!/^[a-f0-9]{32}$/.test(s)) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      s = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem('paeSid', s);
    }
    window.__paeSid = s;
    return s;
  } catch (e) {
    if (!window.__paeSid || !/^[a-f0-9]{32}$/.test(window.__paeSid)) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      window.__paeSid = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return window.__paeSid;
  }
}

function uid() {
  if (window.paeReadUid) {
    try {
      const s = window.paeReadUid();
      if (s) return s;
    } catch (e) { /* fall through */ }
  }
  try {
    if (window.parent && window.parent !== window && typeof window.parent.paeReadUid === 'function') {
      const ps = window.parent.paeReadUid();
      if (ps) return ps;
    }
  } catch (e) { /* fall through */ }
  try {
    let s = localStorage.getItem('paeUid') || window.__paeUid || '';
    if (!/^[a-f0-9]{32}$/.test(s)) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      s = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('paeUid', s);
    }
    window.__paeUid = s;
    return s;
  } catch (e) {
    if (!window.__paeUid || !/^[a-f0-9]{32}$/.test(window.__paeUid)) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      window.__paeUid = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return window.__paeUid;
  }
}
uid();

const metrics = makeMetrics();
/** 数据组挂载/选择版本（pae-query / pae-profiling 事件推进），参与快照缓存键与数据失效。 */
const revisions = new MountRevisions();
/** 对话历史：浏览器持久化 + 按会话/数据组隔离 + 滚动摘要（懒初始化）。 */
let history = null;
let lastGroupKey = '';
/** 本轮提问绑定的组/数据集版本；流式期间变化则停止或丢弃结果。 */
let activeTurn = null;
/** 工具回包守卫：单次/累计上限、跨轮去重、防御性拒绝。 */
const toolGuard = new ToolGuard({ metrics });
/** 按需快照构建器（懒初始化）。 */
let snapBuilder = null;
/** 本轮 run 内工具回包抽出的结构化事实，结束时写入历史摘要。 */
let runFacts = [];
/** 可选语义摘要器（Chat Completions 兼容；失败自动回退确定性摘要）。 */
let semanticSummarizer = null;
let fetchScratchSid = '';
/** @type {{ id: number, url: string, final_url: string, text: string }[]} */
let fetchScratch = [];
let fetchScratchSeq = 0;

function contextCaps() {
  return capChars();
}

function syncSessionSid() {
  const s = sid();
  if (s !== fetchScratchSid) {
    fetchScratch = [];
    fetchScratchSeq = 0;
    fetchScratchSid = s;
  }
}

function groupKey() {
  const meta = groupSnap();
  return (meta && meta.group_id) || '';
}

function datasetTagOf() {
  const meta = groupSnap();
  const m = (meta && meta.members) || {};
  const gid = (meta && meta.group_id) || '';
  const slots = ['profiling', 'host', 'log', 'plot', 'stats', 'logP', 'logD', 'pdMode']
    .map((k) => String(m[k] == null ? '' : m[k]));
  return slots.join('|') + '|rev:' + revisions.get(gid) + '|sel:' + revisions.getSelection(gid) + '|' + storedDataFingerprint();
}

/** 底层存储记录指纹（同步可读的壳侧当前状态）：区分「真实换数据」与「页面刷新/同源激活」。
 *  同组成员只记录展示名；换同名文件时靠调度记录/ Host 记录的底层内容差异识别。 */
function storedDataFingerprint() {
  const parts = [];
  try {
    const sch = (typeof window !== 'undefined' && window.PA && window.PA.host && typeof window.PA.host.currentScheduler === 'function')
      ? window.PA.host.currentScheduler() : null;
    parts.push('sched:' + schedRecordFingerprint(sch));
  } catch (e) { parts.push('sched:'); }
  try {
    const h = (typeof window !== 'undefined' && window.PA && window.PA.hostTrace && typeof window.PA.hostTrace.current === 'function')
      ? window.PA.hostTrace.current() : null;
    parts.push('host:' + hostRecordFingerprint(h));
  } catch (e) { parts.push('host:'); }
  return parts.join('|');
}

/** 轮次身份：组 + 成员身份（不含挂载/选择版本）。页面加载产生的 pae-query 版本变化
 *  不应把进行中的一轮判成「切组」；真实换数据由成员槽变化体现。 */
function turnIdentity() {
  const meta = groupSnap();
  const m = (meta && meta.members) || {};
  const slots = ['profiling', 'host', 'log', 'plot', 'stats', 'logP', 'logD', 'pdMode']
    .map((k) => String(m[k] == null ? '' : m[k]));
  return ((meta && meta.group_id) || '') + '|' + slots.join('|') + '|' + storedDataFingerprint();
}

function ensureSemantic() {
  if (semanticSummarizer) return semanticSummarizer;
  // 默认开启；显式关闭：window.paeAgentSemanticSummary === false 或 localStorage 'paeAgentSemanticSummary' === '0'
  const disabled = (typeof window !== 'undefined') && (
    window.paeAgentSemanticSummary === false
    || (() => { try { return localStorage.getItem('paeAgentSemanticSummary') === '0'; } catch (e) { return false; } })()
  );
  const enabled = !disabled;
  if (!enabled) { semanticSummarizer = null; return null; }
  semanticSummarizer = (historyText) => semanticSummarize({
    fetchFn: (url, init) => fetch(url, init),
    url: apiBase() + '/chat/completions',
    headers: { 'X-PAE-Session': sid() },
    historyText,
    // 真模型非流摘要可能超过 20s；用覆盖实测的有界默认值（90s），避免误杀。
    timeoutMs: 90000,
  }).then((r) => (r.ok ? r.text : null));
  return semanticSummarizer;
}

/** 会话/数据组切换检测：换组换存储；同组换数据集版本清旧数字。 */
function ensureHistory() {
  const gid = groupKey();
  const tag = datasetTagOf();
  const key = sid() + '|' + gid + '|' + tag;
  if (!history) {
    history = new HistoryStore({
      sid: sid(), groupId: gid, datasetTag: tag,
      semantic: ensureSemantic() || undefined,
      onSemanticCommit: (info) => metrics.record('semantic_committed', info),
    }).restore();
    lastGroupKey = key;
    metrics.record('history', { restored: true, groupId: gid, datasetTag: tag });
  } else if (key !== lastGroupKey) {
    const groupChanged = (sid() + '|' + gid) !== lastGroupKey.split('|').slice(0, 2).join('|');
    history.switchTo({ sid: sid(), groupId: gid, datasetTag: tag });
    toolGuard.resetSessionCache();
    lastGroupKey = key;
    metrics.record('history', { switched: true, groupChanged, groupId: gid, datasetTag: tag });
  }
  if (history.summaryFailed) {
    metrics.record('history', { summaryFailed: true });
  }
  // 开关变化（启用/关闭）即时生效：关闭时丢弃历史语义摘要与 in-flight 结果。
  history.setSemantic(ensureSemantic() || null);
  return history;
}

/** 本轮提问开始：绑定组与数据集版本，供工具越界判断与结果落库。 */
function beginTurn(userText) {
  syncSessionSid();
  const h = ensureHistory();
  const key = sid() + '|' + turnIdentity();
  activeTurn = {
    key,
    store: h,
    groupId: groupKey(),
    datasetTag: datasetTagOf(),
    aborted: false,
    started: Date.now(),
  };
  return activeTurn;
}

function currentTurnKey() {
  return sid() + '|' + turnIdentity();
}

/** 组/数据版本在流式期间变化：工具越界拦截 + 结果丢弃。 */
function turnMismatch() {
  return !activeTurn || activeTurn.key !== currentTurnKey();
}

async function askInput(userText) {
  const h = activeTurn && activeTurn.store ? activeTurn.store : ensureHistory();
  const built = await h.inputForAsk(userText);
  metrics.record('ask', {
    userText: String(userText || '').slice(0, 200),
    summaryChars: built.summary.length,
    recentTurns: built.recentTurns,
    inputChars: built.chars,
    tokensEstimate: estimateTokens(built.summary + built.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')),
  });
  return built.messages;
}

/** 工具回包守卫包装：限制单次/累计、去重、拒绝无关查询，并抽取事实进摘要。 */
function gt(name, spec) {
  const orig = spec.execute;
  const { noDedupe, ...specRest } = spec;
  const queryCheck = /^(search_ops|search_host_apis)$/.test(name);
  const guardOpts = { queryCheck, ...(noDedupe ? { noDedupe: true } : {}) };
  return tool({
    ...specRest,
    execute: async (args) => {
      if (turnMismatch()) {
        if (activeTurn) activeTurn.aborted = true;
        const out = JSON.stringify({ error: '数据组在分析期间已切换，本轮已停止；请在新数据组重新提问', dropped: true });
        return out;
      }
      const pre = toolGuard.precheck(name, args, guardOpts);
      if (pre) {
        if (pre.facts && pre.facts.length) runFacts.push(...pre.facts);
        return pre.out;
      }
      const raw = String((await orig(args)) || '');
      if (turnMismatch()) {
        if (activeTurn) activeTurn.aborted = true;
        return JSON.stringify({ error: '数据组在分析期间已切换，本轮已停止；请在新数据组重新提问', dropped: true });
      }
      const r = toolGuard.complete(name, args, raw, guardOpts);
      if (r.facts && r.facts.length && Array.isArray(runFacts)) runFacts.push(...r.facts);
      return r.out;
    }
  });
}

function appendChatTurn(userText, assistantText) {
  const t = activeTurn;
  if (!t || turnMismatch()) {
    metrics.record('turn_dropped', { userText: String(userText || '').slice(0, 80) });
    return null;
  }
  const turnNo = t.store.appendTurn({
    userText: String(userText || ''),
    assistantText: String(assistantText || ''),
    facts: runFacts,
    datasetTag: t.datasetTag,
  });
  metrics.record('turn', { turn: turnNo, facts: runFacts.length, groupId: t.groupId });
  return turnNo;
}

function storeFetchScratch(data) {
  syncSessionSid();
  const text = String((data && data.text) || '');
  fetchScratchSeq += 1;
  const entry = {
    id: fetchScratchSeq,
    url: String((data && data.url) || ''),
    final_url: String((data && data.final_url) || (data && data.url) || ''),
    text,
  };
  fetchScratch.push(entry);
  while (fetchScratch.length > FETCH_SCRATCH_MAX_ITEMS) fetchScratch.shift();
  return entry;
}

function findFetchScratch(id) {
  syncSessionSid();
  if (id == null) return fetchScratch.length ? fetchScratch[fetchScratch.length - 1] : null;
  const n = Number(id);
  for (let i = 0; i < fetchScratch.length; i++) {
    if (fetchScratch[i].id === n) return fetchScratch[i];
  }
  return null;
}

function formatFetchScratchBlock(cap) {
  syncSessionSid();
  if (!fetchScratch.length || cap <= 0) return '';
  const lines = ['\n\n## 最近抓取（session 暂存；未展示部分用 read_fetch 分页）'];
  let used = lines[0].length;
  // newest first
  for (let i = fetchScratch.length - 1; i >= 0; i--) {
    const e = fetchScratch[i];
    const head = '\n### [' + e.id + '] ' + (e.final_url || e.url)
      + '（共 ' + e.text.length + ' 字）\n';
    if (used + head.length >= cap) break;
    const remain = cap - used - head.length;
    const body = e.text.length > remain
      ? (e.text.slice(0, Math.max(0, remain - 24)) + '\n…[用 read_fetch 继续]')
      : e.text;
    lines.push(head + body);
    used += head.length + body.length;
    if (used >= cap) break;
  }
  return lines.join('');
}

function readFetchPage(id, offset, maxChars) {
  const item = findFetchScratch(id);
  if (!item) {
    return JSON.stringify({
      ok: false,
      error: '暂存中没有该抓取，请先 fetch_url',
      ids: fetchScratch.map((e) => e.id),
    });
  }
  const off = Math.max(0, Number(offset) || 0);
  const n = Math.min(FETCH_PAGE_MAX_CHARS, Math.max(500, Number(maxChars) || FETCH_PAGE_CHARS));
  const chunk = item.text.slice(off, off + n);
  const next = off + chunk.length;
  return JSON.stringify({
    ok: true,
    id: item.id,
    url: item.url,
    final_url: item.final_url,
    offset: off,
    text: chunk,
    chars: chunk.length,
    next_offset: next,
    total_chars: item.text.length,
    done: next >= item.text.length,
  });
}

function currentPage() {
  if (typeof window.paePage === 'function') return window.paePage() || 'home';
  return 'workload-analysis';
}

function querySource(id) {
  const bus = window.PA && window.PA.query;
  if (bus && typeof bus.get === 'function') {
    const api = bus.get(id);
    if (api) return api;
  }
  return null;
}

function hostStatApi() {
  const w = typeof window !== 'undefined' ? window : globalThis;
  return w && w.PA && w.PA.hostApi;
}

function queryApi() {
  const api = querySource('profiling');
  if (api) return api;
  const frame = document.getElementById('frame-workload');
  try {
    const w = frame && frame.contentWindow;
    const q = w && w.PA && (w.PA.profiling || w.PA.query);
    if (q && typeof q.get_overview === 'function') return q;
  } catch (e) { /* not ready */ }
  return null;
}

function memoryApi() {
  if (typeof window.paeEnsureKv === 'function') window.paeEnsureKv();
  const api = querySource('memory');
  if (api) return api;
  const frame = document.getElementById('frame-kv');
  try {
    const w = frame && frame.contentWindow;
    if (w && w.PA && w.PA.memory) return w.PA.memory;
  } catch (e) { /* not ready */ }
  return null;
}

function waitMemory(ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const api = memoryApi();
      if (api) return resolve(api);
      if (Date.now() - t0 > (ms || 10000)) return resolve(null);
      setTimeout(tick, 200);
    };
    tick();
  });
}

function waitServicelog(ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const api = querySource('servicelog');
      if (api && typeof api.get_context === 'function') return resolve(api);
      if (Date.now() - t0 > (ms || 5000)) return resolve(null);
      setTimeout(tick, 200);
    };
    tick();
  });
}

function servicelogMounted() {
  const api = querySource('servicelog');
  if (!api || typeof api.get_context !== 'function') return false;
  try {
    const ctx = api.get_context();
    return !!(ctx && ctx.ready);
  } catch (e) {
    return false;
  }
}

function schedulerApi() {
  if (typeof window.paeEnsureScheduler === 'function') window.paeEnsureScheduler();
  const api = querySource('scheduler');
  if (api) return api;
  const frame = document.getElementById('frame-scheduler');
  try {
    const w = frame && frame.contentWindow;
    if (w && w.PA && w.PA.scheduler) return w.PA.scheduler;
  } catch (e) { /* not ready */ }
  return null;
}

function waitScheduler(ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const api = schedulerApi();
      if (api) return resolve(api);
      if (Date.now() - t0 > (ms || 15000)) return resolve(null);
      setTimeout(tick, 200);
    };
    tick();
  });
}

function hostApi() {
  if (typeof window.paeEnsureHost === 'function') window.paeEnsureHost();
  const api = querySource('hostcpu');
  if (api) return api;
  const frame = document.getElementById('frame-host');
  try {
    const w = frame && frame.contentWindow;
    if (w && w.PA && w.PA.hostcpu) return w.PA.hostcpu;
  } catch (e) { /* not ready */ }
  return null;
}

function waitHost(ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const api = hostApi();
      if (api) return resolve(api);
      if (Date.now() - t0 > (ms || 15000)) return resolve(null);
      setTimeout(tick, 200);
    };
    tick();
  });
}

function groupGuard() {
  const g = window.PA && window.PA.group;
  if (g && typeof g.requireError === 'function') return g.requireError();
  if (!g || typeof g.activeId !== 'function' || !g.activeId()) {
    return { error: '请先新建并选择数据组' };
  }
  return null;
}

function groupSnap() {
  const g = window.PA && window.PA.group;
  if (g && typeof g.snapshotMeta === 'function') return g.snapshotMeta();
  return {
    group_id: null, group_name: null, ready: false,
    members: {}, missing: ['profiling', 'log', 'plot', 'stats'],
  };
}

function j(fn, args) {
  const miss = groupGuard();
  if (miss) return JSON.stringify(miss);
  const api = queryApi();
  if (!api) return JSON.stringify({ error: '当前数据组未挂载 Profiling' });
  try {
    return JSON.stringify(fn.call(api, args || {}));
  } catch (err) {
    return JSON.stringify({ error: String(err && err.message ? err.message : err) });
  }
}

/** 按需快照：轻量元数据始终有；重型明细只在相关页/意图/已激活时构建，按数据集指纹缓存。 */
function ensureSnapBuilder() {
  if (!snapBuilder) {
    snapBuilder = new SnapshotBuilder({
      groupSnap: () => groupSnap(),
      queryApi: () => queryApi(),
      pageFn: () => currentPage(),
      activatedFn: () => !!activeSkills['profiling-query'] || skillDeclares('get_hot_ops'),
      revs: () => revisions.snapshot(groupKey()),
      metrics,
      slim: defaultSlim,
    });
  }
  return snapBuilder;
}

function buildSnapshot(userText) {
  return ensureSnapBuilder().build({ userText });
}

function findSkill(id) {
  if (activeSkills[id]) return activeSkills[id];
  return catalog.find((c) => c.id === id) || null;
}

async function activateSkill(skillId) {
  const id = String(skillId || '').trim();
  if (!id) return JSON.stringify({ error: '缺少 id' });
  const found = findSkill(id);
  let fetchedOk = false;
  let fetchedText = '';
  try {
    const r = await fetch(paeUrl('/skills/' + encodeURIComponent(id) + '/SKILL.md'));
    fetchedText = await r.text();
    fetchedOk = Boolean(r.ok && fetchedText);
  } catch (e) { /* 网络失败按加载失败处理 */ }
  const decision = decideActivation({ id, catalogEntry: found, activeSkills, fetchedOk, fetchedText });
  if (decision.action === 'error') {
    return JSON.stringify({ ok: false, id, error: decision.error, retryable: decision.retryable, loaded: false });
  }
  const skill = decision.skill;
  if (decision.action === 'register') activeSkills[id] = skill;
  return JSON.stringify({
    ok: true, id, name: skill.name || id, handler: skill.handler,
    tools: skill.tools || [], status: skill.status,
    body: String(skill.body || '').slice(0, SKILL_BODY_CAP),
    ...(decision.action === 'reuse' ? { reused: true } : {}),
  });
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

function skillDeclares(toolName) {
  return Object.keys(activeSkills).some((id) => {
    const names = activeSkills[id] && activeSkills[id].tools;
    return Array.isArray(names) && names.indexOf(toolName) >= 0;
  });
}

function safeSkillFileUrl(id, rel) {
  const sid = String(id || '').trim();
  const p = String(rel || '').trim().replace(/^\/+/, '');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(sid)) return null;
  if (!activeSkills[sid]) return null;
  if (!p.startsWith('references/') || p.includes('..') || p.includes('\\')) return null;
  if (!/^[a-zA-Z0-9._/-]+$/.test(p)) return null;
  return paeUrl('/skills/' + encodeURIComponent(sid) + '/' + p.split('/').map(encodeURIComponent).join('/'));
}

async function readSkillFile(id, path) {
  const url = safeSkillFileUrl(id, path);
  if (!url) return JSON.stringify({ error: '只能读取已激活 Skill 下的 references/ 文件' });
  try {
    const r = await fetch(url);
    const text = await r.text();
    if (!r.ok) return JSON.stringify({ error: '未找到 ' + path });
    return JSON.stringify({ ok: true, id, path, body: String(text || '').slice(0, SKILL_BODY_CAP) });
  } catch (e) {
    return JSON.stringify({ error: String(e && e.message ? e.message : e) });
  }
}

function catalogDiscovery() {
  if (!catalog.length) return '（尚未加载）';
  return catalog.map((c) => '- ' + c.id + '：' + (c.name || c.id) + '。' + (c.description || '')).join('\n');
}

function systemWithSnap(snap) {
  const caps = contextCaps();
  let extra = '';
  const page = currentPage();
  extra += '\n当前页面：' + page + '。';
  if (servicelogMounted()) extra += '当前组已挂服务化日志，get_servicelog_context 已启用，不必 activate_skill。';
  if (page === 'kv-calculator') extra += '用户正在看显存计算。先 activate_skill("kv-calculator")，再用 estimate_memory 取数字；不要手编 GiB。';
  if (page === 'vllm-scheduler') extra += '用户正在看调度仿真。先 activate_skill("vllm-scheduler")，按 precision.pdMode 读 pd_mixed.md 或 pd_disagg.md，再用 simulate_scheduler 取 TTFT/TPOT；不要手编时延。hybrid 时可再激活 profiling-query。';
  if (page === 'host-analysis') extra += '用户正在看 Host 线程分析。先 activate_skill("host-analysis")，再用 get_host_context 取数字；尚未在本地打开 trace 则请用户在本页选择文件，不要编造时长。';
  if (page === 'workload-analysis') extra += '用户正在看负载分析。需要查询工具时先 activate_skill("profiling-query")。问慢卡或瓶颈时再读 references/triage.md。多卡对比、通信或各卡差异要传 card，不要只用默认卡的快照。overview.model 有值时再 activate_skill("community-daily")，用该模型 id 和 category=performance 调用 search_community_prs。items 是「性能」栏，relatedFeatures 是可能影响耗时的特性合入，categoryName 仍与模型页一致。';
  if (page === 'home') extra += '用户在工作台。先创建数据组，再在组内挂载数据源；可介绍负载/显存/调度/Host 四项能力，或请用户打开对应页。工作台访客数字与意见收集不在助手能力范围内。';
  if (page === 'community-daily') extra += '用户正在看社区日报。问最近 PR 时先 activate_skill("community-daily")，用页面上的模型名或特性名调用 search_community_prs。功能、性能、修复、其他与模型页词条一致，用 category，不要把性能当特性。Issue 数量和支持标记以页面快照为准，不要编。问某个特性怎么和本次 Profiling 或显存配合时，先 activate_skill("usage-guide")，本地数字仍走 profiling-query 或 kv-calculator。';
  if (page === 'guide') extra += '用户正在看使用说明和案例。先 activate_skill("usage-guide")，按每一节的使用说明和案例讲场景、页面内容和怎么提问；操作顺序以说明页为准。说明页上的调度和 Host 数字是测试数据示例，不要当成用户当前测量。';
  extra += '\n\n## Skill 目录（Discovery：仅名称与描述）\n' + catalogDiscovery();
  extra += '\n匹配任务后 activate_skill(id)；解析只在浏览器本地完成。';
  const ids = Object.keys(activeSkills);
  if (ids.length) extra += '\n已激活 Skill：' + ids.join(', ') + '。';
  for (const chunk of skillBodiesForPrompt(activeSkills, page, caps.skill)) {
    extra += '\n\n## Skill ' + chunk.name + '\n' + chunk.body;
  }
  let snapJson = JSON.stringify(snap);
  if (snapJson.length > caps.snap) {
    snapJson = snapJson.slice(0, Math.max(0, caps.snap - 20)) + '…[truncated]';
  }
  return SYSTEM + extra
    + '\n\n## 当前快照\n```json\n' + snapJson + '\n```'
    + formatFetchScratchBlock(caps.fetch);
}

async function ensureQueryCards(api, args) {
  if (!api || typeof api.ensureRank !== 'function' || !args) return;
  const specs = [];
  if (args.card) specs.push(args.card);
  if (args.a) specs.push(args.a);
  if (args.b) specs.push(args.b);
  if (Array.isArray(args.cards)) args.cards.forEach((c) => { if (c) specs.push(c); });
  for (let i = 0; i < specs.length; i++) {
    try { await api.ensureRank(specs[i]); } catch (e) { /* 查询结果里带回错误 */ }
  }
}

function makeTools() {
  const q = () => queryApi();
  const enabled = (name) => () => skillDeclares(name);
  const cardArg = z.string().optional().nullable().describe('卡：label、rank 号或 key。不传则用默认卡');
  const local = [
    gt('get_overview', {      name: 'get_overview',
      description: '当前数据集概览。提问时已附快照，一般不必再调。',
      parameters: z.object({}),
      execute: async () => j(q().get_overview, {}),
      isEnabled: enabled('get_overview'),
    }),
    gt('get_module_breakdown', {      name: 'get_module_breakdown',
      description: '模块耗时拆分。当前范围已在快照中；传入 chunkK 可看快照未覆盖的 chunk。传 card 查看指定卡。',
      parameters: z.object({
        chunkK: z.number().int().positive().optional().nullable(),
        card: cardArg,
      }),
      execute: async ({ chunkK, card }) => {
        const api = q();
        await ensureQueryCards(api, { card });
        return j(api.get_module_breakdown, { chunkK, card });
      },
      isEnabled: enabled('get_module_breakdown'),
    }),
    gt('get_hot_ops', {      name: 'get_hot_ops',
      description: '耗时最高的算子。默认卡的 Top 已在快照中。整体看这张卡传 scope=file。其他卡传 card。',
      parameters: z.object({
        topN: z.number().int().min(1).max(50).optional().nullable(),
        scope: z.enum(['current', 'file']).optional().nullable(),
        card: cardArg,
      }),
      execute: async ({ topN, scope, card }) => {
        const api = q();
        await ensureQueryCards(api, { card });
        return j(api.get_hot_ops, { topN: topN || 20, scope: scope || 'current', card });
      },
      isEnabled: enabled('get_hot_ops'),
    }),
    gt('search_ops', {      name: 'search_ops',
      description: '按算子 Name 或 Input Shapes 子串搜索。传 card 搜索指定卡，通信核可搜 hcom 或 Hccl。',
      parameters: z.object({
        q: z.string(),
        topN: z.number().int().min(1).max(50).optional().nullable(),
        scope: z.enum(['current', 'file']).optional().nullable(),
        card: cardArg,
      }),
      execute: async ({ q: needle, topN, scope, card }) => {
        const api = q();
        await ensureQueryCards(api, { card });
        return j(api.search_ops, { q: needle, topN: topN || 20, scope: scope || 'current', card });
      },
      isEnabled: enabled('search_ops'),
    }),
    gt('compare_chunks', {      name: 'compare_chunks',
      description: '比较两个 chunk 的模块耗时差。默认比较默认卡的 chunk 1 与 2。传 card 比较指定卡。',
      parameters: z.object({
        a: z.number().int().positive().optional().nullable(),
        b: z.number().int().positive().optional().nullable(),
        card: cardArg,
      }),
      execute: async ({ a, b, card }) => {
        const api = q();
        await ensureQueryCards(api, { card });
        return j(api.compare_chunks, { a: a || 1, b: b || 2, card });
      },
      isEnabled: enabled('compare_chunks'),
    }),
    gt('list_cards', {      name: 'list_cards',
      description: '列出本次 Profiling 的卡：label、pp/tp/ep、是否代表卡、算子明细是否已解析。',
      parameters: z.object({}),
      execute: async () => j(q().list_cards, {}),
      isEnabled: enabled('list_cards'),
    }),
    gt('get_comm', {      name: 'get_comm',
      description: '某张卡上的集合通信核（hcom / Hccl / allReduce / allGather / alltoall / reduceScatter）。传 card 指定卡，不传则用默认卡。MoE dispatch/combine 不在这里，用 get_hot_ops。',
      parameters: z.object({
        card: cardArg,
        topN: z.number().int().min(1).max(50).optional().nullable(),
      }),
      execute: async ({ card, topN }) => {
        const api = q();
        await ensureQueryCards(api, { card });
        return j(api.get_comm, { card, topN: topN || 20 });
      },
      isEnabled: enabled('get_comm'),
    }),
    gt('compare_cards', {      name: 'compare_cards',
      description: '对比多张卡的总耗时、通信耗时和热算子。每张卡带 pp、totalUs、commUs。传 a/b 或 cards。都不传时对比最多 8 张已导入的卡。',
      parameters: z.object({
        a: z.string().optional().nullable().describe('第一张卡'),
        b: z.string().optional().nullable().describe('第二张卡'),
        cards: z.array(z.string()).max(8).optional().nullable(),
        topN: z.number().int().min(1).max(20).optional().nullable(),
      }),
      execute: async (args) => {
        const api = q();
        const specs = [];
        if (args.a) specs.push(args.a);
        if (args.b) specs.push(args.b);
        if (Array.isArray(args.cards)) args.cards.forEach((c) => { if (c) specs.push(c); });
        if (!specs.length && api && typeof api.list_cards === 'function') {
          const listed = api.list_cards({});
          (listed.cards || []).forEach((c) => {
            if (c && !c.err && specs.length < 8) specs.push(c.key);
          });
        }
        if (api && typeof api.ensureRank === 'function') {
          for (let i = 0; i < specs.length; i++) {
            try { await api.ensureRank(specs[i]); } catch (e) { /* 结果里带回错误 */ }
          }
        }
        const payload = { topN: args.topN || 5 };
        if (args.a || args.b) {
          payload.a = args.a;
          payload.b = args.b;
        } else if (specs.length) payload.cards = specs;
        if (!api || typeof api.compare_cards !== 'function') {
          return JSON.stringify({ error: '当前数据组未挂载 Profiling' });
        }
        return j(api.compare_cards, payload);
      },
      isEnabled: enabled('compare_cards'),
    }),
    gt('compare_card_chunks', {      name: 'compare_card_chunks',
      description: '按模型 chunk 跨卡比快慢：每段谁慢、slowN/dragUs、以及 kind（hostGap=Host/PyTorch 空隙、compute=设备核、wait=快卡在通信里等）。问快慢卡优先用这个。cause=hostGap 时不要用整段 api_statistic launch 合计来否定 HostBound。',
      parameters: z.object({
        cards: z.array(z.string()).max(32).optional().nullable(),
        phase: z.enum(['prefill', 'decode']).optional().nullable().describe('只统计该相位的 chunk'),
      }),
      execute: async (args) => {
        const api = q();
        const specs = [];
        if (Array.isArray(args.cards)) args.cards.forEach((c) => { if (c) specs.push(c); });
        if (!specs.length && api && typeof api.list_cards === 'function') {
          const listed = api.list_cards({});
          (listed.cards || []).forEach((c) => {
            if (c && !c.err && specs.length < 32) specs.push(c.key);
          });
        }
        if (api && typeof api.ensureRank === 'function') {
          for (let i = 0; i < specs.length; i++) {
            try { await api.ensureRank(specs[i]); } catch (e) { /* 结果里带回错误 */ }
          }
        }
        if (!api || typeof api.compare_card_chunks !== 'function') {
          return JSON.stringify({ error: '当前数据组未挂载 Profiling' });
        }
        const payload = {};
        if (specs.length) payload.cards = specs;
        if (args.phase) payload.phase = args.phase;
        return j(api.compare_card_chunks, payload);
      },
      isEnabled: enabled('compare_card_chunks'),
    }),
    gt('get_op_instances', {      name: 'get_op_instances',
      description: '某算子在各卡上的每一次调用：完整名字、shape、绝对 startUs 和 durUs。时间是 CSV 的 Start Time，不按各卡 minStart 归零。传 q，可选 cards、t0、t1。每卡最多 30 条。',
      parameters: z.object({
        q: z.string().describe('算子名子串'),
        cards: z.array(z.string()).max(8).optional().nullable(),
        t0: z.number().optional().nullable().describe('绝对开始时间下界，微秒'),
        t1: z.number().optional().nullable().describe('绝对开始时间上界，微秒'),
        limit: z.number().int().min(1).max(30).optional().nullable(),
      }),
      execute: async (args) => {
        const api = q();
        const specs = [];
        if (Array.isArray(args.cards)) args.cards.forEach((c) => { if (c) specs.push(c); });
        if (!specs.length && api && typeof api.list_cards === 'function') {
          const listed = api.list_cards({});
          (listed.cards || []).forEach((c) => {
            if (c && !c.err && specs.length < 8) specs.push(c.key);
          });
        }
        if (api && typeof api.ensureRank === 'function') {
          for (let i = 0; i < specs.length; i++) {
            try { await api.ensureRank(specs[i]); } catch (e) { /* 结果里带回错误 */ }
          }
        }
        if (!api || typeof api.get_op_instances !== 'function') {
          return JSON.stringify({ error: '当前数据组未挂载 Profiling' });
        }
        return j(api.get_op_instances, {
          q: args.q, cards: specs.length ? specs : undefined, t0: args.t0, t1: args.t1, limit: args.limit,
        });
      },
      isEnabled: enabled('get_op_instances'),
    }),
    gt('align_op', {      name: 'align_op',
      description: '按调用位置对比同名算子：各卡按开始时间排序后的第 i 次是同一位置，即使开始时间不同。传 q，可选 cards、index（从 1 开始，只看这一次）、offset。多出来的次数在 unmatchedN。',
      parameters: z.object({
        q: z.string().describe('算子名子串'),
        cards: z.array(z.string()).max(8).optional().nullable(),
        index: z.number().int().min(1).optional().nullable().describe('第几次调用，从 1 开始'),
        offset: z.number().int().min(0).optional().nullable().describe('从第几次之后开始列，0 表示从第 1 次'),
      }),
      execute: async (args) => {
        const api = q();
        const specs = [];
        if (Array.isArray(args.cards)) args.cards.forEach((c) => { if (c) specs.push(c); });
        if (!specs.length && api && typeof api.list_cards === 'function') {
          const listed = api.list_cards({});
          (listed.cards || []).forEach((c) => {
            if (c && !c.err && specs.length < 8) specs.push(c.key);
          });
        }
        if (api && typeof api.ensureRank === 'function') {
          for (let i = 0; i < specs.length; i++) {
            try { await api.ensureRank(specs[i]); } catch (e) { /* 结果里带回错误 */ }
          }
        }
        if (!api || typeof api.align_op !== 'function') {
          return JSON.stringify({ error: '当前数据组未挂载 Profiling' });
        }
        return j(api.align_op, {
          q: args.q, cards: specs.length ? specs : undefined, index: args.index, offset: args.offset,
        });
      },
      isEnabled: enabled('align_op'),
    }),
    gt('get_host_apis', {      name: 'get_host_apis',
      description: '某张卡 Host 侧 api_statistic.csv 里耗时最高的接口。传 card 指定卡，可选 level（acl / node / communication）和 topN。文件在挂载 Profiling 时留存，查询时解析。已经挂过的目录需要重新挂载一次。数字不是设备算子耗时。',
      parameters: z.object({
        card: cardArg,
        level: z.string().optional().nullable().describe('acl、node 或 communication'),
        topN: z.number().int().min(1).max(50).optional().nullable(),
      }),
      execute: async ({ card, level, topN }) => {
        const api = hostStatApi();
        if (!api || typeof api.get_host_apis !== 'function') {
          return JSON.stringify({ error: 'Host API 还没就绪' });
        }
        if (typeof api.ensure === 'function') {
          try {
            const loaded = await api.ensure(card || '');
            if (loaded && loaded.error) return JSON.stringify(loaded);
          } catch (e) {
            return JSON.stringify({ error: String(e && e.message ? e.message : e) });
          }
        }
        return JSON.stringify(api.get_host_apis({ card, level, topN: topN || 20 }));
      },
      isEnabled: enabled('get_host_apis'),
    }),
    gt('search_host_apis', {      name: 'search_host_apis',
      description: '在某张卡的 api_statistic.csv 里按 API 名搜索。传 q，可选 card、level、topN。',
      parameters: z.object({
        q: z.string().describe('API 名子串'),
        card: cardArg,
        level: z.string().optional().nullable(),
        topN: z.number().int().min(1).max(50).optional().nullable(),
      }),
      execute: async ({ q, card, level, topN }) => {
        const api = hostStatApi();
        if (!api || typeof api.search_host_apis !== 'function') {
          return JSON.stringify({ error: 'Host API 还没就绪' });
        }
        if (typeof api.ensure === 'function') {
          try {
            const loaded = await api.ensure(card || '');
            if (loaded && loaded.error) return JSON.stringify(loaded);
          } catch (e) {
            return JSON.stringify({ error: String(e && e.message ? e.message : e) });
          }
        }
        return JSON.stringify(api.search_host_apis({ q, card, level, topN: topN || 20 }));
      },
      isEnabled: enabled('search_host_apis'),
    }),
    gt('compare_host_apis', {      name: 'compare_host_apis',
      description: '对比多张卡的 Host 接口。传 q 时比较这个 API；不传 q 时比较各卡 Host 接口总耗时和前 5 个。传 cards，或不传则最多 8 张卡。',
      parameters: z.object({
        q: z.string().optional().nullable().describe('API 名子串'),
        cards: z.array(z.string()).max(8).optional().nullable(),
        level: z.string().optional().nullable(),
        topN: z.number().int().min(1).max(20).optional().nullable(),
      }),
      execute: async (args) => {
        const api = hostStatApi();
        const specs = [];
        if (Array.isArray(args.cards)) args.cards.forEach((c) => { if (c) specs.push(c); });
        if (!specs.length) {
          const listed = q().list_cards ? q().list_cards({}) : null;
          (listed && listed.cards || []).forEach((c) => {
            if (c && !c.err && specs.length < 8) specs.push(c.key);
          });
        }
        if (api && typeof api.ensure === 'function') {
          for (let i = 0; i < specs.length; i++) {
            try {
              const loaded = await api.ensure(specs[i]);
              if (loaded && loaded.error && specs.length === 1) return JSON.stringify(loaded);
            } catch (e) {
              if (specs.length === 1) return JSON.stringify({ error: String(e && e.message ? e.message : e) });
            }
          }
        }
        if (!api || typeof api.compare_host_apis !== 'function') {
          return JSON.stringify({ error: 'Host API 还没就绪' });
        }
        return JSON.stringify(api.compare_host_apis({
          q: args.q, cards: specs.length ? specs : undefined, level: args.level, topN: args.topN || 5,
        }));
      },
      isEnabled: enabled('compare_host_apis'),
    }),
  ];
  const meta = [
    gt('list_skills', {      name: 'list_skills',
      description: 'Discovery：列出 Skill 的 id、名称与描述。需要全文时用 activate_skill。',
      parameters: z.object({}),
      execute: async () => JSON.stringify({
        items: catalog.map((c) => ({
          id: c.id, name: c.name, description: c.description, status: c.status,
        })),
        active: Object.keys(activeSkills),
      }),
    }),
    gt('activate_skill', {      name: 'activate_skill',
      description: 'Activation：按 id 读取 SKILL.md，并启用该 Skill 声明的 tools。',
      noDedupe: true, // 加载失败可重试；成功/失败结果不应被跨轮缓存挡住重试
      parameters: z.object({ id: z.string().describe('Skill 目录名，如 kv-calculator 或 profiling-query') }),
      execute: async ({ id }) => activateSkill(id),
    }),
    gt('read_skill_file', {      name: 'read_skill_file',
      description: 'Execution：读取已激活 Skill 的 references/ 补充材料。',
      parameters: z.object({
        id: z.string().describe('已激活的 Skill id'),
        path: z.string().describe('相对路径，必须以 references/ 开头'),
      }),
      execute: async ({ id, path }) => readSkillFile(id, path),
      isEnabled: () => Object.keys(activeSkills).length > 0,
    }),
  ];
  const mem = [
    gt('get_servicelog_context', {      name: 'get_servicelog_context',
      description: '读取当前数据组服务化日志映射后的 KV 预填参数（模型/DP/TP/PP/EP、mml/mns、KV 锚点）。不打开显存页。无日志时 ready=false。',
      parameters: z.object({}),
      execute: async () => {
        const miss = groupGuard();
        if (miss) return JSON.stringify(miss);
        const api = await waitServicelog();
        if (!api || typeof api.get_context !== 'function') {
          return JSON.stringify({ ready: false, params: null });
        }
        try { return JSON.stringify(api.get_context()); }
        catch (e) {
          return JSON.stringify({ ready: false, params: null, error: String(e && e.message ? e.message : e) });
        }
      },
      isEnabled: () => servicelogMounted(),
    }),
    gt('get_memory_context', {      name: 'get_memory_context',
      description: '读取显存页当前状态：已选模型、设备、卡数、TP、长度，以及 profiling / servicelog 预填。不算 GiB。',
      noDedupe: true, // 结果随显存页表单实时变化，不能用同参缓存返回上一轮
      parameters: z.object({}),
      execute: async () => {
        const api = await waitMemory();
        if (!api) return JSON.stringify({ error: '显存页未加载' });
        return JSON.stringify(api.get_context());
      },
      isEnabled: enabled('get_memory_context'),
    }),
    gt('estimate_memory', {      name: 'estimate_memory',
      description: '用页面同一套本地公式估算每 rank 可用 KV 与预算链（GiB）。可覆盖 tp / 卡数 / 长度 / 量化。失败则返回 error，不要编造数字。',
      noDedupe: true, // 结果随显存页表单实时变化，不能用同参缓存返回上一轮
      parameters: z.object({
        tp: z.number().int().positive().optional().nullable(),
        num_npus: z.number().int().positive().optional().nullable(),
        input_len: z.number().int().positive().optional().nullable(),
        output_len: z.number().int().min(0).optional().nullable(),
        quantization: z.enum(['bf16', 'w8a8', 'w4a8', 'fp8']).optional().nullable(),
        device_type: z.string().optional().nullable(),
        gpu_memory_utilization: z.number().min(0.1).max(0.99).optional().nullable(),
        max_model_len: z.number().int().positive().optional().nullable(),
        num_speculative_tokens: z.number().int().min(0).optional().nullable(),
      }),
      execute: async (args) => {
        const api = await waitMemory();
        if (!api) return JSON.stringify({ error: '显存页未加载' });
        const o = {};
        if (args.tp) o.tp = args.tp;
        if (args.num_npus) o.num_npus = args.num_npus;
        if (args.input_len) o.input_len = args.input_len;
        if (args.output_len != null) o.output_len = args.output_len;
        if (args.quantization) o.quantization = args.quantization;
        if (args.device_type) o.device_type = args.device_type;
        if (args.gpu_memory_utilization) o.gpu_memory_utilization = args.gpu_memory_utilization;
        if (args.max_model_len) o.max_model_len = args.max_model_len;
        if (args.num_speculative_tokens != null) o.num_speculative_tokens = args.num_speculative_tokens;
        return JSON.stringify(api.estimate(o));
      },
      isEnabled: enabled('estimate_memory'),
    }),
  ];
  const sched = [
    gt('get_scheduler_context', {      name: 'get_scheduler_context',
      description: '读取调度仿真页当前状态：数据集、pdMode、precision、服务化参数、最近一次仿真指标。不算新的 what-if。',
      parameters: z.object({}),
      execute: async () => {
        const miss = groupGuard();
        if (miss) return JSON.stringify(miss);
        const api = await waitScheduler();
        if (!api) return JSON.stringify({ error: '调度仿真页未加载' });
        return JSON.stringify(api.get_context());
      },
      isEnabled: enabled('get_scheduler_context'),
    }),
    gt('simulate_scheduler', {      name: 'simulate_scheduler',
      description: '用页面同一套本地引擎做调度 what-if。可覆盖 mnbt / mns / KV / 到达模式。返回含 precision。失败则返回 error，不要编造 TTFT/TPOT。',
      parameters: z.object({
        mnbt: z.number().int().positive().optional().nullable(),
        max_num_batched_tokens: z.number().int().positive().optional().nullable(),
        mns: z.number().int().positive().optional().nullable(),
        max_num_seqs: z.number().int().positive().optional().nullable(),
        max_model_len: z.number().int().positive().optional().nullable(),
        kvTokens: z.number().int().positive().optional().nullable(),
        mode: z.enum(['closed', 'open', 'rate']).optional().nullable(),
        rate: z.number().positive().optional().nullable(),
        clientC: z.number().int().positive().optional().nullable(),
        max_concurrency: z.number().int().positive().optional().nullable(),
        policy: z.enum(['fcfs', 'srf']).optional().nullable(),
      }),
      execute: async (args) => {
        const miss = groupGuard();
        if (miss) return JSON.stringify(miss);
        const api = await waitScheduler();
        if (!api) return JSON.stringify({ error: '调度仿真页未加载' });
        const o = {};
        ['mnbt', 'max_num_batched_tokens', 'mns', 'max_num_seqs', 'max_model_len',
          'kvTokens', 'mode', 'rate', 'clientC', 'max_concurrency', 'policy'].forEach((k) => {
          if (args[k] != null) o[k] = args[k];
        });
        return JSON.stringify(api.simulate(o));
      },
      isEnabled: enabled('simulate_scheduler'),
    }),
  ];
  const host = [
    gt('get_host_context', {      name: 'get_host_context',
      description: '读取 Host 分析页当前解析结果：文件、format、summary、已选线程与 Top 列表。时长单位微秒。尚未在本地打开 trace 时 ready=false。',
      parameters: z.object({}),
      execute: async () => {
        const api = await waitHost();
        if (!api) return JSON.stringify({ error: 'Host分析页未加载' });
        return JSON.stringify(api.get_context());
      },
      isEnabled: enabled('get_host_context'),
    }),
  ];
  const link = [
    gt('skill_detect', {      name: 'skill_detect',
      description: '读取 Skill 入口。显存计算 / 调度仿真 / Host分析返回平台页 hash。',
      parameters: z.object({ skill_id: z.string().describe('如 kv-calculator') }),
      execute: async ({ skill_id }) => detectSkill({ skill_id }),
      isEnabled: () => skillDeclares('skill_detect'),
    }),
  ];
  const web = [
    gt('fetch_url', {      name: 'fetch_url',
      description: '通过平台后端拉取公网 HTTPS 页面/文档。全文写入 session 暂存并出现在提示「最近抓取」；返回含 id 与短 preview。需已 activate_skill("web-fetch")。',
      parameters: z.object({
        url: z.string().describe('https URL'),
        max_chars: z.number().int().min(500).max(16000).optional().nullable(),
      }),
      execute: async ({ url, max_chars }) => {
        try {
          const body = { url: String(url || '').trim() };
          if (max_chars != null) body.max_chars = max_chars;
          else body.max_chars = 16000;
          const r = await fetch(paeUrl('/api/v1/web-fetch'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-PAE-Session': sid(),
            },
            body: JSON.stringify(body),
          });
          const raw = await r.text();
          let data;
          try {
            data = JSON.parse(raw);
          } catch (e) {
            return JSON.stringify({ ok: false, error: '响应不是 JSON', status: r.status });
          }
          if (!r.ok && data && typeof data === 'object') {
            return JSON.stringify({
              ok: false,
              error: data.detail || data.error || ('HTTP ' + r.status),
              url: body.url,
            });
          }
          if (!data || !data.ok) return JSON.stringify(data);
          const entry = storeFetchScratch(data);
          const previewCap = Math.min(2000, contextCaps().fetch);
          const preview = entry.text.slice(0, previewCap);
          return JSON.stringify({
            ok: true,
            id: entry.id,
            url: entry.url,
            final_url: entry.final_url,
            truncated: !!data.truncated,
            total_chars: entry.text.length,
            preview,
            preview_chars: preview.length,
            has_more: entry.text.length > preview.length,
            note: '全文已写入 session 暂存；跨轮用 read_fetch(id, offset) 分页，或直接看提示里的「最近抓取」。',
          });
        } catch (e) {
          return JSON.stringify({
            ok: false,
            error: String(e && e.message ? e.message : e),
          });
        }
      },
      isEnabled: enabled('fetch_url'),
    }),
    gt('read_fetch', {      name: 'read_fetch',
      description: '分页读取 session 暂存的抓取正文。省略 id 则读最近一篇；用 offset / next_offset 翻页。',
      parameters: z.object({
        id: z.number().int().positive().optional().nullable(),
        offset: z.number().int().min(0).optional().nullable(),
        max_chars: z.number().int().min(500).max(16000).optional().nullable(),
      }),
      execute: async ({ id, offset, max_chars }) => readFetchPage(id, offset, max_chars),
      isEnabled: enabled('read_fetch'),
    }),
  ];
  const community = [
    gt('search_community_prs', {      name: 'search_community_prs',
      description: '按模型或特性读取社区日报最近的 PR。没指定时间时不要传 days，接口默认近 30 天；用户说了天数再传 days，最长 30。model 用 Profiling 的 overview.model。feature 只用特性目录里的名称，如 MTP、量化。功能、性能、修复、其他是模型页分类，用 category（performance / feature / bugfix / other）。category=performance 时，items 是性能栏，relatedFeatures 是同期命中特性、页面未标成性能的 PR。每条结果的 categoryName 与页面词条一致，features 是命中的特性。编号、标题和链接只引用返回结果。',
      parameters: z.object({
        model: z.string().optional().nullable(),
        feature: z.string().optional().nullable(),
        category: z.enum(['bugfix', 'feature', 'performance', 'other']).optional().nullable(),
        days: z.number().int().min(1).max(30).optional().nullable(),
        limit: z.number().int().min(1).max(20).optional().nullable(),
      }),
      execute: async ({ model, feature, category, days, limit }) => {
        const q = new URLSearchParams();
        if (model) q.set('model', String(model));
        if (feature) q.set('feature', String(feature));
        if (category) q.set('category', String(category));
        if (days != null) q.set('days', String(days));
        if (limit != null) q.set('limit', String(limit));
        try {
          const r = await fetch(paeUrl('/api/v1/community-daily/prs?' + q.toString()), { cache: 'no-store' });
          const raw = await r.text();
          try {
            const data = JSON.parse(raw);
            if (!r.ok && data && typeof data === 'object' && !data.error) data.error = 'HTTP ' + r.status;
            return JSON.stringify(data);
          } catch (e) {
            return JSON.stringify({ error: '响应不是 JSON', status: r.status });
          }
        } catch (e) {
          return JSON.stringify({ error: String(e && e.message ? e.message : e) });
        }
      },
      isEnabled: enabled('search_community_prs'),
    }),
  ];
  return local.concat(meta, mem, sched, host, link, web, community);
}

function apiBase() {
  return paeUrl('/api/v1/profiling-openai');
}

function eventStream(stream) {
  return stream && typeof stream.toStream === 'function' ? stream.toStream() : stream;
}

/** 浏览器已有 ReadableStream 异步迭代时直接用它。
 *  getReader 再包一层异步生成器时，每个事件都要等上一轮界面排版结束才读下一块。 */
async function* eventsOf(stream) {
  const rs = eventStream(stream);
  if (!rs || typeof rs.getReader !== 'function') return;
  const reader = rs.getReader();
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) return;
      yield step.value;
    }
  } finally {
    try { reader.releaseLock(); } catch (e) { /* 流已结束时锁已释放 */ }
  }
}

function makeAgent(snapEntry) {
  const snap = snapEntry && snapEntry.snap ? snapEntry.snap : snapEntry;
  const client = new OpenAI({
    apiKey: 'browser',
    baseURL: apiBase(),
    dangerouslyAllowBrowser: true,
    defaultHeaders: { 'X-PAE-Session': sid() },
  });
  return new Agent({
    name: 'ProfilingAnalyst',
    instructions: systemWithSnap(snap),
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
    const r = await fetch(paeUrl('/skills/catalog.json'));
    const d = await r.json();
    if (!r.ok || !d.items) return;
    catalog = d.items;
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
  const hint = el('div', 'pae-chat-hint', '可问负载分析、显存或调度。聚合结果会发给外网模型分析；对话记录只存在本机浏览器。');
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

  function riskAcked() {
    if (typeof window.paeAgentRiskAcked === 'function') {
      try { return !!window.paeAgentRiskAcked(); } catch (e) { /* fall through */ }
    }
    try { return localStorage.getItem('paeAgentRiskAck') === '1'; } catch (e) { return false; }
  }

  function add(cls, text) {
    const m = el('div', 'pae-chat-msg ' + cls, text);
    log.appendChild(m);
    log.scrollTop = log.scrollHeight;
    return m;
  }

  function syncInput() {
    const ack = riskAcked();
    const on = ack && configured !== false && !busy;
    box.disabled = !on;
    send.disabled = !on;
    if (!ack) {
      hint.textContent = '须知晓外网分析风险后才能使用。提问会把 Profiling 算子名、耗时等聚合结果发给外网大模型。';
    } else if (configured === false) {
      hint.textContent = '未配置 OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL，对话不可用。';
    } else if (!ready) {
      hint.textContent = '可问显存计算，或先在工作台创建数据组并挂载 Profiling 再问热算子。聚合结果会发给外网模型。';
    } else {
      hint.textContent = '可询问热算子、模块耗时、chunk 对比，或显存计算。查询在浏览器完成；回答由外网模型生成；对话记录只存在本机浏览器。';
    }
  }

  async function checkCfg() {
    try {
      const headers = { 'X-PAE-Session': sid() };
      let r = await fetch(paeUrl('/api/v1/profiling-openai/status'), { headers });
      if (r.status === 401) {
        r = await fetch(paeUrl('/api/v1/profiling-openai/status'), { headers: { 'X-PAE-Session': sid() } });
      }
      const d = await r.json();
      if (r.ok) {
        configured = !!d.configured;
      } else if (r.status === 401) {
        configured = null;
        if (riskAcked()) hint.textContent = '会话未就绪，请刷新页面后再试对话。';
        syncInput();
        return;
      } else {
        configured = false;
      }
    } catch (e) {
      configured = false;
    }
    syncInput();
  }

  async function ask() {
    const text = String(box.value || '').trim();
    if (!text || busy || configured === false || !riskAcked()) return;
    box.value = '';
    add('user', text);
    busy = true;
    syncInput();
    const pending = add('tool', '正在分析…');
    let paintId = 0;
    const cancelPaint = () => {
      if (!paintId) return;
      cancelAnimationFrame(paintId);
      paintId = 0;
    };
    try {
      beginTurn(text);
      const input = await askInput(text);
      const snapEntry = buildSnapshot(text);
      metrics.record('snapshot', {
        heavy: snapEntry.heavy, fromCache: snapEntry.fromCache, calls: snapEntry.calls,
      });
      const agent = makeAgent(snapEntry);
      toolGuard.beginRun();
      runFacts = [];
      const stream = await run(agent, input, { maxTurns: MAX_TURNS, stream: true });
      const rs = eventStream(stream);
      const iterable = rs && typeof rs[Symbol.asyncIterator] === 'function' ? rs : eventsOf(stream);
      let acc = '';
      const schedulePaint = () => {
        if (paintId) return;
        paintId = requestAnimationFrame(() => {
          paintId = 0;
          if (!acc) return;
          pending.className = 'pae-chat-msg stream';
          pending.textContent = acc;
          log.scrollTop = log.scrollHeight;
        });
      };
      for await (const ev of iterable) {
        const aborted = activeTurn && activeTurn.aborted;
        if (ev.type === 'raw_model_stream_event') {
          const data = ev.data;
          if (!aborted && data && data.type === 'output_text_delta' && data.delta) {
            acc += data.delta;
            schedulePaint();
          } else if (!aborted && !acc && data && data.type === 'model') {
            const delta = data.event && data.event.choices && data.event.choices[0] && data.event.choices[0].delta;
            if (delta && (delta.reasoning_content || delta.reasoning)) {
              pending.className = 'pae-chat-msg tool';
              pending.textContent = '思考中…';
            }
          }
        } else if (!aborted && ev.type === 'run_item_stream_event' && ev.name === 'tool_called') {
          cancelPaint();
          const raw = ev.item && ev.item.rawItem;
          const name = (raw && raw.name) || (ev.item && ev.item.name) || '数据';
          log.insertBefore(el('div', 'pae-chat-msg tool', '已查询 ' + name), pending);
          pending.className = 'pae-chat-msg tool';
          pending.textContent = '正在分析…';
          acc = '';
          log.scrollTop = log.scrollHeight;
        }
      }
      cancelPaint();
      await stream.completed;
      if (stream.error) throw stream.error;
      const out = String(stream.finalOutput || acc || '').trim() || '（没有生成回答）';
      const dropped = activeTurn && (activeTurn.aborted || turnMismatch());
      const shown = dropped
        ? '数据组在分析期间已切换，本轮结果已丢弃，请在新数据组重新提问。'
        : out;
      if (dropped) {
        metrics.record('turn_dropped', { groupId: activeTurn && activeTurn.groupId });
      }
      if (!dropped) appendChatTurn(text, out);
      pending.className = 'pae-chat-msg md';
      const md = window.PA && window.PA.md;
      if (md && md.render) pending.innerHTML = md.render(shown);
      else pending.textContent = shown;
    } catch (err) {
      cancelPaint();
      pending.className = 'pae-chat-msg err';
      pending.textContent = String(err && err.message ? err.message : err);
    } finally {
      activeTurn = null;
      toolGuard.endRun();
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

  window.addEventListener('pae-agent-risk', () => { syncInput(); });

  // 数据组挂载/清除/切组与交互范围版本：同名重挂载、换源、选段变化都会推进版本，
  // 从而让快照缓存键与历史数据失效判定感知到变化。
  window.addEventListener('pae-query', (e) => {
    const d = e && e.detail ? e.detail : {};
    revisions.bump(d.group_id || groupKey());
  });
  window.addEventListener('message', (e) => {
    try {
      if (e.origin && e.origin !== window.location.origin) return;
      const d = e.data;
      if (d && d.type === 'pae-profiling') revisions.bumpSelection(groupKey());
    } catch (e2) { /* ignore */ }
  });
  window.addEventListener('pae-profiling', () => {
    revisions.bumpSelection(groupKey());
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
    syncRisk() {
      syncInput();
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
