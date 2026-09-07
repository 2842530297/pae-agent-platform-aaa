from __future__ import annotations

import gradio as gr

HEAD = """
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,600;0,9..40,700&family=Noto+Sans+SC:wght@400;500;600;700&display=swap" rel="stylesheet">
<script>
(function () {
  var THEME_KEY = 'paeTheme';
  function theme() {
    try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; }
    catch (e) { return 'dark'; }
  }
  function label(t) { return t === 'light' ? '切换深色' : '切换浅色'; }
  var SUN = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 14.3A8.5 8.5 0 1 1 9.7 3 7 7 0 0 0 21 14.3z"/></svg>';
  function paint(t) {
    var dark = t === 'dark';
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.style.colorScheme = t;
    document.documentElement.classList.toggle('dark', dark);
    if (document.body) {
      document.body.setAttribute('data-theme', t);
      document.body.classList.toggle('dark', dark);
    }
    document.querySelectorAll('.gradio-container, .gradio-app, .app').forEach(function (el) {
      el.classList.toggle('dark', dark);
    });
    var wrap = document.getElementById('pae-theme-toggle');
    var btn = wrap && wrap.querySelector('button');
    if (btn) {
      btn.setAttribute('aria-label', label(t));
      btn.setAttribute('title', label(t));
      if (btn.getAttribute('data-pae-icon') !== t || !btn.querySelector('svg')) {
        btn.setAttribute('data-pae-icon', t);
        btn.innerHTML = t === 'light' ? MOON : SUN;
      }
    }
  }
  window.paeApplyTheme = paint;
  window.paeToggleTheme = function () {
    var next = theme() === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    paint(next);
  };
  paint(theme());
  document.addEventListener('DOMContentLoaded', function () { paint(theme()); watchToggle(); watchDark(); });
  window.addEventListener('load', function () { paint(theme()); watchToggle(); watchDark(); });
  var mo;
  function watchToggle() {
    var wrap = document.getElementById('pae-theme-toggle');
    if (!wrap || wrap.getAttribute('data-pae-watched')) return;
    wrap.setAttribute('data-pae-watched', '1');
    mo = new MutationObserver(function () { paint(theme()); });
    mo.observe(wrap, { childList: true, subtree: true });
  }
  function watchDark() {
    if (document.documentElement.getAttribute('data-pae-dark-watched')) return;
    document.documentElement.setAttribute('data-pae-dark-watched', '1');
    new MutationObserver(function () {
      var t = theme();
      var want = t === 'dark';
      if (document.documentElement.classList.contains('dark') !== want) paint(t);
      var app = document.querySelector('.gradio-container');
      if (app && app.classList.contains('dark') !== want) paint(t);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'], subtree: true });
  }
})();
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
window.__paePage = window.__paePage || 'home';
window.paeMarkNav = function(page) {
  page = page || window.__paePage || 'home';
  window.__paePage = page;
  ['nav-home','nav-cluster-analysis','nav-profiling-ai','nav-compare-analyzer','nav-ascend-dump-analyzer','nav-ibmc_analyzer','nav-kv-cache'].forEach(function(id) {
    var el = document.getElementById(id);
    if (!el) return;
    var on = id === 'nav-' + page;
    el.classList.toggle('is-active', on);
    var btn = (el.matches && el.matches('button')) ? el : el.querySelector('button');
    if (btn) {
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-current', on ? 'page' : 'false');
    }
  });
};
window.paeGo = function(page) {
  const main = document.getElementById('pae-main');
  if (main) {
    main.classList.add('is-leaving');
    window.clearTimeout(window.__paeLeaveTimer);
    window.__paeLeaveTimer = window.setTimeout(function() {
      main.classList.remove('is-leaving');
    }, 260);
  }
  window.paeMarkNav(page);
};
function paeWatchNav() {
  var nav = document.getElementById('pae-nav');
  if (!nav || nav.getAttribute('data-pae-nav-watched')) return;
  nav.setAttribute('data-pae-nav-watched', '1');
  new MutationObserver(function () { window.paeMarkNav(window.__paePage); }).observe(nav, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class']
  });
}
window.addEventListener('load', function () {
  window.paeMarkNav(window.__paePage || 'home');
  paeWatchNav();
  var hash = (location.hash || '').replace(/^#/, '');
  if (hash === 'profiling-ai') {
    window.location.replace('/profiling-ai/');
    return;
  }
  if (hash && hash !== 'home') {
    window.setTimeout(function () {
      var nav = document.getElementById('nav-' + hash);
      var btn = nav && (nav.matches && nav.matches('button') ? nav : nav.querySelector('button'));
      if (btn) btn.click();
    }, 600);
  }
});
document.addEventListener('DOMContentLoaded', paeWatchNav);
(function () {
  function openSkillCard(card) {
    var page = card.getAttribute('data-page');
    if (!page) return;
    if (page === 'profiling-ai') {
      window.location.href = '/profiling-ai/';
      return;
    }
    var nav = document.getElementById('nav-' + page);
    var btn = nav && (nav.matches && nav.matches('button') ? nav : nav.querySelector('button'));
    if (btn) btn.click();
  }
  document.addEventListener('click', function (e) {
    var card = e.target.closest && e.target.closest('.pae-agent-card[data-page]');
    if (card) openSkillCard(card);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var card = e.target.closest && e.target.closest('.pae-agent-card[data-page]');
    if (!card) return;
    e.preventDefault();
    openSkillCard(card);
  });
})();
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
(function () {
  var EMPTY = '选择一条本会话已完成的任务，再点右侧打开报告';
  function root() { return document.getElementById('pae-job-pick'); }
  function tipFor(input) {
    var v = ((input && input.value) || '').trim();
    return v || EMPTY;
  }
  function pinOptions() {}
  function paint() {
    var el = root();
    if (!el) return;
    el.setAttribute('data-tip', EMPTY);
    var wrap = el.querySelector('.wrap');
    var input = el.querySelector('input');
    var text = tipFor(input);
    if (wrap) wrap.setAttribute('data-tip', text);
    if (input) {
      input.setAttribute('title', text);
      input.setAttribute('placeholder', '选择一条已完成的任务');
    }
    el.querySelectorAll('.options .item, .options li, [role="option"]').forEach(function (item) {
      var t = (item.textContent || '').replace(/\\s+/g, ' ').trim();
      if (t) item.setAttribute('title', t);
    });
    pinOptions();
  }
  function boot() {
    paint();
    var el = root();
    if (!el || el.getAttribute('data-pae-tip')) return;
    el.setAttribute('data-pae-tip', '1');
    el.addEventListener('mouseover', paint);
    el.addEventListener('focusin', function () { paint(); requestAnimationFrame(pinOptions); });
    window.addEventListener('resize', pinOptions);
    window.addEventListener('scroll', pinOptions, true);
    new MutationObserver(function () { paint(); requestAnimationFrame(pinOptions); })
      .observe(el, { childList: true, subtree: true, characterData: true });
    if (document.body) {
      new MutationObserver(function () { requestAnimationFrame(pinOptions); })
        .observe(document.body, { childList: true, subtree: true });
    }
  }
  document.addEventListener('DOMContentLoaded', boot);
  window.addEventListener('load', boot);
})();
</script>
"""

