(function () {
  'use strict';

  var PAGES = {
    home: { title: '工作台' },
    'workload-analysis': { title: 'AI负载分析' },
    'kv-calculator': { title: '显存计算' },
    'vllm-scheduler': { title: '调度仿真' }
  };
  var KV_LOCAL = '/kv-calculator/';
  var SCHED_LOCAL = '/vllm-scheduler/';
  var current = 'home';
  var loaded = { workload: false, kv: false, scheduler: false };
  var profilingCtx = null;

  var KEY = 'paeSid';
  var RE = /^[a-f0-9]{32}$/;
  function makeSid() {
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
    return out;
  }
  window.paeReadSid = function () {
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
  };
  window.paePage = function () { return current; };
  window.paeReadSid();

  function formatVisit(n) {
    var s = String(Math.trunc(Number(n) || 0));
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function paintVisitStats(data) {
    var el = document.getElementById('homeVisitStats');
    if (!el || !data) return;
    var total = Number(data.uv != null ? data.uv : data.pv);
    var today = Number(data.today_uv != null ? data.today_uv : data.today_pv);
    if (!isFinite(total) || !isFinite(today) || total < 0 || today < 0) return;
    el.innerHTML = '累计访客 <b>' + formatVisit(total) + '</b> · 今日访客 <b>' + formatVisit(today) + '</b>';
    el.hidden = false;
  }
  function pingVisit() {
    if (window.__paePvSent) return;
    window.__paePvSent = true;
    var sid = window.paeReadSid();
    var headers = { 'Content-Type': 'application/json', 'X-PAE-Session': sid };
    fetch('/api/v1/stats/pageview', { method: 'POST', headers: headers, body: '{}' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(); })
      .then(paintVisitStats)
      .catch(function () {});
  }
  pingVisit();

  var lastPvPage = null;
  function pingPage(page) {
    if (!PAGES[page] || page === lastPvPage) return;
    lastPvPage = page;
    var sid = window.paeReadSid();
    var headers = { 'Content-Type': 'application/json', 'X-PAE-Session': sid };
    fetch('/api/v1/stats/pageview', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ page: page })
    }).catch(function () {});
  }

  function feedbackUI() {
    var modal = document.getElementById('feedbackModal');
    var form = document.getElementById('feedbackForm');
    var btn = document.getElementById('btnFeedback');
    var msg = document.getElementById('feedbackMsg');
    var submit = document.getElementById('feedbackSubmit');
    if (!modal || !form || !btn) return;

    function open() {
      if (msg) {
        msg.hidden = true;
        msg.textContent = '';
        msg.classList.remove('is-err');
      }
      form.reset();
      modal.hidden = false;
      var body = document.getElementById('feedbackBody');
      if (body) body.focus();
    }
    function close() {
      modal.hidden = true;
      if (submit) submit.disabled = false;
    }
    btn.addEventListener('click', open);
    modal.addEventListener('click', function (e) {
      var t = e.target;
      if (t && t.getAttribute && t.getAttribute('data-fb-close')) close();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !modal.hidden) close();
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var kindEl = document.getElementById('feedbackKind');
      var bodyEl = document.getElementById('feedbackBody');
      var contactEl = document.getElementById('feedbackContact');
      var kind = kindEl ? kindEl.value : 'problem';
      var body = bodyEl ? String(bodyEl.value || '').trim() : '';
      var contact = contactEl ? String(contactEl.value || '').trim() : '';
      if (!body) {
        if (msg) {
          msg.hidden = false;
          msg.classList.add('is-err');
          msg.textContent = '请填写意见正文';
        }
        return;
      }
      if (submit) submit.disabled = true;
      if (msg) {
        msg.hidden = false;
        msg.classList.remove('is-err');
        msg.textContent = '提交中…';
      }
      var sid = window.paeReadSid();
      fetch('/api/v1/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PAE-Session': sid },
        body: JSON.stringify({
          kind: kind,
          body: body,
          contact: contact,
          page: current
        })
      })
        .then(function (r) {
          return r.json().then(function (data) {
            return { ok: r.ok, status: r.status, data: data };
          }).catch(function () {
            return { ok: r.ok, status: r.status, data: null };
          });
        })
        .then(function (res) {
          if (res.ok) {
            if (msg) {
              msg.classList.remove('is-err');
              msg.textContent = '已提交，感谢反馈';
            }
            setTimeout(close, 700);
            return;
          }
          var detail = (res.data && (res.data.detail || res.data.error)) || '';
          if (msg) {
            msg.classList.add('is-err');
            msg.textContent = detail || (res.status === 429 ? '提交过于频繁，请稍后再试' : '提交失败，请稍后重试');
          }
          if (submit) submit.disabled = false;
        })
        .catch(function () {
          if (msg) {
            msg.classList.add('is-err');
            msg.textContent = '网络异常，请稍后重试';
          }
          if (submit) submit.disabled = false;
        });
    });
  }

  function applyTheme(theme) {
    var root = document.documentElement;
    var dark = theme === 'dark';
    root.classList.remove('pae-theme-light', 'pae-theme-dark');
    root.classList.add(dark ? 'pae-theme-dark' : 'pae-theme-light');
    root.classList.toggle('dark', dark);
    if (document.body) document.body.classList.toggle('dark', dark);
    try { localStorage.setItem('paeTheme', dark ? 'dark' : 'light'); } catch (e) {}
    try {
      ['frame-workload', 'frame-kv', 'frame-scheduler'].forEach(function (id) {
        var frame = document.getElementById(id);
        if (frame && frame.contentWindow) {
          frame.contentWindow.postMessage({ type: 'pae-theme', theme: dark ? 'dark' : 'light' }, window.location.origin);
        }
      });
    } catch (e) {}
  }

  (function initTheme() {
    try {
      var t = localStorage.getItem('paeTheme');
      applyTheme(t === 'dark' ? 'dark' : 'light');
    } catch (e) {
      applyTheme('light');
    }
  })();

  function themeToggle() {
    var btn = document.getElementById('btnThemeToggle');
    if (!btn || btn.getAttribute('data-pae-bound')) return;
    btn.setAttribute('data-pae-bound', '1');
    function sync() {
      var dark = document.documentElement.classList.contains('pae-theme-dark');
      btn.title = dark ? '切换到浅色主题' : '切换到深色主题';
      btn.setAttribute('aria-label', btn.title);
      btn.classList.toggle('is-dark', dark);
      var label = btn.querySelector('.theme-toggle-label');
      if (label) label.textContent = dark ? '深色' : '浅色';
    }
    btn.addEventListener('click', function () {
      applyTheme(document.documentElement.classList.contains('pae-theme-dark') ? 'light' : 'dark');
      sync();
    });
    sync();
  }

  function pageFromHash() {
    var h = (location.hash || '#home').replace(/^#/, '');
    if (h === 'profiling-ai') h = 'workload-analysis';
    if (PAGES[h]) return h;
    return 'home';
  }

  function markNav(page) {
    ['home', 'workload-analysis', 'kv-calculator', 'vllm-scheduler'].forEach(function (id) {
      var el = document.getElementById('nav-' + id);
      if (el) el.classList.toggle('is-active', id === page);
    });
    var title = document.getElementById('topTitle');
    if (title) title.textContent = (PAGES[page] && PAGES[page].title) || '工作台';
  }

  function showView(page) {
    document.querySelectorAll('#stage .view').forEach(function (el) {
      var on = el.getAttribute('data-page') === page;
      el.classList.toggle('is-on', on);
      if (on) el.removeAttribute('hidden');
      else el.setAttribute('hidden', '');
    });
  }

  function currentTheme() {
    return document.documentElement.classList.contains('pae-theme-dark') ? 'dark' : 'light';
  }

  function ensureWorkload() {
    var frame = document.getElementById('frame-workload');
    if (!frame) return;
    if (!loaded.workload) {
      frame.addEventListener('load', function () {
        try {
          frame.contentWindow.postMessage({ type: 'pae-theme', theme: currentTheme() }, window.location.origin);
        } catch (e) {}
        if (window.PA && window.PA.host && window.PA.host.notifyCurrent) {
          window.PA.host.notifyCurrent();
        }
      });
      frame.src = '/workload-analysis/?embed=1&theme=' + currentTheme();
      loaded.workload = true;
      return;
    }
    try {
      frame.contentWindow.postMessage({ type: 'pae-theme', theme: currentTheme() }, window.location.origin);
    } catch (e) {}
    if (window.PA && window.PA.host && window.PA.host.notifyCurrent) {
      window.PA.host.notifyCurrent();
    }
  }

  /** 当前数据组服务化日志 → kv-calculator 预填参数(日志=权威服务化基准)。
   *  PD 分离时取 decode 侧日志(持有常驻 KV 池,并发由该侧决定)。
   *  锚点(kv_tokens/max_conc/kv_avail_gib/weights_gb)随行,供查询层对拍。 */
  function kvLogPayload() {
    try {
      var host = window.PA && window.PA.host;
      if (!host || !host.currentScheduler) return null;
      var cur = host.currentScheduler();
      if (!cur) return null;
      // logAny = 形态无关兜底(挂载与当前部署形态不一致时,槽位会被形态过滤隐藏)
      var slot = cur.logAny || cur.log || cur.logD || cur.logP || null;
      var f = slot && slot.found;
      if (!f) return null;
      var out = {};
      if (f.model) out.modelId = String(f.model).split('/').pop();
      if (f.dp != null) out.dp = f.dp;
      if (f.tp != null) out.tp = f.tp;
      if (f.pp != null) out.pp = f.pp;
      if (f.ep != null && f.enableEP !== false) out.ep = f.ep;
      if (f.mml != null) out.max_model_len = f.mml;
      if (f.mns != null) out.max_num_seqs = f.mns;
      if (f.mnbt != null) out.max_num_batched_tokens = f.mnbt;
      if (f.gpuMemUtil != null) out.gpu_memory_utilization = f.gpuMemUtil;
      if (f.blockSize != null) out.block_size = f.blockSize;
      if (f.specTokens != null) out.num_speculative_tokens = f.specTokens;
      if (f.prefixCaching === true || f.prefixCaching === false) out.prefix_caching = f.prefixCaching;
      if (f.asyncSched === true || f.asyncSched === false) out.async_scheduling = f.asyncSched;
      if (f.worldSize != null) out.world_size = f.worldSize;
      if (f.kvTokens != null) out.kv_tokens = f.kvTokens;
      if (f.maxConc != null) out.max_conc = f.maxConc;
      if (f.kvAvailGiB != null) out.kv_avail_gib = f.kvAvailGiB;
      if (f.weightsGb && f.weightsGb.length) out.weights_gb = f.weightsGb;
      if (f.npuHbmGiB != null) out.npu_hbm_gib = f.npuHbmGiB;
      else if (f.memLines && f.memLines.length) out.npu_hbm_gib = f.memLines[0].hbmTotal;   // 819 行兜底
      if (f.weightsTakeGiB != null) out.weights_take_gib = f.weightsTakeGiB;
      if (f.nonTorchGiB != null) out.non_torch_gib = f.nonTorchGiB;
      if (f.memLines && f.memLines.length) out.mem_lines = f.memLines;
      return out;
    } catch (e) { return null; }
  }

  // 查询层(kv-calculator 桥 PA.memory.apply)复用同一份日志参数构造。
  // Gradio 动态注入脚本时 defer 不保证顺序,host.js 可能后执行并重建 PA.host,
  // 因此除装载时挂一次外,每次 sendKvInit(iframe load / pae-query 事件)都重挂。
  function patchKvHost() {
    try {
      window.PA = window.PA || {};
      window.PA.host = window.PA.host || {};
      window.PA.host.kvLogPayload = kvLogPayload;
    } catch (e) {}
  }

  function sendKvInit() {
    var frame = document.getElementById('frame-kv');
    if (!frame || !frame.contentWindow) return;
    patchKvHost();
    var log = kvLogPayload() || {};
    var hasLog = Object.keys(log).length > 0;
    var msg;
    if (!profilingCtx && !hasLog) {
      msg = { type: 'pae-memory-init', action: 'cleared' };
    } else {
      msg = { type: 'pae-memory-init' };
      if (profilingCtx) Object.keys(profilingCtx).forEach(function (k) { msg[k] = profilingCtx[k]; });
      // 日志参数后置覆盖(服务化日志为权威基准);来源标注混合形态,页内提示可分辨
      Object.keys(log).forEach(function (k) { msg[k] = log[k]; });
      if (!profilingCtx) msg.source = 'servicelog';
      else if (hasLog) msg.source = 'servicelog+profiling';
    }
    try { frame.contentWindow.postMessage(msg, window.location.origin); } catch (e) {}
  }
  patchKvHost();

  function ensureKv() {
    var frame = document.getElementById('frame-kv');
    if (!frame) return;
    if (!loaded.kv) {
      frame.addEventListener('load', function () {
        try {
          frame.contentWindow.postMessage({ type: 'pae-theme', theme: currentTheme() }, window.location.origin);
        } catch (e) {}
        sendKvInit();
      });
      frame.src = KV_LOCAL + '?embed=1&theme=' + currentTheme();
      loaded.kv = true;
      return;
    }
    try {
      frame.contentWindow.postMessage({ type: 'pae-theme', theme: currentTheme() }, window.location.origin);
    } catch (e) {}
    sendKvInit();
  }

  function ensureScheduler() {
    var frame = document.getElementById('frame-scheduler');
    if (!frame) return;
    if (!loaded.scheduler) {
      frame.addEventListener('load', function () {
        try {
          frame.contentWindow.postMessage({ type: 'pae-theme', theme: currentTheme() }, window.location.origin);
        } catch (e) {}
        if (window.PA && window.PA.host && window.PA.host.notifyScheduler) {
          window.PA.host.notifyScheduler();
        }
      });
      frame.src = SCHED_LOCAL + '?embed=1&theme=' + currentTheme();
      loaded.scheduler = true;
      return;
    }
    try {
      frame.contentWindow.postMessage({ type: 'pae-theme', theme: currentTheme() }, window.location.origin);
    } catch (e) {}
    if (window.PA && window.PA.host && window.PA.host.notifyScheduler) {
      window.PA.host.notifyScheduler();
    }
  }

  window.paeEnsureWorkload = function () {
    ensureWorkload();
    return document.getElementById('frame-workload');
  };
  window.paeEnsureKv = function () {
    ensureKv();
    return document.getElementById('frame-kv');
  };
  window.paeEnsureScheduler = function () {
    ensureScheduler();
    return document.getElementById('frame-scheduler');
  };

  function go(page, push) {
    if (!PAGES[page]) page = 'home';
    current = page;
    markNav(page);
    showView(page);
    pingPage(page);
    if (page === 'workload-analysis') ensureWorkload();
    if (page === 'kv-calculator') ensureKv();
    if (page === 'vllm-scheduler') ensureScheduler();
    if (location.hash.replace(/^#/, '') !== page) {
      history.replaceState(null, '', '#' + page);
    }
    var scope = document.getElementById('chatScope');
    if (scope && page !== 'workload-analysis') scope.textContent = PAGES[page].title;
  }

  function applyProfilingCtx(d) {
    if (!d || d.source === 'scheduler') return;
    if (d.action === 'cleared' || d.ready === false) {
      profilingCtx = null;
      sendKvInit();
      var agentOff = window.PA && window.PA.agent;
      if (agentOff && agentOff.setReady) agentOff.setReady(false);
      if (agentOff && agentOff.setScope) {
        var g = window.PA && window.PA.group;
        agentOff.setScope((g && g.activeName && g.activeName()) || '');
      }
      return;
    }
    profilingCtx = {
      modelId: d.model || d.modelId || null,
      layers: d.layers,
      form: d.form || null,
      dp: d.dp,
      tp: d.tp,
      pp: d.pp,
      ep: d.ep,
      source: d.label || d.source || 'profiling'
    };
    sendKvInit();
    var agent = window.PA && window.PA.agent;
    if (agent && agent.setReady) agent.setReady(!!d.ready);
    if (agent && agent.setScope) {
      var g2 = window.PA && window.PA.group;
      agent.setScope((g2 && g2.activeName && g2.activeName()) || d.label || '');
    }
  }

  window.addEventListener('hashchange', function () {
    go(pageFromHash(), false);
  });
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (!d) return;
    if (d.source === 'scheduler') return;
    if (d.type === 'pae-query' || d.type === 'pae-profiling') applyProfilingCtx(d);
  });
  // 调度源(服务化日志等)挂载/清除/切组 → scheduler_host 发 pae-query 窗口事件,
  // kv-calculator 的日志参数预填随之刷新(幂等:重新走 applyData)
  window.addEventListener('pae-query', function () { sendKvInit(); });

  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a) return;
    var page = (a.getAttribute('href') || '').replace(/^#/, '');
    if (!PAGES[page]) return;
    e.preventDefault();
    go(page, true);
  });

  function navToggle() {
    var root = document.documentElement;
    var btn = document.getElementById('btnNavToggle');
    if (!btn || btn.getAttribute('data-pae-bound')) return;
    btn.setAttribute('data-pae-bound', '1');
    function sync() {
      var on = root.classList.contains('nav-collapsed');
      btn.setAttribute('aria-expanded', on ? 'false' : 'true');
      btn.title = on ? '显示侧栏' : '隐藏侧栏';
    }
    btn.addEventListener('click', function () {
      root.classList.toggle('nav-collapsed');
      try { localStorage.setItem('paeNavCollapsed', root.classList.contains('nav-collapsed') ? '1' : '0'); } catch (e) {}
      sync();
    });
    sync();
  }

  function chatResize() {
    var KEYC = 'paeChatCollapsed';
    var WKEY = 'paeChatW';
    var MIN = 260;
    var MAX = 800;
    var root = document.documentElement;
    var btn = document.getElementById('btnChatToggle');
    var hide = document.getElementById('btnChatHide');
    var handle = document.getElementById('chatResize');
    if (handle && handle.getAttribute('data-pae-bound')) return;
    if (handle) handle.setAttribute('data-pae-bound', '1');
    function setCollapsed(on) {
      root.classList.toggle('chat-collapsed', !!on);
      try { localStorage.setItem(KEYC, on ? '1' : '0'); } catch (e) {}
      sync();
    }
    function sync() {
      var on = root.classList.contains('chat-collapsed');
      if (btn) {
        btn.title = on ? '显示分析助手' : '隐藏分析助手';
        btn.setAttribute('aria-expanded', on ? 'false' : 'true');
      }
    }
    function clamp(w) {
      var max = Math.min(MAX, Math.floor(window.innerWidth * 0.45));
      if (max < MIN) max = MIN;
      return Math.max(MIN, Math.min(max, w));
    }
    function applyW(w) {
      root.style.setProperty('--chat-w', w + 'px');
    }
    if (btn && !btn.getAttribute('data-pae-bound')) {
      btn.setAttribute('data-pae-bound', '1');
      btn.addEventListener('click', function () { setCollapsed(!root.classList.contains('chat-collapsed')); });
    }
    if (hide && !hide.getAttribute('data-pae-bound')) {
      hide.setAttribute('data-pae-bound', '1');
      hide.addEventListener('click', function () { setCollapsed(true); });
    }
    try {
      var saved = parseInt(localStorage.getItem(WKEY), 10);
      if (saved === saved) applyW(clamp(saved));
    } catch (e) {}
    if (handle) {
      var drag = null;
      handle.addEventListener('pointerdown', function (e) {
        if (root.classList.contains('chat-collapsed')) return;
        e.preventDefault();
        try { handle.setPointerCapture(e.pointerId); } catch (err) {}
        var cur = parseInt(getComputedStyle(root).getPropertyValue('--chat-w'), 10);
        drag = { x: e.clientX, w: cur === cur ? cur : 360 };
        root.classList.add('chat-resizing');
      });
      handle.addEventListener('pointermove', function (e) {
        if (!drag) return;
        var raw = drag.w + (drag.x - e.clientX);
        if (raw < 160) {
          var keep = parseInt(getComputedStyle(root).getPropertyValue('--chat-w'), 10);
          if (keep === keep) {
            try { localStorage.setItem(WKEY, String(keep)); } catch (err) {}
          }
          setCollapsed(true);
          drag = null;
          root.classList.remove('chat-resizing');
          return;
        }
        applyW(clamp(raw));
      });
      function endDrag() {
        if (!drag) { root.classList.remove('chat-resizing'); return; }
        drag = null;
        root.classList.remove('chat-resizing');
        var w = parseInt(getComputedStyle(root).getPropertyValue('--chat-w'), 10);
        if (w === w) {
          try { localStorage.setItem(WKEY, String(w)); } catch (err) {}
        }
      }
      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
      handle.addEventListener('dblclick', function () {
        applyW(360);
        try { localStorage.setItem(WKEY, '360'); } catch (e) {}
      });
    }
    sync();
  }

  function boot() {
    if (window.__paeShellBooted) return true;
    if (!document.getElementById('pae-shell')) return false;
    window.__paeShellBooted = true;
    navToggle();
    themeToggle();
    feedbackUI();
    chatResize();
    if (window.PA && window.PA.host) {
      if (window.PA.host.on) {
        window.PA.host.on('activated', applyProfilingCtx);
        window.PA.host.on('cleared', applyProfilingCtx);
      }
      var cur = window.PA.host.current && window.PA.host.current();
      if (cur) applyProfilingCtx(cur);
    }
    go(pageFromHash(), false);
    return true;
  }

  function waitBoot() {
    if (boot()) return;
    var ob = new MutationObserver(function () {
      if (boot()) ob.disconnect();
    });
    ob.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', waitBoot);
  else waitBoot();
})();
