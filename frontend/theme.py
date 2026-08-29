from __future__ import annotations

import gradio as gr

HEAD = """
<script>
(function () {
  var KEY = 'paeSid';
  var RE = /^[a-f0-9]{32}$/;
  function makeSid() {
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      out += bytes[i].toString(16).padStart(2, '0');
    }
    return out;
  }
  function readSid() {
    try {
      var s = sessionStorage.getItem(KEY) || '';
      if (!RE.test(s)) {
        s = makeSid();
        sessionStorage.setItem(KEY, s);
      }
      window.__paeSid = s;
      return s;
    } catch (e) {
      window.__paeSid = window.__paeSid || makeSid();
      return window.__paeSid;
    }
  }
  window.paeReadSid = readSid;
  window.paeWriteSid = function (sid) {
    if (!RE.test(sid || '')) return;
    try { sessionStorage.setItem(KEY, sid); } catch (e) {}
    window.__paeSid = sid;
  };
  readSid();
})();
window.paeGo = function(page) {
  const main = document.getElementById('pae-main');
  if (main) {
    main.classList.add('is-leaving');
    window.clearTimeout(window.__paeLeaveTimer);
    window.__paeLeaveTimer = window.setTimeout(function() {
      main.classList.remove('is-leaving');
    }, 260);
  }
  ['nav-home','nav-cluster','nav-card'].forEach(function(id) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('is-active', id === 'nav-' + page);
  });
};
(function () {
  function mb(n) {
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function bar() {
    var el = document.getElementById('pae-xfer');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'pae-xfer';
    el.innerHTML = '<div class="pae-xfer-card"><div class="pae-xfer-row"><span class="pae-xfer-text">正在上传</span><span class="pae-xfer-pct">0%</span></div><div class="pae-xfer-track"><div class="pae-xfer-fill"></div></div><div class="pae-xfer-sub"></div></div>';
    document.body.appendChild(el);
    return el;
  }
  window.paeXferShow = function (frac, loaded, total, label) {
    var el = bar();
    el.classList.add('is-on');
    frac = Math.max(0, Math.min(1, frac || 0));
    var pct = Math.round(frac * 100);
    el.querySelector('.pae-xfer-fill').style.width = pct + '%';
    el.querySelector('.pae-xfer-pct').textContent = pct + '%';
    el.querySelector('.pae-xfer-text').textContent = label || '正在上传文件';
    el.querySelector('.pae-xfer-sub').textContent = total ? (mb(loaded) + ' / ' + mb(total)) : '';
  };
  window.paeXferHide = function () {
    var el = document.getElementById('pae-xfer');
    if (el) el.classList.remove('is-on');
  };
  var origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    init = init || {};
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var method = (init.method || (input && input.method) || 'GET').toUpperCase();
    var body = init.body;
    var isUpload = method === 'POST' && body && typeof FormData !== 'undefined' && body instanceof FormData && /\\/upload(\\?|$)/i.test(url);
    if (!isUpload) return origFetch(input, init);
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      xhr.withCredentials = init.credentials !== 'omit';
      if (init.headers) {
        var h = init.headers;
        var skip = /^(content-type|content-length)$/i;
        if (typeof h.forEach === 'function') {
          h.forEach(function (v, k) { if (!skip.test(k)) xhr.setRequestHeader(k, v); });
        } else {
          Object.keys(h).forEach(function (k) { if (!skip.test(k)) xhr.setRequestHeader(k, h[k]); });
        }
      }
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable) window.paeXferShow(e.loaded / e.total, e.loaded, e.total, '正在上传到工作台');
      };
      xhr.onload = function () {
        window.paeXferHide();
        var headers = new Headers();
        xhr.getAllResponseHeaders().trim().split(/\\r?\\n/).forEach(function (line) {
          var i = line.indexOf(':');
          if (i > 0) headers.append(line.slice(0, i).trim(), line.slice(i + 1).trim());
        });
        resolve(new Response(xhr.responseText, { status: xhr.status, statusText: xhr.statusText, headers: headers }));
      };
      xhr.onerror = function () { window.paeXferHide(); reject(new TypeError('Network error')); };
      xhr.onabort = function () { window.paeXferHide(); reject(new DOMException('Aborted', 'AbortError')); };
      xhr.send(body);
    });
  };
})();
</script>
"""