CUSTOM_CSS = """
:root, html[data-theme="dark"] {
  color-scheme: dark;
  --pae-bg: #070b14;
  --pae-panel: #101827;
  --pae-card: #151d2e;
  --pae-nav-bg: linear-gradient(180deg, #121a2b 0%, #0c1320 100%);
  --pae-main-bg: linear-gradient(180deg, rgba(21, 29, 46, 0.72), rgba(12, 19, 32, 0.55));
  --pae-line: rgba(148, 163, 184, 0.16);
  --pae-text: #e8eef8;
  --pae-muted: #8b9bb4;
  --pae-soft: #c5d0e2;
  --pae-accent: #34d399;
  --pae-accent-2: #6ee7b7;
  --pae-btn: #10b981;
  --pae-btn-text: #042f2e;
  --pae-btn-hover: #34d399;
  --pae-btn-off: #2a3548;
  --pae-btn-off-text: #8b9bb4;
  --pae-btn-off-line: #475569;
  --pae-input: #0b1220;
  --pae-code: #93c5fd;
  --pae-shadow: 0 20px 50px rgba(0, 0, 0, 0.28);
  --pae-danger: #f87171;
  --pae-danger-bg: rgba(248, 113, 113, 0.12);
  --pae-ok-bg: rgba(52, 211, 153, 0.14);
  --pae-fold: #1a2740;
  --pae-fold-line: rgba(52, 211, 153, 0.35);
  --pae-warn: #fde68a;
  --pae-file-bg: rgba(11, 18, 32, 0.85);
  --pae-tab-bg: rgba(11, 18, 32, 0.7);
  --pae-preview-bg: #070b14;
  --pae-preview-frame: #0f172a;
  --pae-step-bg: #122033;
  --pae-step-text: #a7f3d0;
  --pae-xfer-text: #d1fae5;
  --pae-kpi-0: #34d399;
  --pae-kpi-1: #60a5fa;
  --pae-kpi-2: #fbbf24;
  --pae-kpi-3: #c4b5fd;
  --pae-kpi-4: #f87171;
  --pae-kpi-5: #22d3ee;
  --pae-soon: #fbbf24;
  --pae-chip-bg: #0b1220;
  --pae-miss-bg: #1c1010;
  --pae-miss-text: #fca5a5;
  --pae-logo: #6ee7b7;
  --pae-theme-btn-bg: rgba(226, 232, 240, 0.12);
  --pae-theme-btn-text: #c5d0e2;
  --pae-glow-a: rgba(52, 211, 153, 0.12);
  --pae-glow-b: rgba(96, 165, 250, 0.08);
  --pae-card-lift: 0 16px 40px rgba(0, 0, 0, 0.32);
  --pae-skill-cluster: #34d399;
  --pae-skill-compare: #60a5fa;
  --pae-skill-dump: #c4b5fd;
  --pae-skill-ibmc: #22d3ee;
  --pae-skill-prof: #fb7185;
  --pae-skill-kv: #fbbf24;
}

html[data-theme="light"] {
  color-scheme: light;
  --pae-bg: #f3f5f8;
  --pae-panel: #ffffff;
  --pae-card: #ffffff;
  --pae-nav-bg: linear-gradient(180deg, #ffffff 0%, #f7f9fc 100%);
  --pae-main-bg: linear-gradient(180deg, #ffffff, #f8fafc);
  --pae-line: rgba(15, 23, 42, 0.10);
  --pae-text: #0f172a;
  --pae-muted: #64748b;
  --pae-soft: #334155;
  --pae-accent: #059669;
  --pae-accent-2: #047857;
  --pae-btn: #059669;
  --pae-btn-text: #ffffff;
  --pae-btn-hover: #047857;
  --pae-btn-off: #e2e8f0;
  --pae-btn-off-text: #94a3b8;
  --pae-btn-off-line: #cbd5e1;
  --pae-input: #ffffff;
  --pae-code: #2563eb;
  --pae-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
  --pae-danger: #dc2626;
  --pae-danger-bg: rgba(220, 38, 38, 0.08);
  --pae-ok-bg: rgba(5, 150, 105, 0.12);
  --pae-fold: #f8fafc;
  --pae-fold-line: rgba(5, 150, 105, 0.35);
  --pae-warn: #b45309;
  --pae-file-bg: #f8fafc;
  --pae-tab-bg: #f1f5f9;
  --pae-preview-bg: #eef2f6;
  --pae-preview-frame: #ffffff;
  --pae-step-bg: #ecfdf5;
  --pae-step-text: #047857;
  --pae-xfer-text: #065f46;
  --pae-kpi-0: #059669;
  --pae-kpi-1: #2563eb;
  --pae-kpi-2: #d97706;
  --pae-kpi-3: #7c3aed;
  --pae-kpi-4: #dc2626;
  --pae-kpi-5: #0891b2;
  --pae-soon: #d97706;
  --pae-chip-bg: #f1f5f9;
  --pae-miss-bg: #fef2f2;
  --pae-miss-text: #b91c1c;
  --pae-logo: #047857;
  --pae-theme-btn-bg: #f8fafc;
  --pae-theme-btn-text: #64748b;
  --pae-glow-a: rgba(5, 150, 105, 0.10);
  --pae-glow-b: rgba(37, 99, 235, 0.07);
  --pae-card-lift: 0 14px 36px rgba(15, 23, 42, 0.10);
  --pae-skill-cluster: #059669;
  --pae-skill-compare: #2563eb;
  --pae-skill-dump: #7c3aed;
  --pae-skill-ibmc: #0891b2;
  --pae-skill-prof: #e11d48;
  --pae-skill-kv: #d97706;
  --body-background-fill: #f3f5f8;
  --body-text-color: #0f172a;
  --body-text-color-subdued: #64748b;
  --background-fill-primary: #ffffff;
  --background-fill-secondary: #f8fafc;
  --border-color-primary: rgba(15, 23, 42, 0.12);
  --block-background-fill: #ffffff;
  --block-label-background-fill: #f8fafc;
  --block-label-text-color: #0f172a;
  --block-title-text-color: #0f172a;
  --block-title-background-fill: #f8fafc;
  --input-background-fill: #ffffff;
  --input-placeholder-color: #64748b;
  --button-primary-background-fill: #059669;
  --button-primary-text-color: #ffffff;
  --button-primary-background-fill-hover: #047857;
  --button-secondary-background-fill: #f1f5f9;
  --button-secondary-text-color: #0f172a;
  --checkbox-label-background-fill: #f8fafc;
  --checkbox-label-text-color: #0f172a;
  --checkbox-background-color: #ffffff;
  --color-accent: #059669;
  --color-accent-soft: rgba(5, 150, 105, 0.12);
}

html, body, .gradio-container, .main {
  background:
    radial-gradient(1100px 520px at 6% -8%, var(--pae-glow-a), transparent 58%),
    radial-gradient(900px 480px at 108% 0%, var(--pae-glow-b), transparent 52%),
    var(--pae-bg) !important;
  color: var(--pae-text) !important;
  font-family: "DM Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif !important;
}

* {
  scrollbar-width: thin;
  scrollbar-color: rgba(148, 163, 184, 0.35) transparent;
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
  position: sticky;
  top: 18px;
  align-self: flex-start;
  max-height: calc(100vh - 36px);
  overflow-y: auto;
  background: var(--pae-nav-bg);
  border: 1px solid var(--pae-line);
  border-radius: 22px;
  padding: 22px 14px 16px !important;
  flex: 0 0 248px !important;
  width: 248px !important;
  min-width: 248px !important;
  max-width: 248px !important;
  box-shadow: var(--pae-shadow);
}

#pae-nav .nav-brand {
  padding: 4px 8px 18px;
  border-bottom: 1px solid var(--pae-line);
  margin-bottom: 14px;
}

#pae-nav .nav-section-wrap {
  margin: 0 !important;
  padding: 0 !important;
  min-height: 0 !important;
  border: none !important;
  background: transparent !important;
  box-shadow: none !important;
}
#pae-nav .nav-section-wrap .html-container,
#pae-nav .nav-section-wrap .prose,
#pae-nav .nav-section-wrap p {
  margin: 0 !important;
  padding: 0 !important;
}
#pae-nav .nav-section {
  display: block;
  height: 1px;
  margin: 14px 6px 12px;
  padding: 0;
  background: var(--pae-line);
  font-size: 0;
}

#pae-main {
  position: relative !important;
  flex: 1 1 auto !important;
  width: 100% !important;
  min-width: 0 !important;
  max-width: 100% !important;
  min-height: 82vh;
  background: var(--pae-main-bg);
  border: 1px solid var(--pae-line);
  border-radius: 22px;
  padding: 8px 18px 22px !important;
  box-shadow: var(--pae-shadow);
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

#pae-main > div:not(.hide):not(.hidden):not(#pae-topbar) {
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

.nav-btn button, #pae-nav .nav-btn button {
  display: flex !important;
  position: relative !important;
  width: 100% !important;
  justify-content: flex-start !important;
  align-items: center !important;
  gap: 14px !important;
  border-radius: 12px !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  color: var(--pae-soft) !important;
  font-weight: 600 !important;
  letter-spacing: 0.02em;
  box-shadow: none !important;
  min-height: 46px !important;
  padding: 0 12px 0 8px !important;
  white-space: nowrap !important;
  transition: background 0.22s ease, color 0.22s ease, border-color 0.22s ease, box-shadow 0.22s ease, transform 0.22s ease !important;
}
#pae-nav .nav-btn button::before {
  content: "";
  display: block;
  box-sizing: border-box;
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  margin-right: 2px;
  border-radius: 9px;
  border: 1px solid var(--pae-line);
  background: var(--pae-input);
  opacity: 1;
}
#pae-nav .nav-btn button::after {
  content: "";
  position: absolute;
  left: 8px;
  top: 50%;
  width: 32px;
  height: 32px;
  transform: translateY(-50%);
  pointer-events: none;
  background-color: var(--pae-muted);
  -webkit-mask: var(--pae-nav-icon) center / 16px 16px no-repeat;
  mask: var(--pae-nav-icon) center / 16px 16px no-repeat;
  opacity: 1;
}
#pae-nav #nav-home {
  --pae-nav-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z'/%3E%3C/svg%3E");
  margin-bottom: 4px;
}
#pae-nav #nav-cluster-analysis {
  --pae-nav-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='3' width='8' height='8' rx='1.5'/%3E%3Crect x='13' y='3' width='8' height='8' rx='1.5'/%3E%3Crect x='3' y='13' width='8' height='8' rx='1.5'/%3E%3Crect x='13' y='13' width='8' height='8' rx='1.5'/%3E%3C/svg%3E");
}
#pae-nav #nav-profiling-ai {
  --pae-nav-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 14h3l2.5-8 3 16 2.5-8H20'/%3E%3C/svg%3E");
}
#pae-nav #nav-compare-analyzer {
  --pae-nav-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M8 17 4 13l4-4'/%3E%3Cpath d='M4 13h16'/%3E%3Cpath d='M16 7l4 4-4 4'/%3E%3C/svg%3E");
}
#pae-nav #nav-ascend-dump-analyzer {
  --pae-nav-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z'/%3E%3Cpath d='M14 3v5h5'/%3E%3Cpath d='M8 13h8M8 17h5'/%3E%3C/svg%3E");
}
#pae-nav #nav-ibmc_analyzer {
  --pae-nav-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='6' y='6' width='12' height='12' rx='1.5'/%3E%3Cpath d='M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4'/%3E%3C/svg%3E");
}
#pae-nav #nav-kv-cache {
  --pae-nav-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cellipse cx='12' cy='6' rx='7' ry='3'/%3E%3Cpath d='M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6'/%3E%3Cpath d='M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6'/%3E%3C/svg%3E");
}

.nav-btn button:hover, #pae-nav .nav-btn button:hover {
  background: var(--pae-input) !important;
  border-color: var(--pae-line) !important;
  color: var(--pae-text) !important;
  transform: translateX(3px);
}
#pae-nav .nav-btn button:hover::after {
  background-color: var(--pae-text);
}

#pae-nav .nav-btn.is-active button,
#pae-nav .is-active > button,
#pae-nav button.is-active,
#nav-home.is-active button,
#nav-cluster-analysis.is-active button,
#nav-profiling-ai.is-active button,
#nav-compare-analyzer.is-active button,
#nav-ascend-dump-analyzer.is-active button,
#nav-ibmc_analyzer.is-active button,
#nav-kv-cache.is-active button,
#nav-home.is-active,
#nav-cluster-analysis.is-active,
#nav-profiling-ai.is-active,
#nav-compare-analyzer.is-active,
#nav-ascend-dump-analyzer.is-active,
#nav-ibmc_analyzer.is-active,
#nav-kv-cache.is-active {
  background: var(--pae-ok-bg) !important;
  border-color: var(--pae-accent) !important;
  color: var(--pae-accent) !important;
  box-shadow: inset 3px 0 0 var(--pae-accent) !important;
  transform: none !important;
  font-weight: 700 !important;
}

#pae-nav .nav-btn.is-active button:hover,
#pae-nav .is-active > button:hover,
#pae-nav button.is-active:hover {
  background: var(--pae-ok-bg) !important;
  border-color: var(--pae-accent) !important;
  color: var(--pae-accent-2) !important;
  transform: none !important;
}

#pae-nav .nav-btn.is-active button::before,
#pae-nav button.is-active::before {
  background: var(--pae-ok-bg);
  border-color: color-mix(in srgb, var(--pae-accent) 45%, var(--pae-line));
  opacity: 1;
}
#pae-nav .nav-btn.is-active button::after,
#pae-nav button.is-active::after {
  background-color: var(--pae-accent);
}

.nav-note {
  margin-top: 18px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--pae-input);
  border: 1px solid var(--pae-line);
  color: var(--pae-muted);
  font-size: 12px;
  line-height: 1.55;
}

.pae-toolbar {
  display: flex !important;
  flex-wrap: nowrap !important;
  align-items: stretch !important;
  gap: 10px !important;
  margin: 10px 0 4px !important;
  width: 100% !important;
  grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
}
.pae-toolbar > *,
.pae-toolbar > div,
.pae-toolbar .form,
.pae-toolbar .block,
.pae-toolbar .styler {
  flex: 1 1 0 !important;
  min-width: 0 !important;
  width: auto !important;
  max-width: none !important;
}
.pae-toolbar button {
  width: 100% !important;
  min-height: 44px !important;
  font-weight: 700 !important;
  box-sizing: border-box !important;
}

.ghost-btn button, .link-btn button {
  background: transparent !important;
  border: 1px solid var(--pae-line) !important;
  color: var(--pae-text) !important;
  border-radius: 12px !important;
  box-shadow: none !important;
  transition: background 0.2s ease, border-color 0.2s ease, transform 0.2s ease !important;
}
.ghost-btn button:hover, .link-btn button:hover {
  background: var(--pae-ok-bg) !important;
  border-color: var(--pae-fold-line) !important;
  transform: translateY(-1px);
}
.link-btn button {
  background: transparent !important;
  color: var(--pae-accent) !important;
  border-color: transparent !important;
  justify-content: flex-start !important;
  min-height: 36px !important;
  padding: 0 4px !important;
  font-weight: 600 !important;
}
.link-btn button:hover {
  color: var(--pae-accent-2) !important;
  background: var(--pae-ok-bg) !important;
  transform: none;
}

.tool-btn button,
button.primary, .primary button, .primary-btn button {
  background: var(--pae-btn) !important;
  border: 1px solid var(--pae-btn-hover) !important;
  color: var(--pae-btn-text) !important;
  border-radius: 12px !important;
  font-weight: 800 !important;
  box-shadow: none !important;
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.2s ease !important;
}
.tool-btn button:hover, .primary-btn button:hover, button.primary:hover {
  background: var(--pae-btn-hover) !important;
  transform: translateY(-1px);
  filter: none;
}

.danger-btn button {
  background: var(--pae-danger-bg) !important;
  border: 1px solid var(--pae-danger) !important;
  color: var(--pae-danger) !important;
  border-radius: 12px !important;
  font-weight: 700 !important;
  box-shadow: none !important;
}
.danger-btn button:hover {
  background: var(--pae-danger) !important;
  color: #fff !important;
}

#pae-main .action-btn button,
.action-btn button {
  background: var(--pae-btn) !important;
  border: 1px solid var(--pae-btn-hover) !important;
  color: var(--pae-btn-text) !important;
  border-radius: 12px !important;
  font-weight: 800 !important;
  box-shadow: none !important;
  cursor: pointer !important;
  opacity: 1 !important;
  min-height: 44px !important;
}
#pae-main .action-btn button:hover:not(:disabled),
.action-btn button:hover:not(:disabled) {
  background: var(--pae-btn-hover) !important;
  transform: translateY(-1px);
}
#pae-main .action-btn button:disabled,
#pae-main .action-btn button[disabled],
.action-btn button:disabled,
.action-btn button[disabled],
.action-btn.disabled button,
.action-btn .disabled button {
  background: var(--pae-btn-off) !important;
  border: 1px solid var(--pae-btn-off-line) !important;
  color: var(--pae-btn-off-text) !important;
  box-shadow: none !important;
  cursor: not-allowed !important;
  filter: none !important;
  transform: none !important;
  opacity: 1 !important;
}

label, .block-info, .block-title {
  color: var(--pae-soft) !important;
}

.md, .prose, .markdown {
  background: var(--pae-card) !important;
  color: var(--pae-soft) !important;
  border: 1px solid var(--pae-line) !important;
  border-radius: 12px !important;
  padding: 12px 16px !important;
}

.md code, .prose code, .markdown code {
  color: var(--pae-code) !important;
  background: var(--pae-input) !important;
}

.html-container {
  background: transparent !important;
  border: none !important;
  padding: 0 !important;
  color: var(--pae-text) !important;
}

.gr-group, .block, .form, .styler, .tabitem, .tab-wrapper {
  background: transparent !important;
  border-color: var(--pae-line) !important;
}

input, textarea, select {
  background: var(--pae-input) !important;
  color: var(--pae-text) !important;
  border: 1px solid var(--pae-line) !important;
  border-radius: 12px !important;
}

input::placeholder, textarea::placeholder {
  color: var(--pae-muted) !important;
  opacity: 1 !important;
}

.wrap, .wrap-inner {
  overflow: visible !important;
  color: var(--pae-text) !important;
}

.options {
  margin-left: 0 !important;
  box-sizing: border-box !important;
  background: var(--pae-card) !important;
  color: var(--pae-text) !important;
  border: 1px solid var(--pae-line) !important;
  min-width: 0 !important;
}

.options .item, .options li {
  color: var(--pae-text) !important;
}

.options .item:hover, .options .active {
  background: var(--pae-ok-bg) !important;
  color: var(--pae-text) !important;
}

button:disabled, button[disabled] {
  color: var(--pae-btn-off-text) !important;
  background: var(--pae-btn-off) !important;
  border-color: var(--pae-btn-off-line) !important;
  opacity: 1 !important;
  box-shadow: none !important;
}

button.label-wrap,
.accordion button.label-wrap,
.pae-fold button.label-wrap {
  display: flex !important;
  align-items: center !important;
  justify-content: space-between !important;
  width: 100% !important;
  margin: 6px 0 !important;
  padding: 12px 16px !important;
  background: var(--pae-fold) !important;
  border: 1px solid var(--pae-fold-line) !important;
  border-radius: 12px !important;
  color: var(--pae-text) !important;
  font-weight: 700 !important;
  box-shadow: none !important;
  cursor: pointer !important;
}

button.label-wrap:hover,
.pae-fold button.label-wrap:hover {
  background: var(--pae-ok-bg) !important;
  border-color: var(--pae-accent) !important;
  color: var(--pae-text) !important;
}

button.label-wrap.open,
.pae-fold button.label-wrap.open {
  background: var(--pae-ok-bg) !important;
  border-color: var(--pae-accent) !important;
  color: var(--pae-accent-2) !important;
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

#pae-topbar {
  position: absolute !important;
  top: 8px;
  right: 4px;
  z-index: 40;
  width: auto !important;
  max-width: max-content !important;
  margin: 0 !important;
  padding: 0 !important;
  min-height: 0 !important;
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  overflow: visible !important;
}
#pae-topbar,
#pae-topbar > div,
#pae-topbar .form,
#pae-topbar .block,
#pae-topbar .wrap {
  flex: 0 0 auto !important;
  width: auto !important;
  max-width: none !important;
  min-width: 0 !important;
  background: transparent !important;
  border: none !important;
  padding: 0 !important;
  margin: 0 !important;
}
#pae-theme-toggle {
  width: 32px !important;
  min-width: 32px !important;
  margin: 0 !important;
}
#pae-theme-toggle button {
  width: 32px !important;
  min-width: 32px !important;
  max-width: 32px !important;
  min-height: 32px !important;
  height: 32px !important;
  padding: 0 !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  border-radius: 999px !important;
  border: 1px solid var(--pae-line) !important;
  background: var(--pae-theme-btn-bg) !important;
  color: var(--pae-theme-btn-text) !important;
  font-size: 0 !important;
  line-height: 0 !important;
  box-shadow: none !important;
  opacity: 0.92;
}
#pae-theme-toggle button svg {
  width: 16px;
  height: 16px;
  display: block;
  flex: 0 0 auto;
}
#pae-theme-toggle button:hover {
  background: var(--pae-ok-bg) !important;
  border-color: var(--pae-fold-line) !important;
  color: var(--pae-text) !important;
  opacity: 1;
}

.pae-hint {
  background: var(--pae-card);
  border: 1px solid var(--pae-line);
  border-radius: 12px;
  padding: 14px 16px 12px;
  color: var(--pae-soft);
  line-height: 1.65;
  font-size: 14px;
}
.pae-hint strong { color: var(--pae-text); }
.pae-hint code {
  color: var(--pae-code);
  background: var(--pae-chip-bg);
  padding: 1px 6px;
  border-radius: 6px;
  font-size: 13px;
}
.pae-hint li { margin: 4px 0; }
.pae-hint p { color: var(--pae-soft); margin: 8px 0 0; }

.upload-container, .file-preview, .or, [data-testid="file"], .pae-file .wrap {
  color: var(--pae-soft) !important;
  background: var(--pae-file-bg) !important;
}
.pae-file, .pae-file .block, .pae-file .wrap, .pae-file .upload-container {
  border: 1px dashed var(--pae-fold-line) !important;
  border-radius: 16px !important;
  background: var(--pae-file-bg) !important;
  min-height: 108px !important;
  transition: border-color 0.2s ease, background 0.2s ease !important;
}
.pae-file:hover .upload-container,
.pae-file .upload-container:hover {
  border-color: var(--pae-accent) !important;
  background: var(--pae-ok-bg) !important;
}

.checkbox-label, span.ml-2 {
  color: var(--pae-text) !important;
}

.tab-nav, .tabs > div:first-child {
  background: var(--pae-tab-bg) !important;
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
  background: var(--pae-ok-bg) !important;
  color: var(--pae-accent) !important;
  border: 1px solid var(--pae-accent) !important;
  box-shadow: inset 0 -2px 0 var(--pae-accent) !important;
  font-weight: 700 !important;
}

#pae-job-row {
  align-items: flex-end !important;
  align-self: stretch !important;
  flex: 0 0 auto !important;
  height: auto !important;
  min-height: 0 !important;
  gap: 12px !important;
}

#pae-job-pick {
  position: relative !important;
  flex: 1 1 auto !important;
  align-self: flex-end !important;
  height: auto !important;
  max-height: none !important;
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 !important;
  overflow: visible !important;
}
#pae-job-pick .block,
#pae-job-pick .form,
#pae-job-pick .styler,
#pae-job-pick .container {
  height: auto !important;
  max-height: none !important;
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 !important;
  overflow: visible !important;
}
#pae-job-pick .block-label,
#pae-job-pick span.block-label,
#pae-job-pick .block-title,
#pae-job-pick label > span {
  position: static !important;
  display: inline-block !important;
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 0 6px !important;
  margin: 0 !important;
  font-size: 13px !important;
  font-weight: 650 !important;
  color: var(--pae-muted) !important;
  line-height: 1.3 !important;
  max-width: none !important;
}
#pae-job-pick .wrap {
  position: relative !important;
  box-sizing: border-box !important;
  height: 42px !important;
  min-height: 42px !important;
  max-height: 42px !important;
  border: 1px solid var(--pae-line) !important;
  border-radius: 10px !important;
  background: var(--pae-input) !important;
  box-shadow: none !important;
  overflow: visible !important;
}
#pae-job-pick .wrap-inner,
#pae-job-pick .secondary-wrap {
  height: 42px !important;
  min-height: 42px !important;
  max-height: 42px !important;
  padding: 0 36px 0 12px !important;
  gap: 0 !important;
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
}
#pae-job-pick input {
  border: none !important;
  box-shadow: none !important;
  outline: none !important;
  background: transparent !important;
  color: var(--pae-text) !important;
  font-size: 14px !important;
  line-height: 1.4 !important;
  min-height: 42px !important;
  height: 42px !important;
  margin: 0 !important;
  padding: 0 !important;
  border-radius: 0 !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
}
#pae-job-pick .wrap[data-tip]:hover::after {
  content: attr(data-tip);
  position: absolute;
  left: 0;
  bottom: calc(100% + 8px);
  z-index: 80;
  max-width: min(420px, 60vw);
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--pae-line);
  background: var(--pae-panel);
  color: var(--pae-text);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  box-shadow: var(--pae-shadow);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}
#pae-job-pick .wrap:focus-within:hover::after {
  content: none;
}
#pae-job-pick .options,
#pae-job-pick ul.options {
  position: absolute !important;
  left: -1px !important;
  right: -1px !important;
  top: calc(100% + 4px) !important;
  bottom: auto !important;
  width: auto !important;
  min-width: 0 !important;
  max-width: none !important;
  font-size: 14px !important;
  box-sizing: border-box !important;
  height: auto !important;
  max-height: min(320px, 50vh) !important;
  z-index: 80 !important;
}
#pae-job-pick .options .item,
#pae-job-pick .options li {
  font-size: 14px !important;
  padding: 8px 12px !important;
  line-height: 1.45 !important;
  box-sizing: border-box !important;
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
}

.page-hero {
  position: relative;
  overflow: hidden;
  width: 100%;
  margin: 4px 0 18px;
  padding: 22px 56px 20px 22px;
  border-radius: 18px;
  background: var(--pae-card);
  border: 1px solid var(--pae-line);
  box-shadow: var(--pae-shadow);
}
.page-hero::before {
  content: "";
  position: absolute;
  left: 0; top: 0; bottom: 0;
  width: 4px;
  background: var(--pae-accent);
}
.page-hero.cluster::before { background: var(--pae-skill-cluster); }
.page-hero.compare::before { background: var(--pae-skill-compare); }
.page-hero.dump::before { background: var(--pae-skill-dump); }
.page-hero.ibmc::before { background: var(--pae-skill-ibmc); }
.page-hero.kvcache::before { background: var(--pae-skill-kv); }
.page-hero::after {
  content: "";
  position: absolute;
  right: -48px; top: -72px;
  width: 220px; height: 220px;
  border-radius: 50%;
  background: radial-gradient(circle, var(--pae-ok-bg), transparent 70%);
  pointer-events: none;
}
.page-hero .kicker {
  font-size: 11px;
  letter-spacing: 0.18em;
  font-weight: 700;
  color: var(--pae-accent);
}
.page-hero.cluster .kicker { color: var(--pae-skill-cluster); }
.page-hero.compare .kicker { color: var(--pae-skill-compare); }
.page-hero.dump .kicker { color: var(--pae-skill-dump); }
.page-hero.ibmc .kicker { color: var(--pae-skill-ibmc); }
.page-hero.kvcache .kicker { color: var(--pae-skill-kv); }
.page-hero h2, .page-hero h1 { margin: 8px 0 8px !important; font-size: 28px !important; letter-spacing: -0.03em; color: var(--pae-text); font-weight: 750 !important; }
.page-hero p { max-width: 52rem !important; color: var(--pae-muted); line-height: 1.7; margin: 0; }
.page-hero code { color: var(--pae-code); }
.page-hero strong.ok { color: var(--pae-accent); }
.page-hero strong.bad { color: var(--pae-danger); }
.page-hero .steps { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 16px; }
.page-hero .step {
  background: var(--pae-step-bg);
  border: 1px solid var(--pae-fold-line);
  color: var(--pae-step-text);
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}
.page-hero .step.two {
  color: var(--pae-kpi-1);
  border-color: color-mix(in srgb, var(--pae-kpi-1) 40%, transparent);
  background: color-mix(in srgb, var(--pae-kpi-1) 12%, transparent);
}
.page-hero .step.three {
  color: var(--pae-kpi-2);
  border-color: color-mix(in srgb, var(--pae-kpi-2) 40%, transparent);
  background: color-mix(in srgb, var(--pae-kpi-2) 12%, transparent);
}

.pae-jobs {
  background: var(--pae-panel);
  border: 1px solid var(--pae-line);
  border-radius: 16px;
  overflow: hidden;
}
.pae-jobs-empty {
  background: var(--pae-panel);
  border: 1px dashed var(--pae-line);
  border-radius: 16px;
  padding: 36px 28px;
  color: var(--pae-muted);
  text-align: center;
}
.pae-jobs-empty-mark {
  width: 42px; height: 42px; margin: 0 auto 12px;
  border-radius: 12px;
  background: var(--pae-ok-bg);
  color: var(--pae-accent);
  display: flex; align-items: center; justify-content: center;
  font-size: 18px;
}
.pae-jobs-empty p {
  margin: 0 0 6px;
  color: var(--pae-text);
  font-weight: 700;
  font-size: 14px;
}
.pae-jobs-empty span { font-size: 13px; line-height: 1.55; }
.pae-jobs-head, .pae-jobs-row {
  display: grid;
  grid-template-columns: 160px 1fr 90px 80px 1fr 140px;
  gap: 8px;
  padding: 12px 14px;
  align-items: center;
}
.pae-jobs-head {
  padding: 10px 14px;
  color: var(--pae-muted);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border-bottom: 1px solid var(--pae-line);
  background: color-mix(in srgb, var(--pae-input) 70%, transparent);
}
.pae-jobs-row {
  border-bottom: 1px solid var(--pae-line);
  color: var(--pae-text);
  transition: background 0.15s ease;
}
.pae-jobs-row:nth-child(even) { background: color-mix(in srgb, var(--pae-input) 45%, transparent); }
.pae-jobs-row:hover { background: var(--pae-ok-bg); }
.pae-jobs-row .muted, .pae-jobs-head { color: var(--pae-muted); }
.pae-jobs-row .mode { color: var(--pae-muted); font-weight: 400; }
.pae-jobs-row .cache { color: var(--pae-accent); font-size: 12px; }
.pae-jobs-row .extra { color: var(--pae-soft); font-size: 13px; }
.pae-jobs-row .jid { font-family: ui-monospace, monospace; font-size: 11px; color: var(--pae-muted); }
.pae-pill {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
}
.pae-pill.ok { color: var(--pae-accent); background: var(--pae-ok-bg); }
.pae-pill.bad { color: var(--pae-danger); background: var(--pae-danger-bg); }
.pae-report-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin: 4px 0 10px;
  gap: 12px;
  flex-wrap: wrap;
}
.pae-report-bar .dl-label { color: var(--pae-muted); font-size: 13px; }
.pae-dl, .pae-open {
  color: var(--pae-accent);
  margin-right: 14px;
  text-decoration: none;
  font-size: 13px;
  font-weight: 700;
}
.pae-msg-err { color: var(--pae-danger); }
.pae-msg-ok { color: var(--pae-accent); font-size: 13px; }
.pae-msg-muted { color: var(--pae-muted); font-size: 13px; }
.pae-section-label {
  margin: 22px 0 10px;
  font-size: 12px;
  letter-spacing: 0.14em;
  color: var(--pae-muted);
  font-weight: 700;
  display: flex;
  align-items: center;
  gap: 10px;
}
.pae-section-label::before {
  content: "";
  width: 18px;
  height: 2px;
  border-radius: 999px;
  background: var(--pae-accent);
  opacity: 0.7;
}
.pae-upload-note {
  color: var(--pae-muted);
  line-height: 1.65;
  margin: 8px 0 0;
  font-size: 13px;
}
.pae-upload-note strong { color: var(--pae-text); }
.pae-upload-note strong.ok { color: var(--pae-accent); }

.pae-agent-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
  margin-top: 8px;
}
.pae-agent-card {
  position: relative;
  overflow: hidden;
  background: var(--pae-card);
  border: 1px solid var(--pae-line);
  border-radius: 18px;
  padding: 20px 20px 16px;
  min-height: 176px;
  box-shadow: var(--pae-shadow);
  display: flex;
  flex-direction: column;
}
.pae-agent-card[data-page]::before {
  content: "";
  position: absolute;
  left: 0; top: 0; right: 0;
  height: 3px;
  background: var(--pae-accent);
}
.pae-agent-card[data-page="cluster-analysis"]::before { background: var(--pae-skill-cluster); }
.pae-agent-card[data-page="cluster-analysis"] .pae-agent-icon {
  background: color-mix(in srgb, var(--pae-skill-cluster) 16%, transparent);
  color: var(--pae-skill-cluster);
}
.pae-agent-card[data-page="compare-analyzer"]::before { background: var(--pae-skill-compare); }
.pae-agent-card[data-page="compare-analyzer"] .pae-agent-icon {
  background: color-mix(in srgb, var(--pae-skill-compare) 16%, transparent);
  color: var(--pae-skill-compare);
}
.pae-agent-card[data-page="ascend-dump-analyzer"]::before { background: var(--pae-skill-dump); }
.pae-agent-card[data-page="ascend-dump-analyzer"] .pae-agent-icon {
  background: color-mix(in srgb, var(--pae-skill-dump) 16%, transparent);
  color: var(--pae-skill-dump);
}
.pae-agent-card[data-page="ibmc_analyzer"]::before { background: var(--pae-skill-ibmc); }
.pae-agent-card[data-page="ibmc_analyzer"] .pae-agent-icon {
  background: color-mix(in srgb, var(--pae-skill-ibmc) 16%, transparent);
  color: var(--pae-skill-ibmc);
}
.pae-agent-card[data-page="kv-cache"]::before { background: var(--pae-skill-kv); }
.pae-agent-card[data-page="kv-cache"] .pae-agent-icon {
  background: color-mix(in srgb, var(--pae-skill-kv) 16%, transparent);
  color: var(--pae-skill-kv);
}
.pae-agent-card[data-page] {
  cursor: pointer;
  transition: border-color 0.2s ease, transform 0.2s ease, box-shadow 0.2s ease;
}
.pae-agent-card[data-page]:hover,
.pae-agent-card[data-page]:focus {
  border-color: var(--pae-fold-line);
  transform: translateY(-3px);
  box-shadow: var(--pae-card-lift);
  outline: none;
}
.pae-agent-card.is-soon {
  opacity: 0.72;
  cursor: default;
}
.pae-agent-open {
  margin: auto 0 0;
  padding-top: 12px;
  font-size: 12px;
  font-weight: 700;
  color: var(--pae-accent);
  display: flex;
  align-items: center;
  gap: 6px;
}
.pae-agent-card[data-page]:hover .pae-agent-open { gap: 10px; }
.pae-agent-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.pae-agent-name-row { display: flex; align-items: center; gap: 10px; }
.pae-agent-icon {
  width: 36px; height: 36px; border-radius: 10px;
  background: var(--pae-ok-bg); color: var(--pae-accent-2);
  display: flex; align-items: center; justify-content: center; font-size: 18px;
}
.pae-agent-name { font-size: 18px; font-weight: 800; color: var(--pae-text); }
.pae-agent-badge {
  font-size: 11px; padding: 4px 10px; border-radius: 999px; font-weight: 700;
  color: var(--pae-accent); border: 1px solid var(--pae-fold-line); background: var(--pae-ok-bg);
}
.pae-agent-badge.soon {
  color: var(--pae-soon); border-color: var(--pae-soon); background: transparent;
}
.pae-agent-desc { color: var(--pae-soft); margin: 14px 0 10px; line-height: 1.55; font-size: 14px; }
.pae-agent-fit { color: var(--pae-muted); font-size: 12px; margin: 0; }

.pae-detect {
  border-radius: 16px;
  padding: 18px 20px;
  border: 1px solid var(--pae-fold-line);
  border-left: 4px solid var(--pae-accent);
  background: var(--pae-ok-bg);
}
.pae-detect.bad {
  border-color: var(--pae-danger);
  border-left-color: var(--pae-danger);
  background: var(--pae-danger-bg);
}
.pae-detect-title { font-weight: 800; margin-bottom: 6px; letter-spacing: 0.04em; color: var(--pae-accent); }
.pae-detect.bad .pae-detect-title { color: var(--pae-danger); }
.pae-detect-msg { color: var(--pae-text); line-height: 1.55; }
.pae-detect-meta, .pae-detect-label { color: var(--pae-muted); margin-top: 8px; font-size: 13px; }
.pae-detect-suggest { margin-top: 10px; color: var(--pae-warn); }
.pae-chip, .pae-chip-miss {
  display: inline-block; margin: 3px 6px 3px 0; padding: 3px 8px;
  border-radius: 8px; font-size: 12px;
}
.pae-chip { background: var(--pae-chip-bg); color: var(--pae-code); }
.pae-chip-miss { background: var(--pae-miss-bg); color: var(--pae-miss-text); }

.pae-kpi-wrap { margin: 8px 0 14px; }
.pae-kpi-row { display: flex; flex-wrap: wrap; gap: 10px; }
.pae-kpi-card {
  flex: 1; min-width: 140px;
  background: var(--pae-card);
  border: 1px solid var(--pae-line);
  border-radius: 16px;
  padding: 16px 18px 14px;
  box-shadow: inset 0 2px 0 var(--pae-line);
}
.pae-kpi-card.pae-kpi-tone-0 { box-shadow: inset 0 2px 0 var(--pae-kpi-0); }
.pae-kpi-card.pae-kpi-tone-1 { box-shadow: inset 0 2px 0 var(--pae-kpi-1); }
.pae-kpi-card.pae-kpi-tone-2 { box-shadow: inset 0 2px 0 var(--pae-kpi-2); }
.pae-kpi-card.pae-kpi-tone-3 { box-shadow: inset 0 2px 0 var(--pae-kpi-3); }
.pae-kpi-card.pae-kpi-tone-4 { box-shadow: inset 0 2px 0 var(--pae-kpi-4); }
.pae-kpi-card.pae-kpi-tone-5 { box-shadow: inset 0 2px 0 var(--pae-kpi-5); }
.pae-kpi-label { color: var(--pae-muted); font-size: 12px; letter-spacing: 0.04em; }
.pae-kpi-val { font-size: 24px; font-weight: 800; margin-top: 6px; letter-spacing: -0.03em; }
.pae-kpi-v0 { color: var(--pae-kpi-0) !important; }
.pae-kpi-v1 { color: var(--pae-kpi-1) !important; }
.pae-kpi-v2 { color: var(--pae-kpi-2) !important; }
.pae-kpi-v3 { color: var(--pae-kpi-3) !important; }
.pae-kpi-v4 { color: var(--pae-kpi-4) !important; }
.pae-kpi-v5 { color: var(--pae-kpi-5) !important; }
.pae-kpi-meta { margin-top: 10px; color: var(--pae-muted); font-size: 12px; }

.nav-logo {
  display: flex; align-items: center; gap: 10px;
}
.nav-logo-mark {
  width: 36px; height: 36px; border-radius: 11px;
  background: linear-gradient(135deg, var(--pae-btn), var(--pae-accent-2));
  display: flex; align-items: center; justify-content: center;
  font-size: 16px;
  font-weight: 800; color: #062018;
}
.nav-logo-title { font-size: 20px; font-weight: 800; letter-spacing: 0.02em; color: var(--pae-logo); }
.nav-logo-sub { font-size: 12px; color: var(--pae-muted); margin-top: 2px; }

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
  background: var(--pae-panel);
  border: 1px solid var(--pae-fold-line);
  border-radius: 16px;
  padding: 14px 16px 12px;
  box-shadow: var(--pae-shadow);
}
.pae-xfer-row, .pae-progress-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  color: var(--pae-xfer-text);
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 8px;
}
.pae-xfer-pct, .pae-progress-pct { color: var(--pae-accent); font-variant-numeric: tabular-nums; }
.pae-xfer-sub { color: var(--pae-muted); font-size: 12px; margin-top: 8px; }
.pae-xfer-track, .pae-progress-track {
  height: 10px;
  background: var(--pae-input);
  border: 1px solid var(--pae-line);
  border-radius: 999px;
  overflow: hidden;
}
.pae-xfer-fill, .pae-progress-fill {
  height: 100%;
  width: 0;
  background: linear-gradient(90deg, var(--pae-btn), var(--pae-accent));
  border-radius: 999px;
  transition: width 0.15s ease;
}
.pae-progress {
  background: var(--pae-panel);
  border: 1px solid var(--pae-fold-line);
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
  border: 1px solid var(--pae-line);
  background: var(--pae-preview-bg);
}
.pae-report-wait {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--pae-muted);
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
  background: var(--pae-preview-frame);
  pointer-events: none;
}
.pae-report-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 88px;
  background: linear-gradient(transparent, var(--pae-preview-bg));
  pointer-events: none;
}
.pae-report-more {
  margin-top: 8px;
  color: var(--pae-accent);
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

.pae-ext-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  margin: 18px 0 8px;
}
.pae-ext-link {
  display: inline-flex;
  align-items: center;
  padding: 12px 18px;
  border-radius: 12px;
  background: var(--pae-btn);
  color: var(--pae-btn-text) !important;
  font-weight: 800;
  text-decoration: none !important;
  border: 1px solid var(--pae-btn-hover);
}
.pae-ext-link:hover {
  background: var(--pae-btn-hover);
  color: var(--pae-btn-text) !important;
}
.pae-file .progress-bar,
.progress-bar {
  height: 10px !important;
  background: var(--pae-input) !important;
  border-radius: 999px !important;
  overflow: hidden !important;
}
.eta-bar, .progress-level {
  background: linear-gradient(90deg, var(--pae-btn), var(--pae-accent)) !important;
  height: 10px !important;
}

.pae-side {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid var(--pae-line);
  background: var(--pae-card);
}
.pae-side strong { color: var(--pae-text); font-size: 14px; }
.pae-side span { color: var(--pae-muted); font-size: 12px; font-weight: 600; }
.pae-side.ok { box-shadow: inset 3px 0 0 var(--pae-accent); border-color: var(--pae-fold-line); }
.pae-side.bad { box-shadow: inset 3px 0 0 var(--pae-danger); }

@media (max-width: 960px) {
  .gradio-container { padding: 10px 10px 24px !important; max-width: 100% !important; }
  #pae-shell { flex-wrap: wrap !important; }
  #pae-nav {
    position: static !important;
    flex: 1 1 100% !important;
    width: 100% !important;
    min-width: 0 !important;
    max-width: 100% !important;
    max-height: none;
  }
  .pae-jobs-head, .pae-jobs-row {
    grid-template-columns: 1fr 1fr;
  }
  .page-hero h1 { font-size: 24px !important; }
}
"""


