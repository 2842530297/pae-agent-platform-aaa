/**
 * history.js — 对话历史：浏览器持久化 + 按「会话/数据组/数据集版本」隔离 + 滚动摘要 + 近期完整轮次。
 * - 单轮超长输入/响应设有硬上限（截断标记），保证总输入可验证地受预算约束；
 * - restore / 切回时若持久化数据集版本与当前不一致，旧事件同步失效（不只 switchTo 同组分支）；
 * - 可选语义摘要（Chat Completions 兼容）与结构化事实共存，失败回退确定性摘要；
 * DOM 无关；storage / semantic 可注入。
 */
import { capChars, RECENT_ROUNDS_CHARS_RATIO } from './context.js';
import { FactBook } from './summary.js';

const KEY_EV = 'pae:agent:v1:h:';
const KEY_FB = 'pae:agent:v1:f:';
const MAX_EVENTS = 200;
const MAX_STORE_CHARS = 120000;
/** 单轮单条消息硬上限：任何一轮都塞不爆整体窗口（旧行为会整轮原样保留）。 */
const ROUND_TEXT_CAP = 7000;
const TRUNC_MARK = '\n…[超长，已截断保留前 ';
/** 语义摘要触发：长会话才调用，避免每轮模型调用；失败后退避。 */
const SEMANTIC_AFTER_TURNS = 6;
const SEMANTIC_EVERY_TURNS = 3;
const SEMANTIC_MIN_OLDER_CHARS = 600;
const SEMANTIC_MIN_TOTAL_CHARS = 2000;
const SEMANTIC_FAIL_BACKOFF_TURNS = 6;
/** 单次语义摘要输入中「未摘要轮次」文本上限（最旧优先，超限留待下轮）。 */
const SEMANTIC_PENDING_CAP = 12000;
/** 语义摘要输入中「已知约束与事实」结构化前缀上限（紧凑，避免抵消增量收益）。 */
const SEMANTIC_FACTS_PREFIX_CAP = 1200;
/** 下一轮对 in-flight 语义摘要的有界等待（毫秒）；超时则用旧摘要/确定性摘要。 */
const SEMANTIC_WAIT_MS = 1200;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hash8(s) {
  let h = 2166136261 >>> 0;
  const str = String(s == null ? '' : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

function pickStorage(explicit) {
  if (explicit) return explicit;
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch (e) { /* 隐私模式 / 禁用 */ }
  return memoryStorage();
}

function capText(text, cap) {
  const s = String(text == null ? '' : text);
  if (s.length <= cap) return s;
  return s.slice(0, cap) + TRUNC_MARK + s.length + ' 字]';
}

export class HistoryStore {
  constructor(opts) {
    const o = opts || {};
    this.storage = pickStorage(o.storage);
    this.sid = String(o.sid || '');
    this.groupId = String(o.groupId || '');
    this.datasetTag = o.datasetTag == null ? null : String(o.datasetTag);
    this.events = []; // {turn, role, text}
    this.turn = 0;
    this.facts = new FactBook();
    this.semanticSummary = '';
    this.semantic = o.semantic || null; // async (historyText) => string|null
    this.semanticTurn = 0; // 最近一次成功生成语义摘要的轮次
    this.semanticFailedTurn = -Infinity;
    /** 增量水位：≤此轮次的轮次已被前次摘要覆盖；只摘要水位之后的轮次。 */
    this.semanticWatermark = 0;
    this.onSemanticCommit = o.onSemanticCommit || null;
    /** 状态代际：切组/换数据/关闭/清空都会推进，用来丢弃过期 in-flight 摘要。 */
    this.generation = 0;
    this.semanticInFlight = null;
    this.semanticDropped = 0;
    this.summaryFailed = false;
    this.storageFailed = false;
    this.restored = false;
    this._keySid = this.sid;
    this._keyGroup = this.groupId;
  }

  get evKey() { return KEY_EV + hash8(this._keySid) + ':' + hash8(this._keyGroup); }
  get fbKey() { return KEY_FB + hash8(this._keySid) + ':' + hash8(this._keyGroup); }

  _read(key) {
    try { return this.storage.getItem(key); } catch (e) { this.storageFailed = true; return null; }
  }

  _write(key, val) {
    try { this.storage.setItem(key, val); return true; } catch (e) {
      this.storageFailed = true;
      return false;
    }
  }

  _dropOldestEvents() {
    while (this.events.length > MAX_EVENTS) this.events.shift();
    const guard = this.events.length;
    for (let i = 0; i < guard; i++) {
      if (this.events.length <= 4) break;
      const payload = JSON.stringify({ turn: this.turn, events: this.events });
      if (payload.length <= MAX_STORE_CHARS) break;
      this.events.shift();
    }
  }

  persist() {
    this._dropOldestEvents();
    const ev = JSON.stringify({ turn: this.turn, events: this.events });
    const fb = JSON.stringify({
      facts: Array.from(this.facts.facts.entries()),
      notes: this.facts.notes,
      datasetTag: this.facts.datasetTag,
      dataInvalidated: this.facts.dataInvalidated,
      lastTurn: this.facts.lastTurn,
      semanticSummary: this.semanticSummary || '',
      semanticTurn: this.semanticTurn || 0,
      semanticFailedTurn: this.semanticFailedTurn === -Infinity ? 0 : this.semanticFailedTurn || 0,
      semanticWatermark: this.semanticWatermark || 0,
    });
    this._write(this.evKey, ev);
    this._write(this.fbKey, fb);
  }

  restore() {
    this.restored = true;
    this.generation += 1;
    this.semanticInFlight = null;
    this.events = [];
    this.turn = 0;
    this.facts = new FactBook();
    this.semanticSummary = '';
    const rawEv = this._read(this.evKey);
    if (rawEv) {
      try {
        const d = JSON.parse(rawEv);
        if (d && Array.isArray(d.events)) {
          this.events = d.events.filter((e) => e && (e.role === 'user' || e.role === 'assistant') && typeof e.text === 'string');
          this.turn = Number(d.turn) || 0;
        }
      } catch (e) {
        this.summaryFailed = true;
        try { this.storage.removeItem(this.evKey); } catch (e2) { /* ignore */ }
      }
    }
    const rawFb = this._read(this.fbKey);
    if (rawFb) {
      try {
        const d = JSON.parse(rawFb);
        if (d && Array.isArray(d.facts)) {
          this.facts.facts = new Map(d.facts.filter((x) => Array.isArray(x) && x.length === 2));
          this.facts.notes = Array.isArray(d.notes) ? d.notes : [];
          this.facts.datasetTag = d.datasetTag == null ? null : d.datasetTag;
          this.facts.dataInvalidated = !!d.dataInvalidated;
          this.facts.lastTurn = Number(d.lastTurn) || this.turn;
        }
        if (d && typeof d.semanticSummary === 'string') this.semanticSummary = d.semanticSummary;
        if (Number(d.semanticTurn) > 0) this.semanticTurn = Number(d.semanticTurn);
        if (Number(d.semanticFailedTurn) > 0) this.semanticFailedTurn = Number(d.semanticFailedTurn);
        if (Number(d.semanticWatermark) > 0) this.semanticWatermark = Number(d.semanticWatermark);
      } catch (e) {
        this.summaryFailed = true;
        this.facts = new FactBook();
        this.semanticSummary = '';
        try { this.storage.removeItem(this.fbKey); } catch (e2) { /* ignore */ }
      }
    }
    const persistedTag = this.facts.datasetTag;
    this.facts.setDatasetTag(this.datasetTag);
    // 持久化里记录的旧数据集版本与当前不一致 → 旧事件数字同步失效（restore 路径）。
    if (persistedTag != null && this.facts.dataInvalidated) {
      this._invalidateDataMessages();
      this.semanticSummary = ''; // 旧数据生成的语义摘要一并丢弃
      this.semanticWatermark = 0;
    }
    return this;
  }

  /** 切组/换数据：组变则换存储；同组换数据集版本则清旧数字事实。 */
  switchTo(opts) {
    const o = opts || {};
    const nextSid = o.sid == null ? this.sid : String(o.sid);
    const nextGroup = o.groupId == null ? this.groupId : String(o.groupId);
    const nextTag = o.datasetTag == null ? null : String(o.datasetTag);
    if (nextSid === this._keySid && nextGroup === this._keyGroup) {
      this.sid = nextSid;
      this.groupId = nextGroup;
      const datasetChanged = this.facts.datasetTag != null && nextTag !== this.facts.datasetTag;
      this.datasetTag = nextTag;
      this.facts.setDatasetTag(nextTag);
      if (datasetChanged) {
        this._invalidateDataMessages();
        this.semanticSummary = '';
        this.semanticWatermark = 0;
        this.generation += 1; // 旧数据的 in-flight 摘要作废
        this.semanticInFlight = null;
      }
      this.persist();
      return this;
    }
    this.persist();
    this.sid = nextSid;
    this.groupId = nextGroup;
    this.datasetTag = nextTag;
    this._keySid = nextSid;
    this._keyGroup = nextGroup;
    this.restore();
    return this;
  }

  /**
   * 同组换数据：把旧回答中的数字隐去，避免模型把上一份数据集的测量当当前值。
   * 只处理助手回答，用户问题原文保留（上下文意图仍可读）。
   */
  _invalidateDataMessages() {
    for (const e of this.events) {
      if (e.role === 'assistant' && !this._stale(e.text)) {
        e.text = '[数据已更换，旧回答中的数字已省略]';
      }
    }
  }

  _stale(text) {
    return String(text || '').indexOf('[数据已更换') === 0;
  }

  clear() {
    this.generation += 1;
    this.semanticInFlight = null;
    this.semanticWatermark = 0;
    this.events = [];
    this.turn = 0;
    this.facts = new FactBook();
    this.semanticSummary = '';
    try { this.storage.removeItem(this.evKey); } catch (e) { this.storageFailed = true; }
    try { this.storage.removeItem(this.fbKey); } catch (e) { this.storageFailed = true; }
  }

  /** 启用/关闭语义摘要（main 每次提问按开关同步）；变更即推进代际，丢弃过期结果。 */
  setSemantic(fn) {
    const next = fn || null;
    if (next !== this.semantic) {
      this.generation += 1;
      this.semanticInFlight = null;
      this.semantic = next;
      if (!next) { this.semanticSummary = ''; this.semanticWatermark = 0; }
    }
  }

  /** 尚未被语义摘要覆盖的轮次（按发生顺序，最旧优先）。 */
  unsummarizedRounds() {
    // 只取水位之后的轮次（增量）；最旧优先，天然先处理已退出近期窗口的轮次。
    return this.events.filter((e) => e.turn > this.semanticWatermark);
  }

  /** 增量摘要输入：前次摘要 + 结构化约束/事实前缀 + 未摘要轮次（有界，最旧优先）。 */
  semanticInput() {
    const recent = this.recentTurns();
    const recentFrom = recent.length ? recent[0].turn : Infinity;
    // 以「完整轮」为单位推进水位：整轮（用户+助手）都放进输入才视为已覆盖，
    // 避免“用户文本放进预算、助手文本跨界”后被误标已摘要而永远漏掉。
    const byTurn = new Map();
    for (const e of this.events) {
      if (e.turn <= this.semanticWatermark) continue;
      if (!byTurn.has(e.turn)) byTurn.set(e.turn, []);
      byTurn.get(e.turn).push(e);
    }
    const turnOrder = Array.from(byTurn.keys()).sort((a, b) => a - b);
    const parts = [];
    if (this.semanticSummary) parts.push('【前次滚动摘要】\n' + this.semanticSummary);
    const factsPrefix = this.facts.render({ maxChars: SEMANTIC_FACTS_PREFIX_CAP, recentFromTurn: recentFrom });
    if (factsPrefix) parts.push('【已知约束与事实（结构化，来源/单位保留）】\n' + factsPrefix);
    let text = '';
    let includedThroughTurn = this.semanticWatermark;
    let includedAny = false;
    for (const t of turnOrder) {
      const msgs = byTurn.get(t);
      const turnFull = msgs.map((m) => m.text).join('\n');
      if (text.length + turnFull.length > SEMANTIC_PENDING_CAP) {
        // 整轮放不下：批内第一轮（超长单轮）整轮纳入并推进（有界=cap+一轮上限）；
        // 否则停在本轮之前，已含轮次水位照常推进，本轮留待下一批。
        if (!includedAny) {
          text += (text ? '\n' : '') + turnFull;
          includedThroughTurn = t;
        }
        break;
      }
      text += (text ? '\n' : '') + turnFull;
      includedThroughTurn = t;
      includedAny = true;
    }
    if (text) parts.push('【尚未摘要的新轮次】\n' + text);
    return { text: parts.join('\n\n'), includedThroughTurn, pendingCount: turnOrder.length };
  }

  recentTurns() {
    const budget = Math.floor(capChars().history * RECENT_ROUNDS_CHARS_RATIO);
    const byTurn = new Map();
    for (const e of this.events) {
      const capped = capText(e.text, ROUND_TEXT_CAP);
      if (!byTurn.has(e.turn)) byTurn.set(e.turn, []);
      byTurn.get(e.turn).push({ ...e, text: capped });
    }
    const turns = Array.from(byTurn.keys()).sort((a, b) => b - a);
    const keep = [];
    let used = 0;
    for (const t of turns) {
      const msgs = byTurn.get(t);
      const size = msgs.reduce((n, m) => n + m.text.length, 0);
      if (keep.length >= 1 && used + size > budget) break;
      used += size;
      keep.unshift(...msgs);
      if (keep.length >= 16) break;
    }
    return keep;
  }

  toRunMessages(events) {
    return (events || []).map((m) => {
      if (m.role === 'assistant') {
        return {
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: String(m.text || '') }],
        };
      }
      return { role: 'user', content: String(m.text || '') };
    });
  }

  /** 语义摘要是否到期：轮次/频率/退避/内容阈值。 */
  semanticDue() {
    if (!this.semantic) return false;
    const turn = this.turn;
    if (turn < SEMANTIC_AFTER_TURNS) return false;
    if (this.unsummarizedRounds().length === 0) return false;
    if (this.semanticTurn && turn - this.semanticTurn < SEMANTIC_EVERY_TURNS) return false;
    if (this.semanticFailedTurn !== -Infinity && turn - this.semanticFailedTurn < SEMANTIC_FAIL_BACKOFF_TURNS) return false;
    const recent = this.recentTurns();
    const recentSet = new Set(recent.map((e) => e.turn));
    let olderChars = 0;
    let totalChars = 0;
    for (const e of this.events) {
      totalChars += e.text.length;
      if (!recentSet.has(e.turn)) olderChars += e.text.length;
    }
    return olderChars >= SEMANTIC_MIN_OLDER_CHARS || totalChars >= SEMANTIC_MIN_TOTAL_CHARS;
  }

  _maybeSemantic() {
    if (!this.semanticDue() || this.semanticInFlight) return; // 同组仅一个并发摘要
    const inc = this.semanticInput();
    if (!inc.text) return; // 没有可摘要的新轮次
    const text = inc.text;
    const gen = this.generation;
    const startTurn = this.turn;
    const startTag = this.datasetTag;
    const apply = (res) => {
      // 完成时校验启动时的组/数据版本/代际：切组/换数据/关闭后丢弃旧结果。
      if (this.generation !== gen || this.datasetTag !== startTag) {
        this.semanticDropped += 1;
        return;
      }
      if (res && typeof res === 'string' && res.trim()) {
        this.semanticSummary = res.trim();
        this.semanticTurn = startTurn; // 用启动时轮次，避免完成时轮次已推进
        this.semanticWatermark = Math.max(this.semanticWatermark, inc.includedThroughTurn);
        this.semanticFailedTurn = -Infinity;
        this.persist();
        if (this.onSemanticCommit) {
          try { this.onSemanticCommit({ turn: startTurn, chars: res.trim().length, gen }); } catch (e) { /* ignore */ }
        }
      } else {
        this.semanticFailedTurn = startTurn;
      }
    };
    const fail = () => {
      if (this.generation === gen && this.datasetTag === startTag) this.semanticFailedTurn = startTurn;
    };
    let wrapped;
    wrapped = Promise.resolve()
      .then(() => this.semantic(text))
      .then(apply)
      .catch(fail)
      .finally(() => {
        if (this.semanticInFlight === wrapped) this.semanticInFlight = null;
      });
    this.semanticInFlight = wrapped;
  }

  /**
   * 构造本轮输入：摘要消息（较早对话）+ 近期完整轮次 + 本轮用户消息。
   * 摘要 = 语义摘要（可选，单独限额） + 确定性结构化事实（来源/单位）。
   * 摘要失败时退化为“只带近期轮次”，不影响对话。
   */
  async inputForAsk(userText, opts) {
    const historyBudget = capChars().history;
    // 下一轮有界等待：in-flight 摘要若在界内完成则用新的，否则用旧摘要/确定性摘要。
    if (this.semanticInFlight) {
      const waitMs = opts && opts.waitMs != null ? opts.waitMs : SEMANTIC_WAIT_MS;
      await Promise.race([this.semanticInFlight, sleep(waitMs)]);
    }
    const recent = this.recentTurns();
    const recentChars = recent.reduce((n, m) => n + m.text.length, 0);
    const recentFromTurn = recent.length ? recent[0].turn : Infinity;
    let summary = '';
    if (!this.summaryFailed) {
      try {
        const factsBlock = this.facts.render({
          maxChars: Math.max(600, historyBudget - recentChars),
          recentFromTurn,
        });
        // 关闭语义摘要开关时既不再生成也不再使用历史里存的语义摘要（确定性摘要兜底）。
        const semantic = this.semantic ? String(this.semanticSummary || '').trim() : '';
        if (semantic) summary = '【滚动语义摘要】\n' + semantic + (factsBlock ? '\n\n【结构化事实（来源与单位）】\n' + factsBlock : '');
        else summary = factsBlock;
      } catch (e) {
        this.summaryFailed = true;
        summary = '';
      }
    }
    const messages = [];
    if (summary) messages.push({ role: 'user', content: summary });
    messages.push(...this.toRunMessages(recent));
    messages.push({ role: 'user', content: String(userText || '') });
    return {
      messages,
      summary,
      recentTurns: recent.length,
      chars: summary.length + recentChars + String(userText || '').length,
      summaryFailed: this.summaryFailed,
    };
  }

  appendTurn(opts) {
    const o = opts || {};
    const userText = capText(o.userText, ROUND_TEXT_CAP);
    const assistantText = capText(o.assistantText, ROUND_TEXT_CAP);
    this.turn += 1;
    this.events.push({ turn: this.turn, role: 'user', text: userText });
    this.events.push({ turn: this.turn, role: 'assistant', text: assistantText });
    try {
      if (o.datasetTag != null) this.facts.setDatasetTag(o.datasetTag);
      if (Array.isArray(o.facts)) this.facts.absorb(o.facts, this.turn);
      this.facts.addNoteRich(this.turn, String(o.userText || ''));
    } catch (e) {
      this.summaryFailed = true;
    }
    this.persist();
    this._maybeSemantic();
    return this.turn;
  }

  summaryText(maxChars) {
    try {
      return this.facts.render({ maxChars: maxChars || undefined });
    } catch (e) {
      return '';
    }
  }
}