CUSTOM_CSS = """
:root {
  --pae-bg: #070b14;
  --pae-panel: #101827;
  --pae-card: #151d2e;
  --pae-line: rgba(148, 163, 184, 0.16);
  --pae-text: #e8eef8;
  --pae-muted: #8b9bb4;
  --pae-accent: #34d399;
  --pae-accent-2: #60a5fa;
}

html, body, .gradio-container, .main {
  background: var(--pae-bg) !important;
  color: var(--pae-text) !important;
  font-family: "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif !important;
}

.gradio-container, .gradio-container .contain, .app, .main {
  width: 100% !important;
  max-width: 1440px !important;
  margin: 0 auto !important;
}

.gradio-container {
  padding: 18px 20px 32px !important;
}

footer, .footer, .built-with { display: none !important; }

#pae-shell {
  width: 100% !important;
  max-width: 100% !important;
  gap: 18px !important;
  align-items: stretch !important;
  flex-wrap: nowrap !important;
}

#pae-nav {
  background:
    radial-gradient(1200px 280px at -20% -10%, rgba(52, 211, 153, 0.12), transparent 50%),
    linear-gradient(180deg, #121a2b 0%, #0c1320 100%);
  border: 1px solid var(--pae-line);
  border-radius: 22px;
  padding: 22px 16px 18px !important;
  flex: 0 0 240px !important;
  width: 240px !important;
  min-width: 240px !important;
  max-width: 240px !important;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.28);
}

#pae-nav .nav-brand {
  padding: 4px 8px 18px;
  border-bottom: 1px solid var(--pae-line);
  margin-bottom: 14px;
}

#pae-main {
  flex: 1 1 auto !important;
  width: 100% !important;
  min-width: 0 !important;
  max-width: 100% !important;
  min-height: 82vh;
  background: linear-gradient(180deg, rgba(21, 29, 46, 0.72), rgba(12, 19, 32, 0.55));
  border: 1px solid var(--pae-line);
  border-radius: 22px;
  padding: 8px 18px 22px !important;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.22);
}

#pae-main > .hide,
#pae-main > .hidden {
  display: none !important;
}

.pae-page {
  width: 100% !important;
  max-width: 100% !important;
  flex: 1 1 auto !important;
}

#pae-main.is-leaving {
  opacity: 0.35;
  pointer-events: none;
}

#pae-main > div:not(.hide):not(.hidden) {
  width: 100% !important;
  max-width: 100% !important;
}

#pae-main .tabs,
#pae-main .tab-wrapper,
#pae-main .tabitem,
#pae-main .form,
#pae-main .block {
  width: 100% !important;
  max-width: 100% !important;
  overflow: visible !important;
}

.nav-btn button, #pae-nav button {
  width: 100% !important;
  justify-content: flex-start !important;
  border-radius: 12px !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  color: #c5d0e2 !important;
  font-weight: 600 !important;
  letter-spacing: 0.01em;
  box-shadow: none !important;
  transition: background 0.22s ease, color 0.22s ease, border-color 0.22s ease, transform 0.22s ease !important;
}

.nav-btn button:hover, #pae-nav button:hover {
  background: rgba(96, 165, 250, 0.1) !important;
  border-color: rgba(96, 165, 250, 0.18) !important;
  color: #fff !important;
  transform: translateX(3px);
}

#nav-home.is-active button,
#nav-cluster.is-active button,
#nav-card.is-active button {
  background: rgba(52, 211, 153, 0.14) !important;
  border-color: rgba(52, 211, 153, 0.3) !important;
  color: #ecfdf5 !important;
  transform: translateX(4px);
}

.ghost-btn button {
  background: rgba(148, 163, 184, 0.08) !important;
  border: 1px solid var(--pae-line) !important;
  color: #dbe4f3 !important;
  border-radius: 12px !important;
  transition: background 0.2s ease, border-color 0.2s ease, transform 0.2s ease !important;
}

.ghost-btn button:hover {
  transform: translateY(-1px);
}

button.primary, .primary button, .primary-btn button {
  background: linear-gradient(90deg, #2563eb 0%, #059669 100%) !important;
  border: none !important;
  color: #fff !important;
  border-radius: 12px !important;
  font-weight: 700 !important;
  box-shadow: 0 8px 24px rgba(5, 150, 105, 0.28) !important;
  transition: transform 0.2s ease, box-shadow 0.2s ease, filter 0.2s ease !important;
}

.primary-btn button:hover, button.primary:hover {
  transform: translateY(-1px);
  filter: brightness(1.06);
}

.action-btn button {
  background: #10b981 !important;
  border: 1px solid #34d399 !important;
  color: #042f2e !important;
  border-radius: 12px !important;
  font-weight: 800 !important;
  box-shadow: 0 8px 22px rgba(16, 185, 129, 0.28) !important;
  cursor: pointer !important;
  opacity: 1 !important;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease !important;
}
.action-btn button:hover:not(:disabled) {
  background: #34d399 !important;
  transform: translateY(-1px);
}
.action-btn button:disabled,
.action-btn button[disabled],
.action-btn.disabled button,
.action-btn .disabled button {
  background: #2a3548 !important;
  border: 1px solid #475569 !important;
  color: #8b9bb4 !important;
  box-shadow: none !important;
  cursor: not-allowed !important;
  filter: none !important;
  transform: none !important;
  opacity: 1 !important;
}

label, .block-info, .block-title {
  color: #c5d0e2 !important;
}

.md, .prose, .markdown {
  background: #151d2e !important;
  color: #c5d0e2 !important;
  border: 1px solid rgba(148, 163, 184, 0.16) !important;
  border-radius: 12px !important;
  padding: 12px 16px !important;
}

.md *, .prose *, .markdown * {
  color: #c5d0e2 !important;
}

.md code, .prose code, .markdown code {
  color: #93c5fd !important;
  background: #0b1220 !important;
}

.gr-group, .block, .form, .styler, .tabitem, .tab-wrapper {
  background: transparent !important;
  border-color: var(--pae-line) !important;
}

input, textarea, select {
  background: #0b1220 !important;
  color: #e8eef8 !important;
  border: 1px solid var(--pae-line) !important;
  border-radius: 12px !important;
}

input::placeholder, textarea::placeholder {
  color: #8b9bb4 !important;
  opacity: 1 !important;
}

.wrap, .wrap-inner {
  overflow: visible !important;
  color: #e8eef8 !important;
}

.options {
  left: auto !important;
  margin-left: 0 !important;
  box-sizing: border-box !important;
  background: #151d2e !important;
  color: #e8eef8 !important;
  border: 1px solid rgba(148, 163, 184, 0.28) !important;
}

.options .item, .options li {
  color: #e8eef8 !important;
}

.options .item:hover, .options .active {
  background: #243656 !important;
  color: #ffffff !important;
}

button:disabled, button[disabled] {
  color: #cbd5e1 !important;
  background: #1e293b !important;
  opacity: 0.75 !important;
}

/* Accordion: look like a real control, not white-on-white text */
button.label-wrap,
.accordion button.label-wrap,
.pae-fold button.label-wrap {
  display: flex !important;
  align-items: center !important;
  justify-content: space-between !important;
  width: 100% !important;
  margin: 6px 0 !important;
  padding: 12px 16px !important;
  background: #1a2740 !important;
  border: 1px solid rgba(96, 165, 250, 0.38) !important;
  border-radius: 12px !important;
  color: #dbeafe !important;
  font-weight: 700 !important;
  box-shadow: none !important;
  cursor: pointer !important;
}

button.label-wrap:hover,
.pae-fold button.label-wrap:hover {
  background: #243656 !important;
  border-color: #60a5fa !important;
  color: #dbeafe !important;
}

button.label-wrap.open,
.pae-fold button.label-wrap.open {
  background: rgba(52, 211, 153, 0.18) !important;
  border-color: rgba(52, 211, 153, 0.55) !important;
  color: #a7f3d0 !important;
}

button.label-wrap span,
button.label-wrap .icon {
  color: inherit !important;
  font-weight: 700 !important;
}

.pae-fold, .accordion {
  background: transparent !important;
  border: none !important;
}

.pae-hint {
  background: #151d2e;
  border: 1px solid rgba(148, 163, 184, 0.18);
  border-radius: 12px;
  padding: 14px 16px 12px;
  color: #c5d0e2;
  line-height: 1.65;
  font-size: 14px;
}
.pae-hint strong { color: #e2e8f0; }
.pae-hint code {
  color: #93c5fd;
  background: #0b1220;
  padding: 1px 6px;
  border-radius: 6px;
  font-size: 13px;
}
.pae-hint li { margin: 4px 0; }
.pae-hint p { color: #c5d0e2; margin: 8px 0 0; }

.upload-container, .file-preview, .or, [data-testid="file"] {
  color: #d7e2f0 !important;
  background: #0b1220 !important;
}

.checkbox-label, span.ml-2 {
  color: #e8eef8 !important;
}

.tab-nav, .tabs > div:first-child {
  background: rgba(11, 18, 32, 0.7) !important;
  border: 1px solid var(--pae-line) !important;
  border-radius: 14px !important;
  padding: 6px !important;
  gap: 6px !important;
}

.tab-nav button, .tabs button {
  border-radius: 10px !important;
  color: var(--pae-muted) !important;
  font-weight: 600 !important;
}

.tab-nav button.selected, .tabs button.selected {
  background: rgba(52, 211, 153, 0.14) !important;
  color: #ecfdf5 !important;
}

#pae-job-row {
  align-items: end !important;
  gap: 12px !important;
}

#pae-job-pick, #pae-job-pick .block, #pae-job-pick .form, #pae-job-pick .wrap {
  overflow: visible !important;
}

.page-hero { width: 100%; }
.page-hero h2, .page-hero h1 { margin: 0 !important; font-size: 30px !important; }
.page-hero p { max-width: none !important; }

#pae-xfer {
  display: none;
  position: fixed;
  left: 50%;
  bottom: 28px;
  transform: translateX(-50%);
  z-index: 9999;
  width: min(520px, calc(100vw - 32px));
  pointer-events: none;
}
#pae-xfer.is-on { display: block; }
.pae-xfer-card {
  background: #101827;
  border: 1px solid rgba(52, 211, 153, 0.35);
  border-radius: 16px;
  padding: 14px 16px 12px;
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
}
.pae-xfer-row, .pae-progress-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  color: #d1fae5;
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 8px;
}
.pae-xfer-pct, .pae-progress-pct { color: #34d399; font-variant-numeric: tabular-nums; }
.pae-xfer-sub { color: #8b9bb4; font-size: 12px; margin-top: 8px; }
.pae-xfer-track, .pae-progress-track {
  height: 10px;
  background: #0b1220;
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: 999px;
  overflow: hidden;
}
.pae-xfer-fill, .pae-progress-fill {
  height: 100%;
  width: 0;
  background: linear-gradient(90deg, #2563eb, #34d399);
  border-radius: 999px;
  transition: width 0.15s ease;
}
.pae-progress {
  background: #101827;
  border: 1px solid rgba(52, 211, 153, 0.28);
  border-radius: 14px;
  padding: 14px 16px 12px;
  margin: 8px 0;
}
.pae-progress-indet .pae-progress-fill {
  width: 36% !important;
  animation: pae-indet 1.1s ease-in-out infinite;
}
@keyframes pae-indet {
  0% { transform: translateX(-120%); }
  100% { transform: translateX(320%); }
}

.pae-result .html-container,
.pae-result .prose {
  overflow: visible !important;
  max-height: none !important;
}
.pae-report { margin-top: 4px; }
.pae-report-preview {
  position: relative;
  height: 420px;
  overflow: hidden;
  border-radius: 16px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background: #070b14;
}
.pae-report-wait {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #8b9bb4;
  font-size: 13px;
  z-index: 0;
}
.pae-report-frame {
  display: block;
  position: relative;
  z-index: 1;
  width: 100%;
  height: 1600px;
  border: 0;
  background: #0f172a;
  pointer-events: none;
}
.pae-report-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 88px;
  background: linear-gradient(transparent, #070b14);
  pointer-events: none;
}
.pae-report-more {
  margin-top: 8px;
  color: #93c5fd;
  font-size: 13px;
  font-weight: 700;
}
.pae-report-more summary { cursor: pointer; list-style: none; }
.pae-report-more summary::-webkit-details-marker { display: none; }
.pae-report:has(.pae-report-more[open]) .pae-report-preview {
  height: min(82vh, 1100px);
  overflow: auto;
}
.pae-report:has(.pae-report-more[open]) .pae-report-frame {
  height: 2400px;
  pointer-events: auto;
}
.pae-report:has(.pae-report-more[open]) .pae-report-fade { display: none; }

.pae-file .progress-bar,
.progress-bar {
  height: 10px !important;
  background: #0b1220 !important;
  border-radius: 999px !important;
  overflow: hidden !important;
}
.eta-bar, .progress-level {
  background: linear-gradient(90deg, #2563eb, #34d399) !important;
  height: 10px !important;
}
"""