def make_theme() -> gr.themes.Base:
    return gr.themes.Soft(
        primary_hue="emerald",
        secondary_hue="blue",
        neutral_hue="slate",
        font=["DM Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Segoe UI", "sans-serif"],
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
        button_primary_background_fill="#10b981",
        button_primary_text_color="#042f2e",
        button_primary_background_fill_hover="#34d399",
        button_secondary_background_fill="#1e293b",
        button_secondary_text_color="#e2e8f0",
        checkbox_label_background_fill="#1a2740",
        checkbox_label_text_color="#e8eef8",
        checkbox_background_color="#0b1220",
        section_header_text_weight="700",
    )


NAV_BRAND = """
<div class="nav-brand">
  <div class="nav-logo">
    <div class="nav-logo-mark">昇</div>
    <div>
      <div class="nav-logo-title">昇启</div>
      <div class="nav-logo-sub">AI agent平台</div>
    </div>
  </div>
</div>
"""

HOME_HERO = """
<div class="page-hero home">
  <div class="kicker">WORKSPACE</div>
  <h1>工作台</h1>
  <p>点击下方卡片打开对应 Skill。侧栏「AI负载分析」是独立页面，在浏览器里读本机 Profiling 目录，不上传。其它工具上传压缩包识别后生成报告；数据按浏览器会话隔离，原始包用完即删。</p>
  <div class="steps">
    <span class="step">1 选数据</span>
    <span class="step two">2 识别确认</span>
    <span class="step three">3 出报告</span>
  </div>
</div>
"""

