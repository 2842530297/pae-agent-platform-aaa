/* scheduler_host.js — 工作台挂载调度三源：解析、IndexedDB、pae-query。
 * 懒加载 /vllm-scheduler/js/parser.js（不加载 app.js / demo-data.js）。
 */
(function (root) {
  'use strict';
  if (root.__paeSchedHost) return;
  root.__paeSchedHost = true;

  var KEYS = {
    log: 'pa:sched:log',
    logP: 'pa:sched:logP',
    logD: 'pa:sched:logD',
    pdMode: 'pa:sched:pdMode',
    plot: 'pa:sched:plot',
    stats: 'pa:sched:stats'
  };
  var bundle = { log: null, logP: null, logD: null, pdMode: 'colocated', plot: null, stats: null };
  var parserP = null;
  var storeP = null;

  function loadScript(src) {
    return new Promise(function (res, rej) {
      if (document.querySelector('script[data-pae-engine="' + src + '"]')) { res(); return; }
      var s = document.createElement('script');
      s.src = src;
      s.async = false;
      s.setAttribute('data-pae-engine', src);
      s.onload = function () { res(); };
      s.onerror = function () { rej(new Error('加载失败 ' + src)); };
      document.head.appendChild(s);
    });
  }

  function loadParser() {
    if (root.VPP && typeof root.VPP.parseServiceLog === 'function') return Promise.resolve();
    if (parserP) return parserP;
    parserP = loadScript('/vllm-scheduler/js/parser.js');
    return parserP;
  }

  function loadStore() {
    if (root.PA && root.PA.store && typeof root.PA.store.kvGet === 'function') return Promise.resolve();
    if (storeP) return storeP;
    storeP = loadScript('/workload-analysis/js/store.js');
    return storeP;
  }

  function store() { return root.PA.store; }

  function snapshot(action) {
    var disagg = bundle.pdMode === 'disagg';
    var hasAny = !!(bundle.log || bundle.logP || bundle.logD || bundle.plot || bundle.stats);
    return {
      type: 'pae-query',
      source: 'scheduler',
      action: action || (hasAny ? 'activated' : 'cleared'),
      ready: !!bundle.plot,
      pdMode: disagg ? 'disagg' : 'colocated',
      log: disagg ? null : bundle.log,
      logP: disagg ? bundle.logP : null,
      logD: disagg ? bundle.logD : null,
      plot: bundle.plot,
      stats: bundle.stats
    };
  }

  function notify(action) {
    var meta = snapshot(action);
    try { window.dispatchEvent(new CustomEvent('pae-query', { detail: meta })); } catch (e) {}
    var frame = document.getElementById('frame-scheduler');
    if (frame && frame.contentWindow) {
      try { frame.contentWindow.postMessage(meta, window.location.origin); } catch (e) {}
    }
  }

  function setStatus(text, kind) {
    var el = document.getElementById('schedMountStatus');
    if (!el) return;
    el.textContent = text || '';
    el.classList.remove('ok', 'bad');
    if (kind) el.classList.add(kind);
  }

  function markSlot(slot, name) {
    var cap = slot.charAt(0).toUpperCase() + slot.slice(1);
    var tag = document.getElementById('dzFileSched' + cap);
    var btn = document.getElementById('clearSched' + cap);
    if (name) {
      if (tag) { tag.textContent = '已导入：' + name; tag.hidden = false; }
      if (btn) btn.hidden = false;
    } else {
      if (tag) tag.hidden = true;
      if (btn) btn.hidden = true;
    }
  }

  function renderPdMode() {
    var disagg = bundle.pdMode === 'disagg';
    var col = document.getElementById('schedLogColocated');
    var dis = document.getElementById('schedLogDisagg');
    if (col) col.hidden = disagg;
    if (dis) dis.hidden = !disagg;
    document.querySelectorAll('input[name="schedPdMode"]').forEach(function (r) {
      r.checked = r.value === (disagg ? 'disagg' : 'colocated');
    });
  }

  function renderUi() {
    markSlot('log', bundle.log && bundle.log.name);
    markSlot('logP', bundle.logP && bundle.logP.name);
    markSlot('logD', bundle.logD && bundle.logD.name);
    markSlot('plot', bundle.plot && bundle.plot.name);
    markSlot('stats', bundle.stats && bundle.stats.name);
    renderPdMode();
    var parts = [];
    var disagg = bundle.pdMode === 'disagg';
    parts.push(disagg ? 'PD分离' : 'PD混部');
    if (bundle.plot) parts.push('分布图 ' + bundle.plot.name + (bundle.plot.nParsed != null ? '（' + bundle.plot.nParsed + ' 请求）' : ''));
    if (!disagg && bundle.log) parts.push('日志 ' + bundle.log.name);
    if (disagg && bundle.logP) parts.push('P日志 ' + bundle.logP.name);
    if (disagg && bundle.logD) parts.push('D日志 ' + bundle.logD.name);
    if (bundle.stats) parts.push('实测 ' + bundle.stats.name);
    if (!bundle.plot && !bundle.log && !bundle.logP && !bundle.logD && !bundle.stats)
      setStatus('尚未挂载。先选 PD混部 / PD分离，再分别拖入，不必一次挂齐。');
    else setStatus('已挂载：' + parts.join(' · '), 'ok');
  }

  function persist(slot, val, action) {
    return loadStore().then(function () {
      if (val) return store().kvSet(KEYS[slot], val);
      return store().kvDel(KEYS[slot]);
    }).then(function () {
      bundle[slot] = val || null;
      notify(action || (val ? 'activated' : 'cleared'));
      renderUi();
    });
  }

  function readText(file) {
    return new Promise(function (res, rej) {
      var rd = new FileReader();
      rd.onload = function () { res(rd.result); };
      rd.onerror = function () { rej(new Error('读取失败')); };
      rd.readAsText(file);
    });
  }

  function ingestLog(file, slot) {
    if (!file) return Promise.resolve();
    slot = slot || (bundle.pdMode === 'disagg' ? 'logP' : 'log');
    var label = slot === 'logP' ? 'P 节点日志' : (slot === 'logD' ? 'D 节点日志' : '服务化日志');
    setStatus('正在解析' + label + '…');
    return loadParser().then(function () { return readText(file); }).then(function (text) {
      var r = root.VPP.parseServiceLog(text);
      var keys = Object.keys((r && r.found) || {});
      if (!keys.length) throw new Error('未识别到服务化参数（需要包含 max_num_batched_tokens 等行的启动日志）');
      return persist(slot, { name: file.name, found: r.found, stats: r.stats, role: slot === 'logP' ? 'P' : (slot === 'logD' ? 'D' : 'mixed') }, 'activated');
    }).catch(function (err) {
      setStatus(file.name + '：' + ((err && err.message) || err), 'bad');
    });
  }

  function setPdMode(mode) {
    var next = mode === 'disagg' ? 'disagg' : 'colocated';
    bundle.pdMode = next;
    return persist('pdMode', next, 'activated');
  }

  function ingestPlot(file) {
    if (!file) return Promise.resolve();
    if (/\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(file.name) || (file.type && /^image\//.test(file.type))) {
      setStatus(file.name + '：请求分布图需要 aisbench 导出的 Plotly HTML（图片无法解析）', 'bad');
      return Promise.resolve();
    }
    setStatus('正在解析请求分布图…');
    return loadParser().then(function () { return readText(file); }).then(function (text) {
      var r = root.VPP.parseAisbenchHtml(text);
      if (!r || !r.requests || !r.requests.length) throw new Error('未解析到请求');
      return persist('plot', {
        name: file.name,
        requests: r.requests,
        conc: r.conc || [],
        nParsed: r.nParsed != null ? r.nParsed : r.requests.length
      }, 'activated');
    }).catch(function (err) {
      setStatus(file.name + '：' + ((err && err.message) || err), 'bad');
    });
  }

  function ingestStats(file) {
    if (!file) return Promise.resolve();
    if (/\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(file.name) || (file.type && /^image\//.test(file.type))) {
      setStatus(file.name + '：图片无法提取数值（无 OCR），请保存为文本后挂载', 'bad');
      return Promise.resolve();
    }
    setStatus('正在解析实测结果…');
    return loadParser().then(function () { return readText(file); }).then(function (text) {
      var st = root.VPP.parseAisbenchText(text);
      if (!st) throw new Error('未识别到 aisbench 实测统计（打屏表 / 汇总表 / markdown / 键值行）');
      return persist('stats', { name: file.name, data: st }, 'activated');
    }).catch(function (err) {
      setStatus(file.name + '：' + ((err && err.message) || err), 'bad');
    });
  }

  function clearSlot(slot) {
    return persist(slot, null, 'cleared');
  }

  function setupDrop(dropId, fileId, handler) {
    var dropEl = document.getElementById(dropId);
    var fileEl = document.getElementById(fileId);
    if (!dropEl || !fileEl || dropEl.getAttribute('data-pae-bound')) return;
    dropEl.setAttribute('data-pae-bound', '1');
    dropEl.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.dzClear')) return;
      fileEl.click();
    });
    fileEl.addEventListener('change', function () {
      if (fileEl.files && fileEl.files[0]) handler(fileEl.files[0]);
      fileEl.value = '';
    });
    ['dragover', 'dragenter'].forEach(function (ev) {
      dropEl.addEventListener(ev, function (e) { e.preventDefault(); dropEl.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dropEl.addEventListener(ev, function (e) { e.preventDefault(); dropEl.classList.remove('over'); });
    });
    dropEl.addEventListener('drop', function (e) {
      var fs = e.dataTransfer && e.dataTransfer.files;
      if (fs && fs[0]) handler(fs[0]);
    });
  }

  function insertMountFromHtml(html) {
    if (document.getElementById('homeMountSched')) return true;
    var after = document.getElementById('homeMount');
    if (!after || !after.parentNode) return false;
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    var fresh = tmp.querySelector('#homeMountSched');
    if (!fresh) return false;
    after.parentNode.insertBefore(fresh, after.nextSibling);
    if (!after.parentNode.classList.contains('home-mounts')) {
      var row = document.createElement('div');
      row.className = 'home-mounts';
      after.parentNode.insertBefore(row, after);
      row.appendChild(after);
      row.appendChild(fresh);
    }
    return !!document.getElementById('homeMountSched');
  }

  function ensureMountDom() {
    if (document.getElementById('homeMountSched')) return Promise.resolve(true);
    return fetch('/shell/index.html', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('shell html');
      return r.text();
    }).then(function (text) {
      var m = /<body[^>]*>([\s\S]*)<\/body>/i.exec(text);
      var inner = m ? m[1] : text;
      inner = inner.replace(/<script\b[\s\S]*?<\/script>/gi, '');
      return insertMountFromHtml(inner);
    }).catch(function () { return !!document.getElementById('homeMountSched'); });
  }

  function bindUi() {
    return ensureMountDom().then(function () {
      var box = document.getElementById('homeMountSched');
      if (!box) return;
      if (box.getAttribute('data-pae-bound')) { renderUi(); return; }
      box.setAttribute('data-pae-bound', '1');
      setupDrop('dropSchedLog', 'fileSchedLog', ingestLog);
      setupDrop('dropSchedLogP', 'fileSchedLogP', function (f) { ingestLog(f, 'logP'); });
      setupDrop('dropSchedLogD', 'fileSchedLogD', function (f) { ingestLog(f, 'logD'); });
      setupDrop('dropSchedPlot', 'fileSchedPlot', ingestPlot);
      setupDrop('dropSchedStats', 'fileSchedStats', ingestStats);
      function bindClear(id, slot) {
        var btn = document.getElementById(id);
        if (!btn || btn.getAttribute('data-pae-bound')) return;
        btn.setAttribute('data-pae-bound', '1');
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          clearSlot(slot);
        });
      }
      bindClear('clearSchedLog', 'log');
      bindClear('clearSchedLogP', 'logP');
      bindClear('clearSchedLogD', 'logD');
      bindClear('clearSchedPlot', 'plot');
      bindClear('clearSchedStats', 'stats');
      document.querySelectorAll('input[name="schedPdMode"]').forEach(function (r) {
        if (r.getAttribute('data-pae-bound')) return;
        r.setAttribute('data-pae-bound', '1');
        r.addEventListener('change', function () { if (r.checked) setPdMode(r.value); });
      });
      renderUi();
    });
  }

  function restore() {
    return loadStore().then(function () {
      return Promise.all([
        store().kvGet(KEYS.log),
        store().kvGet(KEYS.plot),
        store().kvGet(KEYS.stats),
        store().kvGet(KEYS.logP),
        store().kvGet(KEYS.logD),
        store().kvGet(KEYS.pdMode)
      ]);
    }).then(function (vals) {
      bundle.log = vals[0] || null;
      bundle.plot = vals[1] || null;
      bundle.stats = vals[2] || null;
      bundle.logP = vals[3] || null;
      bundle.logD = vals[4] || null;
      bundle.pdMode = vals[5] === 'disagg' ? 'disagg' : 'colocated';
      renderUi();
      if (bundle.log || bundle.logP || bundle.logD || bundle.plot || bundle.stats) notify('activated');
      return snapshot();
    }).catch(function () {
      renderUi();
      return snapshot();
    });
  }

  function patchHost() {
    var h = root.PA && root.PA.host;
    if (!h) return;
    h.notifyScheduler = function () { notify(); };
    h.currentScheduler = function () { return snapshot(); };
  }

  root.PA = root.PA || {};
  root.PA.schedHost = {
    bindUi: bindUi,
    restore: restore,
    notify: function () { notify(); },
    current: function () { return snapshot(); },
    ingestLog: ingestLog,
    ingestPlot: ingestPlot,
    ingestStats: ingestStats,
    clearSlot: clearSlot
  };
  patchHost();
})(typeof globalThis !== 'undefined' ? globalThis : window);