def make_theme() -> gr.themes.Base:
    return gr.themes.Soft(
        primary_hue="emerald",
        secondary_hue="blue",
        neutral_hue="slate",
        font=["Microsoft YaHei", "PingFang SC", "Segoe UI", "sans-serif"],
        font_mono=["ui-monospace", "monospace"],
    ).set(
        body_background_fill="#070b14",
        body_text_color="#e8eef8",
        body_text_color_subdued="#9aa8bd",
        background_fill_primary="#101827",
        background_fill_secondary="#151d2e",
        border_color_primary="rgba(148,163,184,0.22)",
        block_background_fill="#101827",
        block_label_background_fill="#1a2740",
        block_label_text_color="#e8eef8",
        block_title_text_color="#e8eef8",
        block_title_background_fill="#1a2740",
        accordion_text_color="#dbeafe",
        input_background_fill="#0b1220",
        input_placeholder_color="#8b9bb4",
        button_primary_background_fill="linear-gradient(90deg, #2563eb 0%, #059669 100%)",
        button_primary_text_color="#ffffff",
        button_secondary_background_fill="#1e293b",
        button_secondary_text_color="#e2e8f0",
        checkbox_label_background_fill="#1a2740",
        checkbox_label_text_color="#e8eef8",
        checkbox_background_color="#0b1220",
        section_header_text_weight="700",
    )