CLUSTER_ANALYSIS_HERO = """
<div class="page-hero cluster">
  <div class="kicker">SKILL · CLUSTER-ANALYSIS</div>
  <h1>集群性能分析</h1>
  <p>四个分节：<strong>单集群</strong>、<strong>双集群</strong>、<strong>单卡</strong>、<strong>双卡</strong>。比对时左侧<strong class="ok">基准（正常）</strong>、右侧<strong class="bad">对比（异常）</strong>，差值 = 对比 − 基准。</p>
</div>
"""

COMPARE_HERO = """
<div class="page-hero compare">
  <div class="kicker">SKILL · COMPARE-ANALYZER</div>
  <h1>性能比对</h1>
  <p>上传 <code>performance_comparison_result_*.xlsx</code> 压缩包。xlsx 本身已是 msprof-analyze 比对结果，识别后生成 HTML 与中文表。</p>
</div>
"""

DUMP_HERO = """
<div class="page-hero dump">
  <div class="kicker">SKILL · ASCEND-DUMP-ANALYZER</div>
  <h1>环境 Dump</h1>
  <p>上传 dump JSON 压缩包。单机看采集结果，或把<strong class="ok">基准环境</strong>和<strong class="bad">对比环境</strong>并排放在一起查配置漂移。采集请在 NPU 服务器上运行脚本。</p>
</div>
"""

IBMC_HERO = """
<div class="page-hero ibmc">
  <div class="kicker">SKILL · IBMC-ANALYZER</div>
  <h1>IBMC分析</h1>
  <p>上传 iBMC 一键收集压缩包（含 <code>dump_info</code>）。单机看健康判定与问题分级，或把<strong class="ok">基准机器</strong>和<strong class="bad">对比机器</strong>并排生成双机报告。采集在机器侧完成，本页只做分析。</p>
</div>
"""

KVCACHE_HERO = """
<div class="page-hero kvcache">
  <div class="kicker">TOOL · MEMORY</div>
  <h1>显存计算</h1>
  <p>打开外部 <strong class="ok">推理显存建模</strong> 工具，按模型与并行策略估算单卡 KV Cache 和显存构成。无需上传数据。</p>
</div>
"""
