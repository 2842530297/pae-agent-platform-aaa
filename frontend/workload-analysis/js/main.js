/* main.js — 应用编排（浏览器）：启动/导入/打开/删除/懒加载
 *
 * 打开流程：store.list → 选中数据集 meta → getRecord(rec) + 持久化精简 seg
 * （store.listSegKeys/getSeg，秒开结构树）→ 按需解压 gzip kernel 文本，
 * PA.parse.parseFull 完整解析（rows/map/…）→ 补渲染条带与统计表。
 *
 * 导入流程：showDirectoryPicker → scanner 分类（run/whole/无输出目录）
 * → 目标预览弹层 → importer.run（逐 rank 解析 + gzip 落盘 + onSeg 持久化精简 seg）
 * → putRecord → 打开。 */
(function (root) {
  'use strict';
  var g = typeof globalThis !== 'undefined' ? globalThis
        : typeof window !== 'undefined' ? window : self;
  var STORE = g.PA.store, SCAN = g.PA.scanner, IMP = g.PA.importer, UI = g.PA.ui;
  var U = g.PA.util;

  var list = [];          // store.list() 元信息缓存
  var cur = null;         // { id, rec, meta, segs: Map } 当前打开数据集
  var fullLoaders = new Map(); // rankKey → Promise<seg 完整>
  var appRef = null;

  function updateList() {
    return STORE.list().then(function (ls) {
      list = ls;
      if (appRef) appRef._list = ls;
      if (cur) {
        cur.meta = list.filter(function (m) { return m.id === cur.id; })[0] || cur.meta;
      }
      UI.renderGallery(list, cur ? cur.id : null);
      return ls;
    });
  }

  function storeLast(id) { try { STORE.kvSet('pa:last', id); } catch (e) { } }
  function readLast() { return STORE.kvGet('pa:last').then(function (v) { return v || null; }); }

  /* ---------------- 懒加载完整 seg ---------------- */
  function ensureFullSeg(id, key, dir) {
    if (cur && cur.id === id && cur.segs.has(key) && cur.segs.get(key) && cur.segs.get(key).rows) {
      return Promise.resolve(cur.segs.get(key));
    }
    if (fullLoaders.has(key)) return fullLoaders.get(key);
    var p = IMP.readCached(STORE, id, key).then(function (text) {
      if (!text) return null;
      return g.PA.parse.parseFull(text, dir || key);
    }).then(function (seg) {
      if (seg && !seg.err && cur && cur.id === id) {
        cur.segs.set(key, seg);
        UI.refreshVm();
      }
      return seg;
    }).finally(function () { fullLoaders.delete(key); });
    fullLoaders.set(key, p);
    return p;
  }

  function rankDirOf(rec, key) {
    var r = (rec.ranks || []).filter(function (x) { return x.key === key; })[0];
    return r ? r.dir : key;
  }

  /* ---------------- 打开 ---------------- */
  function open(id, select) {
    var meta = list.filter(function (m) { return m.id === id; })[0];
    if (!meta) { UI.toast('数据集不存在（可能已删除）', 'err'); return updateList(); }
    var t0 = Date.now();
    var rec = null;
    return STORE.getRecord(id).then(function (r) {
      if (!r) { UI.toast('数据集记录缺失，请重新导入', 'err'); return updateList(); }
      rec = r;
      cur = { id: id, rec: rec, meta: meta, segs: new Map() };
      UI.renderGallery(list, id);
      storeLast(id);
      // 秒开结构：载入持久化精简 seg
      return STORE.listSegKeys(id);
    }).then(function (keys) {
      var jobs = (keys || []).map(function (k) {
        var rankKey = k.slice(('pa:sg:' + id + ':').length);
        return STORE.getSeg(id, rankKey).then(function (seg) {
          if (seg && cur && cur.id === id) cur.segs.set(rankKey, seg);
        });
      });
      return Promise.all(jobs);
    }).then(function () {
      if (!cur || cur.id !== id) return;
      UI.mount(cur, { select: select });
      // 预加载选中视图所需 kernel 数据（后台，UI 已可交互）
      var need = neededRankKeys(rec);
      var ms = Date.now() - t0;
      console.log('[PA] 结构渲染耗时 ' + ms + 'ms，需解析卡 ' + need.join(','));
      loadRankSeq(id, need).then(function () {
        if (cur && cur.id === id) UI.refreshVm();
      });
    }).catch(function (e) {
      UI.toast('打开失败：' + (e && e.message || e), 'err');
      UI.viewGallery();
    });
  }
  function neededRankKeys(rec) {
    var out = [];
    if (rec.form === 'whole') {
      if (rec.ranks && rec.ranks[0]) out.push(rec.ranks[0].key);
    } else {
      (rec.stages || []).forEach(function (st) {
        if (st.repKey && out.indexOf(st.repKey) < 0) out.push(st.repKey);
      });
      if (!out.length && rec.ranks && rec.ranks[0]) out.push(rec.ranks[0].key);
    }
    return out.filter(function (k) {
      var s = cur.segs.get(k);
      return !(s && s.rows);
    });
  }
  function loadRankSeq(id, keys) {
    if (!keys.length) return Promise.resolve();
    var prog = UI.progressBox('解析算子明细（本地解压 + 语义解析）…');
    var i = 0;
    var step = function () {
      if (!cur || cur.id !== id) { prog.done('已取消'); return Promise.resolve(); }
      var key = keys[i];
      prog.update(i / keys.length, '正在解析 ' + rankDirOf(cur.rec, key) + ' …');
      return ensureFullSeg(id, key, rankDirOf(cur.rec, key)).catch(function (e) {
        UI.toast(rankDirOf(cur.rec, key) + ' 解析失败：' + (e && e.message || e), 'err');
        return null;
      }).then(function () {
        i++;
        if (i < keys.length) {
          // 让 UI 呼吸（进度条渲染）
          return new Promise(function (res) { setTimeout(res, 30); }).then(step);
        }
        prog.done('解析完成');
        return null;
      });
    };
    return step();
  }

  /* ---------------- 导入 ---------------- */
  function add() {
    SCAN.pickAndScan().then(function (r) {
      if (!r) return; // AbortError
      var cls = r.cls;
      if (!cls || !cls.form) {
        return UI.confirmBox('无法识别此目录',
          '<p>所选目录未包含可导入的 Profiling 数据：</p>' +
          '<div class="errbox">' + U.esc(SCAN.ERR_MSG.notParsed) + '</div>' +
          '<p style="color:var(--fg2)">请选择包含 <b>ASCEND_PROFILER_OUTPUT</b> 的整模型目录，' +
          '或包含 ≥2 个 <span class="mono">dpX_ppX_tpX_dcpX_epX_rankX_…_ascend_pt</span> 子目录的 run 目录。</p>',
          { okLabel: '知道了' });
      }
      return showImportPreview(r);
    }).catch(function (e) {
      if (!e) return;
      var msg = SCAN.handleError(e);
      if (msg) UI.confirmBox('无法导入', '<div class="errbox">' + U.esc(msg) + '</div>', { okLabel: '知道了' });
    });
  }

  function showImportPreview(r) {
    var cls = r.cls;
    var targets = [];
    var dirName = r.rootName || '（所选目录）';
    if (cls.form === 'run') {
      cls.ranks.forEach(function (rn, i) {
        targets.push({ key: 'r' + i, dir: rn.name, rank: rn.rank });
      });
    } else {
      // whole：单 rank 目录（wholeTarget='.' 用根；其余用该 rank 目录）
      if (cls.wholeTarget && cls.wholeTarget !== '.') {
        var one = cls.ranks.filter(function (x) { return x.name === cls.wholeTarget; })[0];
        targets.push({ key: 'w0', dir: cls.wholeTarget, rank: one ? one.rank : null });
      } else {
        targets.push({ key: 'w0', dir: dirName, rank: null });
      }
    }
    var body = hbox();
    body.appendChild(hp('根目录：<b>' + U.esc(dirName) + '</b>'));
    var formTxt = cls.form === 'run'
      ? '检测到 <b>' + targets.length + '</b> 个 rank 目录（PP 分卡 run 形态，按 pp 对齐重建整模型层序）'
      : '检测到整模型输出（whole 形态，含 ASCEND_PROFILER_OUTPUT）';
    body.appendChild(hp(formTxt));
    var ul = document.createElement('ul');
    targets.slice(0, 40).forEach(function (t) {
      var li = document.createElement('li');
      if (t.rank) {
        li.textContent = t.dir + '　→ dp' + t.rank.dp + ' · pp' + t.rank.pp
          + ' · tp' + t.rank.tp + ' · ep' + t.rank.ep + ' · rank' + t.rank.rn;
      } else {
        li.textContent = t.dir;
      }
      ul.appendChild(li);
    });
    if (targets.length > 40) {
      var m = document.createElement('li');
      m.textContent = '… 等共 ' + targets.length + ' 个目标';
      ul.appendChild(m);
    }
    body.appendChild(ul);
    body.appendChild(hp('解析分两阶段进行：<b>① 显式读取</b>各目标 ASCEND_PROFILER_OUTPUT/kernel_details.csv —— '
      + '实时进度与逐文件 ✓/✗ 日志回显；<b>② 语义解析</b>并压缩缓存到本地 IndexedDB。任何读取/解析失败都会回显原因与完整日志。'));
    var doIt = function () { UI.hideDlg(); doImport(targets, dirName, cls.form, r); };
    UI.showDlg('确认导入', body, btns([{ label: '解析并导入', primary: true, fn: doIt },
                                       { label: '取消', fn: UI.hideDlg }]));
  }
  function hbox() { var d = document.createElement('div'); return d; }
  function hp(html) {
    var p = document.createElement('p');
    p.innerHTML = html;
    p.style.margin = '6px 0';
    p.style.color = 'var(--fg2)';
    return p;
  }
  function btns(arr) {
    var f = document.createElement('div');
    arr.forEach(function (b) {
      var el = document.createElement('button');
      el.textContent = b.label;
      if (b.primary) el.classList.add('primary');
      if (b.danger) el.classList.add('danger');
      el.onclick = b.fn;
      f.appendChild(el);
    });
    return f;
  }

  function doImport(targets, rootName, form, scanRes) {
    var id = U.hash6(rootName + '-' + Date.now()) + U.nowBase36();
    var name = rootName;
    var n = targets.length;
    var dirOf = {}, labelOf = {};
    targets.forEach(function (t) {
      dirOf[t.key] = t.dir;
      labelOf[t.key] = t.dir + '/kernel_details.csv';
    });
    var prog = UI.progressBox('导入 ' + rootName + '…', { log: true, title: '导入进度' });
    var files = new Map();    // key -> csv 全文（阶段 1 读取成功）
    var failed = new Map();   // key -> 失败原因（阶段 1 读取失败）
    var okRead = 0;
    var issues = [];          // 失败/跳过明细（结果对话框回显）
    var logArr = [];          // 完整导入日志（可复制）
    var fatalMsg = null;      // 阶段 2 整模型致命错误文案
    function logLine(cls, text) { if (prog.log) prog.log(cls, text); logArr.push(text); }

    // ---------- 阶段 1：显式文件读取（逐文件字节进度 + ✓/✗ 日志行，成败即时可见） ----------
    return (async function () {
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
          prog.update((i + 1) / n, '读取失败：' + L);
          continue;
        }
        var size = tf.file.size || 0, accB = 0, lastT = 0, closed = false;
        var rd;
        try {
          rd = await readFileText(tf.file, function (b) {
            accB += b;
            var now = Date.now();
            if (!closed && (now - lastT > 110 || accB >= size)) {
              lastT = now;
              var frac = (i + (size ? accB / size : 1)) / n;
              prog.update(Math.min(frac, 0.999), '正在读取 [' + (i + 1) + '/' + n + ']：' + L
                + '　' + fmtBytes(accB) + ' / ' + fmtBytes(size));
            }
          });
        } catch (e3) {
          var r3 = (e3 && e3.message) || String(e3);
          failed.set(t.key, r3);
          issues.push({ dir: L, reason: r3 });
          logLine('err', '✗ 读取失败 [' + (i + 1) + '/' + n + ']：' + L + ' — ' + r3);
          prog.update((i + 1) / n, '读取失败：' + L);
          continue;
        }
        closed = true;
        okRead++;
        files.set(t.key, rd.text);
        logLine('ok', '✓ 读取成功 [' + (i + 1) + '/' + n + ']：' + L + '　' + fmtBytes(size)
          + ' · ' + fmtInt(rd.rows) + ' 行');
        prog.update((i + 1) / n, '读取完成：' + L);
      }
      logLine('dim', '读取阶段结束：成功 ' + okRead + ' / ' + n);
      if (failed.size) {
        logLine('warn', '失败 ' + failed.size + ' 个：整模型形态中止；分卡形态该卡记 err 跳过，其余继续');
      }
    })().then(function () {
      if (form === 'whole' && failed.size) {
        // 整模型单文件读取失败：精确文案 + 错误日志回显，不进入解析
        prog.done('导入失败：文件读取失败');
        UI.hideDlg();
        showIssuesDlg('导入失败', issues, logArr, null);
        return null;
      }
      // ---------- 阶段 2：语义解析 + 压缩缓存（事件按 target.key 映射回日志） ----------
      var rec = null;
      prog.update(0, '开始语义解析…');
      var dep = {
        parseText: function (text, dir) { return g.PA.parse.parseText(text, dir); },
        readText: function (t2) {
          if (files.has(t2.key)) return Promise.resolve({ text: files.get(t2.key) });
          return Promise.resolve({ err: failed.get(t2.key) || SCAN.ERR_MSG.noKernelCsv });
        },
        store: STORE,
        onSeg: function (key, seg) { return STORE.putSeg(id, key, seg); },
        onEvent: function (e) {
          if (e.phase === 'err') { fatalMsg = e.msg; return; }       // 整模型致命：catch 收尾
          if (e.phase === 'skip') {
            if (!failed.has(e.key)) {   // 读取失败已在阶段 1 回显，避免重复
              issues.push({ dir: labelOf[e.key] || '', reason: e.msg });
              logLine('err', '✗ 解析失败：' + (labelOf[e.key] ? labelOf[e.key] + ' — ' : '') + e.msg);
            }
            prog.update(e.pct || 0, '解析失败：' + (dirOf[e.key] || e.msg));
            return;
          }
          if (e.phase === 'warn') {
            logLine('warn', '⚠ ' + (labelOf[e.key] ? labelOf[e.key] + '：' : '') + e.msg);
            prog.update(e.pct || 0, e.msg);
            return;
          }
          prog.update(e.pct || 0, e.msg);   // parse / cache：沿用逐卡进度
        }
      };
      return IMP.run({ id: id, name: name, form: form, targets: targets,
                       models: g.PA.models.MODELS, sem: g.PA.models.SEMANTICS }, dep)
        .then(function (out) {
          rec = out.rec;
          prog.update(0.98, '写入数据集记录…');
          return STORE.putRecord(rec);
        })
        .then(function () {
          if (rec.warnings && rec.warnings.length) {
            logLine('warn', '解析警告 ' + rec.warnings.length + ' 条（打开后顶部可见）');
            prog.warn('解析警告 ' + rec.warnings.length + ' 条');
          }
          var okAll = issues.length === 0;
          prog.done('导入完成：' + rec.layers + ' 层 · '
            + (rec.form === 'run' ? (rec.summary.nStage || 0) + ' stage' : '整模型')
            + (okAll ? '' : '（成功 ' + okRead + '/' + n + '）'));
          UI.hideDlg();
          return updateList().then(function () {
            if (okAll) return open(id);
            logLine('err', '共 ' + issues.length + ' 个目标失败/跳过。数据集已保存，可打开查看成功部分。');
            showIssuesDlg('导入完成（部分失败）', issues, logArr, function () { open(id); });
            return null;
          });
        });
    }).catch(function (e) {
      // 阶段 2 致命（整模型解析失败等）或意外错误 → 错误日志回显
      var msg = fatalMsg || ((e && e.message) || String(e));
      if (issues.length === 0 && targets[0]) {
        issues.push({ dir: labelOf[targets[0].key], reason: msg });
      }
      if (msg) logLine('err', '✗ ' + msg);
      prog.fail(msg || '导入失败');
      UI.hideDlg();
      showIssuesDlg('导入失败', issues, logArr, null);
      return null;
    });
  }

  /* ---------------- 导入读取：文件定位 / 流式读取（字节进度 + 行数） ---------------- */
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
  /** 定位 target 的 kernel_details.csv（只取文件不读内容）。
   * 返回 { file } 或 { err, code }。缺文件 → 需求精确文案 ERR_MSG.noKernelCsv。 */
  function resolveTargetFile(t, scanRes) {
    var byName = {};
    (scanRes.entries || []).forEach(function (e) { if (e.handle) byName[e.name] = e.handle; });
    var base = null;
    if (t.dir === scanRes.rootName || (scanRes.cls.wholeTarget === '.' && t.dir === scanRes.rootName)) {
      base = scanRes.rootHandle;
    } else if (byName[t.dir]) {
      base = byName[t.dir];
    } else {
      return Promise.resolve({ err: SCAN.ERR_MSG.noKernelCsv, code: 'missing' });
    }
    var p = null;
    try { p = base.getDirectoryHandle('ASCEND_PROFILER_OUTPUT'); }
    catch (e) { return Promise.resolve({ err: SCAN.ERR_MSG.noKernelCsv, code: (e && e.name) || 'error' }); }
    return p.then(function (asc) { return asc.getFileHandle('kernel_details.csv'); })
      .then(function (fh) { return fh.getFile(); })
      .then(function (f) { return { file: f }; })
      .catch(function (e) {
        var code = (e && e.name) || 'error';
        var reason = code === 'NotFoundError' ? SCAN.ERR_MSG.noKernelCsv
          : (SCAN.handleError(e) || ('读取失败：' + ((e && e.message) || code)));
        return { err: reason, code: code };
      });
  }
  /** 流式读取文本：onBytes(chunkBytes) 供进度；返回 { text, rows }（rows=换行计数） */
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

  /* ---------------- 导入结果回显：错误列表 + 完整日志（可展开 / 可复制） ---------------- */
  function showIssuesDlg(title, issues, logArr, onOpen) {
    var mk = function (tag, cls, txt) {
      var el = document.createElement(tag);
      if (cls) el.className = cls;
      if (txt != null) el.textContent = txt;
      return el;
    };
    var body = mk('div', '');
    if (issues.length === 1) {
      var it0 = issues[0];
      var eb = mk('div', 'errbox');
      eb.appendChild(mk('div', '', (it0.dir ? it0.dir + ' — ' : '') + it0.reason));
      body.appendChild(eb);
    } else {
      body.appendChild(mk('div', '', '共 ' + issues.length + ' 个目标失败/跳过：'));
      var list = mk('div', 'ilist');
      issues.forEach(function (it) {
        list.appendChild(mk('div', 'il', (it.dir ? it.dir + ' — ' : '') + it.reason));
      });
      body.appendChild(list);
    }
    var det = mk('details', 'log-detail');
    det.appendChild(mk('summary', '', '完整导入日志（' + logArr.length + ' 行，含成功/警告/失败）'));
    var ta = mk('textarea', '');
    ta.readOnly = true;
    ta.value = logArr.join('\n');
    det.appendChild(ta);
    body.appendChild(det);
    var foot = mk('div', '');
    var bCopy = mk('button', '', '复制错误日志');
    bCopy.onclick = function () {
      copyLog(logArr).then(function (ok2) {
        if (ok2) {
          UI.toast('错误日志已复制到剪贴板', 'ok');
        } else {
          UI.toast('复制失败——请展开「完整导入日志」手动全选复制', 'err');
          det.open = true;
          ta.focus(); ta.select();
        }
      });
    };
    var bOk = mk('button', 'primary', onOpen ? '打开数据集' : '知道了');
    bOk.onclick = function () { UI.hideDlg(); if (onOpen) onOpen(); };
    foot.appendChild(bCopy); foot.appendChild(bOk);
    UI.showDlg(title, body, foot);
  }
  function copyLog(logArr) {
    var text = logArr.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; })
        .catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var okb = false;
      try { okb = document.execCommand('copy'); } catch (e2) { }
      document.body.removeChild(ta);
      return okb;
    } catch (e3) { return false; }
  }

  /* ---------------- 删除 ---------------- */
  function delById(id, name) {
    UI.confirmBox('删除数据集', '确定删除「' + U.esc(name || id)
      + '」？将级联清除全部缓存（含 gzip kernel 与解析结果），不可恢复。',
      { okLabel: '删除', danger: true }).then(function (yes) {
      if (!yes) return;
      STORE.deleteDataset(id).then(function () {
        if (cur && cur.id === id) {
          cur = null;
          try { STORE.kvDel('pa:last'); } catch (e) { }
          UI.viewGallery();
        }
        updateList();
        UI.toast('已删除', 'ok');
      }).catch(function (e) {
        UI.toast('删除失败：' + (e && e.message || e), 'err');
      });
    });
  }
  function delCurrent() {
    if (!cur) return;
    delById(cur.id, cur.meta.name);
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    appRef = {
      add: add,
      del: delById,
      delCurrent: delCurrent,
      open: open,
      refresh: refreshCurrent,
      _list: list
    };
    UI.init(appRef);
    // 环境提示
    if (STORE.isMemMode && STORE.isMemMode()) {
      UI.setStatus('当前环境无 IndexedDB，数据仅本次会话内存保留（重新打开页面需重新导入）。', 'bad');
    }
    if (!SCAN.canPickDirectory()) {
      UI.setStatus('当前浏览器无法选择本地文件夹。请使用较新的 Chrome 或 Edge。', 'bad');
    } else if (!SCAN.isHandleApi()) {
      UI.setStatus('当前页面不是 HTTPS（也不是 localhost），浏览器未提供目录授权 API，将改用系统文件夹选择器导入。生产环境建议配置 HTTPS。', '');
    }
    var start = updateList().then(readLast).then(function (lastId) {
      if (lastId) {
        var meta = list.filter(function (m) { return m.id === lastId; })[0];
        if (meta) return open(lastId);
      }
      UI.viewGallery();
      return null;
    });
    return start;
  }
  function refreshCurrent() {
    if (!cur) return;
    loadRankSeq(cur.id, neededRankKeys(cur.rec)).then(function () {
      if (cur) UI.refreshVm();
    });
  }

  root.PA = root.PA || {};
  root.PA.main = {
    boot: boot, open: open, add: add,
    _internal: { open: open, updateList: updateList }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('message', function (e) {
      if (e.origin !== location.origin) return;
      var d = e.data;
      if (!d || d.type !== 'pae-query' || d.action !== 'activated' || !d.id) return;
      updateList().then(function () { open(d.id); });
    });
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = root.PA.main; }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self : this);

/* 浏览器自启动（file:// 双击直开；Node require 不触发） */
(function (g2) {
  'use strict';
  var started = false;
  g2.PA.main.start = function () {
    if (started) return null;
    started = true;
    return g2.PA.main.boot();
  };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { g2.PA.main.start(); });
    } else {
      g2.PA.main.start();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self : this);
