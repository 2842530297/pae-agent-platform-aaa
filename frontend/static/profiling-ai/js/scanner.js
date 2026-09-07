/* scanner.js — 导入目录识别与 rank 命名解析
 * 双挂载（window.PA.scanner / Node）；核心判定为纯函数，可在 Node 单测。
 *
 * 命名规范（需求 1.1）：dpX_ppX_tpX_dcpX_epX_rankX_<后缀>_ascend_pt
 * 形态判定（计划「形态歧义确定性判定表」）：
 *   - 用户所选目录含 ≥2 个 rank 目录 → form 'run'（分卡 pp 对齐重建）
 *   - 恰 1 个 rank 目录，或所选目录自身/子目录含 ASCEND_PROFILER_OUTPUT
 *     （整模型输出，通常目录名为 <模型>_<…>_ascend_pt 或 rank 名单目录）→ form 'whole'
 *   - 都不满足 → 错误（UI 原文提示「此份Profiling未解析，请解析后导入」）
 *
 * 浏览器文件句柄层（File System Access API）在末尾独立提供，
 * 需要 window.showDirectoryPicker；Node 下仅纯函数可用。 */
(function (root, factory) {
  var api = factory();
  root.PA = root.PA || {};
  root.PA.scanner = api;
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self
  : this,
function () {
  'use strict';

  var RANK_RE = /^dp(\d+)_pp(\d+)_tp(\d+)_dcp(\d+)_ep(\d+)_rank(\d+)_/;
  var ASCEND_DIR = 'ASCEND_PROFILER_OUTPUT';

  /** 目录名 → rank 并行参数。返回 {dp,pp,tp,dcp,ep,rn} 或 null */
  function parseRankName(name) {
    var m = RANK_RE.exec(String(name || ''));
    if (!m) return null;
    return { dp: +m[1], pp: +m[2], tp: +m[3], dcp: +m[4], ep: +m[5], rn: +m[6] };
  }

  /** 分类输入：所选目录的直接子项 [{name, isDir}]（扫描由调用方完成）。
   * 返回：
   *   { form:'run',  ranks:[{name,rank}], wholeTarget:null }     — rank 目录 ≥2
   *   { form:'whole', ranks:[...]|[], wholeTarget:'.'|rank目录名 } — 自身/子目录含 ASCEND 输出
   *   { form:null } — 无关目录 → 调用方按 ERR_MSG.notParsed 提示 */
  function classify(entries) {
    var out = { form: null, ranks: [], wholeTarget: null };
    if (!Array.isArray(entries)) return out;
    var dirs = entries.filter(function (e) { return e && e.isDir; });
    var directAscend = dirs.some(function (d) { return d.name === ASCEND_DIR; });
    for (var i = 0; i < dirs.length; i++) {
      var r = parseRankName(dirs[i].name);
      if (r) out.ranks.push({ name: dirs[i].name, rank: r });
    }
    if (out.ranks.length >= 2) {
      out.form = 'run'; // 分卡：以所选目录为根，逐 rank 子目录解析
    } else if (directAscend) {
      out.form = 'whole';
      out.wholeTarget = '.'; // 所选目录自身即 ASCEND 输出所在
    } else if (out.ranks.length === 1) {
      out.form = 'whole';
      out.wholeTarget = out.ranks[0].name; // 整模型 rank 单目录（含自身 ASCEND 输出）
    }
    return out;
  }

  /** 导入对象必含 ASCEND_PROFILER_OUTPUT；精确错误码文案（UI 使用原文） */
  var ERR_MSG = {
    notParsed: '此份Profiling未解析，请解析后导入',
    noKernelCsv: '该目录缺少 kernel_details.csv，无法解析',
    noPermission: '无法读取目录（无权限）'
  };

  /* ================= 浏览器文件句柄层 =================
   * 仅浏览器：scanDir(dirHandle) → 复用 classify 的 entries 结构（带 ascend 检测）
   * pickAndScan()：showDirectoryPicker 后扫描并分类（一次调用完成导入入口） */
  function isHandleApi() {
    return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
  }
  function handleError(e) {
    if (!e) return '未知错误';
    if (e.name === 'AbortError') return null; // 用户取消
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return ERR_MSG.noPermission;
    if (e.name === 'NotFoundError') return ERR_MSG.notParsed;
    return (e.message || String(e));
  }

  /** 扫描目录直接子项；每项附带 isDir/handle；对 rank 目录探测其内 ASCEND */
  async function scanDir(dirHandle, depth, out) {
    out = out || [];
    if (depth <= 0) return out;
    var names = [];
    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'directory') {
        var item = { name: entry.name, isDir: true, handle: entry, ascend: [] };
        names.push(item);
        out.push(item);
      } else {
        out.push({ name: entry.name, isDir: false, handle: entry });
      }
    }
    // 对目录项探测 ASCEND_PROFILER_OUTPUT（深度 ≤2）
    for (var i = 0; i < names.length && depth > 1; i++) {
      try {
        for await (const sub of names[i].handle.values()) {
          if (sub.kind === 'directory' && sub.name === ASCEND_DIR) {
            names[i].ascend.push(ASCEND_DIR);
            break;
          }
        }
      } catch (e) { /* 忽略无权限子目录 */ }
    }
    return out;
  }

  async function pickRoot() {
    if (!isHandleApi()) {
      throw new Error('当前浏览器不支持 File System Access API（请用 Chrome/Edge 双击 index.html 打开）');
    }
    var dir = await window.showDirectoryPicker({ mode: 'read', id: 'pa-prof-root' });
    return dir;
  }

  async function pickAndScan() {
    var dir = await pickRoot();
    var entries = await scanDir(dir, 2, []);
    var cls = classify(entries);
    return { rootName: dir.name, rootHandle: dir, entries: entries, cls: cls };
  }

  return {
    RANK_RE: RANK_RE,
    ASCEND_DIR: ASCEND_DIR,
    ERR_MSG: ERR_MSG,
    parseRankName: parseRankName,
    classify: classify,
    scanDir: scanDir,
    pickRoot: pickRoot,
    pickAndScan: pickAndScan,
    isHandleApi: isHandleApi,
    handleError: handleError
  };
});
