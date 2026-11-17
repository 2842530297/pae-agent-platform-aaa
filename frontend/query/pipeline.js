/* pipeline.js — 平台侧导入管线（无 UI）。
 * 依赖已加载的 PA.scanner / importer / store / parse / util / models。
 * 可视化页 file:// 仍用 main.js 自己的导入对话框，不引用本文件。
 */
(function (root) {
  'use strict';
  var g = root;

  function targetsFromScan(r) {
    var cls = r && r.cls;
    var targets = [];
    var rootName = (r && r.rootName) || '（所选目录）';
    if (!cls || !cls.form) return { targets: targets, form: null, rootName: rootName };
    if (cls.form === 'run') {
      (cls.ranks || []).forEach(function (rn, i) {
        targets.push({ key: 'r' + i, dir: rn.name, rank: rn.rank });
      });
    } else if (cls.wholeTarget && cls.wholeTarget !== '.') {
      var one = (cls.ranks || []).filter(function (x) { return x.name === cls.wholeTarget; })[0];
      targets.push({ key: 'w0', dir: cls.wholeTarget, rank: one ? one.rank : null });
    } else {
      targets.push({ key: 'w0', dir: rootName, rank: null });
    }
    return { targets: targets, form: cls.form, rootName: rootName };
  }

  function fmtBytes(b) {
    if (!b) return '0 B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1024 / 1024).toFixed(2) + ' MB';
  }
  function fmtInt(x) { return String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function countNL(u8) {
    var c = 0;
    for (var i = 0; i < u8.length; i++) if (u8[i] === 10) c++;
    return c;
  }

  /** 定位 target 的 kernel 明细 CSV（只取文件不读内容）。
   * ASCEND_PROFILER_OUTPUT 下按文件名含 "kernel_detail" 模糊匹配（用户可能重命名，
   * 如 kernel_details_1024.csv；精确名优先，详见 scanner.pickKernelName）。 */
  async function resolveTargetFile(t, scanRes) {
    var SCAN = g.PA.scanner;
    var byName = {};
    (scanRes.entries || []).forEach(function (e) { if (e.handle) byName[e.name] = e.handle; });
    var base = null;
    if (t.dir === scanRes.rootName || (scanRes.cls.wholeTarget === '.' && t.dir === scanRes.rootName)) {
      base = scanRes.rootHandle;
    } else if (byName[t.dir]) {
      base = byName[t.dir];
    } else {
      return { err: SCAN.ERR_MSG.noKernelCsv, code: 'missing' };
    }
    try {
      var asc = await base.getDirectoryHandle('ASCEND_PROFILER_OUTPUT');
      var names = [];
      for await (const entry of asc.values()) {
        if (entry.kind === 'file') names.push(entry.name);
      }
      var matched = SCAN.pickKernelName(names);
      if (!matched) return { err: SCAN.ERR_MSG.noKernelCsv, code: 'missing' };
      var fh = await asc.getFileHandle(matched);
      var f = await fh.getFile();
      var apiText = null;
      try {
        var afh = await asc.getFileHandle('api_statistic.csv');
        var af = await afh.getFile();
        apiText = await af.text();
      } catch (ignore) { apiText = null; }
      return { file: f, fileName: matched, apiText: apiText };
    } catch (e) {
      var code = (e && e.name) || 'error';
      var reason = code === 'NotFoundError' ? SCAN.ERR_MSG.noKernelCsv
        : (SCAN.handleError(e) || ('读取失败：' + ((e && e.message) || code)));
      return { err: reason, code: code };
    }
  }

  function readFileText(file, onBytes) {
    return new Promise(function (resolve, reject) {
      if (!file || typeof file.stream !== 'function' || typeof TextDecoder === 'undefined') {
        file.text().then(function (txt) {
          resolve({ text: txt, rows: Math.max(1, txt.split('\n').length - 1) });
        }, reject);
        return;
      }
      var dec = new TextDecoder();
      var parts = [], rows = 0;
      var reader = file.stream().getReader();
      (function pump() {
        reader.read().then(function (r) {
          if (r.done) {
            parts.push(dec.decode());
            resolve({ text: parts.join(''), rows: rows });
            return;
          }
          parts.push(dec.decode(r.value, { stream: true }));
          rows += countNL(r.value);
          if (onBytes) onBytes(r.value.byteLength || r.value.length);
          pump();
        }, reject);
      })();
    });
  }

  function storeHostApis(id, texts) {
    var parser = g.PA.hostApi && g.PA.hostApi.parseText;
    var store = g.PA.store;
    if (!parser || !store || !store.kvSet) return Promise.resolve(0);
    var keys = Object.keys(texts || {});
    return keys.reduce(function (p, key) {
      return p.then(function (n) {
        var text = texts[key];
        if (!text) return n;
        var parsed = parser(text);
        if (!parsed || !parsed.rows || !parsed.rows.length) return n;
        return store.kvSet('pa:ha:' + id + ':' + key, { rows: parsed.rows }).then(function () {
          return n + 1;
        });
      });
    }, Promise.resolve(0));
  }

  function saveHandles(scanRes, targets, id) {
    if (!scanRes || !g.PA.store || !g.PA.store.putHandles) return Promise.resolve();
    var byName = {};
    (scanRes.entries || []).forEach(function (e) {
      if (e && e.isDir && e.handle) byName[e.name] = e.handle;
    });
    var byKey = {};
    (targets || []).forEach(function (t) {
      var h = byName[t.dir];
      if (!h && (t.dir === scanRes.rootName || t.dir === '.')) h = scanRes.rootHandle;
      if (h) byKey[t.key] = h;
    });
    return g.PA.store.putHandles(id, {
      root: scanRes.rootHandle || null,
      byKey: byKey
    }).catch(function () { return null; });
  }

  function run(opts) {
    opts = opts || {};
    var scanRes = opts.scanRes;
    var targets = opts.targets || [];
    var form = opts.form;
    var rootName = opts.rootName || '';
    var onLog = opts.onLog || function () {};
    var onProgress = opts.onProgress || function () {};
    var U = g.PA.util;
    var STORE = g.PA.store;
    var IMP = g.PA.importer;
    var SCAN = g.PA.scanner;
    var id = U.hash6(rootName + '-' + Date.now()) + U.nowBase36();
    var n = targets.length;
    var dirOf = {}, labelOf = {};

    function localPath(rel) {
      var r = String(rel || '').replace(/^[/\\]+/, '');
      if (!rootName) return r || '（未知路径）';
      if (!r || r === rootName || r.indexOf(rootName + '/') === 0 || r.indexOf(rootName + '\\') === 0) {
        return r || rootName;
      }
      return rootName + '/' + r;
    }

    targets.forEach(function (t) {
      dirOf[t.key] = t.dir;
      labelOf[t.key] = localPath(t.dir + '/kernel_details.csv');
    });
    var files = new Map();
    var apiTexts = {};
    var failed = new Map();
    var okRead = 0;
    var issues = [];
    var fatalMsg = null;

    function logLine(cls, text) { onLog(cls, text); }

    return (async function () {
      if (rootName) logLine('dim', '本地目录：' + rootName);
      for (var i = 0; i < n; i++) {
        var t = targets[i], L = labelOf[t.key];
        logLine('dim', '准备读取 [' + (i + 1) + '/' + n + ']：' + L);
        var tf;
        try { tf = await resolveTargetFile(t, scanRes); }
        catch (e2) { tf = { err: (e2 && e2.message) || String(e2), code: (e2 && e2.name) || 'error' }; }
        if (tf.err) {
          var ext = tf.code && tf.code !== 'error' ? '（' + tf.code + '）' : '';
          var reason = tf.err + ext;
          failed.set(t.key, reason);
          issues.push({ dir: L, reason: reason });
          logLine('err', '✗ 读取失败 [' + (i + 1) + '/' + n + ']：' + L + ' — ' + reason);
          onProgress((i + 1) / n, '读取失败：' + L);
          continue;
        }
        L = localPath(t.dir + '/' + (tf.fileName || 'kernel_details.csv'));
        labelOf[t.key] = L;
        var size = tf.file.size || 0, accB = 0, lastT = 0, closed = false;
        var rd;
        try {
          rd = await readFileText(tf.file, function (b) {
            accB += b;
            var now = Date.now();
            if (!closed && (now - lastT > 110 || accB >= size)) {
              lastT = now;
              var frac = (i + (size ? accB / size : 1)) / n;
              onProgress(Math.min(frac, 0.999), '正在读取 [' + (i + 1) + '/' + n + ']：' + L
                + '　' + fmtBytes(accB) + ' / ' + fmtBytes(size));
            }
          });
        } catch (e3) {
          var r3 = (e3 && e3.message) || String(e3);
          failed.set(t.key, r3);
          issues.push({ dir: L, reason: r3 });
          logLine('err', '✗ 读取失败 [' + (i + 1) + '/' + n + ']：' + L + ' — ' + r3);
          onProgress((i + 1) / n, '读取失败：' + L);
          continue;
        }
        closed = true;
        okRead++;
        files.set(t.key, rd.text);
        if (tf.apiText) apiTexts[t.key] = tf.apiText;
        logLine('ok', '✓ 读取成功 [' + (i + 1) + '/' + n + ']：' + L + '　' + fmtBytes(size)
          + ' · ' + fmtInt(rd.rows) + ' 行'
          + (tf.apiText ? '　含 api_statistic.csv' : ''));
        onProgress((i + 1) / n, '读取完成：' + L);
      }
      logLine('dim', '读取阶段结束：成功 ' + okRead + ' / ' + n);
      if (failed.size) {
        logLine('warn', '失败 ' + failed.size + ' 个：整模型形态中止；分卡形态该卡记 err 跳过，其余继续');
      }
    })().then(function () {
      if (form === 'whole' && failed.size) {
        return { rec: null, segs: null, issues: issues, fatal: '导入失败：文件读取失败', aborted: true };
      }
      var rec = null;
      onProgress(0, '开始语义解析…');
      var dep = {
        parseText: function (text, dir) { return g.PA.parse.parseText(text, dir); },
        readText: function (t2) {
          if (files.has(t2.key)) return Promise.resolve({ text: files.get(t2.key) });
          return Promise.resolve({ err: failed.get(t2.key) || SCAN.ERR_MSG.noKernelCsv });
        },
        store: STORE,
        onSeg: function (key, seg) { return STORE.putSeg(id, key, seg); },
        onEvent: function (e) {
          if (e.phase === 'err') { fatalMsg = e.msg; return; }
          if (e.phase === 'skip') {
            if (!failed.has(e.key)) {
              issues.push({ dir: labelOf[e.key] || '', reason: e.msg });
              logLine('err', '✗ 解析失败：' + (labelOf[e.key] ? labelOf[e.key] + ' — ' : '') + e.msg);
            }
            onProgress(e.pct || 0, '解析失败：' + (dirOf[e.key] || e.msg));
            return;
          }
          if (e.phase === 'warn') {
            logLine('warn', '⚠ ' + (labelOf[e.key] ? labelOf[e.key] + '：' : '') + e.msg);
            onProgress(e.pct || 0, e.msg);
            return;
          }
          onProgress(e.pct || 0, e.msg);
        }
      };
      return IMP.run({
        id: id, name: rootName, form: form, targets: targets,
        models: g.PA.models.MODELS, sem: g.PA.models.SEMANTICS
      }, dep).then(function (out) {
        rec = out.rec;
        onProgress(0.98, '写入数据集记录…');
        return STORE.putRecord(rec);
      }).then(function () {
        if (rec.warnings && rec.warnings.length) {
          logLine('warn', '解析警告 ' + rec.warnings.length + ' 条');
        }
        var segs = typeof Map === 'function' ? new Map() : {};
        return STORE.listSegKeys(id).then(function (keys) {
          return Promise.all((keys || []).map(function (k) {
            var rankKey = k.slice(('pa:sg:' + id + ':').length);
            return STORE.getSeg(id, rankKey).then(function (seg) {
              if (!seg) return;
              if (segs.set) segs.set(rankKey, seg); else segs[rankKey] = seg;
            });
          }));
        }).then(function () {
          return storeHostApis(id, apiTexts).then(function (nApi) {
            if (nApi) logLine('dim', 'Host 接口已留存 ' + nApi + ' 张卡的 api_statistic.csv，查询时再读取');
            return saveHandles(scanRes, targets, id);
          }).then(function () {
            return { rec: rec, segs: segs, issues: issues, fatal: null, aborted: false };
          });
        });
      });
    }).catch(function (e) {
      var msg = fatalMsg || ((e && e.message) || String(e));
      if (msg) logLine('err', '✗ ' + msg);
      return { rec: null, segs: null, issues: issues, fatal: msg || '导入失败', aborted: true };
    });
  }

  g.PA = g.PA || {};
  g.PA.pipeline = { targetsFromScan: targetsFromScan, run: run };
})(typeof globalThis !== 'undefined' ? globalThis : window);
