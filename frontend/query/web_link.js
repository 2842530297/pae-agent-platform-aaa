/* 网页与本机 MCP 的联动：每个网页会话上报当前选择，并领取、回执定位命令。 */
(function (root) {
  'use strict';
  if (typeof document === 'undefined') return;
  var PA = root.PA = root.PA || {};
  if (PA.webLink) return;

  var STORAGE_KEY = 'pae-web-link-session';
  var POLL_MS = 900;
  var API = '/api/v1/web-link';
  var MAX_ACTIONS = 8;
  var MAX_ACTION_CHANGES = 5;
  var PARAM_CHANGE_FIELDS = {
    scheduler_params: [
      'mnbt', 'mns', 'mml', 'kv_tokens', 'block_size', 'chunked', 'long_th',
      'max_pp', 'policy', 'srf_th', 'long_max_wait_ms', 'prefix_cache', 'prefix_hit',
      'mode', 'rate', 'client_c', 'req_num', 'pd_mode',
      'p_parallel.dp', 'p_parallel.pp', 'p_parallel.tp', 'p_parallel.ep',
      'd_parallel.dp', 'd_parallel.pp', 'd_parallel.tp', 'd_parallel.ep'
    ],
    memory_params: [
      'model', 'quantization', 'device_type', 'num_npus', 'tp', 'input_len', 'output_len'
    ]
  };
  var state = { session_id: null, browser_token: null, version: 0, last_context_key: null };
  var recentActions = [];
  var observedPageId = null;
  var observedRootId = null;
  var baselines = {};
  var serverInfo = { paired: false, pair_code: null, pair_expires_at: null, agent_name: null, binding: null, bindingLoaded: false };
  var statusKind = 'connecting';
  var statusText = '正在连接本机联动服务…';
  var busy = false;
  var pollTimer = null;
  var els = null;
  var bootStarted = false;
  var bootObserver = null;

  function linkUrl(path) {
    try {
      if (typeof root.paeUrl === 'function') return root.paeUrl(path);
    } catch (e) {}
    return path;
  }

  function loadState() {
    try {
      var raw = root.sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (saved && typeof saved.session_id === 'string' && typeof saved.browser_token === 'string') {
        state.session_id = saved.session_id;
        state.browser_token = saved.browser_token;
        state.version = Number(saved.version) || 0;
        state.last_context_key = typeof saved.last_context_key === 'string' ? saved.last_context_key : null;
      }
    } catch (e) {}
  }

  function saveState() {
    try {
      if (!state.session_id) {
        root.sessionStorage.removeItem(STORAGE_KEY);
        return;
      }
      root.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function clearState() {
    state.session_id = null;
    state.browser_token = null;
    state.version = 0;
    state.last_context_key = null;
    recentActions = [];
    observedPageId = null;
    observedRootId = null;
    baselines = {};
    serverInfo = { paired: false, pair_code: null, pair_expires_at: null, agent_name: null, binding: null, bindingLoaded: false };
    saveState();
  }

  function prune(value) {
    if (Array.isArray(value)) return value.map(prune);
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).sort().forEach(function (key) {
        var cleaned = prune(value[key]);
        if (cleaned === undefined || cleaned === null || cleaned === '') return;
        if (typeof cleaned === 'object' && !Array.isArray(cleaned) && !Object.keys(cleaned).length) return;
        out[key] = cleaned;
      });
      return out;
    }
    if (value === undefined || value === null || value === '') return undefined;
    return value;
  }

  function workloadFrame() {
    return document.getElementById('frame-workload');
  }

  function webState() {
    try {
      var frame = workloadFrame();
      var win = frame && frame.contentWindow;
      if (!win || !win.PA || !win.PA.ui || typeof win.PA.ui.webState !== 'function') return null;
      var snap = win.PA.ui.webState();
      return snap && typeof snap === 'object' ? snap : null;
    } catch (e) {
      return null;
    }
  }

  function pageTitle(pageId) {
    try {
      var nav = document.getElementById('nav-' + pageId);
      if (nav && nav.textContent) return nav.textContent.trim();
    } catch (e) {}
    return pageId;
  }

  function pageInfo() {
    try {
      if (PA.page && typeof PA.page.current === 'function') {
        var info = PA.page.current();
        if (info && typeof info.id === 'string' && info.id) return info;
      }
    } catch (e) {}
    var id = String(root.location.hash || '').replace(/^#/, '') || 'home';
    return { id: id, title: pageTitle(id), route: '#' + id };
  }

  function baseName(path) {
    var text = String(path || '').replace(/\\/g, '/');
    return text.slice(text.lastIndexOf('/') + 1);
  }

  function frameApi(frameId, bridgeId) {
    try {
      var frame = document.getElementById(frameId);
      var win = frame && frame.contentWindow;
      var bus = win && win.PA && win.PA.query;
      if ((!bus || typeof bus.get !== 'function') && root.PA && root.PA.query) bus = root.PA.query;
      if (!bus || typeof bus.get !== 'function') return null;
      return bus.get(bridgeId) || null;
    } catch (e) {
      return null;
    }
  }

  function readBridgeState(frameId, bridgeId, mapper) {
    var api = frameApi(frameId, bridgeId);
    if (!api || typeof api.get_context !== 'function') return null;
    try {
      return mapper(api);
    } catch (e) {
      return null;
    }
  }

  function rankState(value) {
    if (!value || typeof value !== 'object') return null;
    return { dp: value.dp, tp: value.tp, pp: value.pp, ep: value.ep };
  }

  function schedulerParams(raw) {
    raw = raw || {};
    return {
      mnbt: raw.mnbt, mns: raw.mns, mml: raw.mml, kv_tokens: raw.kvTokens,
      block_size: raw.blockSize, chunked: raw.chunked, long_th: raw.longTh,
      max_pp: raw.maxPP, policy: raw.policy, srf_th: raw.srfTh,
      long_max_wait_ms: raw.longMaxWaitMs, prefix_cache: raw.prefixCache,
      prefix_hit: raw.prefixHit, mode: raw.mode, rate: raw.rate,
      client_c: raw.clientC, req_num: raw.reqNum, pd_mode: raw.pdMode,
      p_parallel: rankState(raw.pParallel), d_parallel: rankState(raw.dParallel)
    };
  }

  function schedulerMetrics(raw) {
    raw = raw || {};
    return {
      n: raw.n, done: raw.done, capped: raw.capped, preempts: raw.preempts,
      break_reason: raw.breakReason, sim_dur: raw.simDur,
      ttft_mean: raw.ttftMean, ttft_p50: raw.ttftP50, ttft_p90: raw.ttftP90, ttft_p99: raw.ttftP99,
      tpot_mean: raw.tpotMean, tpot_p50: raw.tpotP50, tpot_p90: raw.tpotP90,
      e2e_mean: raw.e2eMean, e2e_p50: raw.e2eP50,
      throughput: raw.throughput, out_tok: raw.outTok
    };
  }

  function schedulerState(api) {
    var raw = api.get_context() || {};
    var mounted = raw.mounted || {};
    return {
      ready: !!raw.ready, dataset: raw.dataset, n_reqs: raw.nReqs,
      c0: raw.C0, lam: raw.lam, isl: raw.isl,
      has_log: !!raw.hasLog, has_obs_stats: !!raw.hasObsStats,
      pd_mode: raw.pdMode,
      precision: raw.precision && raw.precision.tier ? raw.precision.tier : raw.precision,
      mounted: {
        log: !!mounted.log, log_p: !!mounted.logP, log_d: !!mounted.logD,
        plot: !!mounted.plot, stats: !!mounted.stats, pd_mode: !!mounted.pdMode
      },
      params: schedulerParams(raw.params),
      metrics: raw.metrics ? schedulerMetrics(raw.metrics) : null,
      error: raw.error
    };
  }

  function hostThread(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      comm: raw.comm, rank: raw.rank, running_us: raw.runningUs, pid_count: raw.pidCount,
      preempt_us: raw.preemptUs, resource_us: raw.resourceUs, irq_us: raw.irqUs,
      switches: raw.switches, migrations: raw.migrations
    };
  }

  function hostState(api) {
    var raw = api.get_context() || {};
    var rawSummary = raw.summary && typeof raw.summary === 'object' ? raw.summary : null;
    var summary = rawSummary ? {
      duration_us: rawSummary.durationUs, start_ts: rawSummary.startTs, end_ts: rawSummary.endTs,
      cpu_count: rawSummary.cpuCount,
      cpus: Array.isArray(rawSummary.cpus) ? rawSummary.cpus.slice(0, 256) : null,
      event_count: rawSummary.eventCount, parsed_events: rawSummary.parsedEvents,
      thread_count: rawSummary.threadCount, task_count: rawSummary.taskCount,
      warnings: Array.isArray(rawSummary.warnings) ? rawSummary.warnings.slice(0, 10) : null
    } : null;
    return {
      ready: !!raw.ready, error: raw.error, format: raw.format,
      file: raw.file ? baseName(raw.file) : null,
      cpu_filter: raw.cpuFilter,
      summary: summary,
      selected: hostThread(raw.selected),
      top: Array.isArray(raw.top) ? raw.top.slice(0, 8).map(hostThread) : null
    };
  }

  function memoryState(api) {
    var raw = api.get_context() || {};
    return {
      ready: true,
      model: raw.model, quantization: raw.quantization, device_type: raw.device_type,
      num_npus: raw.num_npus, tp: raw.tp, input_len: raw.input_len, output_len: raw.output_len,
      error: raw.error, has_result: !!raw.hasResult, result: raw.result || null
    };
  }

  function workloadState() {
    var meta = null;
    try { if (PA.group && PA.group.snapshotMeta) meta = PA.group.snapshotMeta(); } catch (e) {}
    var web = webState();
    return {
      ready: !!(meta && meta.ready),
      group_id: meta && meta.group_id, group_name: meta && meta.group_name,
      dataset_id: web && web.datasetId, dataset_label: web && web.label,
      form: web && web.form, model: web && web.model,
      selection: web && web.selection, card: web && web.card,
      selection_label: web && web.selectionLabel,
      layer_count: web && web.layerCount, rank_count: web && web.rankCount
    };
  }

  function readPageState(page) {
    if (!page || !page.id) return null;
    if (page.id === 'workload-analysis') return workloadState();
    if (page.id === 'kv-calculator') return readBridgeState('frame-kv', 'memory', memoryState);
    if (page.id === 'vllm-scheduler') return readBridgeState('frame-scheduler', 'scheduler', schedulerState);
    if (page.id === 'host-analysis') return readBridgeState('frame-host', 'hostcpu', hostState);
    return { ready: true };
  }

  function readSnapshot() {
    var page = pageInfo();
    return { page: page, context: collectContext(), page_state: readPageState(page) };
  }

  function contextWithPage(snapshot) {
    var context = Object.assign({}, snapshot.context);
    context.page = snapshot.page;
    if (snapshot.page_state) context.page_state = snapshot.page_state;
    context.recent_actions = recentActions.slice(-MAX_ACTIONS);
    return prune(context);
  }

  function contextRootId(context) {
    return context.mcp && context.mcp.root_id || null;
  }

  function addAction(kind, page, summary, changes) {
    var action = {
      kind: kind,
      at: Date.now(),
      page_id: page && page.id || 'unknown',
      title: page && page.title || '',
      summary: String(summary || '').slice(0, 200)
    };
    var allowed = PARAM_CHANGE_FIELDS[kind];
    if (allowed && Array.isArray(changes) && changes.length) {
      var bounded = [];
      changes.forEach(function (change) {
        if (!change || allowed.indexOf(change.key) === -1 || bounded.length >= MAX_ACTION_CHANGES) return;
        bounded.push({
          key: change.key,
          before: scalarValue(change.before),
          after: scalarValue(change.after)
        });
      });
      if (bounded.length) action.changes = bounded;
    }
    recentActions.push(action);
    if (recentActions.length > MAX_ACTIONS) recentActions.splice(0, recentActions.length - MAX_ACTIONS);
  }

  function track(slot, value, onChange) {
    if (value === null || value === undefined) return;
    if (!(slot in baselines)) {
      baselines[slot] = value;
      return;
    }
    if (baselines[slot] === value) return;
    var previous = baselines[slot];
    baselines[slot] = value;
    onChange(previous, value);
  }

  function displayNumber(value, digits) {
    return typeof value === 'number' && isFinite(value) ? value.toFixed(digits) : '未知';
  }

  function changedKeys(previous, current) {
    if (!previous || !current) return [];
    var keys = [];
    Object.keys(current).forEach(function (key) {
      if (JSON.stringify(previous[key]) !== JSON.stringify(current[key])) keys.push(key);
    });
    return keys;
  }

  function scalarValue(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return isFinite(value) ? value : null;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80);
    }
    return null;
  }

  function flattenParamValues(value, prefix, out) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
    Object.keys(value).forEach(function (key) {
      var raw = value[key];
      var full = prefix ? prefix + '.' + key : key;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        flattenParamValues(raw, full, out);
      } else {
        out[full] = scalarValue(raw);
      }
    });
    return out;
  }

  function paramChanges(kind, previous, current) {
    var fields = PARAM_CHANGE_FIELDS[kind];
    if (!fields || !previous || !current) return [];
    var before = flattenParamValues(previous, '', {});
    var after = flattenParamValues(current, '', {});
    var changes = [];
    for (var i = 0; i < fields.length && changes.length < MAX_ACTION_CHANGES; i++) {
      var key = fields[i];
      var beforeValue = before[key] === undefined ? null : before[key];
      var afterValue = after[key] === undefined ? null : after[key];
      if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) {
        changes.push({ key: key, before: beforeValue, after: afterValue });
      }
    }
    return changes;
  }

  function observeChanges(snapshot) {
    var rootId = contextRootId(snapshot.context);
    if (rootId) {
      if (observedRootId && observedRootId !== rootId) {
        recentActions = [];
        observedPageId = null;
        baselines = {};
      }
      observedRootId = rootId;
    }
    var page = snapshot.page;
    var view = snapshot.page_state || {};
    if (observedPageId !== page.id) {
      if (observedPageId !== null) addAction('navigate', page, '切换到 ' + page.title);
      observedPageId = page.id;
      // host 的文件与线程基线跨页保留：首次加载完成可能早于切页后的首次轮询，
      // 删掉基线会把“打开文件”当成初始状态而漏记动作。
      ['selection', 'schedulerParams', 'schedulerMetrics', 'memoryParams', 'memoryResult']
        .forEach(function (slot) { delete baselines[slot]; });
    }
    track('groupId', snapshot.context.group_id, function (previous, current) {
      addAction('group_switch', page, '切换数据组到 ' + (snapshot.context.group_name || current));
    });
    if (page.id === 'workload-analysis' && view.selection) {
      var selectionKey = JSON.stringify({ selection: view.selection, card: view.card || null });
      track('selection', selectionKey, function () {
        addAction('selection', page, '选择 ' + (view.selection_label || '负载项'));
      });
    }
    if (page.id === 'vllm-scheduler') {
      if (view.params) {
        var paramsKey = JSON.stringify(view.params);
        track('schedulerParams', paramsKey, function (previous, current) {
          var previousParams = JSON.parse(previous);
          var currentParams = JSON.parse(current);
          var keys = changedKeys(previousParams, currentParams);
          var changes = paramChanges('scheduler_params', previousParams, currentParams);
          addAction('scheduler_params', page,
            '修改调度参数' + (keys.length ? '：' + keys.slice(0, 5).join(', ') : ''), changes);
        });
      }
      if (view.metrics) {
        var metricsKey = JSON.stringify(view.metrics);
        track('schedulerMetrics', metricsKey, function () {
          var metrics = view.metrics;
          addAction('scheduler_result', page,
            '调度仿真：TTFT均值 ' + displayNumber(metrics.ttft_mean, 2) + 's，TPOT均值 ' +
            displayNumber(metrics.tpot_mean, 2) + 's，吞吐 ' + displayNumber(metrics.throughput, 2));
        });
      }
    }
    if (page.id === 'kv-calculator') {
      var currentMemoryParams = {
        model: view.model, quantization: view.quantization, device_type: view.device_type,
        num_npus: view.num_npus, tp: view.tp, input_len: view.input_len, output_len: view.output_len
      };
      var memoryParamsKey = JSON.stringify(currentMemoryParams);
      track('memoryParams', memoryParamsKey, function (previous, current) {
        var changes = paramChanges('memory_params', JSON.parse(previous), JSON.parse(current));
        addAction('memory_params', page, '修改显存参数：' + (view.model || '未知模型') +
          '，TP ' + (view.tp == null ? '未知' : view.tp) +
          '，输入/输出 ' + (view.input_len == null ? '未知' : view.input_len) + '/' +
          (view.output_len == null ? '未知' : view.output_len), changes);
      });
      if (view.result) {
        var memoryResultKey = JSON.stringify(view.result);
        track('memoryResult', memoryResultKey, function () {
          var result = view.result;
          if (result.error) {
            addAction('memory_result', page, '显存计算失败：' + result.error);
            return;
          }
          var concurrency = result.concurrency || {};
          var gib = result.gib || {};
          addAction('memory_result', page, '计算显存：有效并发 ' +
            (concurrency.effective == null ? '未知' : concurrency.effective) +
            '，可用 KV ' + displayNumber(gib.available_kv, 2) + ' GiB');
        });
      }
    }
    if (page.id === 'host-analysis') {
      if (view.ready && view.file) {
        var fileKnown = Object.prototype.hasOwnProperty.call(baselines, 'hostFile');
        if (!fileKnown || baselines.hostFile !== view.file) {
          baselines.hostFile = view.file;
          addAction('host_file', page, '打开 Host trace：' + view.file);
          if (fileKnown) delete baselines.hostThreadId;
        }
      }
      if (view.ready && view.selected) {
        var threadId = String(view.selected.comm || '') + '\u0000' +
          String(view.selected.rank == null ? '' : view.selected.rank);
        track('hostThreadId', threadId, function () {
          addAction('host_thread', page, '选中 Host 线程：' + (view.selected.comm || '未知线程') +
            (view.selected.rank == null ? '' : ' #' + view.selected.rank));
        });
      }
    }
  }

  function collectContext() {
    var meta = null;
    try { if (PA.group && PA.group.snapshotMeta) meta = PA.group.snapshotMeta(); } catch (e) {}
    var web = webState();
    var mcp = null;
    try {
      if (PA.localRoot) {
        mcp = meta && meta.group_id ? PA.localRoot.statusOf(meta.group_id) : PA.localRoot.rootInfo();
      }
    } catch (e) {}
    var context = {
      group_id: meta && meta.group_id || null,
      group_name: meta && meta.group_name || null,
      ready: !!(meta && meta.ready),
      dataset_id: web && web.datasetId || null,
      dataset_label: web && web.label || null,
      form: web && web.form || null,
      model: web && web.model || null,
      selection: web && web.selection || null,
      card: web && web.card || null,
      selection_label: web && web.selectionLabel || null,
      layer_count: web && web.layerCount,
      rank_count: web && web.rankCount,
      mcp: mcp
    };
    if (workbenchCache) context.workbench = workbenchCache;
    return prune(context);
  }

  /* ---------------- 工作台挂载清单（只上报元数据） ---------------- */
  var MAX_WORKBENCH_GROUPS = 32;
  var MAX_WORKBENCH_SOURCES = 12;
  var workbenchCache = null;
  var workbenchLoadP = null;
  var tickCount = 0;
  var lastTickError = null;
  var busySince = 0;

  function mountFileName(label) {
    if (label === null || label === undefined) return null;
    var text = String(label).replace(/[\\/]+/g, '/');
    text = text.slice(text.lastIndexOf('/') + 1).replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!text || text === '.' || text === '..') return null;
    return text.slice(0, 200);
  }

  function mountSource(type, label) {
    var name = mountFileName(label);
    return name ? { type: type, name: name } : null;
  }

  function pushMount(sources, source) {
    if (!source || sources.length >= MAX_WORKBENCH_SOURCES) return;
    sources.push(source);
  }

  async function collectWorkbench() {
    var api = root.PA || {};
    var group = api.group;
    var lr = api.localRoot;
    var store = api.store;
    if (!group || typeof group.list !== 'function' || typeof group.get !== 'function') return null;
    var list;
    try { list = await Promise.resolve(group.list()); } catch (e) { return null; }
    if (!Array.isArray(list)) return null;
    var groups = [];
    for (var i = 0; i < list.length && groups.length < MAX_WORKBENCH_GROUPS; i++) {
      var meta = list[i] || {};
      var gid = typeof meta.id === 'string' ? meta.id : '';
      if (!gid) continue;
      var rec = null;
      try { rec = await Promise.resolve(group.get(gid)); } catch (e) { rec = null; }
      var members = rec && rec.members ? rec.members : {};
      var sources = [];
      // Profiling 只上报数据集显示名，不上报目录句柄或本机路径
      if (members.profiling) {
        var dsName = null;
        try {
          if (store && typeof store.getMeta === 'function') {
            var dsMeta = await Promise.resolve(store.getMeta(members.profiling));
            dsName = dsMeta && dsMeta.name ? dsMeta.name : null;
          }
        } catch (e) { /* 记录缺失时用数据集 id 兜底 */ }
        pushMount(sources, mountSource('profiling', dsName || members.profiling));
      }
      var scheduler = members.scheduler && typeof members.scheduler === 'object' ? members.scheduler : {};
      ['log', 'logP', 'logD', 'plot', 'stats'].forEach(function (slot) {
        pushMount(sources, mountSource(slot, scheduler[slot]));
      });
      pushMount(sources, mountSource('host', members.host));
      var groupOut = {
        id: String(gid).slice(0, 128),
        name: String(rec && rec.name || meta.name || gid).slice(0, 200),
        sources: sources
      };
      try {
        if (lr && typeof lr.statusOf === 'function') groupOut.mcp = lr.statusOf(gid);
      } catch (e) { /* 本地登记状态缺失不影响挂载清单 */ }
      groups.push(groupOut);
    }
    return { ready: true, groups: groups };
  }

  function refreshWorkbench() {
    if (workbenchLoadP) return workbenchLoadP;
    workbenchLoadP = collectWorkbench().then(function (value) {
      workbenchCache = value;
      workbenchLoadP = null;
    }, function (error) {
      lastTickError = String((error && error.message) || error);
      workbenchCache = null;
      workbenchLoadP = null;
    });
    return workbenchLoadP;
  }

  async function requestJson(path, options) {
    var opts = Object.assign({ credentials: 'same-origin' }, options || {});
    // 联动请求有界：中继偶发挂起时不阻塞轮询循环
    if (root.AbortSignal && typeof root.AbortSignal.timeout === 'function') {
      opts.signal = root.AbortSignal.timeout(5000);
    }
    var response = await root.fetch(linkUrl(path), opts);
    var data = null;
    try { data = await response.json(); } catch (e) { data = null; }
    return { status: response.status, data: data };
  }

  async function createSession() {
    var result = await requestJson(API + '/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (result.status !== 200 || !result.data || !result.data.session) throw new Error('create_session_failed');
    var session = result.data.session;
    state.session_id = session.session_id;
    state.browser_token = session.browser_token;
    state.version = 0;
    state.last_context_key = null;
    saveState();
    serverInfo = { paired: false, pair_code: session.pair_code, pair_expires_at: session.pair_expires_at || null, agent_name: null, binding: null, bindingLoaded: false };
    setStatus('waiting', '等待 Agent 配对，请在 MCP 客户端输入配对码');
  }

  async function pollSession(context) {
    var headers = { 'Content-Type': 'application/json', 'X-PAE-Link-Token': state.browser_token };
    return requestJson(API + '/sessions/' + encodeURIComponent(state.session_id) + '/poll', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ client_version: state.version, context: context })
    });
  }

  function applyPollData(data) {
    serverInfo = {
      paired: !!data.paired,
      pair_code: data.pair_code || null,
      pair_expires_at: data.pair_expires_at || null,
      pair_expired: !!data.pair_expired,
      agent_name: data.agent_name || null,
      binding: data.binding || null,
      bindingLoaded: true,
      current_group_id: data.current_group_id || null
    };
    if (!data.paired) {
      if (data.pair_expired) setStatus('waiting', '配对码已过期，正在重新生成…');
      else setStatus('waiting', '等待 Agent 配对，请在 MCP 客户端输入配对码');
      return;
    }
    var binding = data.binding;
    if (binding && binding.local_group) setStatus('paired', '已配对，当前组已绑定本地数据组 ' + binding.local_group);
    else setStatus('paired', '已配对，当前网页组尚未绑定本地数据组');
  }

  async function handleCommand(command, polledContext) {
    var context = contextWithPage(readSnapshot());
    if (contextRootId(context) !== contextRootId(polledContext)) return;
    if (!command || command.expected_version !== state.version) {
      await sendAck(command, { ok: false, code: 'stale_selection', message: '网页当前选择已经变化，旧定位请求未应用' }, context, false);
      return;
    }
    // 数据组隔离：指令签发时的组与当前组不一致时拒绝应用（不把旧请求写到新目标）
    if (command.expected_group_id && context.group_id !== command.expected_group_id) {
      await sendAck(
        command,
        { ok: false, code: 'group_mismatch', message: '网页当前数据组已切换，拒绝把旧请求应用到新数据组' },
        context,
        false
      );
      return;
    }
    var result = null;
    try {
      var kind = command.kind || 'locate';
      if (kind === 'locate') {
        var frame = workloadFrame();
        var win = frame && frame.contentWindow;
        if (!win || !win.PA || !win.PA.ui || typeof win.PA.ui.webLocate !== 'function') {
          result = { ok: false, code: 'web_not_ready', message: '负载分析页面尚未打开，请先切换到负载分析页' };
        } else {
          result = await boundedCommand(
            function () { return win.PA.ui.webLocate(command.target); },
            6000,
            function () { return { ok: false, code: 'locate_timeout', message: '网页定位执行超时，请稍后重试' }; }
          );
        }
      } else if (kind === 'scheduler_params') {
        result = await boundedCommand(
          function () { return applySchedulerParams(command); },
          8000,
          function () { return { ok: false, code: 'apply_timeout', message: '网页应用调度参数超时' }; }
        );
      } else if (kind === 'memory_params') {
        result = await boundedCommand(
          function () { return applyMemoryParams(command); },
          12000,
          function () { return { ok: false, code: 'apply_timeout', message: '网页应用显存参数超时' }; }
        );
      } else {
        result = { ok: false, code: 'unsupported_command', message: '未知的指令类型：' + String(kind).slice(0, 40) };
      }
    } catch (e) {
      result = { ok: false, code: 'locate_failed', message: '网页无法应用这次定位' };
    }
    var snapshot = readSnapshot();
    if (contextRootId(snapshot.context) !== contextRootId(polledContext)) return;
    if (result && result.ok) {
      state.version += 1;
      observeChanges(snapshot);
      var newContext = contextWithPage(snapshot);
      state.last_context_key = JSON.stringify(newContext);
      saveState();
      await sendAck(command, { ok: true, applied: result.applied }, newContext, true);
      setStatus('paired', '已应用 Agent 定位请求');
    } else {
      await sendAck(
        command,
        {
          ok: false,
          code: result && result.code || 'locate_failed',
          message: result && result.message || '网页无法应用这次定位'
        },
        context,
        false
      );
      setStatus('paired', (result && result.message) || '网页无法应用这次定位');
    }
  }

  var SCHEDULER_APPLY_KEY_MAP = {
    mnbt: 'mnbt', mns: 'mns', mml: 'mml', kv_tokens: 'kvTokens', block_size: 'blockSize',
    chunked: 'chunked', long_th: 'longTh', max_pp: 'maxPP', policy: 'policy', srf_th: 'srfTh',
    long_max_wait_ms: 'longMaxWaitMs', prefix_cache: 'prefixCache', prefix_hit: 'prefixHit',
    mode: 'mode', rate: 'rate', client_c: 'clientC', req_num: 'reqNum', pd_mode: 'pdMode',
    p_parallel: 'pParallel', d_parallel: 'dParallel'
  };

  function applySchedulerParams(command) {
    var page = pageInfo();
    if (page.id !== 'vllm-scheduler') {
      return Promise.resolve({
        ok: false, code: 'page_not_ready',
        message: '网页不在调度仿真页，无法应用调度参数；请先切到调度仿真页'
      });
    }
    var api = frameApi('frame-scheduler', 'scheduler');
    if (!api || typeof api.simulate !== 'function') {
      return Promise.resolve({ ok: false, code: 'web_not_ready', message: '调度仿真页查询桥尚未就绪' });
    }
    var raw = command.params || {};
    var over = {};
    Object.keys(SCHEDULER_APPLY_KEY_MAP).forEach(function (key) {
      if (raw[key] !== undefined && raw[key] !== null) over[SCHEDULER_APPLY_KEY_MAP[key]] = raw[key];
    });
    if (!Object.keys(over).length) {
      return Promise.resolve({ ok: false, code: 'invalid_params', message: '调度参数为空' });
    }
    try {
      var st = api.simulate(over);
      if (!st || !st.ready) {
        return Promise.resolve({
          ok: false, code: 'apply_failed',
          message: (st && st.error) || '调度仿真页尚未完成仿真'
        });
      }
      return Promise.resolve({
        ok: true,
        applied: {
          ready: true,
          params: schedulerParams(st.params),
          metrics: schedulerMetrics(st.metrics),
          dataset: st.dataset,
          pd_mode: st.pdMode,
          precision: st.precision && st.precision.tier ? st.precision.tier : (st.precision || null),
          error: st.error || null
        }
      });
    } catch (e) {
      return Promise.resolve({ ok: false, code: 'apply_failed', message: '网页应用调度参数失败' });
    }
  }

  function applyMemoryParams(command) {
    var page = pageInfo();
    if (page.id !== 'kv-calculator') {
      return Promise.resolve({
        ok: false, code: 'page_not_ready',
        message: '网页不在显存计算页，无法应用显存参数；请先切到显存计算页'
      });
    }
    var api = frameApi('frame-kv', 'memory');
    if (!api || typeof api.apply !== 'function') {
      return Promise.resolve({ ok: false, code: 'web_not_ready', message: '显存计算页查询桥尚未就绪' });
    }
    var raw = command.params || {};
    var over = {};
    ['model', 'quantization', 'device_type', 'num_npus', 'tp', 'input_len', 'output_len']
      .forEach(function (key) {
        if (raw[key] !== undefined && raw[key] !== null) over[key] = raw[key];
      });
    if (!Object.keys(over).length) {
      return Promise.resolve({ ok: false, code: 'invalid_params', message: '显存参数为空' });
    }
    try {
      var st = api.apply(over);
      if (!st || st.error) {
        return Promise.resolve({
          ok: false, code: 'apply_failed',
          message: (st && st.error) || '显存计算页应用参数失败'
        });
      }
      return Promise.resolve({ ok: true, applied: { ready: true, result: st, error: null } });
    } catch (e) {
      return Promise.resolve({ ok: false, code: 'apply_failed', message: '网页应用显存参数失败' });
    }
  }

  /* 指令执行上限：网页操作（定位/参数应用）在浏览器侧有界执行，
   * 避免异步回执迟迟不来把联动轮询卡死；超时也照常回执（明确失败码）。 */
  function boundedCommand(promiseFactory, timeoutMs, onTimeout) {
    return new Promise(function (resolve) {
      var timer = null;
      var settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        if (timer) root.clearTimeout(timer);
        resolve(value);
      }
      timer = root.setTimeout(function () {
        finish((onTimeout && onTimeout()) || { ok: false, code: 'command_timeout', message: '网页执行指令超时' });
      }, timeoutMs);
      Promise.resolve()
        .then(promiseFactory)
        .then(finish, function () {
          finish({ ok: false, code: 'command_failed', message: '网页执行指令失败' });
        });
    });
  }

  async function sendAck(command, result, context, bumpVersion) {
    if (!command || !state.session_id) return;
    var payload = Object.assign({ client_version: state.version, context: context }, result);
    var headers = { 'Content-Type': 'application/json', 'X-PAE-Link-Token': state.browser_token };
    try {
      var response = await requestJson(
        API + '/sessions/' + encodeURIComponent(state.session_id) + '/commands/' + encodeURIComponent(command.request_id) + '/ack',
        { method: 'POST', headers: headers, body: JSON.stringify(payload) }
      );
      if (response.status === 409 && response.data && response.data.error && response.data.error.code === 'stale_client_version') {
        var current = response.data.error.details && response.data.error.details.current_version;
        if (typeof current === 'number') {
          state.version = current + 1;
          state.last_context_key = JSON.stringify(context);
          saveState();
        }
      }
      if (response.status === 404 || response.status === 401) {
        clearState();
      }
      if (bumpVersion) render();
    } catch (e) {
      render();
    }
  }

  function setStatus(kind, text) {
    statusKind = kind;
    statusText = text;
    render();
  }

  function syncContext(context) {
    var key = JSON.stringify(context);
    if (state.last_context_key === key) return context;
    state.version += 1;
    state.last_context_key = key;
    saveState();
    return context;
  }

  async function tick() {
    if (busy) {
      // 看门狗：单轮执行超过 12s 视为联动轮询卡死，强制复位后继续（不阻塞网页其他功能）
      if (busySince && Date.now() - busySince > 12000) {
        busy = false;
        busySince = 0;
        lastTickError = 'watchdog:busy_reset';
      } else {
        return;
      }
    }
    busy = true;
    busySince = Date.now();
    try {
      if (!state.session_id) await createSession();
      // 工作台摘要每 ~4.5s 刷新一次（IndexedDB 汇总，不占用每次轮询）
      tickCount += 1;
      if (tickCount % 5 === 1) refreshWorkbench();
      var snapshot = readSnapshot();
      observeChanges(snapshot);
      var context = syncContext(contextWithPage(snapshot));
      var response = await pollSession(context);
      if (response.status === 409 && response.data && response.data.error && response.data.error.code === 'stale_client_version') {
        var current = response.data.error.details && response.data.error.details.current_version;
        if (typeof current === 'number') {
          state.version = current + 1;
          state.last_context_key = JSON.stringify(context);
          saveState();
        }
        return;
      }
      if (response.status === 404 || response.status === 401) {
        clearState();
        setStatus('connecting', '网页联动会话已失效，正在重新建立…');
        return;
      }
      if (response.status !== 200 || !response.data) {
        setStatus('error', '联动服务返回异常，稍后自动重试');
        return;
      }
      applyPollData(response.data);
      if (!response.data.paired && response.data.pair_expired) {
        clearState();
        return;
      }
      if (response.data.pending_command) await handleCommand(response.data.pending_command, context);
    } catch (e) {
      lastTickError = String((e && e.message) || e);
      setStatus('error', '无法连接本机联动服务，页面其他功能不受影响');
    } finally {
      busy = false;
      busySince = 0;
      try {
        render();
      } catch (renderError) {
        lastTickError = 'render:' + String((renderError && renderError.message) || renderError);
      }
      // 轮询周期由 start() 启动的 setInterval 统一驱动，单轮不再自行续期，
      // 配合 busy 看门狗，联动轮询循环在网页生命周期内不会因单轮异常永久停摆。
    }
  }

  function copyPairCode() {
    if (!els || !serverInfo.pair_code) return;
    var text = serverInfo.pair_code;
    if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
      root.navigator.clipboard.writeText(text).then(function () {
        if (els) els.copy.textContent = '已复制';
      }).catch(function () {
        if (els) els.copy.textContent = '复制失败，请手动选择';
      });
    } else if (els) {
      els.copy.textContent = '请手动选择配对码';
    }
  }

  async function refreshPair() {
    if (els && els.refresh) els.refresh.disabled = true;
    try {
      if (!state.session_id) {
        clearState();
        setStatus('connecting', '正在重新生成配对码…');
        return;
      }
      var response = await requestJson(API + '/sessions/' + encodeURIComponent(state.session_id) + '/pair-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PAE-Link-Token': state.browser_token },
        body: '{}'
      });
      if (response.status === 404 || response.status === 401) {
        clearState();
        setStatus('connecting', '网页联动会话已失效，正在重新建立…');
        return;
      }
      if (response.status !== 200 || !response.data || !response.data.pair_code) {
        setStatus('error', '重新生成配对码失败，请稍后重试');
        return;
      }
      serverInfo.pair_code = response.data.pair_code;
      serverInfo.pair_expires_at = response.data.pair_expires_at || null;
      serverInfo.pair_expired = false;
      if (typeof response.data.paired === 'boolean') serverInfo.paired = response.data.paired;
      if (els && els.copy) els.copy.textContent = '复制';
      render();
    } catch (e) {
      setStatus('error', '无法连接本机联动服务，页面其他功能不受影响');
    } finally {
      if (els && els.refresh) els.refresh.disabled = false;
    }
  }

  function formatPairExpiry(value) {
    if (!value) return '';
    var date = new Date(value * 1000);
    if (isNaN(date.getTime())) return '';
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  function ensureUi() {
    if (els) return;
    var wrap = document.createElement('div');
    wrap.id = 'pae-web-link';
    wrap.innerHTML =
      '<button type="button" id="pae-web-link-toggle" aria-expanded="false" aria-controls="pae-web-link-panel">' +
        '<span class="pae-web-link-dot"></span><span>MCP 联动</span>' +
      '</button>' +
      '<div id="pae-web-link-panel" hidden role="dialog" aria-label="本机 MCP 联动">' +
        '<div class="pae-web-link-head"><strong>本机 MCP 联动</strong><button type="button" id="pae-web-link-close" aria-label="关闭">×</button></div>' +
        '<div id="pae-web-link-status" class="pae-web-link-status"></div>' +
        '<div id="pae-web-link-pair" class="pae-web-link-pair">' +
          '<div id="pae-web-link-code-block" hidden>' +
            '<div class="pae-web-link-label">给 Agent 的配对码</div>' +
            '<div class="pae-web-link-pair-row"><code id="pae-web-link-code"></code>' +
            '<button type="button" id="pae-web-link-copy">复制</button></div>' +
            '<div id="pae-web-link-expiry" class="pae-web-link-expiry"></div>' +
          '</div>' +
          '<button type="button" id="pae-web-link-refresh">重新生成配对码</button>' +
          '<div class="pae-web-link-hint">把配对码填进 MCP 客户端的 <code>pair_web_session</code> 即可。</div>' +
        '</div>' +
        '<div id="pae-web-link-detail" class="pae-web-link-detail"></div>' +
        '<div class="pae-web-link-hint">只同步当前选择与定位指令，原始数据留在这台电脑。</div>' +
      '</div>';
    document.body.appendChild(wrap);

    var style = document.createElement('style');
    style.id = 'pae-web-link-style';
    style.textContent =
      '#pae-web-link{position:fixed;left:16px;bottom:16px;z-index:60;font:12px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2937}' +
      '#pae-web-link button{font:inherit;cursor:pointer;border:1px solid #cbd5e1;background:#fff;color:#1f2937;border-radius:6px;padding:5px 10px}' +
      '#pae-web-link button:hover{background:#f1f5f9}' +
      '#pae-web-link-toggle{display:flex;align-items:center;gap:6px;box-shadow:0 2px 8px rgba(15,23,42,.18)}' +
      '.pae-web-link-dot{width:8px;height:8px;border-radius:50%;background:#94a3b8;display:inline-block}' +
      '#pae-web-link[data-kind="waiting"] .pae-web-link-dot{background:#f59e0b}' +
      '#pae-web-link[data-kind="paired"] .pae-web-link-dot{background:#10b981}' +
      '#pae-web-link[data-kind="error"] .pae-web-link-dot{background:#ef4444}' +
      '#pae-web-link-panel{position:absolute;left:0;bottom:38px;width:300px;max-width:calc(100vw - 32px);padding:10px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.22)}' +
      '#pae-web-link-panel[hidden]{display:none}' +
      '.pae-web-link-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}' +
      '.pae-web-link-head button{border:0;padding:0 4px;font-size:16px;background:transparent}' +
      '.pae-web-link-status{margin:4px 0 6px;word-break:break-word}' +
      '.pae-web-link-pair{border-top:1px solid #e2e8f0;padding-top:6px;margin-top:6px}' +
      '.pae-web-link-pair[hidden]{display:none}' +
      '.pae-web-link-label{color:#64748b;margin-bottom:3px}' +
      '.pae-web-link-pair-row{display:flex;align-items:center;gap:6px;margin-bottom:4px}' +
      '.pae-web-link-pair-row code{font-size:16px;letter-spacing:1px;font-weight:600}' +
      '.pae-web-link-expiry{color:#64748b;margin-bottom:4px}' +
      '.pae-web-link-detail{border-top:1px solid #e2e8f0;padding-top:6px;margin-top:6px;white-space:pre-wrap;word-break:break-word}' +
      '.pae-web-link-hint{color:#64748b;margin-top:4px}' +
      '.pae-web-link-link{border:0;background:transparent;padding:0;color:#2563eb;text-decoration:underline}' +
      'html.pae-theme-dark #pae-web-link,html.dark #pae-web-link{color:#e5e7eb}' +
      'html.pae-theme-dark #pae-web-link-panel,html.dark #pae-web-link-panel,html.pae-theme-dark #pae-web-link button,html.dark #pae-web-link button{background:#111827;color:#e5e7eb;border-color:#374151}' +
      'html.pae-theme-dark #pae-web-link button:hover,html.dark #pae-web-link button:hover{background:#1f2937}' +
      'html.pae-theme-dark .pae-web-link-pair,html.dark .pae-web-link-pair,html.pae-theme-dark .pae-web-link-detail,html.dark .pae-web-link-detail{border-color:#374151}' +
      'html.pae-theme-dark .pae-web-link-label,html.dark .pae-web-link-label,html.pae-theme-dark .pae-web-link-hint,html.dark .pae-web-link-hint{color:#9ca3af}';
    document.head.appendChild(style);

    els = {
      wrap: wrap,
      toggle: document.getElementById('pae-web-link-toggle'),
      panel: document.getElementById('pae-web-link-panel'),
      close: document.getElementById('pae-web-link-close'),
      status: document.getElementById('pae-web-link-status'),
      pairBox: document.getElementById('pae-web-link-pair'),
      codeBlock: document.getElementById('pae-web-link-code-block'),
      code: document.getElementById('pae-web-link-code'),
      copy: document.getElementById('pae-web-link-copy'),
      expiry: document.getElementById('pae-web-link-expiry'),
      refresh: document.getElementById('pae-web-link-refresh'),
      detail: document.getElementById('pae-web-link-detail')
    };
    els.toggle.addEventListener('click', function () {
      var hidden = els.panel.hidden;
      els.panel.hidden = !hidden;
      els.toggle.setAttribute('aria-expanded', String(hidden));
    });
    els.close.addEventListener('click', function () {
      els.panel.hidden = true;
      els.toggle.setAttribute('aria-expanded', 'false');
    });
    els.copy.addEventListener('click', copyPairCode);
    els.refresh.addEventListener('click', refreshPair);
    render();
  }

  function render() {
    if (!els) return;
    els.wrap.setAttribute('data-kind', statusKind);
    els.status.textContent = statusText;
    var unpaired = !serverInfo.paired;
    var hasCode = !!serverInfo.pair_code;
    els.codeBlock.hidden = !hasCode;
    els.code.textContent = serverInfo.pair_code || '';
    if (hasCode) {
      var expiry = formatPairExpiry(serverInfo.pair_expires_at);
      els.expiry.textContent = (expiry ? '有效期至 ' + expiry : '') + (serverInfo.pair_expired ? '（已过期，请重新生成）' : '');
    } else {
      els.expiry.textContent = '';
    }
    // 面板折叠时不读取页面快照：避免每次轮询都同步访问工作负载 iframe
    // （同进程 iframe 的重渲染会拖住联动轮询），打开面板时才刷新详情。
    if (els.panel && els.panel.hidden) return;
    var context = contextWithPage(readSnapshot());
    var lines = [];
    lines.push('当前页面：' + pageInfo().title);
    lines.push('当前数据组：' + (context.group_name || '未选择'));
    if (context.dataset_label) lines.push('当前数据：' + context.dataset_label);
    if (context.selection_label) lines.push('当前选择：' + context.selection_label);
    if (!unpaired) {
      if (serverInfo.binding && serverInfo.binding.local_group) lines.push('已绑定本地组：' + serverInfo.binding.local_group);
      else if (serverInfo.bindingLoaded) lines.push('当前组尚未绑定本地组（由 Agent 绑定）');
    }
    els.detail.textContent = lines.join('\n');
  }

  function start() {
    bootStarted = true;
    if (bootObserver) {
      bootObserver.disconnect();
      bootObserver = null;
    }
    loadState();
    ensureUi();
    if (typeof root.fetch !== 'function') {
      setStatus('error', '当前浏览器不支持网页联动');
      return;
    }
    refreshWorkbench();
    try {
      // 本地数据根登记状态变化时立即刷新工作台摘要
      if (typeof root.addEventListener === 'function') {
        root.addEventListener('pae-local-root-change', function () { refreshWorkbench(); }, false);
      }
    } catch (e) { /* 事件监听失败不阻塞 */ }
    try {
      // 标签页从后台回到前台时立即恢复轮询（浏览器会节流后台定时器）
      if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('visibilitychange', function () {
          if (!document.hidden) void tick();
        });
      }
    } catch (e) { /* 事件监听失败不阻塞 */ }
    if (!pollTimer) pollTimer = root.setInterval(function () { void tick(); }, POLL_MS);
    void tick();
  }

  function boot() {
    if (bootStarted) return;
    if (document.getElementById('frame-workload')) {
      start();
      return;
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
      return;
    }
    if (bootObserver) return;
    bootObserver = new MutationObserver(function () {
      if (!bootStarted && document.getElementById('frame-workload')) start();
    });
    bootObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  PA.webLink = {
    boot: boot
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
