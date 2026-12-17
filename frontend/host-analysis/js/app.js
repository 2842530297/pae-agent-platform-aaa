/* Host analysis page: open a local trace, parse in the browser, render. No upload. */
(function (global) {
  "use strict";

  var F = global.HA.format;
  var C = global.HA.charts;
  var ZERO = {
    runningUs: 0, sleepingUs: 0, runnableUs: 0,
    preemptUs: 0, preemptCount: 0, preemptPct: 0,
    resourceUs: 0, resourceCount: 0, resourcePct: 0,
    irqUs: 0, irqCount: 0, irqPct: 0,
    switches: 0, migrations: 0,
  };
  var FIELDS = [
    { id: "preemptUs", label: "被抢占时间", cls: "preempt", kind: "dur",
      help: "prev_state=R 被其它线程切走后、再次上 CPU 前的等待时长。" },
    { id: "preemptCount", label: "被抢占次数", cls: "preempt", kind: "int",
      help: "因被抢占（prev_state=R）而切出的次数。" },
    { id: "preemptPct", label: "被抢占百分比", cls: "preempt", kind: "pct",
      help: "被抢占时间相对本 pid 运行时长。运行满 10 ms 且大于 5% 视为存在性能问题，大于 10% 更严重；运行不足 10 ms 不评为瓶颈。" },
    { id: "resourceUs", label: "资源等待时间", cls: "resource", kind: "dur",
      help: "prev_state=D（不可中断睡眠）离开 CPU 后、被 wakeup 前的时长。" },
    { id: "resourceCount", label: "资源等待次数", cls: "resource", kind: "int",
      help: "进入 D 状态（资源等待）的次数。" },
    { id: "resourcePct", label: "资源等待百分比", cls: "resource", kind: "pct",
      help: "资源等待时间相对本 pid 运行时长。运行满 10 ms 且大于 5% 视为存在性能问题，大于 10% 更严重；运行不足 10 ms 不评为瓶颈。" },
    { id: "irqUs", label: "被中断时间", cls: "irq", kind: "dur",
      help: "该线程在 CPU 上时被硬中断 / 软中断占用的时长。" },
    { id: "irqCount", label: "被中断次数", cls: "irq", kind: "int",
      help: "该线程在 CPU 上时遇到的硬中断 / 软中断次数。" },
    { id: "irqPct", label: "被中断百分比", cls: "irq", kind: "pct",
      help: "被中断时间相对本 pid 运行时长。运行满 10 ms 且大于 5% 视为存在性能问题，大于 10% 更严重；运行不足 10 ms 不评为瓶颈。" },
    { id: "runningUs", label: "运行时间", cls: "", kind: "dur",
      help: "实际占用 CPU 的时长（不含 idle / swapper）。" },
    { id: "sleepingUs", label: "睡眠时间", cls: "", kind: "dur",
      help: "可中断睡眠等睡眠态等待时长（不含 D 状态）。" },
    { id: "runnableUs", label: "可执行时间", cls: "", kind: "dur",
      help: "已唤醒或被抢占后仍在 runqueue、尚未上 CPU 的时长。" },
    { id: "switches", label: "上下文切换次数", cls: "", kind: "int",
      help: "该 pid 作为 prev 被 sched_switch 切出的次数。" },
    { id: "migrations", label: "CPU 间迁移次数", cls: "", kind: "int",
      help: "sched_migrate_task 或跨核上线的次数。" },
  ];
  var CHART_PANELS = [
    { field: "preemptCount", title: "被抢占次数", ylabel: "次数", ms: false },
    { field: "preemptUs", title: "被抢占时间(ms)", ylabel: "时间(ms)", ms: true },
    { field: "resourceCount", title: "资源等待次数", ylabel: "次数", ms: false },
    { field: "resourceUs", title: "资源等待时间(ms)", ylabel: "时间(ms)", ms: true },
    { field: "migrations", title: "CPU 间迁移次数", ylabel: "次数", ms: false },
    { field: "irqUs", title: "被中断时间(ms)", ylabel: "时间(ms)", ms: true },
  ];
  var NOISE = [
    { id: "kworker", label: "kworker", re: /^kworker/i },
    { id: "ksoftirqd", label: "ksoftirqd", re: /^ksoftirqd/i },
    { id: "migration", label: "migration", re: /^migration(\/|$)/i },
    { id: "irq", label: "irq / sirq", re: /^(irq\/|sirq-|irq_)/i },
    { id: "watchdog", label: "watchdog", re: /^(nmi_)?watchdog(\/\d+|$)/i },
    { id: "rcu", label: "rcu", re: /^rcu_/i },
    { id: "kmm", label: "kswapd / kcompactd", re: /^(kswapd|kcompactd)/i },
    { id: "jbd", label: "jbd2 / ext4", re: /^(jbd2|ext4)/i },
  ];
  // Linux comm 最长 15 字。vllm-ascend 相关：含 vllm/ZMQbg/hccl/hccn/npu/RT_RECYCLE/MONITOR/Plog/hccp；
  // 以及 WatchdogMonitor、AtraceMonitor、PlogFlush、python3、acl_thread、release_thread、
  // CaffeTaskThread、adx_data_dump_t、TraceClientRecv、REPORT_RAS；首字母为 dev。
  var VLLM_SUB_RE = /vllm|zmqbg|hccl|hccn|npu|rt_recycle|monitor|plog|hccp/i;
  var VLLM_NAME_RE = /watchdogmonitor|atracemonitor|plogflush|python3|acl_thread|release_thread|caffetaskthread|adx_data_dump|traceclientrecv|report_ras/i;
  var VLLM_HELP = [
    { name: "含 vllm", mean: "vLLM 引擎、API、调度或 worker 线程，负责请求调度与推理主路径。" },
    { name: "ZMQbg", mean: "vLLM 进程之间用 ZeroMQ 传消息时的后台 IO 线程。" },
    { name: "python3", mean: "vLLM 所在 Python 进程的主线程，也可能是其它应用启动后的主线程。" },
    { name: "acl_thread", mean: "CANN ACL 运行时线程，向 NPU 下发任务并等待完成。分析瓶颈时优先看它。" },
    { name: "release_thread", mean: "ACL 运行时里释放已完成任务、流和事件的线程。分析瓶颈时优先看它。" },
    { name: "RT_RECYCLE", mean: "Runtime 回收线程，回收已经结束的 stream / task 资源。分析瓶颈时优先看它。" },
    { name: "dev 开头", mean: "按设备编号的提交队列线程，如 dev0_sq_task～dev7_sq_task，把任务送进对应 NPU。它在设备上等待时的资源等待不作为性能瓶颈。" },
    { name: "含 hccl", mean: "HCCL 集合通信线程，做 AllReduce、AllGather 等多卡同步。" },
    { name: "含 hccp", mean: "HCCL 控制面通信线程，负责建链和通信控制，不是数据面搬运本身。" },
    { name: "含 hccn", mean: "NPU 互联（HCCS / RoCE）在主机侧的通信线程。" },
    { name: "含 npu", mean: "与 NPU 设备交互的主机侧线程。" },
    { name: "CaffeTaskThread", mean: "CANN 图引擎执行 Host / AICPU 类任务的线程，名字来自早期图引擎。" },
    { name: "含 MONITOR", mean: "CANN 监控线程，例如 TS_MONITOR，观察设备任务调度是否正常。" },
    { name: "WatchdogMonitor", mean: "进程和设备健康看门狗，超时或异常时上报。" },
    { name: "AtraceMonitor", mean: "Ascend trace 采集的监控线程，给性能打点用，平时不应占很多 CPU。" },
    { name: "含 Plog / PlogFlush", mean: "CANN plog 日志的写入和刷盘线程。" },
    { name: "adx_data_dump_t", mean: "ADX 算子数据导出线程。Linux 线程名最长 15 字，所以完整名被截成这样。" },
    { name: "TraceClientRecv", mean: "Profiling trace 客户端的接收线程，把采集数据收回主机。" },
    { name: "REPORT_RAS", mean: "上报 RAS 硬件故障（可靠性、可用性、可服务性）的线程。" },
  ];
  var state = {
    result: null,
    selected: 0,
    busy: false,
    fileName: "",
    lastFile: null,
    cpuFilter: "all",
    chartPage: 0,
    sortKey: "runningUs",
    visible: FIELDS.reduce(function (acc, f) { acc[f.id] = true; return acc; }, {}),
    listLimit: "all",
    nameQuery: "",
    hiddenNoise: {},
    customExclude: "",
    hiddenComms: {},
    onlyVllm: true,
    concludeKey: "",
    concludeText: "",
    concludeBusy: false,
  };
  var concludeCtl = null;
  var MIN_RUN_US = 10000;
  var CONCLUDE_STORE = "paeHostConclude";
  var CONCLUDE_SYS =
    "你是AI可视化负载分析平台的 Host 调度分析助手。用中文给出性能瓶颈识别结论。" +
    "全文必须用 Markdown（## 标题、无序列表、加粗线程名和 pid），不要把要点挤成一段纯文本，不要输出 JSON。" +
    "数字只能来自用户 JSON，禁止编造。JSON 里的英文字段只是数据键，正文禁止出现 runningMs、irqMs、irqPct、preemptMs 等英文缩写。" +
    "时长请写成「运行时长 718.7 ms」「被抢占时间 12.3 ms」「资源等待时间 8.0 ms」「被中断时间 12.5 ms」；占比写成「被抢占占比」「资源等待占比」「被中断占比」。" +
    "被抢占=prev_state=R；资源等待=prev_state=D；被中断=该线程在 CPU 上时的硬/软中断，与运行时长互斥、不重叠计时。" +
    "irqBy 各中断时间之和必须等于该 pid 的被中断时间；不要把未闭合中断或互相嵌套的墙钟时间再加一遍。" +
    "只有运行时长≥10 ms 的 pid 才允许评为瓶颈；不足 10 ms 即使占比很高也只是分母过小，不要写成瓶颈点。" +
    "占比大于 5% 视为存在性能问题，大于 10% 更为严重，优先写这些问题。" +
    "点出瓶颈时必须同时写：线程名、pid、占比、该 pid 的运行时长，以及对应被打断时间（被抢占/资源等待/被中断）。不要只写百分比。" +
    "占比大于 10% 的严重瓶颈，必须根据 JSON 的 preemptBy / irqBy 写出影响最大的 2～3 个来源：抢占方写成「线程名(pid)，被抢占时间，次数」；中断写成「中断名，被中断时间，次数」。没有数组就写数据不足，禁止编造来源。" +
    "只着重分析关键线程：acl_thread、release_thread、RT_RECYCLE、名称含 vllm 的线程。其它线程不要当主瓶颈展开。" +
    "dev0_sq_task～dev7_sq_task（dev[i]_sq_task，i=0-7）自身运行预期就会阻塞，忽略它们的资源等待，不要把其 D 状态写成瓶颈。" +
    "先写 4 到 8 条短要点；若有严重瓶颈，再写「## 影响最大的打断来源」。最后写「## 优化建议」。优化建议只针对 JSON 里实际出现的瓶颈类型，用下面三条模板并结合线程名改写，不要编造无依据的调参：" +
    "（1）出现被抢占：建议把关键线程绑核，尽量放到独占或低争用 CPU，减少被其它线程切走（taskset / cpuset，必要时 isolcpus）。" +
    "（2）出现资源等待：建议检查可用内存是否充足（避免回收/换页把 D 状态拉长），并排查锁竞争、设备队列或同步等待；不要针对 dev[0-7]_sq_task 的资源等待给建议。" +
    "（3）出现被中断：建议把硬中断/软中断绑到固定 CPU，并让关键线程避开这些核，避免中断与业务线程抢同一核（irqaffinity + 关键线程绑到其余核）。" +
    "某类瓶颈没出现就不要写对应建议。";

  function el(id) { return document.getElementById(id); }

  function toast(msg, kind) {
    var box = el("toasts");
    if (!box) return;
    var n = document.createElement("div");
    n.className = "toast" + (kind ? " " + kind : "");
    n.textContent = msg;
    box.appendChild(n);
    setTimeout(function () { n.remove(); }, 3200);
  }

  var busyDepth = 0;

  function paintBusy(on, msg) {
    var bar = el("statusbar");
    var zone = el("dropzone");
    var prog = el("heroProg");
    var text = msg || state.busyMsg || "解析中…";
    if (bar) {
      if (on) {
        bar.className = "show";
        bar.innerHTML = '<span class="spin"></span> ' + F.esc(text);
      } else if (!bar.classList.contains("bad")) {
        bar.className = "";
        bar.textContent = "";
      }
    }
    if (prog) {
      prog.hidden = !on;
      prog.innerHTML = on ? '<span class="spin"></span> ' + F.esc(text) : "";
    }
    if (zone) zone.classList.toggle("is-busy", !!on);
    if (el("btnPick")) el("btnPick").setAttribute("aria-disabled", on ? "true" : "false");
  }

  function setBusy(on, msg) {
    if (on) {
      busyDepth += 1;
      state.busy = true;
      state.busyMsg = msg || state.busyMsg || "解析中…";
      paintBusy(true, state.busyMsg);
      return;
    }
    busyDepth = Math.max(0, busyDepth - 1);
    if (busyDepth === 0) {
      state.busy = false;
      state.busyMsg = "";
      paintBusy(false);
    }
  }

  function waitPaint() {
    return new Promise(function (res) {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { setTimeout(res, 40); });
      });
    });
  }

  function showError(msg) {
    var bar = el("statusbar");
    bar.className = "show bad";
    bar.textContent = msg;
  }

  function applyTheme(theme) {
    var root = document.documentElement;
    var dark = theme === "dark";
    root.classList.remove("pae-theme-light", "pae-theme-dark");
    root.classList.add(dark ? "pae-theme-dark" : "pae-theme-light");
    root.classList.toggle("dark", dark);
    if (state.result) renderAll();
  }

  function parentHost() {
    try {
      var par = window.parent;
      if (!par || par === window) return null;
      return par.PA && par.PA.hostTrace ? par.PA.hostTrace : null;
    } catch (e) {
      return null;
    }
  }

  var dismissed = false;
  var loadSeq = 0;

  function readSession() {
    try {
      var raw = sessionStorage.getItem("paeHostCache");
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function loadCache() {
    return Promise.resolve(!!pullFromParent());
  }

  function pullFromParent() {
    if (dismissed) return false;
    var ht = parentHost();
    if (ht) {
      var cur = typeof ht.current === "function" ? ht.current() : null;
      if (cur && cur.result && (cur.result.threads || []).length) {
        applyParsed(cur.result, cur.name || "");
        return true;
      }
      try {
        window.parent.postMessage({ type: "pae-host-trace-request" }, location.origin);
      } catch (e) {}
      return false;
    }
    return false;
  }

  function syncToParent(pack) {
    var ht = parentHost();
    if (!ht || typeof ht.ingestResult !== "function") return;
    try { ht.ingestResult(pack); } catch (e) {}
  }

  function renderHostChips(items, activeId) {
    var box = el("hostChips");
    var nameEl = el("fileName");
    if (!box) return;
    items = items || [];
    box.textContent = "";
    if (!items.length) {
      box.hidden = true;
      if (nameEl) nameEl.hidden = false;
      return;
    }
    box.hidden = false;
    if (nameEl) nameEl.hidden = true;
    items.forEach(function (it) {
      var chip = document.createElement("div");
      chip.className = "chip" + ((it.active || it.id === activeId) ? " on" : "");
      chip.textContent = it.name || it.groupName || it.id;
      chip.title = (it.groupName ? it.groupName + " · " : "") + (it.name || it.id || "");
      chip.setAttribute("role", "button");
      chip.tabIndex = 0;
      function pick() {
        if (!it.id) return;
        var ht = parentHost();
        if (ht && typeof ht.selectGroup === "function") {
          try { ht.selectGroup(it.id); } catch (e) {}
        }
      }
      chip.addEventListener("click", pick);
      chip.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); }
      });
      box.appendChild(chip);
    });
  }

  function refreshHostChips() {
    var ht = parentHost();
    if (!ht || typeof ht.listMounted !== "function") {
      renderHostChips([], "");
      return;
    }
    Promise.resolve(ht.listMounted()).then(function (items) {
      var active = "";
      try {
        var g = window.parent && window.parent.PA && window.parent.PA.group;
        active = (g && g.activeId && g.activeId()) || "";
      } catch (e) {}
      renderHostChips(items || [], active);
    }).catch(function () {
      renderHostChips([], "");
    });
  }

  window.addEventListener("message", function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (!d) return;
    if (d.type === "pae-theme") applyTheme(d.theme === "dark" ? "dark" : "light");
    if (d.type !== "pae-host-trace") return;
    if (d.action === "chips") {
      renderHostChips(d.items || [], d.activeId || "");
      return;
    }
    if (d.action === "cleared") {
      dismissed = true;
      clearAll();
      refreshHostChips();
      return;
    }
    if (d.action === "activated" || d.cacheId) {
      dismissed = false;
      if (d.result) applyParsed(d.result, d.file || (d.result && d.result.file) || "");
      else pullFromParent();
      refreshHostChips();
      return;
    }
    if (d.result) {
      applyParsed(d.result, d.file || (d.result && d.result.file) || "");
      refreshHostChips();
    }
  });

  function visibleFields() {
    return FIELDS.filter(function (f) { return state.visible[f.id]; });
  }

  function sortBtn(id) {
    return '<button type="button" class="sort-btn' + (state.sortKey === id ? " on" : "") +
      '" data-sort="' + id + '" title="按此字段从大到小排序">↓</button>';
  }

  function helpMark(text) {
    if (!text) return "";
    return '<span class="q" tabindex="0" title="' + F.esc(text) + '">?</span>';
  }

  function pidView(p) {
    if (!p) return Object.assign({ pid: 0, cpus: [] }, ZERO);
    if (state.cpuFilter === "all") return p;
    var b = (p.byCpu || {})[String(state.cpuFilter)];
    if (!b) return Object.assign({
      pid: p.pid, tid: p.tid, comm: p.comm, cpus: p.cpus, preemptBy: p.preemptBy, irqBy: p.irqBy,
    }, ZERO);
    return Object.assign({}, p, b);
  }

  function sumPids(pids) {
    var acc = Object.assign({}, ZERO);
    (pids || []).forEach(function (p) {
      var v = pidView(p);
      Object.keys(ZERO).forEach(function (k) {
        acc[k] += Number(v[k]) || 0;
      });
    });
    acc.preemptPct = acc.runningUs > 0 ? (100 * acc.preemptUs / acc.runningUs) : 0;
    acc.resourcePct = acc.runningUs > 0 ? (100 * acc.resourceUs / acc.runningUs) : 0;
    acc.irqPct = acc.runningUs > 0 ? (100 * acc.irqUs / acc.runningUs) : 0;
    return acc;
  }

  function pidOnCpu(p) {
    if (state.cpuFilter === "all") return true;
    var b = (p && p.byCpu || {})[String(state.cpuFilter)];
    return !!(b && (Number(b.runningUs) || 0) > 0);
  }

  function shownPids(pids) {
    return sortedPids((pids || []).filter(pidOnCpu));
  }

  function isEligibleRun(p) {
    return (Number(p && p.runningUs) || 0) >= MIN_RUN_US;
  }

  function pctHi(n, p) {
    if (p && !isEligibleRun(p)) return "";
    n = Number(n) || 0;
    if (n > 10) return " hi-red";
    if (n > 5) return " hi-blue";
    return "";
  }

  function pctTitle(n, p) {
    if (p && !isEligibleRun(p)) {
      return "运行不足 10 ms，占比会因分母过小失真，不评为瓶颈";
    }
    n = Number(n) || 0;
    if (n > 10) return "运行满 10 ms 且占比大于 10%，存在较严重的性能问题";
    if (n > 5) return "运行满 10 ms 且占比大于 5%，存在性能问题";
    return "";
  }

  function isVllmComm(comm) {
    var s = String(comm || "");
    if (!s) return false;
    if (/^dev/i.test(s)) return true;
    return VLLM_SUB_RE.test(s) || VLLM_NAME_RE.test(s);
  }

  function hasVllmThreads() {
    var all = (state.result && state.result.threads) || [];
    return all.some(function (t) { return isVllmComm(t.comm); });
  }

  function vllmFocusOn() {
    return !!state.onlyVllm && hasVllmThreads();
  }

  function fmtField(field, p) {
    var n = p[field.id];
    if (field.kind === "dur") return F.fmtDur(n);
    if (field.kind === "pct") return F.fmtPct(n);
    return F.fmtInt(n);
  }

  function pidHead() {
    var html = '<div class="metric pid"><span class="k">pid</span>' +
      helpMark("该线程的 tid。把鼠标放到数值上可看该 pid 出现过的 CPU。") +
      sortBtn("pid") + "</div>";
    html += '<div class="metric comm"><span class="k">线程名称</span>' +
      helpMark("该 pid 的 comm（Linux 线程名，最长 15 字）。") +
      sortBtn("comm") + "</div>";
    visibleFields().forEach(function (f) {
      html += '<div class="metric ' + f.cls + '"><span class="k">' + F.esc(f.label) + "</span>" +
        helpMark(f.help) + sortBtn(f.id) + "</div>";
    });
    return '<div class="pid-row pid-head">' + html + "</div>";
  }

  function pidRow(raw) {
    var p = pidView(raw);
    var cpuHint = state.cpuFilter === "all"
      ? (raw.cpus && raw.cpus.length ? "出现过 CPU " + raw.cpus.join(",") : "")
      : "当前 CPU " + state.cpuFilter;
    var comm = p.comm || (currentThread() && currentThread().comm) || "";
    var html = '<div class="metric pid" title="' + F.esc(cpuHint) + '"><div class="v">' + p.pid + "</div></div>";
    html += '<div class="metric comm" title="' + F.esc(comm) + '"><div class="v">' + F.esc(comm) + "</div></div>";
    visibleFields().forEach(function (f) {
      var hi = f.kind === "pct" ? pctHi(p[f.id], p) : "";
      var tip = f.kind === "pct" ? pctTitle(p[f.id], p) : "";
      html += '<div class="metric ' + f.cls + '"><div class="v' + hi + '"' +
        (tip ? ' title="' + F.esc(tip) + '"' : "") + ">" + fmtField(f, p) + "</div></div>";
    });
    return '<div class="pid-row">' + html + "</div>";
  }

  function renderPidTable(pids) {
    var box = el("pidRows");
    if (!box) return;
    box.style.setProperty("--pid-cols", String(visibleFields().length));
    box.innerHTML = '<div class="pid-table">' + pidHead() + shownPids(pids || []).map(pidRow).join("") + "</div>";
  }

  function currentThread() {
    var threads = (state.result && state.result.threads) || [];
    return threads[state.selected] || null;
  }

  function listCpus() {
    var set = {};
    var t = currentThread();
    (t && t.pids ? t.pids : []).forEach(function (p) {
      (p.cpus || []).forEach(function (c) { set[c] = 1; });
      Object.keys(p.byCpu || {}).forEach(function (c) { set[c] = 1; });
    });
    return Object.keys(set).map(Number).filter(function (n) { return isFinite(n); }).sort(function (a, b) { return a - b; });
  }

  function sortValue(raw, key) {
    if (key === "pid") return Number(raw.pid) || 0;
    if (key === "comm") return String((raw && raw.comm) || (pidView(raw).comm) || "");
    var v = pidView(raw);
    return Number(v[key]) || 0;
  }

  function sortedPids(pids) {
    var key = state.sortKey || "runningUs";
    return (pids || []).slice().sort(function (a, b) {
      if (key === "comm") {
        var d = String(sortValue(a, key)).localeCompare(String(sortValue(b, key)), "en");
        if (d) return d;
        return (Number(a.pid) || 0) - (Number(b.pid) || 0);
      }
      var d = sortValue(b, key) - sortValue(a, key);
      if (d) return d;
      return (Number(a.pid) || 0) - (Number(b.pid) || 0);
    });
  }

  function visibleCount() {
    return FIELDS.reduce(function (n, f) { return n + (state.visible[f.id] ? 1 : 0); }, 0);
  }

  function fillFieldMenu() {
    var menu = el("fieldMenu");
    if (!menu) return;
    var rows = FIELDS.map(function (f) {
      return '<label><input type="checkbox" data-field="' + f.id + '"' +
        (state.visible[f.id] ? " checked" : "") + "> " + F.esc(f.label) + "</label>";
    }).join("");
    menu.innerHTML =
      '<div class="fm-actions">' +
        '<button type="button" id="btnFieldsAll">全选</button>' +
        '<button type="button" id="btnFieldsNone">清空</button>' +
      "</div>" + rows;
    menu.querySelectorAll("input[data-field]").forEach(function (box) {
      box.addEventListener("change", function () {
        state.visible[box.getAttribute("data-field")] = box.checked;
        if (visibleCount() === 0) {
          box.checked = true;
          state.visible[box.getAttribute("data-field")] = true;
          toast("至少保留一个字段", "err");
          return;
        }
        renderDetail();
        renderCharts();
      });
    });
    var allBtn = el("btnFieldsAll");
    if (allBtn) allBtn.addEventListener("click", function () {
      FIELDS.forEach(function (f) { state.visible[f.id] = true; });
      fillFieldMenu();
      renderDetail();
      renderCharts();
    });
    el("btnFieldsNone").addEventListener("click", function () {
      FIELDS.forEach(function (f) { state.visible[f.id] = false; });
      state.visible.runningUs = true;
      fillFieldMenu();
      renderDetail();
      renderCharts();
    });
  }

  function updateFieldHint() {
    var hint = el("fieldHint");
    if (!hint) return;
    var n = visibleCount();
    hint.textContent = "显示 " + n + "/" + FIELDS.length + " 字段";
  }

  function fillCpuSel() {
    var sel = el("cpuSel");
    if (!sel) return;
    var cpus = listCpus();
    var cur = state.cpuFilter || "all";
    var html = '<option value="all">全部核（统合）</option>';
    cpus.forEach(function (c) {
      html += '<option value="' + c + '">CPU ' + c + "</option>";
    });
    sel.innerHTML = html;
    if (cur !== "all" && cpus.indexOf(Number(cur)) < 0) cur = "all";
    sel.value = String(cur);
    state.cpuFilter = sel.value;
  }

  function threadVisible(t) {
    var comm = String((t && t.comm) || "");
    if (state.hiddenComms[comm]) return false;
    if (vllmFocusOn() && !isVllmComm(comm)) return false;
    var q = (state.nameQuery || "").trim().toLowerCase();
    if (q && comm.toLowerCase().indexOf(q) < 0) return false;
    var i;
    if (!isVllmComm(comm)) {
      for (i = 0; i < NOISE.length; i++) {
        if (state.hiddenNoise[NOISE[i].id] && NOISE[i].re.test(comm)) return false;
      }
    }
    var parts = String(state.customExclude || "").split(/[,，\s]+/).filter(Boolean);
    for (i = 0; i < parts.length; i++) {
      if (comm.toLowerCase().indexOf(parts[i].toLowerCase()) >= 0) return false;
    }
    return true;
  }

  function listedThreads() {
    var all = (state.result && state.result.threads) || [];
    var vis = [];
    all.forEach(function (t, i) {
      if (threadVisible(t)) vis.push({ t: t, i: i });
    });
    if (state.listLimit && state.listLimit !== "all") {
      vis = vis.slice(0, Math.max(1, Number(state.listLimit) || vis.length));
    }
    return vis;
  }

  function hiddenCount() {
    var all = (state.result && state.result.threads) || [];
    var n = 0;
    all.forEach(function (t) { if (!threadVisible(t)) n += 1; });
    return n;
  }

  function ensureSelection() {
    var vis = listedThreads();
    if (!vis.length) return false;
    var ok = vis.some(function (x) { return x.i === state.selected; });
    if (!ok) {
      state.selected = vis[0].i;
      state.chartPage = 0;
    }
    return true;
  }

  function fillVllmHelp() {
    var box = el("vllmHelp");
    if (!box || box.getAttribute("data-filled")) return;
    box.setAttribute("data-filled", "1");
    box.innerHTML =
      '<div class="vllm-help-head"><b>vllm-ascend 相关线程</b>' +
        '<button type="button" id="btnVllmHelpClose">关闭</button></div>' +
      '<p>左侧默认按下面这些名字筛选。匹配不区分大小写；线程名最长 15 个字符。</p>' +
      "<dl>" + VLLM_HELP.map(function (row) {
        return "<dt>" + F.esc(row.name) + "</dt><dd>" + F.esc(row.mean) + "</dd>";
      }).join("") + "</dl>";
    var closeBtn = el("btnVllmHelpClose");
    if (closeBtn) closeBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      box.hidden = true;
    });
  }

  function fillNoiseMenu() {
    var menu = el("noiseMenu");
    if (!menu) return;
    menu.innerHTML =
      '<label class="fm-focus"><input type="checkbox" id="chkOnlyVllm"' +
        (state.onlyVllm ? " checked" : "") + "> 仅显示 vllm-ascend 相关</label>" +
      '<div class="fm-actions">' +
        '<button type="button" id="btnNoiseKernel">隐藏常见内核线程</button>' +
        '<button type="button" id="btnNoiseClear">显示全部</button>' +
      "</div>" +
      '<div class="fm-custom">自定义排除（逗号分隔）' +
        '<input id="customExclude" type="text" placeholder="如 kworker,migration" value="' +
        F.esc(state.customExclude) + '">' +
      "</div>";
    var focusBox = el("chkOnlyVllm");
    if (focusBox) {
      focusBox.addEventListener("change", function () {
        state.onlyVllm = focusBox.checked;
        applyThreadFilter();
      });
    }
    el("btnNoiseKernel").addEventListener("click", function () {
      NOISE.forEach(function (n) { state.hiddenNoise[n.id] = true; });
      fillNoiseMenu();
      applyThreadFilter();
    });
    el("btnNoiseClear").addEventListener("click", function () {
      state.hiddenNoise = {};
      state.customExclude = "";
      state.hiddenComms = {};
      fillNoiseMenu();
      applyThreadFilter();
    });
    el("customExclude").addEventListener("change", function () {
      state.customExclude = el("customExclude").value || "";
      applyThreadFilter();
    });
    el("customExclude").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        state.customExclude = el("customExclude").value || "";
        applyThreadFilter();
      }
    });
  }

  function applyThreadFilter() {
    var ok = ensureSelection();
    renderList();
    if (!ok) {
      el("threadTitle").textContent = "无线程可显示";
      el("threadSub").textContent = state.onlyVllm ? "请调整筛选，或取消「仅 vllm-ascend」" : "请调整筛选";
      el("pidRows").innerHTML = "";
      var box = el("chartPid") && el("chartPid").closest(".chart-box");
      if (box) box.style.display = "none";
      return;
    }
    renderDetail();
    renderCharts();
  }

  function renderList() {
    var box = el("threadList");
    var all = (state.result && state.result.threads) || [];
    var shown = listedThreads();
    var hid = hiddenCount();
    var title = el("listTitle");
    if (title) title.textContent = vllmFocusOn() ? "vllm-ascend 线程" : "全部线程";
    var meta = el("listMeta");
    if (meta) {
      var extra = "";
      if (vllmFocusOn()) extra = " · 已隐藏其它";
      else if (state.onlyVllm && all.length) extra = " · 无 vllm-ascend，已显示全部";
      meta.textContent = shown.length + " / " + all.length +
        (hid ? " · 已筛 " + hid : "") + extra;
    }
    if (!shown.length) {
      box.innerHTML = '<div class="t-item"><div class="nm">没有匹配的线程</div>' +
        (state.onlyVllm ? '<div class="meta">可在筛选中取消「仅 vllm-ascend」</div>' : "") +
        "</div>";
      return;
    }
    box.innerHTML = shown.map(function (row) {
      var t = row.t;
      return '<div class="t-item' + (row.i === state.selected ? " on" : "") + '" data-i="' + row.i + '">' +
        '<div class="nm" title="' + F.esc(t.comm) + '">' + F.esc(t.comm) + "</div>" +
        '<div class="meta">#' + t.rank + " · " + F.fmtDur(t.runningUs) + " · " + t.pidCount + " pid</div>" +
        '<button type="button" class="t-hide" data-hide="' + F.esc(t.comm) + '" title="隐藏此线程">×</button>' +
        "</div>";
    }).join("");
    box.querySelectorAll(".t-item").forEach(function (node) {
      node.addEventListener("click", function () {
        selectThread(Number(node.getAttribute("data-i")));
      });
    });
    box.querySelectorAll(".t-hide").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var comm = btn.getAttribute("data-hide");
        if (comm) state.hiddenComms[comm] = true;
        applyThreadFilter();
      });
    });
  }

  function renderDetail() {
    var threads = (state.result && state.result.threads) || [];
    var t = threads[state.selected];
    if (!t) return;
    fillCpuSel();
    var tot = sumPids((t.pids || []).filter(pidOnCpu));
    var cpuLab = state.cpuFilter === "all" ? "全部核" : ("CPU " + state.cpuFilter);
    el("threadTitle").textContent = t.comm + "（详细信息）";
    el("threadSub").textContent = cpuLab + " · 运行 " + F.fmtDur(tot.runningUs) +
      " · 切换 " + F.fmtInt(tot.switches) + " · 迁移 " + F.fmtInt(tot.migrations);
    renderPidTable(t.pids || []);
    updateFieldHint();
    var s = state.result.summary || {};
    el("summbar").innerHTML =
      kv("格式", state.result.format) +
      kv("时长", F.fmtDur(s.durationUs)) +
      kv("CPU", String(s.cpuCount || 0)) +
      kv("事件", F.fmtInt(s.parsedEvents || s.eventCount)) +
      kv("线程", String(s.threadCount || 0));
    var warn = (s.warnings || []).join("；");
    if (warn) {
      el("statusbar").className = "show";
      el("statusbar").textContent = warn;
    }
  }

  function kv(k, v) {
    return '<span class="kv"><span class="k">' + F.esc(k) + '</span><span class="v">' + F.esc(v) + "</span></span>";
  }

  function usToMs(us) {
    return (Number(us) || 0) / 1000;
  }

  function renderCharts() {
    var threads = (state.result && state.result.threads) || [];
    var t = threads[state.selected];
    if (!t) return;
    var pids = shownPids(t.pids || []);
    var pageSize = C.PAGE || 16;
    var pages = Math.max(1, Math.ceil(pids.length / pageSize) || 1);
    if (state.chartPage >= pages) state.chartPage = pages - 1;
    if (state.chartPage < 0) state.chartPage = 0;
    var slice = pids.slice(state.chartPage * pageSize, (state.chartPage + 1) * pageSize);
    var views = slice.map(pidView);
    var panels = CHART_PANELS.filter(function (panel) {
      return state.visible[panel.field];
    }).map(function (panel) {
      return {
        title: panel.title,
        ylabel: panel.ylabel,
        values: views.map(function (p) {
          return panel.ms ? usToMs(p[panel.field]) : (p[panel.field] || 0);
        }),
      };
    });
    var box = el("chartPid") && el("chartPid").closest(".chart-box");
    if (box) box.style.display = panels.length ? "" : "none";
    var pager = el("chartPager");
    var pageLab = el("chartPage");
    if (pager) pager.hidden = pages <= 1;
    if (pageLab) pageLab.textContent = (state.chartPage + 1) + "/" + pages;
    var title = t.comm + " - PID 指标 (" + (state.chartPage + 1) + "/" + pages + ")";
    el("chartTitle").textContent = title;
    var canvas = el("chartPid");
    if (!canvas || !panels.length) return;
    canvas.style.height = Math.max(180, 36 + panels.length * 168) + "px";
    C.pidMetrics(canvas, {
      title: title,
      labels: views.map(function (p) { return p.pid; }),
      panels: panels,
    });
  }

  function round1(n) {
    return Math.round((Number(n) || 0) * 10) / 10;
  }

  function concludeSid() {
    try {
      if (window.parent && window.parent !== window && typeof window.parent.paeReadSid === "function") {
        var ps = window.parent.paeReadSid();
        if (ps) return ps;
      }
    } catch (e) {}
    try {
      var s = sessionStorage.getItem("paeSid") || window.__paeSid || "";
      if (/^[a-f0-9]{32}$/.test(s)) return s;
      var bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      s = Array.prototype.map.call(bytes, function (b) {
        return ("0" + b.toString(16)).slice(-2);
      }).join("");
      sessionStorage.setItem("paeSid", s);
      window.__paeSid = s;
      return s;
    } catch (e) {
      return window.__paeSid || "";
    }
  }

  function concludeUid() {
    try {
      if (window.parent && window.parent !== window && typeof window.parent.paeReadUid === "function") {
        var pu = window.parent.paeReadUid();
        if (pu) return pu;
      }
    } catch (e) {}
    try {
      var s = localStorage.getItem("paeUid") || window.__paeUid || "";
      if (/^[a-f0-9]{32}$/.test(s)) return s;
      var bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      s = Array.prototype.map.call(bytes, function (b) {
        return ("0" + b.toString(16)).slice(-2);
      }).join("");
      localStorage.setItem("paeUid", s);
      window.__paeUid = s;
      return s;
    } catch (e) {
      return window.__paeUid || "";
    }
  }

  function concludeHeaders() {
    concludeUid();
    var h = { "Content-Type": "application/json", "X-PAE-Session": concludeSid() };
    return h;
  }

  function riskAcked() {
    try {
      if (window.parent && window.parent !== window && typeof window.parent.paeAgentRiskAcked === "function") {
        return !!window.parent.paeAgentRiskAcked();
      }
    } catch (e) {}
    try { return localStorage.getItem("paeAgentRiskAck") === "1"; } catch (e2) { return false; }
  }

  function isKeyConcludeComm(comm) {
    var s = String(comm || "");
    return /vllm/i.test(s) || /acl_thread/i.test(s) || /release_thread/i.test(s) || /rt_recycle/i.test(s);
  }

  function ignoreResourceWait(comm) {
    return /^dev[0-7]_sq_task/i.test(String(comm || ""));
  }

  function concludeThreads() {
    var all = (state.result && state.result.threads) || [];
    var key = all.filter(function (t) { return isKeyConcludeComm(t.comm); });
    if (key.length) return key.slice(0, 20);
    var focus = all.filter(function (t) { return isVllmComm(t.comm); });
    if (!focus.length) focus = all.slice();
    return focus.slice(0, 20);
  }

  function sumPidsRaw(pids) {
    var acc = Object.assign({}, ZERO);
    (pids || []).forEach(function (p) {
      Object.keys(ZERO).forEach(function (k) {
        acc[k] += Number(p && p[k]) || 0;
      });
    });
    acc.preemptPct = acc.runningUs > 0 ? (100 * acc.preemptUs / acc.runningUs) : 0;
    acc.resourcePct = acc.runningUs > 0 ? (100 * acc.resourceUs / acc.runningUs) : 0;
    acc.irqPct = acc.runningUs > 0 ? (100 * acc.irqUs / acc.runningUs) : 0;
    return acc;
  }

  function issueKindLabel(kind) {
    if (kind === "preempt") return "被抢占";
    if (kind === "resource") return "资源等待";
    return "被中断";
  }

  function issueWaitUs(p, kind) {
    if (kind === "preempt") return Number(p.preemptUs) || 0;
    if (kind === "resource") return Number(p.resourceUs) || 0;
    return Number(p.irqUs) || 0;
  }

  function formatIssue(p, flag) {
    return issueKindLabel(flag.kind) + " **" + flag.pct + "%**（运行 " +
      F.fmtDur(p.runningUs) + "，" + issueKindLabel(flag.kind) + " " +
      F.fmtDur(issueWaitUs(p, flag.kind)) + "）";
  }

  function topPreemptBy(p, n) {
    return ((p && p.preemptBy) || []).slice().sort(function (a, b) {
      return (Number(b.us) || 0) - (Number(a.us) || 0);
    }).slice(0, n || 3);
  }

  function topIrqBy(p, n) {
    return ((p && p.irqBy) || []).slice().sort(function (a, b) {
      return (Number(b.us) || 0) - (Number(a.us) || 0);
    }).slice(0, n || 3);
  }

  function compactPreemptBy(list) {
    return topPreemptBy({ preemptBy: list }, 3).map(function (x) {
      return { comm: x.comm, pid: x.pid, ms: round1(usToMs(x.us)), count: x.count || 0 };
    });
  }

  function compactIrqBy(list) {
    return topIrqBy({ irqBy: list }, 3).map(function (x) {
      return { name: x.name, ms: round1(usToMs(x.us)), count: x.count || 0 };
    });
  }

  function mergePreemptBy(pids) {
    var acc = {};
    (pids || []).forEach(function (p) {
      (p.preemptBy || []).forEach(function (x) {
        var k = String(x.comm || "") + "\0" + String(x.pid || 0);
        if (!acc[k]) acc[k] = { comm: x.comm, pid: x.pid, us: 0, count: 0 };
        acc[k].us += Number(x.us) || 0;
        acc[k].count += Number(x.count) || 0;
      });
    });
    return Object.keys(acc).map(function (k) { return acc[k]; });
  }

  function mergeIrqBy(pids) {
    var acc = {};
    (pids || []).forEach(function (p) {
      (p.irqBy || []).forEach(function (x) {
        var k = String(x.name || "irq");
        if (!acc[k]) acc[k] = { name: k, us: 0, count: 0 };
        acc[k].us += Number(x.us) || 0;
        acc[k].count += Number(x.count) || 0;
      });
    });
    return Object.keys(acc).map(function (k) { return acc[k]; });
  }

  function formatSources(p, flags) {
    var wantP = false, wantI = false;
    (flags || []).forEach(function (f) {
      if (f.kind === "preempt" && f.pct > 10) wantP = true;
      if (f.kind === "irq" && f.pct > 10) wantI = true;
    });
    var bits = [];
    if (wantP) {
      var pb = topPreemptBy(p, 3);
      if (pb.length) {
        bits.push("主要抢占线程 " + pb.map(function (x) {
          return "`" + (x.comm || "?") + "` (pid " + x.pid + "，" + F.fmtDur(x.us) + "，" + (x.count || 0) + " 次)";
        }).join("、"));
      }
    }
    if (wantI) {
      var ib = topIrqBy(p, 3);
      if (ib.length) {
        bits.push("主要中断 " + ib.map(function (x) {
          return "`" + (x.name || "irq") + "`（" + F.fmtDur(x.us) + "，" + (x.count || 0) + " 次）";
        }).join("、"));
      }
    }
    return bits;
  }

  function pidIssues(p, comm) {
    var flags = [];
    if (!isEligibleRun(p)) return flags;
    var preempt = round1(p.preemptPct);
    var resource = round1(p.resourcePct);
    var irq = round1(p.irqPct);
    if (preempt > 5) flags.push({ kind: "preempt", pct: preempt, waitMs: round1(usToMs(p.preemptUs)) });
    if (resource > 5 && !ignoreResourceWait(comm)) {
      flags.push({ kind: "resource", pct: resource, waitMs: round1(usToMs(p.resourceUs)) });
    }
    if (irq > 5) flags.push({ kind: "irq", pct: irq, waitMs: round1(usToMs(p.irqUs)) });
    return flags;
  }

  function suggestionTips(kinds) {
    var tips = [];
    if (kinds.preempt) {
      tips.push("被抢占：把 acl_thread / release_thread / RT_RECYCLE / vllm 等关键线程绑核，尽量放到独占或低争用 CPU，减少被其它线程切走（taskset / cpuset，必要时 isolcpus）。");
    }
    if (kinds.resource) {
      tips.push("资源等待：检查可用内存是否充足（避免回收/换页把 D 状态拉长），并排查锁竞争、设备队列或同步等待。dev0_sq_task～dev7_sq_task 的资源等待属预期，可忽略。");
    }
    if (kinds.irq) {
      tips.push("被中断：把硬中断/软中断绑到固定 CPU，并让关键线程避开这些核，避免中断与业务线程抢同一核（irqaffinity + 关键线程绑到其余核）。");
    }
    return tips;
  }

  function scanBottlenecks() {
    var rows = concludeThreads();
    var lines = [];
    var kinds = { preempt: false, resource: false, irq: false };
    rows.forEach(function (t) {
      var tot = sumPidsRaw(t.pids || []);
      var nP = 0, nP10 = 0, nR = 0, nR10 = 0, nI = 0, nI10 = 0;
      var hot = [];
      (t.pids || []).forEach(function (raw) {
        var p = raw || ZERO;
        var flags = pidIssues(p, t.comm);
        if (!flags.length) return;
        flags.forEach(function (f) {
          kinds[f.kind] = true;
          if (f.kind === "preempt") { nP += 1; if (f.pct > 10) nP10 += 1; }
          if (f.kind === "resource") { nR += 1; if (f.pct > 10) nR10 += 1; }
          if (f.kind === "irq") { nI += 1; if (f.pct > 10) nI10 += 1; }
        });
        var line = "- pid `" + p.pid + "` **" + (p.comm || t.comm) + "**：" +
          flags.map(function (f) { return formatIssue(p, f); }).join("，");
        var src = formatSources(p, flags);
        if (src.length) line += "。" + src.join("；");
        hot.push(line);
      });
      if (!hot.length) return;
      var bits = [];
      if (nP) bits.push("被抢占>5% " + nP + " pid" + (nP10 ? "（>10% " + nP10 + "）" : ""));
      if (nR) bits.push("资源等待>5% " + nR + " pid" + (nR10 ? "（>10% " + nR10 + "）" : ""));
      if (nI) bits.push("被中断>5% " + nI + " pid" + (nI10 ? "（>10% " + nI10 + "）" : ""));
      lines.push("### " + t.comm + "\n合计 " + (t.pidCount || (t.pids || []).length) +
        " pid，运行 **" + F.fmtDur(tot.runningUs) + "**" +
        (bits.length ? "；" + bits.join("，") : "") + "\n" + hot.slice(0, 8).join("\n"));
    });
    var tips = suggestionTips(kinds);
    var extra = tips.length ? "\n\n## 优化建议\n" + tips.map(function (s) { return "- " + s; }).join("\n") : "";
    if (!lines.length) {
      return "按规则扫描：关键线程（`acl_thread` / `release_thread` / `RT_RECYCLE` / 含 vllm）中，**没有**运行满 10 ms 且被抢占 / 资源等待 / 被中断占比大于 5% 的 pid。" +
        "运行不足 10 ms 的 pid 不作为瓶颈（占比会因分母过小失真）。已忽略 `dev0_sq_task`～`dev7_sq_task` 的资源等待。";
    }
    return "## 按规则扫描关键线程\n\n运行满 **10 ms** 且占比 >5% 视为问题，>10% 更严重；不足 10 ms 不评为瓶颈。已忽略 `dev0_sq_task`～`dev7_sq_task` 资源等待。\n\n" +
      lines.slice(0, 12).join("\n\n") + extra;
  }

  function concludePayload() {
    var s = (state.result && state.result.summary) || {};
    var threads = concludeThreads().map(function (t) {
      var tot = sumPidsRaw(t.pids || []);
      var hot = (t.pids || []).map(function (raw) {
        var p = raw || ZERO;
        return {
          pid: p.pid,
          comm: p.comm || t.comm,
          runningMs: round1(usToMs(p.runningUs)),
          preemptMs: round1(usToMs(p.preemptUs)),
          resourceMs: round1(usToMs(p.resourceUs)),
          irqMs: round1(usToMs(p.irqUs)),
          preemptPct: round1(p.preemptPct),
          resourcePct: round1(p.resourcePct),
          irqPct: round1(p.irqPct),
          flags: pidIssues(p, t.comm),
          preemptBy: compactPreemptBy(p.preemptBy),
          irqBy: compactIrqBy(p.irqBy),
        };
      }).filter(function (p) { return p.flags.length; }).sort(function (a, b) {
        var ma = Math.max(a.preemptPct, a.resourcePct, a.irqPct);
        var mb = Math.max(b.preemptPct, b.resourcePct, b.irqPct);
        return mb - ma;
      }).slice(0, 5);
      return {
        comm: t.comm,
        key: isKeyConcludeComm(t.comm),
        ignoreResourceWait: ignoreResourceWait(t.comm),
        pidCount: t.pidCount || (t.pids || []).length,
        runningMs: round1(usToMs(tot.runningUs)),
        preemptMs: round1(usToMs(tot.preemptUs)),
        resourceMs: round1(usToMs(tot.resourceUs)),
        irqMs: round1(usToMs(tot.irqUs)),
        preemptPct: round1(tot.preemptPct),
        resourcePct: round1(tot.resourcePct),
        irqPct: round1(tot.irqPct),
        switches: tot.switches || 0,
        migrations: tot.migrations || 0,
        flags: (function () {
          var seen = {};
          var out = [];
          hot.forEach(function (p) {
            (p.flags || []).forEach(function (f) {
              if (seen[f.kind]) return;
              seen[f.kind] = true;
              out.push(f);
            });
          });
          return out;
        }()),
        hotPids: hot,
        preemptBy: compactPreemptBy(mergePreemptBy(t.pids || [])),
        irqBy: compactIrqBy(mergeIrqBy(t.pids || [])),
      };
    });
    return {
      file: state.fileName || (state.result && state.result.file) || "",
      format: (state.result && state.result.format) || "",
      durationUs: s.durationUs || 0,
      cpuCount: s.cpuCount || 0,
      threadCount: s.threadCount || 0,
      scope: "key-threads",
      focus: "acl_thread, release_thread, RT_RECYCLE, comm containing vllm",
      ignoreResourceWait: "dev[0-7]_sq_task expected to block; ignore its D-state / resource wait",
      suggestions: {
        preempt: "绑核：关键线程放到独占或低争用 CPU（taskset / cpuset，必要时 isolcpus）",
        resource: "检查可用内存是否充足，排查锁竞争 / 设备队列；忽略 dev[0-7]_sq_task 资源等待",
        irq: "中断绑到固定 CPU，关键线程避开这些核（irqaffinity + 关键线程绑其余核）",
      },
      minRunningMs: 10,
      rule: "runningMs>=10 and pct>5 problem, pct>10 severe; runningMs<10 never a bottleneck even if pct is high",
      threads: threads,
    };
  }

  function paintConclude(text, kind) {
    var box = el("concludeBox");
    var body = el("concludeBody");
    if (!box || !body) return;
    var has = !!(state.result && state.result.ok && (state.result.threads || []).length);
    box.hidden = !has;
    body.className = "conclude-body" + (kind ? " " + kind : "");
    var src = readableConclude(text || "");
    var md = global.PA && global.PA.md && typeof global.PA.md.render === "function" ? global.PA.md.render : null;
    if (!src) body.innerHTML = "";
    else if (md) body.innerHTML = md(src);
    else body.textContent = src;
    var btn = el("btnConclude");
    if (btn) btn.disabled = !has;
  }

  function concludeKey() {
    var r = state.result || {};
    var s = r.summary || {};
    return [
      r.cacheId || "",
      r.file || state.fileName || "",
      s.durationUs || "",
      s.parsedEvents || s.eventCount || "",
      (r.threads || []).length
    ].join(":");
  }

  function readableConclude(text) {
    var s = String(text || "");
    [
      [/runningMs/g, "运行时长"],
      [/runningUs/g, "运行时长"],
      [/preemptPct/g, "被抢占占比"],
      [/preemptCount/g, "被抢占次数"],
      [/preemptMs/g, "被抢占时间"],
      [/preemptUs/g, "被抢占时间"],
      [/resourcePct/g, "资源等待占比"],
      [/resourceCount/g, "资源等待次数"],
      [/resourceMs/g, "资源等待时间"],
      [/resourceUs/g, "资源等待时间"],
      [/irqPct/g, "被中断占比"],
      [/irqCount/g, "被中断次数"],
      [/irqMs/g, "被中断时间"],
      [/irqUs/g, "被中断时间"],
      [/pidCount/g, "pid 数"],
      [/hotPids/g, "问题 pid"]
    ].forEach(function (pair) { s = s.replace(pair[0], pair[1]); });
    return s;
  }

  function readConcludeStore() {
    try {
      var raw = localStorage.getItem(CONCLUDE_STORE);
      var obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === "object" ? obj : {};
    } catch (e) {
      return {};
    }
  }

  function loadConcludeStore(key) {
    if (!key) return "";
    var rec = readConcludeStore()[key];
    return rec && rec.text ? String(rec.text) : "";
  }

  function saveConcludeStore(key, text) {
    if (!key || !text) return;
    try {
      var all = readConcludeStore();
      all[key] = { text: text, t: Date.now() };
      var keys = Object.keys(all).sort(function (a, b) {
        return (all[a].t || 0) - (all[b].t || 0);
      });
      while (keys.length > 30) {
        delete all[keys.shift()];
      }
      localStorage.setItem(CONCLUDE_STORE, JSON.stringify(all));
    } catch (e) {}
  }

  function restoreConclude() {
    var key = concludeKey();
    if (!key || !state.result) return false;
    if (state.concludeKey === key && state.concludeText) return true;
    var text = readableConclude(loadConcludeStore(key));
    if (!text) return false;
    state.concludeKey = key;
    state.concludeText = text;
    return true;
  }

  function keepConclude(text, persist) {
    var out = readableConclude(text);
    state.concludeKey = concludeKey();
    state.concludeText = out;
    if (persist) saveConcludeStore(state.concludeKey, out);
    return out;
  }

  function abortConclude() {
    if (concludeCtl) {
      try { concludeCtl.abort(); } catch (e) {}
      concludeCtl = null;
    }
    state.concludeBusy = false;
  }

  function extractLlmText(data) {
    if (!data) return "";
    var ch = data.choices && data.choices[0];
    var msg = ch && (ch.message || ch.delta);
    if (msg) {
      var c = msg.content;
      if (typeof c === "string" && c.trim()) return c.trim();
      if (Array.isArray(c)) {
        var joined = c.map(function (p) {
          if (typeof p === "string") return p;
          return (p && (p.text || p.content)) || "";
        }).join("").trim();
        if (joined) return joined;
      }
    }
    if (typeof data === "string") return data.trim();
    return "";
  }

  function extractSseText(raw) {
    var content = "";
    String(raw || "").split(/\n/).forEach(function (line) {
      var s = line.replace(/^\s*data:\s?/, "").trim();
      if (!s || s === "[DONE]") return;
      try {
        var j = JSON.parse(s);
        var ch = j.choices && j.choices[0];
        var d = (ch && (ch.delta || ch.message)) || {};
        var c = d.content;
        if (typeof c === "string") content += c;
        else if (Array.isArray(c)) {
          c.forEach(function (p) {
            if (typeof p === "string") content += p;
            else if (p && (p.text || p.content)) content += p.text || p.content;
          });
        }
      } catch (e) {}
    });
    return content.trim();
  }

  function isAbortErr(err) {
    if (!err) return false;
    var n = err.name || "";
    var m = String(err.message || err);
    return n === "AbortError" || /aborted|AbortError/i.test(m);
  }

  function failConclude(scan, err) {
    var msg = String(err || "未知错误");
    state.concludeText = "**分析助手调用失败：** " + msg + "\n\n" + scan;
    paintConclude(state.concludeText, "is-err");
  }

  async function requestConclude(force) {
    var has = !!(state.result && state.result.ok && (state.result.threads || []).length);
    if (!has) {
      abortConclude();
      state.concludeKey = "";
      state.concludeText = "";
      paintConclude("", "");
      return;
    }
    var key = concludeKey();
    if (!force && state.concludeBusy && state.concludeKey === key) return;
    if (!force && state.concludeKey === key && state.concludeText) {
      paintConclude(state.concludeText, "");
      return;
    }
    var scan = scanBottlenecks();
    abortConclude();
    state.concludeKey = key;
    state.concludeBusy = true;
    paintConclude("正在调用分析助手识别性能瓶颈…\n\n" + scan, "is-busy");
    var configured = true;
    try {
      var st = await fetch(window.paeUrl ? window.paeUrl("/api/v1/profiling-openai/status") : "/api/v1/profiling-openai/status", { headers: concludeHeaders() });
      var sj = await st.json().catch(function () { return null; });
      configured = !!(sj && sj.configured);
    } catch (e) {
      configured = false;
    }
    if (!configured) {
      state.concludeBusy = false;
      state.concludeKey = key;
      state.concludeText = scan + "\n\n分析助手未配置（OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL），以上为按占比规则的本地扫描。";
      paintConclude(state.concludeText, "is-wait");
      return;
    }
    if (!riskAcked()) {
      state.concludeBusy = false;
      state.concludeKey = key;
      state.concludeText = scan + "\n\n请先在右侧分析助手确认外网风险，再点「重新分析」。提问会把聚合指标发给外网大模型。";
      paintConclude(state.concludeText, "is-wait");
      return;
    }
    var payload = concludePayload();
    var user = "请根据下列 Host 解析指标识别性能瓶颈，用 Markdown 输出，文末按 JSON.suggestions 给出「## 优化建议」（只写实际出现的瓶颈类型）。" +
      "口径：运行时长≥10 ms 且占比大于 5% 存在问题，大于 10% 更严重；运行不足 10 ms 不评为瓶颈。" +
      "写瓶颈时用中文写线程名、pid、占比、运行时长、被抢占时间、资源等待时间、被中断时间。禁止在正文出现 runningMs、irqMs、irqPct 等英文字段名。" +
      "占比>10% 的严重瓶颈必须根据 preemptBy / irqBy 写出影响最大的抢占线程或中断名（含时间和次数）。" +
      "只着重分析 acl_thread、release_thread、RT_RECYCLE、名称含 vllm 的线程。" +
      "dev0_sq_task～dev7_sq_task 自身运行预期会阻塞，忽略其资源等待，不要当瓶颈。" +
      "不要编造 JSON 里没有的数字。\n" +
      JSON.stringify(payload);
    if (user.length > 11000) user = user.slice(0, 11000);
    var myCtl = typeof AbortController !== "undefined" ? new AbortController() : null;
    concludeCtl = myCtl;
    try {
      var resp = await fetch(window.paeUrl ? window.paeUrl("/api/v1/profiling-openai/chat/completions") : "/api/v1/profiling-openai/chat/completions", {
        method: "POST",
        headers: concludeHeaders(),
        body: JSON.stringify({
          model: "profiling",
          stream: true,
          messages: [
            { role: "system", content: CONCLUDE_SYS },
            { role: "user", content: user },
          ],
        }),
        signal: myCtl ? myCtl.signal : undefined,
      });
      var raw = await resp.text();
      if (!resp.ok) {
        var data = null;
        try { data = JSON.parse(raw); } catch (e1) { data = null; }
        var err = (data && (data.detail || (data.error && data.error.message))) || ("HTTP " + resp.status);
        if (Array.isArray(err)) err = err.map(function (x) { return x.msg || x; }).join("; ");
        failConclude(scan, err);
        return;
      }
      var ct = (resp.headers && resp.headers.get("content-type")) || "";
      var text = (/event-stream/i.test(ct) || /^\s*data:/.test(raw))
        ? extractSseText(raw)
        : (function () { try { return extractLlmText(JSON.parse(raw)); } catch (e2) { return extractSseText(raw); } }());
      if (!text) {
        state.concludeText = scan + "\n\n分析助手未返回结论。";
        paintConclude(state.concludeText, "is-wait");
        return;
      }
      paintConclude(keepConclude(text, true), "");
    } catch (err) {
      if (isAbortErr(err)) return;
      failConclude(scan, (err && err.message) || err);
    } finally {
      if (concludeCtl === myCtl) {
        state.concludeBusy = false;
        concludeCtl = null;
      }
      var btn = el("btnConclude");
      if (btn) btn.disabled = !state.result;
    }
  }

  function renderAll() {
    var has = !!(state.result && state.result.ok && (state.result.threads || []).length);
    el("hero").style.display = has ? "none" : "flex";
    el("app").classList.toggle("show", has);
    el("btnClear").disabled = !has;
    el("fileName").textContent = has ? (state.fileName || state.result.file || "") : "";
    var box = el("concludeBox");
    if (box) box.hidden = !has;
    if (!has) {
      abortConclude();
      state.concludeKey = "";
      state.concludeText = "";
      return;
    }
    ensureSelection();
    renderList();
    renderDetail();
    renderCharts();
    restoreConclude();
    if (state.concludeBusy) {
      var body = el("concludeBody");
      var empty = !body || !String(body.textContent || "").trim();
      if (empty) paintConclude("正在调用分析助手识别性能瓶颈…", "is-busy");
      else {
        var btn = el("btnConclude");
        if (btn) btn.disabled = false;
      }
      return;
    }
    if (state.concludeText && state.concludeKey === concludeKey()) paintConclude(state.concludeText, "");
    else paintConclude("尚未生成分析结论。点右上角「重新分析」调用分析助手。", "is-wait");
  }

  function selectThread(i) {
    var threads = (state.result && state.result.threads) || [];
    if (i < 0 || i >= threads.length) return;
    state.selected = i;
    state.chartPage = 0;
    renderList();
    renderDetail();
    renderCharts();
    var title = el("jumpBar");
    if (title && title.scrollIntoView) title.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function getState() {
    if (!state.result || !state.result.ok) {
      return { ready: false, error: "尚未在本地打开 Host trace" };
    }
    var t = (state.result.threads || [])[state.selected] || (state.result.threads || [])[0];
    return {
      ready: true,
      file: state.result.file,
      format: state.result.format,
      summary: state.result.summary,
      cpuFilter: state.cpuFilter,
      selected: t ? { comm: t.comm, rank: t.rank, runningUs: t.runningUs, pidCount: t.pidCount, preemptUs: t.preemptUs, resourceUs: t.resourceUs, irqUs: t.irqUs } : null,
      top: (state.result.threads || []).slice(0, 8).map(function (x) {
        return { comm: x.comm, rank: x.rank, runningUs: x.runningUs, preemptUs: x.preemptUs, resourceUs: x.resourceUs, irqUs: x.irqUs, switches: x.switches, migrations: x.migrations };
      }),
    };
  }

  function applyParsed(data, fileName) {
    if (!data || data.ok === false) return;
    if (!data.threads || !data.threads.length) return;
    // 工作台会把同一份解析结果重放给 iframe；同一对象不应重置用户已选线程
    if (state.result === data) {
      if (fileName) state.fileName = fileName;
      return;
    }
    dismissed = false;
    var prevKey = concludeKey();
    state.result = data;
    state.selected = 0;
    state.cpuFilter = "all";
    state.chartPage = 0;
    state.hiddenComms = {};
    state.fileName = fileName || (data && data.file) || "";
    state.lastFile = null;
    if (el("statusbar")) el("statusbar").className = "";
    var key = concludeKey();
    var same = key === prevKey;
    if (!same) {
      abortConclude();
      state.concludeKey = "";
      state.concludeText = "";
    }
    restoreConclude();
    try {
      renderAll();
    } catch (err) {
      showError("渲染失败：" + ((err && err.message) || err));
    }
    if (!state.concludeText && !state.concludeBusy) requestConclude(false);
  }

  async function parseFile(file) {
    if (!file) return;
    if (state.busy) {
      toast(state.busyMsg || "正在处理上一份文件，请稍候", "err");
      return;
    }
    var lower = String(file.name || "").toLowerCase();
    if (/\.(xls|xlsb)$/.test(lower)) {
      showError("请另存为 .xlsx 或 .csv 后再导入。");
      toast("请改用 xlsx / csv", "err");
      return;
    }
    var mb = file.size ? (file.size / (1024 * 1024)).toFixed(1) : "?";
    var kind = /\.(xlsx|xlsm|csv)$/.test(lower) ? "解析表" : "Host trace";
    var msg = "正在本地解析" + kind + "「" + file.name + "」（" + mb + " MB），文件不会上传…";
    setBusy(true, msg);
    toast(msg, "ok");
    await waitPaint();
    try {
      var az = global.HA && global.HA.analyzer;
      if (!az || typeof az.analyzeFile !== "function") throw new Error("本地解析器未加载");
      var data = await az.analyzeFile(file, { topN: 50 });
      applyParsed(data, file.name);
      syncToParent({
        name: file.name,
        result: data,
        summary: data.summary || {},
        format: data.format,
        threadCount: (data.summary && data.summary.threadCount) || 0,
        rawFile: file
      });
      toast("已在本地解析 " + file.name, "ok");
    } catch (err) {
      var em = (err && err.message) ? err.message : String(err);
      showError(em);
      toast("解析失败", "err");
    } finally {
      setBusy(false);
    }
  }

  function clearAll() {
    loadSeq += 1;
    dismissed = true;
    state.result = null;
    state.cacheId = "";
    state.selected = 0;
    state.cpuFilter = "all";
    state.chartPage = 0;
    state.fileName = "";
    state.lastFile = null;
    el("fileInput").value = "";
    el("statusbar").className = "";
    abortConclude();
    state.concludeKey = "";
    state.concludeText = "";
    renderAll();
  }

  function isEmbed() {
    try { return document.documentElement.classList.contains("pae-embed"); } catch (e) { return false; }
  }

  function bindDrop(node) {
    if (!node || isEmbed()) return;
    node.addEventListener("dragover", function (e) { e.preventDefault(); node.classList.add("over"); });
    node.addEventListener("dragleave", function () { node.classList.remove("over"); });
    node.addEventListener("drop", function (e) {
      e.preventDefault();
      node.classList.remove("over");
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) parseFile(f);
    });
  }

  function on(id, ev, fn) {
    var n = el(id);
    if (n) n.addEventListener(ev, fn);
  }

  var started = false;

  function start() {
    if (started) return;
    started = true;
    var booted = false;
    if (isEmbed() && parentHost()) {
      var cur = parentHost().current && parentHost().current();
      if (cur && cur.result) {
        applyParsed(cur.result, cur.name || "");
        booted = true;
      }
    }
    refreshHostChips();
    bindDrop(el("dropzone"));
    on("btnClear", "click", clearAll);
    on("btnConclude", "click", function () { requestConclude(true); });
    if (!isEmbed()) {
      function onPick(input) {
        if (!input) return;
        input.addEventListener("change", function () {
          var f = input.files && input.files[0];
          if (f) parseFile(f);
          input.value = "";
        });
      }
      onPick(el("fileInput"));
      onPick(el("fileDrop"));
    }
    on("listLimit", "change", function () {
      state.listLimit = el("listLimit").value || "all";
      applyThreadFilter();
    });
    on("threadSearch", "input", function () {
      state.nameQuery = el("threadSearch").value || "";
      applyThreadFilter();
    });
    fillNoiseMenu();
    fillVllmHelp();
    on("btnHideNoise", "click", function (e) {
      e.stopPropagation();
      var menu = el("noiseMenu");
      var other = el("fieldMenu");
      var help = el("vllmHelp");
      if (other) other.hidden = true;
      if (help) help.hidden = true;
      menu.hidden = !menu.hidden;
    });
    on("btnVllmHelp", "click", function (e) {
      e.stopPropagation();
      var box = el("vllmHelp");
      var noise = el("noiseMenu");
      var fields = el("fieldMenu");
      if (noise) noise.hidden = true;
      if (fields) fields.hidden = true;
      if (!box) return;
      box.hidden = !box.hidden;
      if (!box.hidden && box.scrollIntoView) box.scrollIntoView({ block: "nearest" });
    });
    on("cpuSel", "change", function () {
      state.cpuFilter = el("cpuSel").value || "all";
      state.chartPage = 0;
      renderDetail();
      renderCharts();
    });
    fillFieldMenu();
    on("pidRows", "click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest("[data-sort]") : null;
      if (!btn) return;
      state.sortKey = btn.getAttribute("data-sort") || "runningUs";
      state.chartPage = 0;
      renderDetail();
      renderCharts();
    });
    on("btnFields", "click", function (e) {
      e.stopPropagation();
      var menu = el("fieldMenu");
      var other = el("noiseMenu");
      var help = el("vllmHelp");
      if (other) other.hidden = true;
      if (help) help.hidden = true;
      menu.hidden = !menu.hidden;
    });
    document.addEventListener("click", function (e) {
      ["fieldMenu", "noiseMenu"].forEach(function (id) {
        var menu = el(id);
        if (!menu || menu.hidden) return;
        var wrap = menu.closest(".field-wrap");
        if (wrap && wrap.contains(e.target)) return;
        menu.hidden = true;
      });
    });
    on("chartPrev", "click", function () {
      state.chartPage -= 1;
      renderCharts();
    });
    on("chartNext", "click", function () {
      state.chartPage += 1;
      renderCharts();
    });
    window.addEventListener("resize", function () {
      if (state.result) renderCharts();
    });
    if (!booted && !pullFromParent()) renderAll();
    refreshHostChips();
    if (isEmbed()) {
      var n = 0;
      var t = setInterval(function () {
        n += 1;
        if (dismissed || state.result || n > 16) {
          clearInterval(t);
          refreshHostChips();
          return;
        }
        pullFromParent();
      }, 500);
    }
  }

  global.HA = global.HA || {};
  global.HA.app = {
    getState: getState,
    parseFile: parseFile,
    applyParsed: applyParsed,
    loadCache: loadCache,
    clear: clearAll
  };

  try { start(); } catch (e) {}
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      try { start(); } catch (e) {}
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
