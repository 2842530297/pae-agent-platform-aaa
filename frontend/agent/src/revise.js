/**
 * revise.js — 数据组挂载/选择版本追踪（DOM 无关）。
 * 生产环境信号：
 * - `pae-query` 窗口事件（detail.group_id/source/action）：Profiling/调度/Host 挂载、清除、切组 → bump；
 * - `pae-profiling`（window message 或自定义事件）：负载分析页交互范围变化 → bumpSelection。
 * 同名重挂载、同组换源、交互范围变化都会推进版本，参与快照缓存键与历史数据失效。
 */
export class MountRevisions {
  constructor() {
    this.revs = new Map(); // groupId -> mount revision
    this.sels = new Map(); // groupId -> selection revision
  }

  bump(groupId) {
    const gid = String(groupId == null ? '' : groupId);
    if (!gid) return;
    this.revs.set(gid, (this.revs.get(gid) || 0) + 1);
  }

  bumpSelection(groupId) {
    const gid = String(groupId == null ? '' : groupId);
    if (!gid) return;
    this.sels.set(gid, (this.sels.get(gid) || 0) + 1);
  }

  get(groupId) {
    return this.revs.get(String(groupId == null ? '' : groupId)) || 0;
  }

  getSelection(groupId) {
    return this.sels.get(String(groupId == null ? '' : groupId)) || 0;
  }

  snapshot(groupId) {
    return { rev: this.get(groupId), selection: this.getSelection(groupId) };
  }
}

/** 调度记录指纹：同名重挂载（不同文件内容）会产生不同 nParsed/requests 长度，可与页面刷新区分。 */
export function schedRecordFingerprint(sch) {
  const parts = [];
  for (const k of ['log', 'logP', 'logD', 'plot', 'stats']) {
    const v = sch && sch[k];
    if (!v) { parts.push(k + '='); continue; }
    const nParsed = v.nParsed != null ? v.nParsed : '';
    const reqN = Array.isArray(v.requests) ? v.requests.length : '';
    const statN = Array.isArray(v.stats) ? v.stats.length
      : (v.data ? (typeof v.data === 'string' ? v.data.length : Object.keys(v.data || {}).length) : '');
    parts.push(k + '=' + String(v.name || '') + '#' + nParsed + '#' + reqN + '#' + statN);
  }
  parts.push('pdMode=' + String((sch && sch.pdMode) || ''));
  return parts.join('|');
}

/** Host 记录指纹：文件名 + 线程数 + 摘要，换文件/清空会变化。 */
export function hostRecordFingerprint(h) {
  if (!h || !h.result) return '';
  const r = h.result;
  return 'host=' + String(h.name || '') + '#'
    + (Array.isArray(r.threads) ? r.threads.length : 0) + '#'
    + JSON.stringify(r.summary || {});
}
