/**
 * summary.js — 可测的滚动摘要：把早期轮次压缩为「事实 + 轮次注记」，
 * 近期轮次仍以完整消息发送。事实来自工具回包与快照的结构化字段（不靠猜）。
 * DOM 无关，可在 Node 单测。
 */
import { SUMMARY_MAX_CHARS, FACT_LINE_MAX } from './context.js';

const UNIT_RE = /(us|ms|s)$/i;
const NUM_KEYS = /^(gib|gibs|pool|concurrency|ttft|tpot|e2el|ttft_ms|tpot_ms|mnbt|mns|max_model_len|kv_tokens|slowN|dragUs|totalUs|commUs|totalDur|commN|commCount)$/i;
const SECTION_KEYS = /^(gib|pool|concurrency|metrics|assumptions|combo|params|budget|weights)$/i;

function num(v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string') {
    const m = v.trim().match(/^(-?\d+(?:\.\d+)?)(us|ms|s)?$/i);
    if (m) return Number(m[1]);
  }
  return null;
}

function unitOf(key) {
  if (/us$/i.test(key)) return 'us';
  if (/ms$/i.test(key)) return 'ms';
  if (/^dur|^duration|^total/i.test(key)) return 'us';
  return '';
}

function fmtNum(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

function trimLine(s) {
  const str = String(s || '');
  return str.length > FACT_LINE_MAX ? str.slice(0, FACT_LINE_MAX - 1) + '…' : str;
}

/**
 * 在工具结果 JSON 上做有界遍历，抽取算子/标量事实。
 * @returns {{key:string, text:string, tag:string}[]}
 */
export function factsFromJson(toolName, args, obj, maxFacts) {
  const out = [];
  const limit = maxFacts || 12;
  const ctxOf = (o, base) => {
    const c = { ...base };
    for (const k of ['card', 'cardKey', 'label', 'key', 'chunkK', 'scope', 'phase']) {
      if (o && o[k] != null && typeof o[k] !== 'object' && String(o[k]).length <= 40) c[k] = o[k];
    }
    return c;
  };
  const walk = (node, base, depth) => {
    if (out.length >= limit || depth > 5 || node == null) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length && i < 60 && out.length < limit; i++) walk(node[i], base, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    const ctx = ctxOf(node, base);
    const tagBits = [];
    if (ctx.card != null) tagBits.push('card=' + ctx.card);
    if (ctx.chunkK != null) tagBits.push('chunk=' + ctx.chunkK);
    if (ctx.scope) tagBits.push('scope=' + ctx.scope);
    const tag = tagBits.join(' ');
    // 兼容两种条目形态：算子 {name,dur...} 与模块 {key,label,dur...}。
    const itemName = (typeof node.name === 'string' && node.name.trim())
      || (typeof node.label === 'string' && node.label.trim())
      || (typeof node.key === 'string' && node.key.trim())
      || '';
    const hasDurKey = ['dur', 'durUs', 'durTotal', 'totalUs', 'duration', 'us', 'value']
      .some((k) => node[k] != null);
    if (itemName && itemName.length <= 160 && hasDurKey) {
      // 保留原始数值与单位：'5.2ms' 原样保留；纯数值 durUs=1230 → '1230us'。
      let vText = null;
      for (const k of ['dur', 'durUs', 'durTotal', 'totalUs', 'duration', 'us', 'value']) {
        const raw = node[k];
        if (raw == null) continue;
        const s = String(raw).trim();
        if (!/^-?\d+(?:\.\d+)?(?:us|ms|s)?$/i.test(s)) continue;
        const hasUnit = /(us|ms|s)$/i.test(s);
        const keyUnit = /us$/i.test(k) ? 'us' : (/ms$/i.test(k) ? 'ms' : '');
        vText = hasUnit ? s : s + (keyUnit || unitOf(k));
        break;
      }
      if (vText != null) {
        const text = '算子 ' + itemName + ' = ' + vText + (tag ? ' [' + tag + ']' : '');
        out.push({ key: 'op:' + itemName + (tag ? '@' + tag : ''), text, tag });
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (out.length >= limit) break;
      if (k === 'name' || node[k] === node || typeof v === 'object') {
        if (typeof v === 'object') {
          const section = SECTION_KEYS.test(k) ? k.toLowerCase() : ctx.section;
          walk(v, { ...ctx, section }, depth + 1);
        }
        continue;
      }
      if (NUM_KEYS.test(k)) {
        const n = num(v);
        if (n != null) {
          const label = /^gib|^pool|^concurrency/i.test(k) ? '显存' : (/^ttft|^tpot|^e2el/i.test(k) ? '调度' : '指标');
          out.push({
            key: label + ':' + k.toLowerCase() + (tag ? '@' + tag : ''),
            text: label + ' ' + k + ' = ' + fmtNum(n) + (unitOf(k) ? unitOf(k) : ''),
            tag,
          });
        }
      } else if (ctx.section && typeof v === 'number' && isFinite(v)) {
        const sectionLabel = (ctx.section === 'gib' || ctx.section === 'pool') ? '显存'
          : (ctx.section === 'metrics' ? '调度' : '指标');
        out.push({
          key: sectionLabel + ':' + ctx.section + ':' + k.toLowerCase() + (tag ? '@' + tag : ''),
          text: sectionLabel + ' ' + k + ' = ' + fmtNum(v),
          tag,
        });
      } else if (k === 'model' && typeof v === 'string' && v.length <= 80) {
        out.push({ key: 'model', text: '模型 ' + v, tag });
      } else if ((k === 'chunks' || k === 'chunkN') && num(v) != null) {
        out.push({ key: 'chunks', text: 'chunk 数 ' + num(v), tag });
      }
    }
  };
  try { walk(obj, {}, 0); } catch (e) { /* 恶意/异常结构不应影响对话 */ }
  // 去重：同名 key 只留第一条
  const seen = new Set();
  return out.filter((f) => (seen.has(f.key) ? false : (seen.add(f.key), true)));
}

export function factLinesFromSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return [];
  const out = [];
  if (snap.group_name) out.push({ key: 'group', text: '数据组 ' + snap.group_id + '「' + snap.group_name + '」' });
  if (snap.overview && snap.overview.model) out.push({ key: 'model', text: '模型 ' + snap.overview.model });
  const ov = snap.overview || {};
  if (Array.isArray(ov.cards) && ov.cards.length) {
    out.push({ key: 'cards', text: '卡 ' + ov.cards.map((c) => c.label || c.key).filter(Boolean).slice(0, 8).join('、') });
  }
  if (ov.chunks != null) out.push({ key: 'chunks', text: 'chunk 数 ' + ov.chunks });
  return out;
}

/** 轮次注记：只记用户问了什么（截断），不记模型猜测。 */
export function noteOf(turnNo, userText) {
  const t = String(userText || '').replace(/\s+/g, ' ').trim();
  return '轮' + turnNo + ' 用户问「' + (t.length > 80 ? t.slice(0, 79) + '…' : t) + '」';
}

/** 长需求里的关键约束/决定/待办/验证句，保留到 240 字，最多 3 条。 */
const CONSTRAINT_RE = /(需要|必须|不要|不能|改成|限制|约束|决定|方案|结论|待办|下一步|之后|明天|验证|确认|记住|注意|保留|优先|范围|口径|单位|要求)/;

export function extractConstraints(userText, maxItems) {
  const parts = String(userText || '').split(/[。；;！!？?\n]/).map((s) => s.trim()).filter(Boolean);
  const hits = parts.filter((s) => CONSTRAINT_RE.test(s));
  const limit = maxItems || 3;
  return hits.slice(0, limit).map((s) => (s.length > 240 ? s.slice(0, 239) + '…' : s));
}

export class FactBook {
  constructor() {
    this.facts = new Map(); // key -> {text, turn, tag}
    this.notes = []; // {turn, text}
    this.datasetTag = null;
    this.dataInvalidated = false;
    this.lastTurn = 0;
  }

  clear() {
    this.facts.clear();
    this.notes = [];
    this.dataInvalidated = false;
    this.lastTurn = 0;
  }

  /** 数据集切换（同组换数据）时清掉旧数字，保留「问过什么」的注记。 */
  setDatasetTag(tag) {
    const next = tag == null ? null : String(tag);
    if (this.datasetTag != null && next !== this.datasetTag) {
      this.dataInvalidated = true;
      for (const key of Array.from(this.facts.keys())) {
        if (key !== 'group') this.facts.delete(key);
      }
    }
    this.datasetTag = next;
  }

  absorb(facts, turnNo) {
    for (const f of facts || []) {
      if (!f || !f.key || !f.text) continue;
      const prev = this.facts.get(f.key);
      // 最新一次测量覆盖旧值；早期唯一事实在没有新值时会一直保留。
      if (!prev || turnNo >= (prev.turn || 0)) {
        this.facts.set(f.key, { text: trimLine(f.text), turn: turnNo, tag: f.tag || '' });
      }
    }
    if (this.facts.size > 60) {
      // 事实太多：优先保留更早且未被覆盖的（近期轮次还有完整消息兜底）。
      const arr = Array.from(this.facts.entries()).sort((a, b) => (a[1].turn || 0) - (b[1].turn || 0));
      while (this.facts.size > 60 && arr.length) {
        const [k] = arr.shift();
        if (k !== 'group' && k !== 'model') this.facts.delete(k);
      }
    }
  }

  addNote(turnNo, userText) {
    this.lastTurn = Math.max(this.lastTurn, turnNo);
    this.addNoteRich(turnNo, userText);
  }

  addNoteRich(turnNo, userText) {
    this.lastTurn = Math.max(this.lastTurn, turnNo);
    const constraints = extractConstraints(userText);
    this.notes.push({ turn: turnNo, text: noteOf(turnNo, userText), constraints });
    if (this.notes.length > 30) this.notes.shift();
  }

  /** 渲染为注入模型的摘要块；recentFromTurn 之后的事实由近期完整消息覆盖，可优先裁掉。 */
  render(opts) {
    const o = opts || {};
    const cap = o.maxChars || SUMMARY_MAX_CHARS;
    const recentFrom = o.recentFromTurn != null ? o.recentFromTurn : Infinity;
    // 只渲染早于近期完整轮次的事实；近期事实已有原文兜底。
    const factEntries = Array.from(this.facts.values())
      .filter((f) => (f.turn || 0) < recentFrom)
      .sort((a, b) => (a.turn || 0) - (b.turn || 0));
    const noteEntries = this.notes.slice();
    if (!factEntries.length && !noteEntries.length && !this.dataInvalidated) return '';
    const header = ['【前情摘要 · 较早对话已压缩】'];
    if (this.datasetTag) header.push('- 数据集: ' + this.datasetTag);
    const tail = this.dataInvalidated
      ? ['- 注意: 数据组已更换数据集，上述旧数字不再对应当前测量；需要时请重新查询。']
      : [];
    const build = () => {
      const out = header.slice();
      for (const f of factEntries) out.push('- 事实: ' + f.text);
      for (const n of noteEntries) {
        out.push('- ' + n.text);
        if (Array.isArray(n.constraints) && n.constraints.length) {
          for (const c of n.constraints) out.push('- 约束/决定(轮' + n.turn + '): ' + c);
        }
      }
      return out.concat(tail);
    };
    let text = build().join('\n');
    // 超限顺序：先丢最早注记（信息密度低），再丢最接近近期轮次的事实（近期消息里已有原文）。
    while (text.length > cap && noteEntries.length > 0) {
      noteEntries.shift();
      text = build().join('\n');
    }
    while (text.length > cap && factEntries.length > 0) {
      factEntries.pop();
      text = build().join('\n');
    }
    if (text.length > cap) text = text.slice(0, Math.max(0, cap - 14)) + '\n…[摘要截断]';
    return text;
  }
}
