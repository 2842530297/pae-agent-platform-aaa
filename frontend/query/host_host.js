/* host_host.js — 工作台挂载 Host CPU：上传解析，浏览器只记 cacheId。
 * 原文不落盘；解析表缓存在前端进程。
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
      return;
    }
    if (frame) {
      var cur = frame.getAttribute("src") || "";
      if (cur.indexOf("cacheId=" + encodeURIComponent(want)) === -1 && cur.indexOf("cacheId=" + want) === -1) {
        frame.src = hostEmbedSrc(want);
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
  }

  window.addEventListener("message", function (e) {
    if (e.origin !== origin()) return;
    var d = e.data;
    if (!d || d.type !== "pae-host-trace-request") return;
    pushToFrame();
  });

  function persist(val) {
    cancelPushTimers();
    var explicitClear = (val == null);
    var next = explicitClear ? null : slimOf(val);
    if (!explicitClear && (!next || !next.cacheId)) return Promise.resolve();
    var gen = ++pushGen;
    persistLock += 1;
    var prevId = payload && payload.cacheId;
    payload = next;
    writeSession(payload);
    if (prevId && (!payload || payload.cacheId !== prevId)) dropServerCache(prevId);
    var k = keyOf();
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
      return Promise.resolve();
    }
    return finish(rememberName(explicitClear ? null : name).then(function () {
      if (!store() || !k) return;
      if (saved) return store().kvSet(k, saved);
      return store().kvDel(k);
    }));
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
    setWork(true);
    var mb = file.size ? (file.size / (1024 * 1024)).toFixed(1) : "?";
    var kind = /\.(xlsx|xlsm|csv)$/.test(lower) ? "解析表" : "Host trace";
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
      var data = pack.data;
      if (!pack.httpOk || !data || data.ok === false || !data.cacheId) {
        var msg = (data && (data.error || data.detail)) || "解析失败";
        if (Array.isArray(msg)) msg = msg.map(function (x) { return x.msg || x; }).join("; ");
        throw new Error(String(msg));
      }
      return persist({
        name: file.name,
        cacheId: data.cacheId,
        summary: data.summary || {},
        format: data.format,
        threadCount: data.threadCount
      });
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
    if (!gid) {
      cancelPushTimers();
      pushGen += 1;
      payload = null;
      writeSession(null);
      pushToFrame();
      return Promise.resolve();
    }
    var k = keyOf(gid);
    if (!k || !store() || typeof store().kvGet !== "function") {
      if (payload && payload.cacheId) return Promise.resolve();
      payload = null;
      writeSession(null);
      pushToFrame();
      return Promise.resolve();
    }
    return store().kvGet(k).then(function (val) {
      if (persistLock) return;
      var slim = slimOf(val);
      if (!slim || !slim.cacheId) {
        if (payload && payload.cacheId) return;
        payload = null;
        writeSession(null);
      } else {
        payload = slim;
      }
      pushToFrame();
    }).catch(function () {
      if (persistLock || (payload && payload.cacheId)) return;
      payload = null;
      writeSession(null);
      pushToFrame();
    });
  }

  function bindUi() {
    var fileEl = document.getElementById("fileHostTrace");
    if (!fileEl || fileEl.getAttribute("data-pae-bound")) return;
    fileEl.setAttribute("data-pae-bound", "1");
    fileEl.addEventListener("change", function () {
      if (fileEl.files && fileEl.files[0]) ingest(fileEl.files[0]);
      fileEl.value = "";
    });
  }

  root.PA = root.PA || {};
  root.PA.hostTrace = {
    ingest: ingest,
    ingestResult: persist,
    clear: clear,
    forgetGroup: forgetGroup,
    loadGroup: loadGroup,
    pushToFrame: pushToFrame,
    bindUi: bindUi,
    current: function () { return payload; }
  };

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
