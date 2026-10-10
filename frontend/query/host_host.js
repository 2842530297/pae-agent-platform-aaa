/* host_host.js — 工作台挂载 Host CPU：本机精确选 trace/xlsx 文件
 * （不同于 Profiling 选目录），交给前端进程解析；只记 cacheId，原文不落盘。
 */
(function (root) {
  "use strict";
  if (root.__paeHostTraceHost) return;
  root.__paeHostTraceHost = true;

  var payload = null;
  var busy = false;

  function groupApi() { return root.PA && root.PA.group; }
  function activeGroupId() {
    var g = groupApi();
    return g && g.activeId ? g.activeId() : null;
  }
  function store() { return root.PA && root.PA.store; }

  function keyOf(gid) {
    gid = gid || activeGroupId();
    if (!gid) return null;
    var g = groupApi();
    if (g && g.hostKey) return g.hostKey(gid);
    return "pa:g:" + gid + ":host:trace";
  }

  function setWork(on) {
    busy = !!on;
    var g = groupApi();
    if (!g) return;
    if (on && g.beginWork) g.beginWork();
    else if (!on && g.endWork) g.endWork();
  }

  function setStatus(text, kind) {
    var host = root.PA && root.PA.host;
    if (host && typeof host.setImportStatus === "function") {
      host.setImportStatus(text, kind);
    }
  }

  function rememberName(name) {
    var g = groupApi();
    var gid = activeGroupId();
    if (!g || !gid || !g.patchMembers) return Promise.resolve();
    return g.patchMembers(gid, { host: name || null });
  }

  function origin() {
    try { return window.location.origin; } catch (e) { return "*"; }
  }

  var SS_KEY = "paeHostCache";

  function slimOf(val) {
    if (!val) return null;
    return {
      name: val.name || val.file || null,
      cacheId: val.cacheId || (val.result && val.result.cacheId) || null,
      summary: val.summary || (val.result && val.result.summary) || {},
      format: val.format || (val.result && val.result.format) || null,
      threadCount: val.threadCount || 0
    };
  }

  function writeSession(slim) {
    try {
      if (!slim || !slim.cacheId) sessionStorage.removeItem(SS_KEY);
      else sessionStorage.setItem(SS_KEY, JSON.stringify({
        cacheId: slim.cacheId,
        name: slim.name || "",
        t: Date.now()
      }));
    } catch (e) {}
  }

  function frameApp() {
    var frame = document.getElementById("frame-host");
    if (!frame || !frame.contentWindow) return null;
    try {
      if (frame.contentWindow.location.origin !== origin()) return null;
      var app = frame.contentWindow.HA && frame.contentWindow.HA.app;
      return app && typeof app.loadCache === "function" ? app : null;
    } catch (e) {
      return null;
    }
  }

  var pushGen = 0;
  var persistLock = 0;
  var pushTimers = [];

  function cancelPushTimers() {
    pushTimers.forEach(function (t) { clearTimeout(t); });
    pushTimers = [];
  }

  function dropServerCache(cid) {
    if (!cid) return;
    fetch("/api/v1/host-analysis/result/" + encodeURIComponent(cid), { method: "DELETE" }).catch(function () {});
  }

  /** 仅当当前组 kv 里存的就是 prevId 时才删服务端缓存，避免切组/挂新组时误删其它组。 */
  function dropIfOwnedByKey(prevId, nextId, k) {
    if (!prevId || prevId === nextId) return Promise.resolve();
    if (!k || !store() || typeof store().kvGet !== "function") {
      dropServerCache(prevId);
      return Promise.resolve();
    }
    return store().kvGet(k).then(function (val) {
      var slim = slimOf(val);
      if (slim && slim.cacheId === prevId) dropServerCache(prevId);
    }).catch(function () {});
  }

  function hostEmbedSrc(cacheId) {
    var theme = "light";
    try {
      if (localStorage.getItem("paeTheme") === "dark") theme = "dark";
    } catch (e) {}
    var q = "/host-analysis/?embed=1&theme=" + theme;
    if (cacheId) q += "&cacheId=" + encodeURIComponent(cacheId);
    return q;
  }

  function srcHasCacheId(src) {
    return (src || "").indexOf("cacheId=") !== -1;
  }

  function wipeFrame() {
    var frame = document.getElementById("frame-host");
    if (frame && srcHasCacheId(frame.getAttribute("src") || "")) {
      frame.src = hostEmbedSrc("");
      return;
    }
    var app = frameApp();
    if (app && app.clear) {
      try { app.clear(); } catch (e) {}
    }
    if (!frame || !frame.contentWindow) return;
    try { frame.contentWindow.postMessage({ type: "pae-host-trace", action: "cleared" }, origin()); } catch (e) {}
  }

  function pushToFrame() {
    var slim = slimOf(payload);
    writeSession(slim);
    var frame = document.getElementById("frame-host");
    var want = slim && slim.cacheId ? slim.cacheId : "";
    if (!want) {
      wipeFrame();
      notifyChips();
      return;
    }
    if (frame) {
      var cur = frame.getAttribute("src") || "";
      if (cur.indexOf("cacheId=" + encodeURIComponent(want)) === -1 && cur.indexOf("cacheId=" + want) === -1) {
        frame.src = hostEmbedSrc(want);
        notifyChips();
        return;
      }
    }
    var app = frameApp();
    if (app) {
      try { app.loadCache(slim.cacheId, slim.name || ""); } catch (e) {}
    }
    if (!frame || !frame.contentWindow) return;
    try {
      frame.contentWindow.postMessage({
        type: "pae-host-trace",
        action: "activated",
        cacheId: slim.cacheId,
        file: slim.name
      }, origin());
    } catch (e) {}
    notifyChips();
  }

  window.addEventListener("message", function (e) {
    if (e.origin !== origin()) return;
    var d = e.data;
    if (!d || d.type !== "pae-host-trace-request") return;
    pushToFrame();
    notifyChips();
  });

  function persist(val) {
    cancelPushTimers();
    var explicitClear = (val == null);
    var next = explicitClear ? null : slimOf(val);
    if (!explicitClear && (!next || !next.cacheId)) return Promise.resolve();
    var gen = ++pushGen;
    persistLock += 1;
    var prevId = payload && payload.cacheId;
    var k = keyOf();
    var nextId = next && next.cacheId;
    return dropIfOwnedByKey(prevId, nextId, k).then(function () {
      payload = next;
      writeSession(payload);
      if (payload) {
        try {
          if (typeof window.paeEnsureHost === "function") window.paeEnsureHost();
        } catch (e) {}
      }
      pushToFrame();
      if (payload) {
        [200, 600, 1500].forEach(function (ms) {
          pushTimers.push(setTimeout(function () {
            if (gen !== pushGen) return;
            pushToFrame();
          }, ms));
        });
      }
      var saved = payload;
      var name = saved && saved.name ? saved.name : null;
      function done() {
        try {
          window.dispatchEvent(new CustomEvent("pae-query", {
            detail: { type: "pae-query", source: "host", action: saved ? "activated" : "cleared" }
          }));
        } catch (e) {}
        if (groupApi() && groupApi().renderBoard) groupApi().renderBoard();
        notifyChips();
        if (name) setStatus("已添加 Host 解析表：本地文件「" + name + "」", "ok");
        else if (explicitClear) setStatus("已移除 Host CPU trace", "ok");
      }
      function finish(p) {
        return Promise.resolve(p).then(done).catch(function () { done(); }).then(function () {
          persistLock = Math.max(0, persistLock - 1);
        });
      }
      if (!k) {
        if (name) setStatus("已解析「" + name + "」。请先新建数据组再挂到工作台。", "ok");
        else if (!explicitClear) setStatus("请先新建数据组", "bad");
        persistLock = Math.max(0, persistLock - 1);
        return;
      }
      return finish(rememberName(explicitClear ? null : name).then(function () {
        if (!store() || !k) return;
        if (saved) return store().kvSet(k, saved);
        return store().kvDel(k);
      }));
    });
  }

  function applyParseResult(pack, label) {
    var data = pack.data;
    if (!pack.httpOk || !data || data.ok === false || !data.cacheId) {
      var msg = (data && (data.error || data.detail)) || "解析失败";
      if (Array.isArray(msg)) msg = msg.map(function (x) { return x.msg || x; }).join("; ");
      throw new Error(String(msg));
    }
    return persist({
      name: label || data.file || "host-trace",
      cacheId: data.cacheId,
      summary: data.summary || {},
      format: data.format,
      threadCount: data.threadCount
    });
  }

  function pickHostFile() {
    /* 不限制扩展名：cpu_trace_all 等无后缀文件需可见；xlsx/csv/ftrace 同样可选 */
    if (typeof window !== "undefined" && typeof window.showOpenFilePicker === "function") {
      return window.showOpenFilePicker({
        id: "pa-host-trace-file",
        multiple: false
      }).then(function (handles) {
        var h = handles && handles[0];
        if (!h) {
          var err = new Error("AbortError");
          err.name = "AbortError";
          throw err;
        }
        return h.getFile();
      });
    }
    return new Promise(function (resolve, reject) {
      if (typeof document === "undefined") {
        reject(new Error("当前环境无法选择文件"));
        return;
      }
      var input = document.createElement("input");
      input.type = "file";
      input.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;";
      var done = false;
      function finish(fn, val) {
        if (done) return;
        done = true;
        try { input.remove(); } catch (e) {}
        fn(val);
      }
      function onCancel() {
        var err = new Error("AbortError");
        err.name = "AbortError";
        finish(reject, err);
      }
      input.addEventListener("change", function () {
        var f = input.files && input.files[0];
        if (!f) {
          onCancel();
          return;
        }
        finish(resolve, f);
      });
      input.addEventListener("cancel", onCancel);
      document.body.appendChild(input);
      try {
        if (typeof input.showPicker === "function") input.showPicker();
        else input.click();
      } catch (e) {
        try { input.click(); } catch (e2) { finish(reject, e2); }
      }
    });
  }

  /** 精确选单个 trace / Excel 文件（任意 PC 打开页面均可选本机文件）。 */
  function mount() {
    if (!activeGroupId()) { setStatus("请先新建数据组", "bad"); return Promise.resolve(); }
    if (busy) return Promise.resolve();
    setStatus("正在选择 Host trace / 解析表文件…");
    return pickHostFile().then(function (file) {
      if (!file) {
        setStatus("未选择文件", "bad");
        return null;
      }
      return ingest(file);
    }).catch(function (err) {
      if (err && err.name === "AbortError") {
        setStatus("");
        return null;
      }
      var msg = (err && err.message) || String(err || "选择文件失败");
      setStatus(msg, "bad");
      return null;
    });
  }

  function ingest(file) {
    if (!file) return Promise.resolve();
    if (!activeGroupId()) { setStatus("请先新建数据组", "bad"); return Promise.resolve(); }
    if (busy) return Promise.resolve();
    var lower = String(file.name || "").toLowerCase();
    if (/\.(xls|xlsb)$/.test(lower)) {
      setStatus("请另存为 .xlsx 或 .csv 后再导入。", "bad");
      return Promise.resolve();
    }
    var isTable = /\.(xlsx|xlsm|csv)$/.test(lower);
    setWork(true);
    var mb = file.size ? (file.size / (1024 * 1024)).toFixed(1) : "?";
    var kind = isTable ? "解析表" : "Host trace";
    setStatus("正在解析" + kind + "「" + file.name + "」（" + mb + " MB）…");
    var fd = new FormData();
    fd.append("file", file, file.name);
    fd.append("top_n", "50");
    return fetch("/api/v1/host-analysis/parse", { method: "POST", body: fd }).then(function (resp) {
      return resp.json().then(function (data) {
        return { httpOk: resp.ok, data: data };
      }).catch(function () {
        return { httpOk: resp.ok, data: null };
      });
    }).then(function (pack) {
      return applyParseResult(pack, file.name);
    }).catch(function (err) {
      setStatus("本地文件「" + file.name + "」：" + ((err && err.message) || err), "bad");
    }).finally(function () { setWork(false); });
  }

  function clear() {
    return persist(null);
  }

  function forgetGroup(gid) {
    var k = keyOf(gid);
    if (!k || !store() || typeof store().kvGet !== "function") return Promise.resolve();
    return store().kvGet(k).then(function (val) {
      var slim = slimOf(val);
      if (slim && slim.cacheId) dropServerCache(slim.cacheId);
    }).catch(function () {});
  }

  function loadGroup(gid) {
    if (persistLock) return Promise.resolve();
    cancelPushTimers();
    pushGen += 1;
    if (!gid) {
      payload = null;
      writeSession(null);
      pushToFrame();
      notifyChips();
      return Promise.resolve();
    }
    var k = keyOf(gid);
    if (!k || !store() || typeof store().kvGet !== "function") {
      payload = null;
      writeSession(null);
      pushToFrame();
      notifyChips();
      return Promise.resolve();
    }
    return store().kvGet(k).then(function (val) {
      if (persistLock) return;
      var slim = slimOf(val);
      payload = (slim && slim.cacheId) ? slim : null;
      writeSession(payload);
      pushToFrame();
      notifyChips();
    }).catch(function () {
      if (persistLock) return;
      payload = null;
      writeSession(null);
      pushToFrame();
      notifyChips();
    });
  }

  function ensureStoreP() {
    if (store() && typeof store().kvGet === "function") return Promise.resolve();
    if (root.PA && root.PA.host && typeof root.PA.host.loadEngine === "function") {
      return root.PA.host.loadEngine().catch(function () {});
    }
    if (root.PA && root.PA.group && typeof root.PA.group.loadStore === "function") {
      return root.PA.group.loadStore().catch(function () {});
    }
    return Promise.resolve();
  }

  function listMounted() {
    var g = groupApi();
    if (!g || !g.list) return Promise.resolve([]);
    return ensureStoreP().then(function () {
      if (!store() || typeof store().kvGet !== "function") return [];
      var active = activeGroupId();
      return g.list().then(function (ls) {
        return Promise.all((ls || []).map(function (meta) {
          var getRec = g.get ? g.get(meta.id) : Promise.resolve(null);
          return getRec.then(function (rec) {
            var hostName = rec && rec.members && rec.members.host;
            var k = keyOf(meta.id);
            if (!k) return null;
            return store().kvGet(k).then(function (val) {
              var slim = slimOf(val);
              if (!slim || !slim.cacheId) return null;
              return {
                id: meta.id,
                groupName: (rec && rec.name) || meta.name || meta.id,
                name: slim.name || hostName || meta.name || meta.id,
                cacheId: slim.cacheId,
                active: meta.id === active
              };
            });
          }).catch(function () { return null; });
        }));
      }).then(function (rows) {
        return (rows || []).filter(Boolean);
      });
    }).catch(function () { return []; });
  }

  function selectGroup(gid) {
    var g = groupApi();
    if (!g || !gid) return Promise.resolve();
    if (g.activeId && g.activeId() === gid) {
      return loadGroup(gid);
    }
    var p = g.setActive ? g.setActive(gid) : Promise.resolve();
    return Promise.resolve(p).then(function () {
      if (g.applyActive) return g.applyActive();
      return loadGroup(gid);
    });
  }

  function notifyChips() {
    var frame = document.getElementById("frame-host");
    if (!frame || !frame.contentWindow) return;
    listMounted().then(function (items) {
      try {
        frame.contentWindow.postMessage({
          type: "pae-host-trace",
          action: "chips",
          items: items || [],
          activeId: activeGroupId()
        }, origin());
      } catch (e) {}
    });
  }

  function bindUi() {
    var fileEl = document.getElementById("fileHostTrace");
    if (!fileEl || fileEl.getAttribute("data-pae-bound")) return;
    fileEl.setAttribute("data-pae-bound", "1");
    fileEl.addEventListener("change", function () {
      var f = fileEl.files && fileEl.files[0];
      fileEl.value = "";
      if (f) ingest(f);
    });
  }

  root.PA = root.PA || {};
  root.PA.hostTrace = {
    mount: mount,
    ingest: ingest,
    ingestResult: persist,
    clear: clear,
    forgetGroup: forgetGroup,
    loadGroup: loadGroup,
    listMounted: listMounted,
    selectGroup: selectGroup,
    pushToFrame: pushToFrame,
    notifyChips: notifyChips,
    bindUi: bindUi,
    current: function () { return payload; }
  };

  window.addEventListener("pae-query", function () { notifyChips(); });

  function boot() {
    bindUi();
    return !!document.getElementById("fileHostTrace");
  }
  function wait() {
    if (boot()) return;
    var ob = new MutationObserver(function () {
      if (boot()) ob.disconnect();
    });
    ob.observe(document.documentElement, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wait);
  else wait();
})(typeof globalThis !== "undefined" ? globalThis : window);