NAV_BRAND = """
<div class="nav-brand">
  <div style="display:flex;align-items:center;gap:10px;">
    <div style="width:36px;height:36px;border-radius:11px;background:linear-gradient(135deg,#34d399,#60a5fa);display:flex;align-items:center;justify-content:center;font-weight:800;color:#062018;">P</div>
    <div>
      <div style="font-size:20px;font-weight:800;letter-spacing:0.04em;color:#6ee7b7;background:linear-gradient(90deg,#6ee7b7,#93c5fd);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;">PAE</div>
      <div style="font-size:12px;color:#8b9bb4;margin-top:2px;">昇腾性能分析平台</div>
    </div>
  </div>
</div>
"""

HOME_HERO = """
<div class="page-hero" style="padding:10px 4px 6px;">
  <div style="font-size:13px;color:#34d399;letter-spacing:0.14em;font-weight:700;">WORKSPACE</div>
  <h1 style="margin:8px 0 6px;font-weight:800;letter-spacing:-0.03em;">工作台</h1>
  <p style="color:#8b9bb4;margin:0 0 16px;line-height:1.6;">上传压缩包识别后生成报告。数据按浏览器会话隔离，别人看不到；原始包用完即删。本会话报告可回看，点「清除我的数据」会全部删除。</p>
  <div style="display:flex;gap:8px;flex-wrap:wrap;">
    <span style="background:#122033;border:1px solid rgba(52,211,153,0.25);color:#a7f3d0;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:600;">1 选数据</span>
    <span style="background:#122033;border:1px solid rgba(96,165,250,0.25);color:#bfdbfe;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:600;">2 识别确认</span>
    <span style="background:#122033;border:1px solid rgba(251,191,36,0.25);color:#fde68a;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:600;">3 出报告</span>
  </div>
</div>
"""

CLUSTER_HERO = """
<div class="page-hero" style="padding:10px 4px 4px;">
  <div style="font-size:13px;color:#60a5fa;letter-spacing:0.14em;font-weight:700;">CLUSTER</div>
  <h1 style="margin:8px 0 6px;font-weight:800;">集群分析</h1>
  <p style="color:#8b9bb4;margin:0;line-height:1.6;">上传 <code style="color:#93c5fd;">cluster_analysis_output</code> 压缩包。单集群全景，或把<strong style="color:#34d399;">基准（正常）</strong>和<strong style="color:#f87171;">对比（异常）</strong>并排放在一起。差值 = 对比 − 基准。</p>
</div>
"""

CARD_HERO = """
<div class="page-hero" style="padding:10px 4px 4px;">
  <div style="font-size:13px;color:#c4b5fd;letter-spacing:0.14em;font-weight:700;">RANK</div>
  <h1 style="margin:8px 0 6px;font-weight:800;">单卡分析</h1>
  <p style="color:#8b9bb4;margin:0;line-height:1.6;">上传 <code style="color:#93c5fd;">*_ascend_pt</code> / <code style="color:#93c5fd;">PROF_*</code> 压缩包。左侧基准 Rank，右侧对比 Rank。</p>
</div>
"""
