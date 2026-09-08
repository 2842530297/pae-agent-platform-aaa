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
 * 浏览器文件句柄层：优先 File System Access API（HTTPS / localhost），
 * 否则回退 <input webkitdirectory>（普通 http://IP 部署也可用）。
 * Node 下仅纯函数可用。 */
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
   * pickAndScan()：选目录后扫描并分类（一次调用完成导入入口）
   * HTTP 非安全上下文没有 showDirectoryPicker，用 webkitdirectory 拼出同样的 handle 接口。 */
  function isHandleApi() {
    return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
  }
  function canPickDirectory() {
    return isHandleApi() || (typeof document !== 'undefined');
  }
  function handleError(e) {
    if (!e) return '未知错误';
    if (e.name === 'AbortError') return null; // 用户取消
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return ERR_MSG.noPermission;
    if (e.name === 'NotFoundError') return ERR_MSG.notParsed;
    return (e.message || String(e));
  }
  function notFoundErr() {
    var e = new Error('NotFoundError');
    e.name = 'NotFoundError';
    return e;
  }
  function makeFileHandle(name, file) {
    return {
      name: name,
      kind: 'file',
      getFile: function () { return Promise.resolve(file); }
    };
  }
  function makeDirHandle(node) {
    return {
      name: node.name,
      kind: 'directory',
      values: async function* () {
        var i, k;
        var dirs = Object.keys(node.dirs).sort();
        for (i = 0; i < dirs.length; i++) {
          k = dirs[i];
          yield makeDirHandle(node.dirs[k]);
        }
        var files = Object.keys(node.files).sort();
        for (i = 0; i < files.length; i++) {
          k = files[i];
          yield makeFileHandle(k, node.files[k]);
        }
      },
      getDirectoryHandle: function (name) {
        if (!node.dirs[name]) return Promise.reject(notFoundErr());
        return Promise.resolve(makeDirHandle(node.dirs[name]));
      },
      getFileHandle: function (name) {
        if (!node.files[name]) return Promise.reject(notFoundErr());
        return Promise.resolve(makeFileHandle(name, node.files[name]));
      }
    };
  }
  /** FileList / 伪文件数组（webkitRelativePath）→ 与 DirectoryHandle 同形的根句柄 */
  function virtualRootFromFiles(fileList) {
    var root = { name: '', dirs: {}, files: {} };
    var n = fileList && fileList.length ? fileList.length : 0;
    var i, j, f, rel, parts, start, node, d, fname;
    for (i = 0; i < n; i++) {
      f = fileList[i];
      rel = (f && (f.webkitRelativePath || f.name)) || '';
      parts = String(rel).split(/[/\\]/).filter(Boolean);
      if (!parts.length) continue;
      if (!root.name) root.name = parts[0];
      start = parts[0] === root.name ? 1 : 0;
      node = root;
      for (j = start; j < parts.length - 1; j++) {
        d = parts[j];
        if (!node.dirs[d]) node.dirs[d] = { name: d, dirs: {}, files: {} };
        node = node.dirs[d];
      }
      fname = parts[parts.length - 1];
      node.files[fname] = f;
    }
    if (!root.name) root.name = 'profiling';
    return makeDirHandle(root);
  }
  function pickRootViaInput() {
    return new Promise(function (resolve, reject) {
      if (typeof document === 'undefined') {
        reject(new Error('当前环境无法选择文件夹'));
        return;
      }
      var input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
      input.style.display = 'none';
      var done = false;
      function finish(fn, val) {
        if (done) return;
        done = true;
        input.removeEventListener('change', onChange);
        input.removeEventListener('cancel', onCancel);
        if (input.parentNode) input.parentNode.removeChild(input);
        fn(val);
      }
      function onCancel() {
        var e = new Error('AbortError');
        e.name = 'AbortError';
        finish(reject, e);
      }
      function onChange() {
        var files = input.files;
        if (!files || !files.length) {
          onCancel();
          return;
        }
        try { finish(resolve, virtualRootFromFiles(files)); }
        catch (err) { finish(reject, err); }
      }
      input.addEventListener('change', onChange);
      input.addEventListener('cancel', onCancel);
      document.documentElement.appendChild(input);
      input.click();
    });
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

  function pickRoot() {
    if (isHandleApi()) {
      return window.showDirectoryPicker({ mode: 'read', id: 'pa-prof-root' });
    }
    return pickRootViaInput();
  }

  function pickAndScan() {
    return Promise.resolve(pickRoot()).then(function (dir) {
      return scanDir(dir, 2, []).then(function (entries) {
        return { rootName: dir.name, rootHandle: dir, entries: entries, cls: classify(entries) };
      });
    });
  }

  /** 从 ranks 归纳并行度。目录名里的 dpX/tpX 多半是 0-based 下标：
   *  多卡取不同取值个数；若每张卡都是同一个正数则当并行度本身。 */
  function summarizeParallel(ranks) {
    var ok = (ranks || []).filter(function (r) { return r && !r.err; });
    if (!ok.length) ok = ranks || [];
    function dim(key) {
      var vals = [];
      for (var i = 0; i < ok.length; i++) {
        var v = ok[i][key];
        if (typeof v === 'number' && isFinite(v) && v >= 0) vals.push(v);
      }
      if (!vals.length) return null;
      var uniq = {};
      var min = vals[0];
      for (var j = 0; j < vals.length; j++) {
        uniq[vals[j]] = (uniq[vals[j]] || 0) + 1;
        if (vals[j] < min) min = vals[j];
      }
      var keys = Object.keys(uniq);
      if (min === 0 && keys.length > 1) return keys.length;
      if (min === 0) return null;
      var best = +keys[0];
      var bestN = 0;
      for (var k = 0; k < keys.length; k++) {
        var n = uniq[keys[k]];
        if (n > bestN) { bestN = n; best = +keys[k]; }
      }
      return best > 0 ? best : null;
    }
    return { dp: dim('dp'), tp: dim('tp'), pp: dim('pp'), ep: dim('ep') };
  }

  return {
    RANK_RE: RANK_RE,
    ASCEND_DIR: ASCEND_DIR,
    ERR_MSG: ERR_MSG,
    parseRankName: parseRankName,
    summarizeParallel: summarizeParallel,
    classify: classify,
    scanDir: scanDir,
    pickRoot: pickRoot,
    pickAndScan: pickAndScan,
    isHandleApi: isHandleApi,
    canPickDirectory: canPickDirectory,
    virtualRootFromFiles: virtualRootFromFiles,
    handleError: handleError
  };
});
