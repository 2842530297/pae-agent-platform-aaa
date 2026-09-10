// app.js — 主逻辑：状态管理 / 导入 / 参数面板 / 仿真调度 / 图表渲染
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const VPE = window.VPE, VPP = window.VPP, VPC = window.VPC;
  const C = VPC.colors;

  // ---------- 工具 ----------
  const f2 = x => (x == null || !isFinite(x)) ? '—' : (+x).toFixed(2);
  const fmtInt = x => (x == null || !isFinite(x)) ? '—' : Math.round(x).toLocaleString('zh-CN');
  const num = (id, def) => { const x = parseFloat($(id).value); return isFinite(x) ? x : def; };

  // ---------- 状态 ----------
  const S = {
    ds: null,            // 当前数据集 {name, requests, conc}
    cal: null,           // 标定结果
    sim: null,           // 仿真结果 {reqs, steps, metrics}
    params: null,        // 当前服务化参数
    baseline: null,      // 基线 {params, metrics, concRun, label}
    obsTriple: null,     // 观测 [[arrival, first, end]...]
    impDs: {},           // 导入的数据集
    dataVer: 0,          // 数据版本（Gantt carpet 缓存键）
    logBase: null,       // 服务化日志导入的基准参数 {mnbt, mns, mml}
    obsStats: null,      // 文本导入的 aisbench 实测统计 {data, name}
    condLib: null,       // 工况库（第 4 框）{csvName, rows, svcs, entries}
    joint: null,         // 多工况联合校准结果 {params:{F,pd,ppRef,beta}, refMnbt, speedCalib, report}
    logSvc: null,        // 主基准服务日志的时间轴项 {startTime, mnbt, mns, name}
    jointRunning: false, // 联合校准进行中（防重入 / 按钮禁用）
  };

  // =====================================================================
  // 数据集加载 / 标定
  // =====================================================================
  function loadDataset(ds) {
    S.ds = ds;
    ds.requests.sort((a, b) => a[0] - b[0]);
    S.obsTriple = ds.requests.map(r => [r[0], r[0] + r[1], r[0] + r[1] + r[2]]);
    S.baseline = null;
    S.joint = null;      // 联合校准的基准工况绑定原数据集负载形状，切换数据集后失效
    // 重置工作负载假设（ISL/OSL 属于测试参数配置区）
    $('p_isl').value = '3500';
    $('p_osl').value = '';
    $('w_cv').value = '0.2';
    $('w_tpot').value = '';
    $('w_fixed').value = '0.5';
    recalibrate();
    applySuggest();
    if (S.logBase) applyLogParams(S.logBase);   // 已导入服务化日志 → 日志参数优先于建议值
    $('p_clientC').value = S.cal.C0;
    setRateField(S.cal);
    runSim();
    ganttFit();       // 以新数据集的 simDur/obsSpan 设全视野（在 runSim 之后）
    renderGantt();
    updateDsInfo();
  }

  // Request Rate 字段：数值 = 实测 λ，滑杆范围随数据集调整
  function setRateField(cal) {
    $('p_rate').value = Math.round(cal.lam * 100) / 100;
    const rMax = Math.max(10, Math.ceil(cal.lam * 4 * 10) / 10);
    $('p_rate_r').min = '0.1';
    $('p_rate_r').max = String(rMax);
    $('p_rate_r').step = '0.1';
    $('p_rate_r').value = String(Math.min(rMax, Math.max(0.1, Math.round(cal.lam * 10) / 10)));
  }

  function readCalOpts() {
    const tpotMs = parseFloat($('w_tpot').value);
    const osl = parseFloat($('p_osl').value);
    return {
      isl: Math.max(16, num('p_isl', 3500)),
      osl: isFinite(osl) && osl > 0 ? osl : 0,   // 0 = 按观测 decode ÷ TPOT 逐请求推导
      islCv: Math.max(0, num('w_cv', 0.2)),
      tpot: isFinite(tpotMs) && tpotMs > 0 ? tpotMs / 1000 : undefined,   // 空=自动
      fixedRatio: Math.min(0.95, Math.max(0.05, num('w_fixed', 0.5))),
    };
  }

  // 实测锚定条件（速度模型校准前提）：导入实测 TTFT/TPOT 且当前负载假设仍 = 实测锚定值。
  // 用户改动 ISL/OSL/TPOT 锚（负载 what-if）后实测 TTFT 不再适用 → 不校准（线性近似）。
  function anchorOk(cal, st) {
    if (!(st && st.ttft && st.ttft.mean != null && st.tpot && st.tpot.mean != null)) return false;
    const obsTpot = st.tpot.mean * (st.tpot.unit === 's' ? 1 : 0.001);
    const islOk = !(st.isl && st.isl.mean != null) || Math.abs(cal.isl - Math.max(16, Math.round(st.isl.mean))) < 1;
    const oslOk = cal.oslFixed === 0 || !(st.osl && st.osl.mean != null) ||
                  Math.abs(cal.oslFixed - Math.max(1, Math.round(st.osl.mean))) < 1;
    const tpotOk = Math.round(cal.tpot * 1000) === Math.round(obsTpot * 1000);   // 锚定字段为整数 ms
    return islOk && oslOk && tpotOk;
  }

  function recalibrate() {
    if (!S.ds) return;
    const cal = VPE.calibrate(S.ds, readCalOpts());
    // 速度模型校准：导入实测结果（含 TTFT/TPOT 均值）且当前负载假设仍 = 实测锚定值
    // 时，用双目标迭代把 prefill/decode 每 token 成本拆分校准到「仿真复现实测」。
    const st = S.obsStats && S.obsStats.data;
    if (anchorOk(cal, st)) {
      const obsTtft = st.ttft.mean * (st.ttft.unit === 's' ? 1 : 0.001);
      const obsTpot = st.tpot.mean * (st.tpot.unit === 's' ? 1 : 0.001);
      VPE.calibrateSpeed(cal, readParams(), { ttftMean: obsTtft, tpotMean: obsTpot });
    }
    // 多工况联合校准结果重放：速度参数 (F, pd, ppRef, β) 是硬件属性，负载锚不变时
    // 覆盖单工况校准（what-if 调 mnbt/mns 自动启用 pp(mnbt) 幂律批效应）；
    // 清除工况库 / 实测锚 / 切换数据集后自动回退单工况校准
    if (S.joint && anchorOk(cal, st)) {
      const jp = S.joint.params;
      cal.fixed = jp.F; cal.perTokenDec = jp.pd; cal.perToken = jp.pd; cal.perTokenPre = jp.ppRef;
      cal.ppRefMnbt = S.joint.refMnbt; cal.ppBeta = jp.beta;
      cal.speedCalib = Object.assign({}, S.joint.speedCalib);
    }
    S.cal = cal;
    S.dataVer++;
    applyCalToUI();
  }

  function applyCalToUI() {
    const cal = S.cal;
    $('w_tpot').placeholder = '自动: ' + Math.round(cal.tpot * 1000) + 'ms';
    const mode = cal.isClosed ? '闭环（静态并发压测，到达由完成驱动）' : '开环（按观测到达时间轴回放）';
    $('wlInfo').innerHTML =
      `<div class="wi">${mode} · 到达 λ=${f2(cal.lam)}/s · 爬坡 ${f2(cal.lamRamp)}/s · 峰值并发 C0=${cal.C0}</div>` +
      `<div class="wi">步时模型: F=${(cal.fixed * 1000).toFixed(0)}ms + decode ${(cal.perTokenDec * 1e6).toFixed(2)}µs/tok` +
      ` + prefill ${((cal.perTokenPre != null ? cal.perTokenPre : cal.perTokenDec) * 1e6).toFixed(2)}µs/tok` +
      (cal.ppBeta != null ? ` @mnbt=${fmtInt(cal.ppRefMnbt)}（幂律 β=${(+cal.ppBeta).toFixed(2)}：pp(mnbt) 随单步预算递减，NPU 大 batch 批效应）` : '') +
      `（TPOT 锚 ${Math.round(cal.tpot * 1000)}ms · 固定占比 ${f2(cal.fixedRatio)}）</div>` +
      (cal.speedCalib
        ? (cal.speedCalib.joint
          ? `<div class="wi">✓ 多工况联合校准（${cal.speedCalib.nConds} 工况）: 基准复现 TTFT ${f2(cal.speedCalib.ttft)}s · TPOT ${(cal.speedCalib.tpot * 1000).toFixed(1)}ms · prefill 每 token 成本 ≈ ${cal.speedCalib.ratio.toFixed(1)}× decode · pp(mnbt) = ${(cal.perTokenPre * 1e6).toFixed(0)}µs×(${fmtInt(cal.ppRefMnbt)}/mnbt)^${(+cal.ppBeta).toFixed(2)} —— what-if 已启用幂律批效应</div>`
          : `<div class="wi">✓ 速度模型校准（实测 TTFT/TPOT 双目标）: 基准复现 TTFT ${f2(cal.speedCalib.ttft)}s · TPOT ${(cal.speedCalib.tpot * 1000).toFixed(1)}ms（总偏差 ${(cal.speedCalib.err * 100).toFixed(1)}%）· prefill 每 token 成本 ≈ ${cal.speedCalib.ratio.toFixed(1)}× decode</div>`)
        : `<div class="wi">自检: 模型 TTFT ${f2(cal.modelTtft)}s vs 观测 P50 ${f2(cal.obsTtft.p50)}s${S.obsStats && S.obsStats.data && S.obsStats.data.ttft ? '（速度校准需 TPOT 锚与实测一致）' : ''}</div>`) +
      `<div class="wi">OSL: ${cal.oslFixed > 0 ? `固定 ${fmtInt(cal.oslFixed)} tok（测试参数配置 · 输出等长）` : `推导 P50/P90/P99 = ${fmtInt(cal.obsOsl.p50)}/${fmtInt(cal.obsOsl.p90)}/${fmtInt(cal.obsOsl.p99)} tok`}</div>`;
    renderObsPanel();
  }

  // aisbench 请求分布图数据面板：导入/内置数据集的实测关键指标。
  // 修改服务化参数后的仿真指标（上方指标卡、直方图）以此为对比基准。
  // 布局：总体小格（横排）→ 分位数矩阵表（行 = 指标，列 = 均值+P25–P99，均值列高亮）
  //       → TPOT/OSL 小表（导入含实测 TPOT/OutputTokens 的 aisbench 结果后为实测，否则假设推导）
  // 指标名与 aisbench 对齐：E2EL = 单请求端到端耗时（= TTFT + Decode 生成段）；
  // TPOT = 每 token 生成间隔（= Decode ÷ (OutputTokens−1)），分布图不含 token 数、
  // 只有导入 aisbench 实测结果（打屏/汇总表）后才显示实测 TPOT 行
  function renderObsPanel() {
    const cal = S.cal;
    if (!cal) { $('obsPanel').innerHTML = ''; return; }
    const t = cal.obsTtft, d = cal.obsDd, e = cal.obsE2e, o = cal.obsOsl;
    const st = S.obsStats && S.obsStats.data;   // 导入的 aisbench 实测统计（TPOT/OSL 实测来源）
    // 总体：横排小格
    const stat = (k, v) => `<div class="obStat"><i>${k}</i><b>${v}</b></div>`;
    let html = `<div class="obStats">` +
      stat('请求总数', fmtInt(cal.nReqs)) +
      stat('最大并发 C0', fmtInt(cal.C0) + ' · 均 ' + f2(cal.Cbar)) +
      stat('总时长', VPC.fmtT(cal.obsSpan)) +
      stat('到达速率 λ', f2(cal.lam) + ' req/s') +
      stat('压测模式', cal.isClosed ? '闭环（静态并发）' : '开环') +
      `</div>`;
    // 分位数矩阵：指标 × (均值 + P25–P99)；均值列 = 关键指标（高亮）
    const COLS = [['mean', '均值'], ['p25', 'P25'], ['p50', 'P50'], ['p75', 'P75'], ['p90', 'P90'], ['p99', 'P99']];
    const mrow = (name, obj) =>
      `<tr><td>${name}</td>` + COLS.map(c =>
        `<td class="num${c[0] === 'mean' ? ' meanCol' : ''}">${f2(obj[c[0]])}</td>`).join('') + '</tr>';
    // 实测 TPOT（ms，来自导入的 aisbench 结果）→ 与分布图口径的行并列展示
    const stTpot = st && st.tpot;
    const tpotRow = stTpot ? (() => {
      const mul = stTpot.unit === 's' ? 1000 : 1;
      const c = {};
      COLS.forEach(x => { c[x[0]] = stTpot[x[0]] != null ? stTpot[x[0]] * mul : null; });
      return mrow('TPOT 每 token 间隔 (ms)·实测', c);
    })() : '';
    html += `<table class="obTable"><thead><tr><th style="min-width:120px">指标（实测）</th>` +
      COLS.map(c => `<th${c[0] === 'mean' ? ' class="meanCol"' : ''}>${c[1]}</th>`).join('') +
      `</tr></thead><tbody>` +
      mrow('TTFT 首字延迟 (s)', t) +
      mrow('Decode 生成段 (s)·= E2EL − TTFT', d) +
      mrow('E2EL 单请求总耗时 (s)', e) +
      tpotRow +
      `</tbody></table>`;
    // TPOT / OSL：来源感知（实测导入 vs 假设推导）
    const stOsl = st && st.osl;
    const hrow = (k, v) => `<tr><td>${k}</td><td class="num">${v}</td></tr>`;
    html += `<div class="obSec">TPOT / OSL（${stTpot || stOsl ? '实测 · aisbench 结果导入' : '假设推导，非实测'}）</div>` +
      `<table class="obTable"><tbody>` +
      hrow('TPOT 锚' + (stTpot ? '（实测）' : ''), Math.round(cal.tpot * 1000) + 'ms' + (!stTpot && cal.isQueued ? '（排队数据集·不可靠）' : '')) +
      hrow('OSL ' + (cal.oslFixed > 0 ? (stOsl ? '（实测 OutputTokens）' : '（用户设定）') : '（= Decode ÷ TPOT）'),
        cal.oslFixed > 0 ? fmtInt(cal.oslFixed) + ' tok' : `P50/P90/P99 = ${fmtInt(o.p50)} / ${fmtInt(o.p90)} / ${fmtInt(o.p99)} tok`) +
      `</tbody></table>`;
    $('obsPanel').innerHTML = html;
  }

  // 「aisbench 测试结果」面板：文本导入（dropStats）的实测统计，
  // 排布与 aisbench.log 打屏同构：
  //   Performance Parameters 表（行 = 指标 E2EL/TTFT/TPOT/ITL/InputTokens/OutputTokens/
  //     OutputTokenThroughput…，列 = Average/Min/Max/Median/P75/P90/P99/N，Average 列高亮）
  //   + Common Metrics 总体小格（时长 / 请求数 / 并发 / 吞吐）+ 实测锚定徽标
  function renderStatsPanel() {
    const el = $('statsPanel');
    if (!el) return;
    if (!S.obsStats) {
      el.innerHTML = '<div class="stEmpty">尚未导入<br>' +
        '用顶部「<b>导入 aisbench 实测结果</b>」拖入 aisbench.log / .md / .txt 文本<br>' +
        '（打屏 Performance Parameters 表 / 汇总表 / markdown 表格 / 键值行）—— 提取每请求<br>' +
        'E2EL / TTFT / TPOT / 输入·输出 Tokens 统计与总体吞吐；含 TPOT / Input·Output Tokens 时<br>' +
        '自动锚定步时与 ISL / OSL，含 request rate 时锚定 Request Rate。<br>' +
        '图片格式无法提取数值（无 OCR）</div>';
      return;
    }
    const st = S.obsStats.data;
    let html = '';
    // 实测锚定徽标（ISL / OSL / TPOT / Request Rate 已按实测填入对应参数）
    const anch = [];
    if (st.isl && st.isl.mean != null) anch.push('ISL=' + fmtInt(Math.round(st.isl.mean)));
    if (st.osl && st.osl.mean != null) anch.push('OSL=' + fmtInt(Math.round(st.osl.mean)));
    if (st.tpot && st.tpot.mean != null)
      anch.push('TPOT=' + fmtInt(Math.round(st.tpot.mean * (st.tpot.unit === 's' ? 1000 : 1))) + 'ms');
    if (st.requestRate != null) anch.push('Rate=' + st.requestRate + ' req/s');
    if (anch.length) html += `<span class="stAnchor">已按实测锚定：${anch.join(' · ')}（测试参数 / 工作负载假设区）</span>`;
    // Performance Parameters 表：与 aisbench.log 打屏同构（行 = 指标，列 = 统计量）
    const DEF_LABEL = { e2e: 'E2E', ttft: 'TTFT', tpot: 'TPOT', itl: 'ITL', decode: 'Decode',
      isl: '输入 Tokens', osl: '输出 Tokens', reqTput: '每请求输出吞吐' };
    const ROW_ORDER = ['e2e', 'ttft', 'tpot', 'itl', 'decode', 'isl', 'osl', 'reqTput'];
    const COLS = [['mean', 'Average'], ['min', 'Min'], ['max', 'Max'], ['p50', 'Median'],
      ['p75', 'P75'], ['p90', 'P90'], ['p99', 'P99'], ['n', 'N']];
    const fmtVal = x => x == null ? '—' :
      (Math.abs(x) >= 10000 ? Math.round(x).toLocaleString('zh-CN') : String(+(+x).toFixed(2)));
    const mKeys = ROW_ORDER.filter(k => st[k] && Object.keys(st[k]).some(x => x !== 'unit' && x !== 'label'));
    if (mKeys.length) {
      // TTFT / TPOT 行为关键延迟指标（用户指定对比项）→ 整行 + 均值单元格双重强调
      const KEY_ROWS = { ttft: true, tpot: true };
      const rows = mKeys.map(k => {
        const s = st[k];
        const unit = s.unit || (k === 'reqTput' ? 'token/s' : '');
        const label = escapeHtml((s.label || DEF_LABEL[k]) + (unit ? ' (' + unit + ')' : ''));
        return `<tr${KEY_ROWS[k] ? ' class="keyRow"' : ''}><td>${label}</td>` + COLS.map(c =>
          `<td class="num${c[0] === 'mean' ? ' meanCol' : ''}">${s[c[0]] != null ? fmtVal(s[c[0]]) : '—'}</td>`).join('') + '</tr>';
      }).join('');
      html += `<div class="obSec">Performance Parameters（每请求分布）· 来源 ${escapeHtml(S.obsStats.name)}</div>` +
        `<table class="obTable"><thead><tr><th></th>` +
        COLS.map(c => `<th${c[0] === 'mean' ? ' class="meanCol"' : ''}>${c[1]}</th>`).join('') +
        `</tr></thead><tbody>${rows}</tbody></table>`;
    }
    // Common Metrics 总体（Benchmark Duration / 请求数 / 并发 / 总体吞吐）；汇总表缺的项从兼容字段兜底
    // 吞吐类小格（Request / Prefill / Input / Output / Total Throughput）高亮 —— 用户指定的关键对比项
    const fmtDurC = v => v > 10000 ? f2(v / 1000) + ' s' : f2(v) + (v >= 600 ? ' s' : ' ms');
    const cItems = [];   // [名称, 值, 高亮]
    const c = st.common || {};
    if (c.dur != null) cItems.push(['Benchmark Duration', fmtDurC(c.dur), '']);
    const nTotal = c.n != null ? c.n : st.n;
    if (nTotal != null) cItems.push(['Total Requests', fmtInt(nTotal), '']);
    if (c.nFailed != null || c.nSuccess != null)
      cItems.push(['Failed / Success', fmtInt(c.nFailed || 0) + ' / ' + fmtInt(c.nSuccess != null ? c.nSuccess : nTotal), '']);
    if (c.concAvg != null || c.maxConc != null)
      cItems.push(['Concurrency / Max', (c.concAvg != null ? f2(c.concAvg) : '—') + ' / ' + (c.maxConc != null ? fmtInt(c.maxConc) : '—'), '']);
    if (c.reqTput != null) cItems.push(['Request Throughput', f2(c.reqTput) + ' req/s', ' hl']);
    if (c.totIn != null) cItems.push(['Total Input Tokens', fmtInt(c.totIn), '']);
    if (c.preTput != null) cItems.push(['Prefill Token Throughput', fmtInt(c.preTput) + ' tok/s', ' hl']);
    if (c.inTput != null) cItems.push(['Input Token Throughput', fmtInt(c.inTput) + ' tok/s', ' hl']);
    if (c.totOut != null) cItems.push(['Total Generated Tokens', fmtInt(c.totOut), '']);
    if (c.outTput != null) cItems.push(['Output Token Throughput', fmtInt(c.outTput) + ' tok/s', ' hl']);
    else if (st.throughput != null) cItems.push(['Output Token Throughput', f2(st.throughput) + ' tok/s', ' hl']);
    if (c.totTput != null) cItems.push(['Total Token Throughput', fmtInt(c.totTput) + ' tok/s', ' hl']);
    if (cItems.length) {
      html += `<div class="obSec">Common Metrics（总体）</div><div class="obStats">` +
        cItems.map(x => `<div class="obStat${x[2]}"><i>${x[0]}</i><b>${x[1]}</b></div>`).join('') + `</div>`;
    }
    el.innerHTML = html;
  }

  function applySuggest() {
    const cal = S.cal, sg = cal.suggest;
    setPair('p_mnbt', 'p_mnbt_r', sg.mnbt);
    setPair('p_mns', 'p_mns_r', cal.C0);
    setPair('p_mml', 'p_mml_r', sg.mml);
    resetAdvancedParams();
    $('p_mode').value = 'closed';
    syncRowVisibility();
  }

  // =====================================================================
  // 复位：模块级（各区块回初始值）与全局（全部模块 + 基线）
  // 「初始值」= 当前数据集的默认配置：
  //   服务化参数优先回日志导入的基准值，否则回建议参数
  // =====================================================================
  function resetTestParams() {
    if (!S.cal) return;
    $('p_mode').value = 'closed';
    $('p_clientC').value = S.cal.C0;
    setRateField(S.cal);
    $('p_isl').value = '3500';
    $('p_osl').value = '';
    $('p_reqnum').value = '';
    syncRowVisibility();
  }

  function resetServiceParams() {
    if (!S.cal) return;
    const lb = S.logBase, sg = S.cal.suggest;
    setPair('p_mnbt', 'p_mnbt_r', lb && lb.mnbt != null ? lb.mnbt : sg.mnbt);
    setPair('p_mns', 'p_mns_r', lb && lb.mns != null ? lb.mns : S.cal.C0);
    setPair('p_mml', 'p_mml_r', lb && lb.mml != null ? lb.mml : sg.mml);
  }

  function resetAdvancedParams() {
    if (!S.cal) return;
    const lb = S.logBase;
    $('p_kv').value = lb && lb.kvTokens != null ? lb.kvTokens : S.cal.suggest.kvTokens;
    $('p_bs').value = lb && lb.blockSize != null ? lb.blockSize : 16;
    $('p_chunked').checked = true;
    $('p_longTh').value = '0';
    $('p_policy').value = 'fcfs';
    $('p_srfTh').value = String(Math.round(S.cal.isl));
    $('p_longWait').value = '0';
    $('p_prefix').checked = lb && lb.prefixCaching != null ? lb.prefixCaching : true;
    $('p_prefixHit').value = '0.8';
    syncRowVisibility();
  }

  function resetWorkload() {
    $('w_cv').value = '0.2';
    $('w_tpot').value = '';
    $('w_fixed').value = '0.5';
  }

  function resetAll() {
    if (!S.cal) return;
    // 顺序：先恢复工作负载假设 + 测试参数（含 ISL/OSL）并重标定 → 建议值基于默认假设
    // → 再复位各服务化参数模块
    resetWorkload();
    resetTestParams();
    recalibrate();
    resetServiceParams();
    resetAdvancedParams();
    S.baseline = null;
    $('baseInfo').textContent = '';
    runSim();
    ganttFit();          // 时长可能变化 → Gantt 回全视野
    renderGantt();
  }

  function updateDsInfo() {
    const cal = S.cal, o = cal.obsTtft;
    $('dsInfo').innerHTML =
      `<b>${fmtInt(cal.nReqs)}</b> 请求 · 跨度 <b>${VPC.fmtT(cal.obsSpan)}</b> · ` +
      `观测 TTFT P50/P90/P99 = <b>${f2(o.p50)} / ${f2(o.p90)} / ${f2(o.p99)}s</b> · ` +
      `峰值并发 <b>C0=${cal.C0}</b> · ${cal.isClosed ? '闭环压测' : '开环'}`;
  }

  // =====================================================================
  // 参数读取 / 警示
  // =====================================================================
  function readParams() {
    const modeSel = $('p_mode').value;
    const mode = (modeSel === 'open' || modeSel === 'rate') ? modeSel : 'closed';
    return {
      mnbt: Math.max(16, Math.round(num('p_mnbt', 8192))),
      mns: Math.max(1, Math.round(num('p_mns', 256))),
      mml: Math.max(64, Math.round(num('p_mml', 8192))),
      kvTokens: Math.max(1024, Math.round(num('p_kv', 1e9))),
      blockSize: Math.max(1, Math.round(num('p_bs', 16))),
      chunked: $('p_chunked').checked,
      longTh: Math.max(0, Math.round(num('p_longTh', 0))),
      maxPP: 1,                                   // 昇腾平台强制
      policy: $('p_policy').value === 'srf' ? 'srf' : 'fcfs',
      srfTh: Math.max(1, Math.round(num('p_srfTh', 2048))),
      longMaxWaitMs: Math.max(0, num('p_longWait', 0)),
      prefixCache: $('p_prefix').checked,
      prefixHit: Math.min(1, Math.max(0, num('p_prefixHit', 0.8))),
      mode: mode,
      rate: Math.max(0.01, num('p_rate', S.cal ? S.cal.lam : 1)),   // rate 模式：到达速率
      clientC: Math.max(1, Math.round(num('p_clientC', S.cal ? S.cal.C0 : 256))),
      reqNum: Math.max(0, Math.round(num('p_reqnum', 0))),          // 仿真请求总数；0 = 数据集全部
    };
  }

  // ---------- 参数基准徽标 ----------
  // 服务化参数：基准来自导入的服务化启动日志；未导入时声明「未导入」
  // 测试参数：基准来自当前数据集实测（λ / C0），始终可用
  function badge(id, base, cur, fmt) {
    const el = $(id);
    if (!el) return;
    if (base == null || !isFinite(base)) { el.textContent = '基准 未导入'; el.className = 'pbase'; return; }
    // base=0（如 Request Rate 基准 rr=0 闭环不限速）避免除零：偏差退化为当前值展示
    const d = base === 0 ? (cur === 0 ? 0 : cur > 0 ? Infinity : -Infinity)
                         : (cur - base) / Math.abs(base) * 100;
    if (Math.abs(d) < 0.5) {
      el.className = 'pbase set';
      el.textContent = '基准 ' + fmt(base);
    } else if (!isFinite(d)) {
      el.className = 'pbase diff';
      el.textContent = '基准 ' + fmt(base) + ' · 当前 ' + fmt(cur);
    } else {
      el.className = 'pbase diff';
      el.textContent = '基准 ' + fmt(base) + ' · 当前 ' + (d > 0 ? '+' : '') + d.toFixed(0) + '%';
    }
  }
  function updateParamBaselines() {
    const p = S.params;
    if (!p) return;
    const lb = S.logBase;
    badge('b_mnbt', lb && lb.mnbt != null ? lb.mnbt : null, p.mnbt, fmtInt);
    badge('b_mns', lb && lb.mns != null ? lb.mns : null, p.mns, fmtInt);
    badge('b_mml', lb && lb.mml != null ? lb.mml : null, p.mml, fmtInt);
    badge('b_kv', lb && lb.kvTokens != null ? lb.kvTokens : null, p.kvTokens, fmtInt);
    badge('b_bs', lb && lb.blockSize != null ? lb.blockSize : null, p.blockSize, fmtInt);
    if (S.cal) {
      // 实测基准优先（导入 aisbench 结果后）：ISL/OSL ← Input/Output Tokens、
      // Rate ← request rate、Concurrency ← Max Concurrency、ReqNum ← Total Requests；
      // 未导入时 ISL/OSL/ReqNum 无实测基准（分布图不含 token 数），Rate/并发回数据集观测值
      const stO = S.obsStats && S.obsStats.data;
      const cO = stO && stO.common ? stO.common : {};
      const islBase = stO && stO.isl && stO.isl.mean != null ? stO.isl.mean : null;
      const oslBase = stO && stO.osl && stO.osl.mean != null ? stO.osl.mean : null;
      badge('b_isl', islBase, S.cal.isl, fmtInt);
      badge('b_osl', oslBase, S.cal.oslFixed > 0 ? S.cal.oslFixed : S.cal.obsOsl.p50, fmtInt);
      badge('b_rate', stO && stO.requestRate != null ? stO.requestRate : S.cal.lam, p.rate,
            x => +x === 0 ? '0（闭环不限速）' : (+x).toFixed(2) + ' req/s');
      badge('b_clientC', cO.maxConc != null ? cO.maxConc : S.cal.C0, p.clientC, fmtInt);
      badge('b_reqnum', cO.n != null ? cO.n : (stO && stO.n), p.reqNum > 0 ? p.reqNum : S.cal.nReqs, fmtInt);
    }
    $('bsHint').textContent = `KV 块粒度 ${fmtInt(p.blockSize)}（vllm 默认 16 · 昇腾常见 128）· 影响准入检查与抢占`;
  }

  function updateWarnings() {
    const p = S.params, cal = S.cal, out = [];
    const islMax = Math.round(cal.isl * (1 + Math.sqrt(3) * cal.islCv));
    if (cal.isQueued && !$('w_tpot').value) out.push(`排队数据集（TTFT P10=${f2(cal.obsTtft.p10)}s，${f2(cal.ddP50)}s decode）：TTFT 被排队主导，自动 TPOT 锚不可靠，已暂按 OSL≈256 假设（${Math.round(cal.tpot * 1000)}ms）。请按实际输出长度在「工作负载假设」中手动设置 TPOT 锚（OSL×TPOT ≈ decode 时长）`);
    if (p.mnbt < islMax) out.push(`mnbt(${fmtInt(p.mnbt)}) &lt; 最长 ISL≈${fmtInt(islMax)}：昇腾 max_num_partial_prefills=1，长请求无法分步喂入 → 永久排队（停滞风险）`);
    if (p.mml < cal.isl + cal.obsOsl.p50) out.push(`mml(${fmtInt(p.mml)}) &lt; ISL+OSL_P50≈${fmtInt(cal.isl + cal.obsOsl.p50)}：多数请求将被长度截断`);
    if (p.kvTokens < cal.C0 * (cal.isl + cal.obsOsl.p90)) out.push(`KV(${fmtInt(p.kvTokens)} tok) &lt; 稳态需求≈${fmtInt(cal.C0 * (cal.isl + cal.obsOsl.p90))} tok：预期出现抢占，TTFT 尾部恶化`);
    if (p.mns < cal.C0 * 0.9) out.push(`mns(${fmtInt(p.mns)}) &lt; 观测稳态并发 C0=${cal.C0}：吞吐受限`);
    if (p.longTh > 0 && p.longTh < islMax) out.push(`long-prefill-threshold=${fmtInt(p.longTh)}：单请求单步最多喂 ${fmtInt(p.longTh)} token，长请求分 2 步入场`);
    // 同轮校验：分布图请求数 ≠ 实测 Total Requests → 两者可能来自不同轮压测（混轮，
    // 09 篇 §5：第一/二组分布图来自 TPOT 翻倍的退化轮，与 aisbench.log 非同轮）
    if (S.obsStats && S.obsStats.data) {
      const stN = S.obsStats.data.common && S.obsStats.data.common.n != null
        ? S.obsStats.data.common.n : S.obsStats.data.n;
      if (stN != null && Math.round(stN) !== cal.nReqs)
        out.push(`分布图请求数 ${fmtInt(cal.nReqs)} ≠ 实测结果 Total Requests ${fmtInt(stN)}：两者可能<b>非同轮</b>压测（负载形状与校准锚来自不同轮次，09 篇 §5）—— 请核对同轮数据，或导入 CSV 工况库用时间轴交叉验证`);
    }
    $('warnings').innerHTML = out.length ? out.map(s => '<div class="warn">⚠ ' + s + '</div>').join('') : '';
  }

  // =====================================================================
  // 仿真调度（防抖）
  // =====================================================================
  let simTimer = null, recalTimer = null;
  function scheduleSim(delay) {
    clearTimeout(simTimer);
    simTimer = setTimeout(runSim, delay == null ? 400 : delay);
  }
  function scheduleRecal(delay) {
    clearTimeout(recalTimer);
    recalTimer = setTimeout(() => { recalibrate(); runSim(); }, delay == null ? 600 : delay);
  }

  function runSim() {
    if (!S.cal) return;
    S.params = readParams();
    updateWarnings();
    S.sim = VPE.simulate(S.cal, S.params);
    updateParamBaselines();
    renderAll();
  }

  function renderAll() {
    if (!S.sim) return;
    renderCards();
    renderBanner();
    renderGantt();
    renderConc();
    renderTokens();
    renderKv();
    renderHists();
  }

  // =====================================================================
  // 指标卡片 / 警示条
  // =====================================================================
  function renderCards() {
    const m = S.sim.metrics, cal = S.cal;
    const base = (S.baseline && $('showBase').checked) ? S.baseline.metrics : null;
    // 增减比例徽章放卡片右上（标题行右侧），不占独立行 —— 压缩卡区高度，
    // 让请求时间线（Gantt）尽量留在首屏。颜色五卡统一按方向：红=增长 ▲、绿=降低 ▼、
    // 灰=持平 ≈（不按"改善/劣化"分别着色，避免吞吐 ▲绿 与 TPOT ▲红 并存的观感不一致）
    function card(l, v, sub, key, keyCard, vsDelta) {
      let d = '';
      if (base && key) {
        const b = base[key], c = m[key];
        if (isFinite(b) && isFinite(c)) {
          const pct = b === 0 ? (c === 0 ? 0 : (c > 0 ? Infinity : -Infinity))
            : (c - b) / Math.abs(b) * 100;
          if (Math.abs(pct) >= 0.5) {
            const up = pct > 0;
            d = `<span class="cd ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${isFinite(pct) ? Math.abs(pct).toFixed(0) + '%' : fmtInt(Math.abs(c))} 基线</span>`;
          }
        }
      }
      return `<div class="card${keyCard ? ' key' : ''}"><div class="cl"><span class="clt">${l}</span><span class="clb">${vsDelta || ''}${d}</span></div>` +
        `<div class="cv">${v}</div>` + (sub ? `<div class="cs">${sub}</div>` : '') + '</div>';
    }
    // 单行精简视图：TTFT/TPOT/E2EL/输出吞吐（关键指标，高亮）+ 总时长 + 调度行为
    // E2EL = 单请求端到端耗时均值（arrival → 完成，含排队；aisbench 口径 E2EL = TTFT+Decode）；
    // 全部请求执行完毕的总耗时是「总时长」卡（与 Benchmark Duration 同性质）
    // 分位数明细看下方直方图与 aisbench 请求分布图数据面板；卡片顺序固定，便于测试与浏览。
    // 导入 aisbench 实测结果后：副标题切换为实测值，关键卡右上追加「实测 ±%」徽章（方向着色）
    const stO = S.obsStats && S.obsStats.data;
    const stTtft = stO && stO.ttft && stO.ttft.mean != null ? stO.ttft.mean * (stO.ttft.unit === 's' ? 1 : 0.001) : null;
    const stTpotMs = stO && stO.tpot && stO.tpot.mean != null ? stO.tpot.mean * (stO.tpot.unit === 's' ? 1000 : 1) : null;
    const stE2e = stO && stO.e2e && stO.e2e.mean != null ? stO.e2e.mean * (stO.e2e.unit === 's' ? 1 : 0.001) : null;
    const stOutTput = stO ? (stO.common && stO.common.outTput != null ? stO.common.outTput : stO.throughput) : null;
    const stDur = stO && stO.common && stO.common.dur != null ? (stO.common.dur > 10000 ? stO.common.dur / 1000 : stO.common.dur) : null;
    const vsObs = (simV, obsV) => {
      if (obsV == null || !isFinite(obsV) || obsV === 0 || !isFinite(simV)) return '';
      const pct = (simV - obsV) / Math.abs(obsV) * 100;
      if (Math.abs(pct) < 0.5) return '<span class="cd flat">≈ 实测</span>';
      const up = simV > obsV;
      return `<span class="cd ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${Math.abs(pct).toFixed(0)}% 实测</span>`;
    };
    const cards = [
      card('TTFT 均值', f2(m.ttftMean) + 's',
        (stTtft != null ? '实测 ' + f2(stTtft) + 's' : '观测 ' + f2(cal.obsTtft.mean) + 's'),
        'ttftMean', true, vsObs(m.ttftMean, stTtft)),
      card('TPOT 均值', Math.round(m.tpotMean * 1000) + 'ms',
        (stTpotMs != null ? '实测 ' + f2(stTpotMs) + 'ms' : '锚 ' + Math.round(cal.tpot * 1000) + 'ms'),
        'tpotMean', true, vsObs(m.tpotMean * 1000, stTpotMs)),
      card('E2EL 均值', f2(m.e2eMean) + 's',
        (stE2e != null ? '实测 ' + f2(stE2e) + 's' : '观测 ' + f2(cal.obsE2e.mean) + 's'),
        'e2eMean', true, vsObs(m.e2eMean, stE2e)),
      card('输出吞吐', f2(m.throughput) + ' tok/s',
        (stOutTput != null ? '实测 ' + f2(stOutTput) + ' tok/s' : '观测 ' + f2(cal.lam * (cal.isl + (cal.oslFixed > 0 ? cal.oslFixed : cal.obsOsl.p50))) + ' tok/s'),
        'throughput', true, vsObs(m.throughput, stOutTput)),
      card('总时长', VPC.fmtT(m.simDur),
        (stDur != null ? '实测 ' + f2(stDur) + 's' : '观测 ' + VPC.fmtT(cal.obsSpan)),
        'simDur', false, vsObs(m.simDur, stDur)),
      card('完成', fmtInt(m.done) + ' / ' + fmtInt(m.n), m.capped ? `截断 ${fmtInt(m.capped)}` : '', 'done'),
      card('抢占', fmtInt(m.preempts), '', 'preempts'),
      card('仿真耗时', m.wallMs + 'ms', '', null),
    ];
    $('cards').innerHTML = cards.join('');
  }

  function renderBanner() {
    const m = S.sim.metrics, el = $('banner');
    if (m.breakReason === 'all_done') { el.hidden = true; return; }
    el.hidden = false;
    let msg, advice;
    if (m.breakReason === 'stalled') {
      msg = `仿真停滞：仅完成 ${fmtInt(m.done)}/${fmtInt(m.n)} 个请求`;
      advice = `可能原因：max-num-batched-tokens(${fmtInt(S.params.mnbt)}) 小于请求 ISL（最长约 ${fmtInt(Math.round(S.cal.isl * (1 + Math.sqrt(3) * S.cal.islCv)))}）。昇腾平台 max_num_partial_prefills 强制为 1，长请求无法分多步喂入 → 建议增大 mnbt（≥ ${fmtInt(Math.ceil(S.cal.isl * 1.3 / 1024) * 1024)}）。`;
    } else if (m.breakReason === 'max_steps') {
      msg = `仿真达到步数上限：完成 ${fmtInt(m.done)}/${fmtInt(m.n)}（排队持续增长）`;
      advice = '请求消化速率低于到达速率：可增大 mnbt / KV 容量，或降低客户端并发。';
    } else {
      msg = `仿真达到时间上限：完成 ${fmtInt(m.done)}/${fmtInt(m.n)}`;
      advice = '当前参数组合无法消化该负载，队列持续增长。';
    }
    el.innerHTML = `<b>${msg}</b>${advice ? '<div class="bw">' + advice + '</div>' : ''}`;
  }

  // =====================================================================
  // Gantt（请求时间线）：direct（行数少）/ agg（聚合 carpet）双模式
  // =====================================================================
  const gantt = () => $('gantt');
  let gv = { t0: 0, t1: 100 };      // 当前视野
  let gLayout = null;               // 缓存布局
  let ganttCache = null;            // carpet 像素缓存
  let hoverRow = -1;
  let ganttRaf = false;

  function ganttFit() {
    // 全视野 = max(仿真总时长, 观测跨度)——与 aisbench 原图 xaxis range 一致；
    // loadDataset 时 S.sim 可能尚未运行（首次加载），用 obsSpan 兜底
    const end = Math.max(S.sim ? S.sim.metrics.simDur : 0, S.cal ? S.cal.obsSpan : 0, 10);
    gv = { t0: -end * 0.002, t1: end * 1.02 };
  }
  function scheduleGantt() {
    if (ganttRaf) return;
    ganttRaf = true;
    requestAnimationFrame(() => { ganttRaf = false; renderGantt(); });
  }

  function renderGantt() {
    if (!S.sim) return;
    const canvas = gantt();
    const { ctx, w, h } = VPC.setup(canvas);
    const padL = 64, padR = 10, padT = 8, padB = 34;
    const plotW = Math.max(10, Math.floor(w - padL - padR));
    const plotH = Math.max(10, Math.floor(h - padT - padB));
    gLayout = { padL: padL, padT: padT, plotW: plotW, plotH: plotH };
    const span = Math.max(1e-6, gv.t1 - gv.t0);
    const t2x = t => padL + (t - gv.t0) / span * plotW;
    const reqs = S.sim.reqs, n = reqs.length;
    const endT = S.sim.metrics.simDur;

    ctx.fillStyle = '#fafbfc';
    ctx.fillRect(padL, padT, plotW, plotH);

    if (n <= plotH) drawGanttDirect(ctx, reqs, { t2x, padL, padT, plotW, plotH, endT });
    else drawGanttAgg(ctx, reqs, { t2x, padL, padT, plotW, plotH, endT });

    // 观测首字包络（绿色：每个观测请求的首 token 绝对时刻 = 到达 + 实测 TTFT；行起点到绿线水平距离 = TTFT）
    if ($('showObs').checked && S.obsTriple && S.obsTriple.length) {
      ctx.strokeStyle = C.obs; ctx.globalAlpha = 0.6; ctx.lineWidth = 1.2;
      ctx.beginPath();
      const m = S.obsTriple.length;
      for (let i = 0; i < m; i++) {
        const y = padT + plotH - (i + 0.5) * plotH / m;
        const x = t2x(S.obsTriple[i][1]);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke(); ctx.globalAlpha = 1;
    }

    // hover 高亮（#0 底部：请求带 [i, i+1) 的屏幕 y = 底边 − (i+1)·带宽）
    if (hoverRow >= 0 && hoverRow < n) {
      ctx.fillStyle = 'rgba(255, 213, 79, 0.35)';
      const y = padT + plotH - (hoverRow + 1) * plotH / n;
      ctx.fillRect(padL, y, plotW, Math.max(2, plotH / n));
    }

    // 轴（与 aisbench 原图一致：X = Relative Time (s)，Y = Request Index，#0 在底部）
    ctx.font = '11px system-ui, "Microsoft YaHei", sans-serif';
    ctx.fillStyle = C.axis; ctx.strokeStyle = '#b6bace'; ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, plotW - 1, plotH - 1);
    // Y 轴：水平网格线 + 数值刻度（0 底部 → n 顶部）
    ctx.textAlign = 'right';
    for (const tk of VPC.niceTicks(0, n, 4)) {
      if (tk !== Math.round(tk)) continue;      // 小数据集：跳过小数刻度
      const y = padT + plotH - tk / n * plotH;
      ctx.strokeStyle = 'rgba(176, 186, 206, 0.35)';
      ctx.beginPath(); ctx.moveTo(padL, Math.round(y) + 0.5); ctx.lineTo(padL + plotW, Math.round(y) + 0.5); ctx.stroke();
      ctx.fillStyle = '#d3d6dc';
      ctx.fillRect(padL - 4, y - 0.5, 4, 1);
      ctx.fillStyle = C.axis;
      ctx.fillText(fmtInt(tk), padL - 8, y + 3.5);
    }
    // X 轴：时间刻度 + 标题
    ctx.textAlign = 'center';
    for (const tk of VPC.niceTicks(gv.t0, gv.t1, 8)) {
      const x = t2x(tk);
      if (x < padL || x > padL + plotW) continue;
      ctx.fillStyle = '#d3d6dc';
      ctx.fillRect(x - 0.5, padT + plotH - 4, 1, 4);
      ctx.fillStyle = C.axis;
      ctx.fillText(VPC.fmtT(tk), x, padT + plotH + 14);
    }
    ctx.fillStyle = C.axis; ctx.textAlign = 'center';
    ctx.fillText('Relative Time (s)', padL + plotW / 2, h - 5);
    // Y 轴标题（旋转）
    ctx.save();
    ctx.translate(12, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Request Index', 0, 0);
    ctx.restore();
    $('ganttHint').textContent = (n <= plotH ? '' : `聚合显示 ${fmtInt(n)} 个请求 · `) +
      '滚轮缩放 · 拖拽平移 · 双击复位 · 悬停查看';
  }

  // 直接模式：每请求一行（#0 在底部，向上增大——与 aisbench 原图一致）
  function drawGanttDirect(ctx, reqs, L) {
    const rowH = L.plotH / reqs.length;
    for (let i = 0; i < reqs.length; i++) {
      const r = reqs[i];
      const y = L.padT + L.plotH - (i + 1) * rowH;
      const rh = Math.max(0.8, rowH - (rowH > 2.5 ? 1 : 0.2));
      for (const ph of r.phases) {
        const b = ph[1] == null ? L.endT : ph[1];
        const x0 = Math.max(L.padL, L.t2x(ph[0]));
        const x1 = Math.min(L.padL + L.plotW, L.t2x(b));
        if (x1 <= L.padL || x0 >= L.padL + L.plotW) continue;
        ctx.fillStyle = ph[2] === 0 ? C.wait : (ph[2] === 1 ? C.prefill : C.decode);
        ctx.fillRect(x0, y, Math.max(0.5, x1 - x0), rh);
      }
      if (r.preemptTs.length) {
        ctx.fillStyle = C.preempt;
        for (const tp of r.preemptTs) {
          const x = L.t2x(tp);
          if (x >= L.padL && x <= L.padL + L.plotW) ctx.fillRect(x - 0.6, y - 1, 1.4, rh + 2);
        }
      }
    }
  }

  // 聚合模式：每屏幕像素行 = 一组请求，逐像素统计主导状态
  function drawGanttAgg(ctx, reqs, L) {
    const n = reqs.length;
    const cache = ganttCache;
    if (!(cache && cache.ver === S.dataVer && cache.t0 === gv.t0 && cache.t1 === gv.t1 &&
          cache.w === L.plotW && cache.h === L.plotH)) {
      const oc = (cache && cache.w === L.plotW && cache.h === L.plotH) ? cache.canvas : document.createElement('canvas');
      oc.width = L.plotW; oc.height = L.plotH;
      const octx = oc.getContext('2d');
      const img = octx.createImageData(L.plotW, L.plotH);
      const data = img.data;
      const W = L.plotW, H = L.plotH;
      const span = gv.t1 - gv.t0;
      const COLS = [[200, 204, 212], [225, 87, 89], [78, 121, 167]];  // wait/prefill/decode
      const PRE = [160, 44, 46], BG = [250, 251, 252];
      const cnt = [new Float32Array(W), new Float32Array(W), new Float32Array(W)];
      const pcol = new Uint16Array(W);
      for (let y = 0; y < H; y++) {
        // 屏幕像素行 y（0=顶）→ 自底向上的像素行 yy（0=底）：请求带 [yy, yy+1)
        const yy = H - 1 - y;
        const i0 = Math.floor(yy * n / H), i1 = Math.min(n, Math.floor((yy + 1) * n / H));
        cnt[0].fill(0); cnt[1].fill(0); cnt[2].fill(0); pcol.fill(0);
        for (let i = i0; i < i1; i++) {
          const r = reqs[i];
          for (const ph of r.phases) {
            const b = ph[1] == null ? L.endT : ph[1];
            let xa = Math.floor((ph[0] - gv.t0) / span * W);
            let xb = Math.ceil((b - gv.t0) / span * W);
            if (xb < 0 || xa >= W) continue;
            xa = Math.max(0, xa); xb = Math.min(W, xb);
            const c = cnt[ph[2]];
            for (let x = xa; x < xb; x++) c[x]++;
          }
          for (const tp of r.preemptTs) {
            const x = Math.floor((tp - gv.t0) / span * W);
            if (x >= 0 && x < W) pcol[x]++;
          }
        }
        const rowOff = y * W * 4;
        for (let x = 0; x < W; x++) {
          const c0 = cnt[0][x], c1 = cnt[1][x], c2 = cnt[2][x];
          const tot = c0 + c1 + c2;
          const o = rowOff + x * 4;
          if (pcol[x]) { data[o] = PRE[0]; data[o + 1] = PRE[1]; data[o + 2] = PRE[2]; data[o + 3] = 255; continue; }
          if (!tot) { data[o] = BG[0]; data[o + 1] = BG[1]; data[o + 2] = BG[2]; data[o + 3] = 255; continue; }
          let k = 0, dom = c0;
          if (c1 > dom) { k = 1; dom = c1; }
          if (c2 > dom) { k = 2; dom = c2; }
          const a = Math.max(0.35, dom / tot);
          const col = COLS[k];
          data[o] = BG[0] + (col[0] - BG[0]) * a;
          data[o + 1] = BG[1] + (col[1] - BG[1]) * a;
          data[o + 2] = BG[2] + (col[2] - BG[2]) * a;
          data[o + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ganttCache = { ver: S.dataVer, t0: gv.t0, t1: gv.t1, w: L.plotW, h: L.plotH, canvas: oc };
    }
    ctx.drawImage(ganttCache.canvas, L.padL, L.padT);
  }

  // ---- Gantt 交互 ----
  function bindGantt() {
    const canvas = gantt();
    canvas.addEventListener('wheel', e => {
      if (!S.sim || !gLayout) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const f = Math.max(0, Math.min(1, (mx - gLayout.padL) / gLayout.plotW));
      const tAt = gv.t0 + f * (gv.t1 - gv.t0);
      const k = Math.exp(e.deltaY * 0.0015);
      let nt0 = tAt - (tAt - gv.t0) * k, nt1 = tAt + (gv.t1 - tAt) * k;
      const full = S.sim.metrics.simDur;
      const minSpan = Math.max(0.02, full / 2e5);
      if (nt1 - nt0 < minSpan) { const c = (nt0 + nt1) / 2; nt0 = c - minSpan / 2; nt1 = c + minSpan / 2; }
      nt0 = Math.max(-full * 0.02, nt0); nt1 = Math.min(full * 1.05, nt1);
      if (nt1 - nt0 < minSpan * 0.99) return;
      gv = { t0: nt0, t1: nt1 };
      scheduleGantt();
    }, { passive: false });

    let drag = null;
    canvas.addEventListener('mousedown', e => {
      if (!S.sim || !gLayout) return;
      drag = { x: e.clientX, t0: gv.t0, t1: gv.t1 };
      e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
      if (drag) {
        const dx = e.clientX - drag.x;
        const dt = -dx / gLayout.plotW * (drag.t1 - drag.t0);
        gv = { t0: drag.t0 + dt, t1: drag.t1 + dt };
        hideTooltip();
        scheduleGantt();
      }
    });
    window.addEventListener('mouseup', () => { drag = null; });
    canvas.addEventListener('dblclick', () => { ganttFit(); scheduleGantt(); });

    canvas.addEventListener('mousemove', e => {
      if (!S.sim || !gLayout || drag) return;
      const rect = canvas.getBoundingClientRect();
      const my = e.clientY - rect.top;
      const { padT, plotH } = gLayout;
      if (my < padT || my > padT + plotH) { hoverRow = -1; hideTooltip(); scheduleGantt(); return; }
      const n = S.sim.reqs.length;
      const fUp = 1 - (my - padT) / plotH;            // 自底向上比例（#0 在底部）
      hoverRow = Math.min(n - 1, Math.max(0, Math.floor(fUp * n)));
      showGanttTooltip(e.clientX, e.clientY, my);
      scheduleGantt();
    });
    canvas.addEventListener('mouseleave', () => { hoverRow = -1; hideTooltip(); scheduleGantt(); });
  }

  function showGanttTooltip(cx, cy, my) {
    const reqs = S.sim.reqs, n = reqs.length;
    const direct = n <= gLayout.plotH;
    let html;
    if (direct) {
      const r = reqs[hoverRow];
      const ttft = r.firstT != null ? f2(r.firstT - r.arrival) + 's' : '—';
      const tpot = (r.firstT != null && r.output >= 2) ? Math.round((r.endT - r.firstT) / (r.output - 1) * 1000) + 'ms' : '—';
      const ph = r.phases.map(p => {
        const b = p[1] == null ? S.sim.metrics.simDur : p[1];
        const nm = ['等待', 'Prefill', 'Decode'][p[2]];
        return `${nm} ${VPC.fmtT(b - p[0])}`;
      }).join(' → ');
      html = `<b>请求 #${fmtInt(hoverRow)}</b><br>到达 ${f2(r.arrival)}s · ISL ${fmtInt(r.isl)} · OSL ${fmtInt(r.osl)}（假设）<br>` +
        `TTFT ${ttft} · TPOT ${tpot} · 输出 ${fmtInt(r.output)} tok<br>` +
        `抢占 ${r.preempts} 次 · ${r.finish ? '完成 ' + f2(r.endT) + 's' + (r.finish === 'length' ? '（长度截断）' : '') : '未完成'}<br>${ph}`;
    } else {
      // 光标像素行（顶起）→ 自底向上行号 yy → 请求区间，与 drawGanttAgg 的映射一致
      const H = gLayout.plotH;
      const py = Math.min(H - 1, Math.max(0, Math.floor(my - gLayout.padT)));
      const yy = H - 1 - py;
      const perRow = n / H;
      const i0 = Math.floor(yy * n / H);
      const i1 = Math.min(n, Math.floor((yy + 1) * n / H));
      let done = 0, pre = 0, ttftSum = 0, ttftN = 0;
      for (let i = i0; i < i1; i++) {
        const r = reqs[i];
        if (r.finish) done++;
        pre += r.preempts;
        if (r.firstT != null) { ttftSum += r.firstT - r.arrival; ttftN++; }
      }
      html = `<b>请求 #${fmtInt(i0)}–#${fmtInt(i1 - 1)}</b>（${fmtInt(i1 - i0)} 个，每像素行 ≈ ${perRow.toFixed(1)} 个）<br>` +
        `完成 ${fmtInt(done)}/${fmtInt(i1 - i0)} · 抢占 ${fmtInt(pre)} 次<br>` +
        (ttftN ? `平均 TTFT ${f2(ttftSum / ttftN)}s（观测区间 ${f2(S.cal.obsTtft.p50)}–${f2(S.cal.obsTtft.p90)}s）` : '');
    }
    showTooltip(cx, cy, html);
  }

  function showTooltip(cx, cy, html) {
    const el = $('tooltip');
    el.innerHTML = html;
    el.style.display = 'block';
    const vw = window.innerWidth, vh = window.innerHeight;
    const r = el.getBoundingClientRect();
    let x = cx + 14, y = cy + 14;
    if (x + r.width > vw - 8) x = cx - r.width - 14;
    if (y + r.height > vh - 8) y = cy - r.height - 14;
    el.style.left = x + 'px'; el.style.top = y + 'px';
  }
  function hideTooltip() { $('tooltip').style.display = 'none'; }

  // =====================================================================
  // 并发 / Token / KV / 直方图
  // =====================================================================
  function bucketize(steps, maxN) {
    if (steps.length <= maxN) return steps;
    const k = Math.ceil(steps.length / maxN), out = [];
    for (let i = 0; i < steps.length; i += k) {
      const e = { t: steps[i].t, nTok: 0, nPre: 0, nDec: 0, run: 0, wait: 0, inflight: 0, free: Infinity, preempt: 0 };
      for (let j = i; j < Math.min(i + k, steps.length); j++) {
        const s = steps[j];
        if (s.nTok > e.nTok) e.nTok = s.nTok;
        if (s.nPre > e.nPre) e.nPre = s.nPre;
        if (s.run > e.run) e.run = s.run;
        if (s.wait > e.wait) e.wait = s.wait;
        if ((s.inflight || 0) > e.inflight) e.inflight = s.inflight;
        if (s.free < e.free) e.free = s.free;
        e.preempt |= s.preempt;
      }
      e.nDec = e.nTok - e.nPre;
      out.push(e);
    }
    return out;
  }
  function thinPts(pts, maxN) {
    if (pts.length <= maxN) return pts;
    const k = Math.ceil(pts.length / maxN), out = [];
    for (let i = 0; i < pts.length; i += k) out.push(pts[i]);
    if (out[out.length - 1] !== pts[pts.length - 1]) out.push(pts[pts.length - 1]);
    return out;
  }

  function renderConc() {
    const m = S.sim.metrics;
    const tMax = Math.max(m.simDur, S.cal.obsSpan) * 1.01;
    const steps = bucketize(S.sim.steps, 900);
    // 在途（客户端）= 已发出未完成 —— 与观测曲线同口径：闭环下以用户配置的
    // Max Concurrency 为上界，不随 max-num-seqs 变化（mns 限制的是服务端 RUNNING，
    // 多出请求堆在 WAITING 队列 → 体现在 TTFT/E2E 恶化，而非客户端并发下降）
    const infPts = steps.map(s => [s.t, s.inflight || 0]);
    const runPts = steps.map(s => [s.t, s.run]);
    const waitPts = steps.map(s => [s.t, s.wait]);
    const series = [
      { pts: waitPts, color: '#b8bdc4', width: 1, label: '等待(服务端)', labelY: Math.max.apply(null, waitPts.map(p => p[1])) },
      { pts: runPts, color: '#9dc3e6', width: 1.2, label: '运行(≤mns)', labelY: Math.max.apply(null, runPts.map(p => p[1])) },
      { pts: infPts, color: C.decode, width: 1.8, label: '在途(客户端)', labelY: Math.max.apply(null, infPts.map(p => p[1])) },
    ];
    if ($('showObs').checked && S.ds.conc && S.ds.conc.length) {
      const oc = thinPts(S.ds.conc, 900);
      series.push({ pts: oc, color: C.obs, dash: true, width: 1.3, label: '观测', labelY: Math.max.apply(null, oc.map(p => p[1])) });
    }
    if (S.baseline && $('showBase').checked) {
      series.push({ pts: S.baseline.concRun, color: '#4a4d52', dash: true, width: 1.1, label: '基线', labelY: Math.max.apply(null, S.baseline.concRun.map(p => p[1])) });
    }
    VPC.drawConc($('conc'), series, tMax);
  }

  function renderTokens() {
    const m = S.sim.metrics;
    const tMax = Math.max(m.simDur, S.cal.obsSpan) * 1.01;
    VPC.drawTokens($('tokens'), bucketize(S.sim.steps, 900), S.params.mnbt, tMax);
  }

  function renderKv() {
    const m = S.sim.metrics;
    const tMax = Math.max(m.simDur, S.cal.obsSpan) * 1.01;
    const preTs = [];
    for (const s of S.sim.steps) if (s.preempt) preTs.push(s.t);
    VPC.drawKv($('kv'), bucketize(S.sim.steps, 900), Math.floor(S.params.kvTokens / S.params.blockSize), tMax, preTs);
  }

  function renderHists() {
    const ttftSim = [], tpotSim = [];
    for (const r of S.sim.reqs) {
      if (r.firstT != null && r.finish) {
        ttftSim.push(r.firstT - r.arrival);
        if (r.output >= 2) tpotSim.push((r.endT - r.firstT) / (r.output - 1));
      }
    }
    const ttftObs = $('showObs').checked ? S.ds.requests.map(r => r[1]) : null;
    VPC.drawHist($('histTtft'), ttftSim, ttftObs, { log: true, bins: 36, xLabel: 'TTFT（对数刻度）' });
    VPC.drawHist($('histTpot'), tpotSim, null, { bins: 36, xLabel: 'TPOT' });
  }

  // =====================================================================
  // 基线
  // =====================================================================
  function paramsLabel(p) {
    return `mnbt=${fmtInt(p.mnbt)} · mns=${fmtInt(p.mns)} · mml=${fmtInt(p.mml)} · kv=${fmtInt(p.kvTokens)}` +
      (p.policy !== 'fcfs' ? ` · ${p.policy.toUpperCase()}` : '') + (!p.chunked ? ' · 非切块' : '') +
      (p.mode === 'rate' ? ` · rate=${(+p.rate).toFixed(2)}/s` : (p.mode === 'open' ? ' · 开环' : (p.clientC !== (S.cal && S.cal.C0) ? ` · c=${fmtInt(p.clientC)}` : '')));
  }
  function bindBase() {
    $('btnBase').addEventListener('click', () => {
      if (!S.sim) return;
      const steps = bucketize(S.sim.steps, 900);
      S.baseline = { params: Object.assign({}, S.params), metrics: S.sim.metrics, concRun: steps.map(s => [s.t, s.inflight || 0]), label: paramsLabel(S.params) };
      $('baseInfo').textContent = '当前基线: ' + S.baseline.label;
      renderAll();
    });
    $('btnClearBase').addEventListener('click', () => {
      S.baseline = null;
      $('baseInfo').textContent = '';
      renderAll();
    });
  }

  // =====================================================================
  // 导入
  // =====================================================================
  // 导入成功 → 该框显示「已导入：文件名」标记与 ✕ 清除按钮
  function markImported(zone, name) {
    const tag = $('dzFile' + zone), btn = $('clear' + zone);
    if (tag) { tag.textContent = '已导入：' + name; tag.hidden = false; }
    if (btn) btn.hidden = false;
  }
  function unmarkImported(zone) {
    const tag = $('dzFile' + zone), btn = $('clear' + zone);
    if (tag) tag.hidden = true;
    if (btn) btn.hidden = true;
  }

  function setupDrop(dropEl, fileEl, handler) {
    dropEl.addEventListener('click', () => fileEl.click());
    // fileEl 带 multiple（工况库框）→ handler 收文件数组，否则收单文件
    const dispatch = fl => handler(fileEl.multiple ? Array.from(fl) : fl[0]);
    fileEl.addEventListener('change', () => { if (fileEl.files.length) dispatch(fileEl.files); fileEl.value = ''; });
    ['dragover', 'dragenter'].forEach(ev => dropEl.addEventListener(ev, e => { e.preventDefault(); dropEl.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => dropEl.addEventListener(ev, e => { e.preventDefault(); dropEl.classList.remove('over'); }));
    dropEl.addEventListener('drop', e => {
      const fs = e.dataTransfer.files;
      if (fs && fs.length) dispatch(fs);
    });
  }

  function setPair(numId, rngId, v) {
    $(numId).value = v;
    $(rngId).value = v;
  }
  function applyLogParams(f) {
    if (f.mnbt != null) setPair('p_mnbt', 'p_mnbt_r', f.mnbt);
    if (f.mns != null) setPair('p_mns', 'p_mns_r', f.mns);
    if (f.mml != null) setPair('p_mml', 'p_mml_r', f.mml);
    if (f.kvTokens != null) $('p_kv').value = f.kvTokens;
    if (f.blockSize != null) $('p_bs').value = f.blockSize;
    if (f.longTh != null) $('p_longTh').value = f.longTh;
    if (f.chunked != null) $('p_chunked').checked = f.chunked;
    if (f.prefixCaching != null) $('p_prefix').checked = f.prefixCaching;
    // 记录基准（参数徽标数据源；本次未识别的字段保留已有基准）
    const hasAny = f.mnbt != null || f.mns != null || f.mml != null || f.kvTokens != null ||
      f.blockSize != null || f.prefixCaching != null;
    if (hasAny) {
      const prev = S.logBase || {};
      S.logBase = {
        mnbt: f.mnbt != null ? f.mnbt : prev.mnbt,
        mns: f.mns != null ? f.mns : prev.mns,
        mml: f.mml != null ? f.mml : prev.mml,
        kvTokens: f.kvTokens != null ? f.kvTokens : prev.kvTokens,
        blockSize: f.blockSize != null ? f.blockSize : prev.blockSize,
        prefixCaching: f.prefixCaching != null ? f.prefixCaching : prev.prefixCaching,
      };
    }
  }

  function bindImport() {
    setupDrop($('dropLog'), $('fileLog'), f => {
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const { found, stats } = VPP.parseServiceLog(rd.result);
          const keys = Object.keys(found);
          if (!keys.length) {
            $('logSummary').innerHTML = '<span class="err">未识别到服务化参数（需要包含 max_num_batched_tokens 等行的 vllm / vllm-ascend 启动日志）</span>';
            return;
          }
          applyLogParams(found);
          // 工况库时间轴：主基准服务日志的启动时刻 + 配置（第 4 框 CSV 行归属用）
          if (found.startTime && (found.mnbt != null || found.mns != null)) {
            S.logSvc = { startTime: found.startTime, mnbt: found.mnbt, mns: found.mns, name: f.name };
            if (S.condLib) { rebuildCondEntries(); renderCondPanel(); }
          }
          const rows = [];
          if (found.model) rows.push(['模型', found.model]);
          if (found.tp || found.pp || found.nnodes)
            rows.push(['部署', `${found.tp || 1}×${found.pp || 1} TP×PP` + (found.nnodes ? ` · ${found.nnodes} 节点` : '') + (found.quantization ? ` · ${found.quantization}` : '')]);
          const defs = [
            ['mnbt', 'max-num-batched-tokens'], ['mns', 'max-num-seqs'], ['mml', 'max-model-len'],
            ['kvTokens', 'KV cache (tokens)'], ['blockSize', 'block-size'],
            ['longTh', 'long-prefill-threshold'], ['maxPP', 'max-num-partial-prefills'],
            ['chunked', 'chunked prefill'], ['prefixCaching', 'prefix-caching'],
            ['gpuMemUtil', 'gpu-memory-utilization'], ['maxConc', '最大并发 / 256 tok'],
          ];
          for (const [k, lb] of defs) {
            if (found[k] == null) continue;
            const v = typeof found[k] === 'boolean' ? (found[k] ? '开启' : '关闭')
              : (k === 'gpuMemUtil' || k === 'maxConc' ? found[k] : fmtInt(found[k]));
            rows.push([lb, v]);
          }
          rows.push(['日志峰值 Running / Waiting', stats.maxRunning + ' / ' + stats.maxWaiting]);
          markImported('Log', f.name);
          $('logSummary').innerHTML = '<b>' + escapeHtml(f.name) + '</b>：识别 ' + keys.length + ' 项参数，已填入左侧面板<br>' +
            rows.map(r => `<span class="lg"><i>${r[0]}</i>${escapeHtml(String(r[1]))}</span>`).join('');
          scheduleSim(0);
        } catch (err) {
          $('logSummary').innerHTML = '<span class="err">' + escapeHtml(err.message) + '</span>';
        }
      };
      rd.readAsText(f);
    });

    // aisbench 请求分布图（Plotly HTML）→ 每请求到达/TTFT/Decode + 并发曲线 → 新数据集
    setupDrop($('dropPlot'), $('filePlot'), f => {
      if (/\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(f.name) || /^image\//.test(f.type)) {
        $('logSummary').innerHTML = '<span class="err">' + escapeHtml(f.name) +
          '：请求分布图需要 aisbench 导出的 Plotly <b>HTML</b> 文件（图片无法解析每请求数据）—— 请导出 .html 后导入</span>';
        return;
      }
      const rd = new FileReader();
      rd.onload = () => {
        let r;
        try { r = VPP.parseAisbenchHtml(rd.result); }
        catch (err) {
          $('logSummary').innerHTML = '<span class="err">' + escapeHtml(f.name) + '：' + escapeHtml(err.message) + '</span>';
          return;
        }
        const ds = { name: '导入: ' + f.name.replace(/\.html?$/i, ''), requests: r.requests, conc: r.conc };
        const sel = $('dsSelect');
        const opt = document.createElement('option');
        let k = 1;
        while (S.impDs['imp' + k]) k++;
        opt.value = 'imp' + k;
        opt.textContent = ds.name;
        sel.appendChild(opt);
        S.impDs[opt.value] = ds;
        sel.value = opt.value;
        loadDataset(ds);
        markImported('Plot', Object.keys(S.impDs).length > 1
          ? f.name + '（共 ' + Object.keys(S.impDs).length + ' 个导入数据集）' : f.name);
        $('logSummary').innerHTML = '<b>' + escapeHtml(f.name) + '</b>：解析出 <b>' + fmtInt(r.nParsed) + '</b> 个请求' +
          (r.conc.length ? '、' + fmtInt(r.conc.length) + ' 个并发采样点' : '') + '，已加载';
      };
      rd.readAsText(f);
    });

    // aisbench 实测结果（文本 .md/.txt/.log/.csv）→ 聚合统计 → 「aisbench 测试结果」面板 + 实测锚定；
    // 图片无法提取数值数据（无 OCR），给出明确提示
    setupDrop($('dropStats'), $('fileStats'), f => {
      if (/\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(f.name) || /^image\//.test(f.type)) {
        $('logSummary').innerHTML = '<span class="err">' + escapeHtml(f.name) +
          '：图片格式无法提取数值数据（纯前端离线、无 OCR）—— 请把 aisbench 结果保存为文本（.log / .md / .txt，' +
          '打屏 box 表 / 汇总表 / markdown 表格或 "TTFT mean=…" 键值行）后导入</span>';
        return;
      }
      const rd = new FileReader();
      rd.onload = () => {
        const st = VPP.parseAisbenchText(rd.result);
        if (!st) {
          $('logSummary').innerHTML = '<span class="err">' + escapeHtml(f.name) +
            '：未识别到 aisbench 实测统计 —— 支持四种形态：aisbench.log 打屏（│ E2EL │ total │ 158312.51 ms │…box 表）、' +
            'aisbench 汇总表（| Average | 75356.9 | …）、markdown 表格（| TTFT(s) | 0.76 | …）或键值行（TTFT mean=0.76 p50=0.72 …）</span>';
          return;
        }
        applyObsStats(st, f.name);
      };
      rd.readAsText(f);
    });

    // 工况库（第 4 框，多选）：aisbench_result.csv 历史轮次 + 各轮服务化启动日志
    // → 时间轴归属 → 多工况联合校准（09 篇 §8）
    setupDrop($('dropCond'), $('fileCond'), handleCondFiles);
  }

  // 三个导入框的「✕ 清除」：各自回到未导入状态（stopPropagation 避免触发文件选择）
  function bindImportClear() {
    // 服务化日志 → 参数基准失效，服务化/高级参数回建议值（等价未导入日志时的复位）
    $('clearLog').addEventListener('click', e => {
      e.stopPropagation();
      if (!S.logBase) return;
      S.logBase = null;
      resetServiceParams();      // logBase=null → 建议参数
      resetAdvancedParams();
      unmarkImported('Log');
      $('logSummary').innerHTML = '已清除服务化日志导入 —— 参数基准失效，服务化参数回到建议值';
      scheduleSim(0);            // runSim 内刷新徽标（回「基准 未导入」）
      // 工况库时间轴失去主基准锚点 → 重新归属（CSV 行只按剩余服务日志归属）
      if (S.logSvc) {
        S.logSvc = null;
        if (S.condLib) { rebuildCondEntries(); renderCondPanel(); }
      }
    });
    // 请求分布图 → 移除全部导入数据集；当前正在看的若是导入数据集则回第一个内置示例
    $('clearPlot').addEventListener('click', e => {
      e.stopPropagation();
      const keys = Object.keys(S.impDs);
      if (!keys.length) return;
      const sel = $('dsSelect');
      const wasImp = sel.value.indexOf('imp') === 0;   // 移除选项前判断（移除后 value 会被浏览器重置）
      keys.forEach(k => delete S.impDs[k]);
      Array.from(sel.options).forEach(o => { if (o.value.indexOf('imp') === 0) o.remove(); });
      unmarkImported('Plot');
      if (wasImp && sel.options.length) {
        sel.value = sel.options[0].value;
        const ds = sel.value.indexOf('imp') === 0 ? S.impDs[sel.value] : window.DEMO_DATASETS[+sel.value];
        if (ds) loadDataset(ds);
      }
      $('logSummary').innerHTML = '已清除导入的请求分布图数据集' +
        (wasImp ? '，回到内置示例（' + escapeHtml(sel.options[0].textContent) + '）' : '');
    });
    // 实测结果 → 面板回占位；本次导入锚定的参数回默认假设并重标定
    $('clearStats').addEventListener('click', e => {
      e.stopPropagation();
      if (!S.obsStats) return;
      const an = S.obsStats.anchored || {};
      if (an.tpot) $('w_tpot').value = '';
      if (an.isl) $('p_isl').value = '3500';
      if (an.osl) $('p_osl').value = '';
      if (an.rate && S.cal) setRateField(S.cal);   // Request Rate 回数据集观测 λ
      if (an.conc && S.cal) $('p_clientC').value = S.cal.C0;   // 并发回观测峰值 C0
      if (an.reqnum) $('p_reqnum').value = '';     // Request Num 回数据集全部
      S.obsStats = null;
      renderStatsPanel();
      unmarkImported('Stats');
      const back = [];
      if (an.tpot) back.push('TPOT 锚回自动');
      if (an.isl) back.push('ISL 回 3500');
      if (an.osl) back.push('OSL 回自动');
      if (an.rate) back.push('Request Rate 回数据集 λ');
      if (an.conc) back.push('Concurrency 回观测 C0');
      if (an.reqnum) back.push('Request Num 回全部');
      $('logSummary').innerHTML = '已清除 aisbench 实测结果导入' +
        (back.length ? ' —— ' + back.join(' · ') : '') + '（「aisbench 测试结果」面板回占位）';
      if (an.tpot || an.isl || an.osl || an.rate || an.conc || an.reqnum) scheduleRecal(0);
      // 联合校准的基准工况观测来自实测结果；同轮标记也依赖实测 (n, cc, TPOT)
      if (S.joint) {
        S.joint = null;
        scheduleRecal(0);   // 回退单工况校准
      }
      if (S.condLib) { rebuildCondEntries(); renderCondPanel(); }
    });
    // 工况库 → 面板收起、联合校准结果作废（回单工况校准）
    $('clearCond').addEventListener('click', e => {
      e.stopPropagation();
      if (!S.condLib) return;
      S.condLib = null;
      const hadJoint = !!S.joint;
      S.joint = null;
      $('condBlock').hidden = true;
      unmarkImported('Cond');
      $('logSummary').innerHTML = '已清除工况库导入' +
        (hadJoint ? ' —— 联合校准结果作废，回退单工况校准' : '');
      if (hadJoint) scheduleRecal(0);
    });
  }

  // 文本实测统计落地：「aisbench 测试结果」面板 + 实测锚定。
  // 含 TPOT 时按实测值锚定步时（消除自由度假设）；含 Input / Output Tokens 时按实测值锚定 ISL / OSL
  function applyObsStats(st, fname) {
    // anchored 记录本次导入锚定了哪些参数（清除时只回退这些字段）
    S.obsStats = { data: st, name: fname, anchored: {} };
    const parts = [];
    if (st.n != null) parts.push(['请求', fmtInt(st.n)]);
    if (st.common && st.common.dur != null)
      parts.push(['压测时长', st.common.dur > 10000 ? f2(st.common.dur / 1000) + ' s' : f2(st.common.dur) + ' ms']);
    [['ttft', 'TTFT'], ['tpot', 'TPOT'], ['itl', 'ITL'], ['e2e', 'E2E'], ['decode', 'Decode'],
     ['isl', 'Input Tokens'], ['osl', 'Output Tokens']].forEach(pair => {
      const s = st[pair[0]];
      if (s && s.mean != null) parts.push([pair[1] + ' 均值', +(+s.mean).toFixed(2) + (s.unit ? ' ' + s.unit : '')]);
    });
    if (st.throughput != null) parts.push(['吞吐', f2(st.throughput) + ' tok/s']);
    // 实测锚定：TPOT → 步时锚（工作负载假设）；Input / Output Tokens → ISL / OSL、
    // request rate → Request Rate（测试参数配置；= 用户配置 rr，闭环 rr=0 = 不限速，如实取 0）
    const anch = [];
    if (st.tpot && st.tpot.mean != null) {
      $('w_tpot').value = Math.round(st.tpot.mean * (st.tpot.unit === 's' ? 1000 : 1));
      S.obsStats.anchored.tpot = true;
      anch.push('TPOT=' + $('w_tpot').value + 'ms');
    }
    if (st.isl && st.isl.mean != null) {
      const v = Math.max(16, Math.round(st.isl.mean));
      $('p_isl').value = v;
      S.obsStats.anchored.isl = true;
      anch.push('ISL=' + fmtInt(v));
    }
    if (st.osl && st.osl.mean != null) {
      const v = Math.max(1, Math.round(st.osl.mean));
      $('p_osl').value = v;
      S.obsStats.anchored.osl = true;
      anch.push('OSL=' + fmtInt(v));
    }
    if (st.requestRate != null && isFinite(st.requestRate) && st.requestRate >= 0) {
      const rr = +st.requestRate.toFixed(4);
      $('p_rate').value = String(rr);
      const er = $('p_rate_r');
      if (er && rr > 0) {   // rr=0（闭环不限速）不进滑杆（min 0.1）
        if (rr > (parseFloat(er.max) || 0)) er.max = String(Math.ceil(rr * 2 * 10) / 10);   // 超出滑杆范围时扩容
        er.value = String(rr);
      }
      S.obsStats.anchored.rate = true;
      anch.push('Rate=' + rr + (rr === 0 ? '（闭环不限速）' : ' req/s'));
    }
    // Max Concurrency ← 实测 Max Concurrency（aisbench -c / max_cc）
    const mc = st.common && st.common.maxConc;
    if (mc != null && mc > 0) {
      const v = Math.round(mc);
      $('p_clientC').value = v;
      S.obsStats.anchored.conc = true;
      anch.push('Concurrency=' + fmtInt(v));
    }
    // Request Num ← 实测 Total Requests（number of dataset；截断数据集前 N 个）
    const nObs = st.common && st.common.n != null ? st.common.n : st.n;
    if (nObs != null && nObs > 0) {
      const v = Math.round(nObs);
      $('p_reqnum').value = v;
      S.obsStats.anchored.reqnum = true;
      anch.push('ReqNum=' + fmtInt(v));
    }
    renderStatsPanel();
    markImported('Stats', fname);
    $('logSummary').innerHTML = '<b>' + escapeHtml(fname) + '</b>：识别 aisbench 实测统计，已加入「aisbench 测试结果」面板' +
      (anch.length ? '，并按实测锚定 <b>' + anch.join(' · ') + '</b>' : '') + '<br>' +
      parts.map(p => `<span class="lg"><i>${p[0]}</i>${escapeHtml(String(p[1]))}</span>`).join('');
    if (anch.length) scheduleRecal(0);
    // 同轮标记依赖实测 (n, cc, TPOT)；换测结果后重新归属工况库
    if (S.condLib) { rebuildCondEntries(); renderCondPanel(); }
  }
  function escapeHtml(s) { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // =====================================================================
  // 多工况校准（第 4 框：CSV 工况库 × 服务日志时间轴，09 篇 §8 改进路线落地）
  // =====================================================================
  // aisbench_result.csv 是客户端按时间累积的历史轮次表；服务化启动日志给出
  // 「启动时刻 → (mnbt, mns) 配置」时间轴。CSV 行按时间归属配置后，每行成为一个
  // 工况观测点 (mnbt, mns, cc, n → 实测 TTFT/TPOT)。基准工况（主导入三件套）+
  // 勾选的 CSV 工况一起进 VPE.calibrateJoint 四参数 (F, pd, ppRef, β) 联合拟合，
  // 修复单工况校准在 what-if（调 mnbt / mns 离开基准工况）上的外推误差。
  // 异负载行（ISL/OSL 偏离当前锚 >10%，如 8k1k 测试）与基准同轮行默认不勾选。

  function handleCondFiles(files) {
    files = Array.from(files || []);
    if (!files.length) return;
    const texts = [];
    let pending = files.length;
    const done = () => { if (!--pending) ingestCondFiles(texts); };
    for (const f of files) {
      if (/\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(f.name) || /^image\//.test(f.type)) { done(); continue; }
      const rd = new FileReader();
      rd.onload = () => { texts.push({ name: f.name, text: rd.result }); done(); };
      rd.onerror = done;
      rd.readAsText(f);
    }
  }

  function ingestCondFiles(texts) {
    let csvText = null, csvName = null;
    const newSvcs = [];
    for (const t of texts) {
      if (/\.csv$/i.test(t.name)) { if (csvText == null) { csvText = t.text; csvName = t.name; } }
      else {
        const found = VPP.parseServiceLog(t.text).found;
        if (found.mnbt != null || found.mns != null)
          newSvcs.push({ startTime: found.startTime, mnbt: found.mnbt, mns: found.mns, name: t.name });
      }
    }
    if (!csvText && !newSvcs.length) {
      $('logSummary').innerHTML = '<span class="err">未识别到工况库数据 —— 需要 aisbench_result.csv（表头含 current_time / TPOT avg）或含 max_num_batched_tokens / max_num_seqs 的服务化启动日志</span>';
      return;
    }
    if (!S.condLib) S.condLib = { csvName: null, rows: [], svcs: [], entries: [] };
    const msgs = [];
    if (csvText != null) {
      const parsed = VPP.parseCsvRows(csvText);
      if (!parsed) {
        msgs.push('<span class="err">' + escapeHtml(csvName) + '：未识别到 CSV 工况表（需表头含 current_time 与 TPOT 列）</span>');
      } else {
        S.condLib.csvName = csvName;
        S.condLib.rows = parsed.rows;
        msgs.push('<b>' + escapeHtml(csvName) + '</b>：解析出 ' + fmtInt(parsed.rows.length) + ' 轮历史压测' +
          (parsed.skipped ? '（跳过 ' + parsed.skipped + ' 个 99999 占位行）' : ''));
      }
    }
    for (const s of newSvcs) {
      if (!S.condLib.svcs.some(x => x.name === s.name)) S.condLib.svcs.push(s);
    }
    if (newSvcs.length) {
      msgs.push('服务日志时间轴 +' + newSvcs.length + '：' +
        newSvcs.map(s => escapeHtml(s.name) + (s.startTime ? '（启动 ' + escapeHtml(String(s.startTime)) + '）' : '（无启动时间戳，不能归属）')).join(' · '));
    }
    rebuildCondEntries();
    renderCondPanel();
    markImported('Cond', (S.condLib.csvName || '工况库') +
      (S.condLib.svcs.length ? ' + ' + S.condLib.svcs.length + ' 个服务日志' : ''));
    $('logSummary').innerHTML = msgs.join('<br>');
  }

  // 归属 + 标记（保留用户已做的勾选 / mnbt·mns 编辑）。
  // 基准同轮 = (n, cc) 匹配主导入实测且 TPOT 相符（<2%）——该轮已是基准工况，跳过；
  // 异负载 = ISL/OSL 偏离当前锚 >10%；无归属 = 行时刻早于全部服务启动（前次部署）。
  function rebuildCondEntries() {
    const cl = S.condLib;
    if (!cl) return;
    const tl = [];
    if (S.logSvc && S.logSvc.startTime) tl.push(S.logSvc);
    for (const s of cl.svcs) if (s.startTime) tl.push(s);
    const attr = VPP.attributeCsvRows(cl.rows, tl);
    const st = S.obsStats && S.obsStats.data;
    const islNow = S.cal ? S.cal.isl : null;
    const oslNow = S.cal ? (S.cal.oslFixed > 0 ? S.cal.oslFixed : (st && st.osl && st.osl.mean != null ? st.osl.mean : null)) : null;
    const nObs = st && st.common && st.common.n != null ? st.common.n : (st ? st.n : null);
    const ccObs = st && st.common ? st.common.maxConc : null;
    const tpotObs = st && st.tpot && st.tpot.mean != null ? st.tpot.mean * (st.tpot.unit === 's' ? 1000 : 1) : null;
    const prev = cl.entries || [];
    cl.entries = attr.map(a => {
      const r = a.row, svc = a.svc;
      const sameRound = nObs != null && Math.round(nObs) === r.n && ccObs != null && Math.abs(ccObs - r.cc) <= 2 &&
        (tpotObs == null || Math.abs(tpotObs - r.tpot * 1000) / tpotObs < 0.02);
      const diffLoad = islNow != null && (Math.abs(r.isl - islNow) / islNow > 0.1 ||
        (oslNow != null && r.osl != null && Math.abs(r.osl - oslNow) / oslNow > 0.1));
      const old = prev.find(e => e.row.time === r.time);
      return {
        row: r, svc: svc,
        mnbt: old && old.mnbt != null ? old.mnbt : (svc && svc.mnbt != null ? svc.mnbt : (S.params ? S.params.mnbt : null)),
        mns: old && old.mns != null ? old.mns : (svc && svc.mns != null ? svc.mns : (S.params ? S.params.mns : null)),
        use: old ? old.use : (!!svc && !sameRound && !diffLoad),
        flags: { noSvc: !svc, sameRound: !!sameRound, diffLoad: !!diffLoad },
        res: old ? old.res : null, tag: old ? old.tag : null,
      };
    });
  }

  function renderCondPanel() {
    const cl = S.condLib;
    $('condBlock').hidden = !cl;
    if (!cl) return;
    const tl = [];
    if (S.logSvc && S.logSvc.startTime) tl.push(S.logSvc);
    for (const s of cl.svcs) if (s.startTime) tl.push(s);
    tl.sort((a, b) => (String(a.startTime) < String(b.startTime) ? -1 : 1));
    const nUse = cl.entries.filter(e => e.use).length;
    let html = '<div class="condMeta">' +
      (tl.length ? '服务时间轴：' + tl.map(s =>
        `<b>${escapeHtml(String(s.startTime))}</b> → mnbt ${s.mnbt != null ? fmtInt(s.mnbt) : '?'} / mns ${s.mns != null ? fmtInt(s.mns) : '?'}（${escapeHtml(s.name)}）`).join(' → ') + '<br>' : '') +
      `CSV：${cl.csvName ? escapeHtml(cl.csvName) : '未导入'} · ${fmtInt(cl.entries.length)} 轮（勾选 <b>${nUse}</b> 参与拟合）· 勾选工况与基准工况一起做四参数 (F, pd, ppRef, β) 联合校准</div>`;
    if (!cl.entries.length) {
      html += '<div class="condMeta">CSV 还未导入或无有效轮次 —— 拖入 aisbench_result.csv（可连同各轮服务化启动日志多选导入）</div>';
    } else {
      html += '<table class="obTable"><tr><th></th><th>时刻</th><th>cc</th><th>请求数</th><th>ISL/OSL</th><th>TTFT 实测</th><th>TPOT 实测</th><th>mnbt</th><th>mns</th><th>状态</th><th>拟合残差</th></tr>';
      cl.entries.forEach((e, i) => {
        const f = e.flags;
        const flag = f.sameRound ? '<span class="condFlag off">基准同轮 · 跳过</span>'
          : f.noSvc ? '<span class="condFlag warn">无归属（早于首个服务启动）</span>'
          : f.diffLoad ? `<span class="condFlag warn">异负载（ISL ${fmtInt(e.row.isl)} / OSL ${fmtInt(e.row.osl)}）</span>`
          : '<span class="condFlag off">已归属</span>';
        let res = '';
        if (e.res) {
          if (e.res.dropped) res = '<span class="condRes bad">离群剔除</span>';
          else if (e.res.simfail) res = '<span class="condRes bad">仿真失败</span>';
          else {
            const pT = (e.res.errTtft * 100), pP = (e.res.errTpot * 100);
            res = `<span class="condRes${Math.abs(pT) > 10 || Math.abs(pP) > 10 ? ' bad' : ' ok'}">TTFT ${pT >= 0 ? '+' : ''}${pT.toFixed(1)}% · TPOT ${pP >= 0 ? '+' : ''}${pP.toFixed(1)}%</span>`;
          }
        }
        html += `<tr>
          <td><input type="checkbox" data-ci="${i}" ${e.use ? 'checked' : ''}></td>
          <td class="num">${escapeHtml(e.row.time.slice(5))}</td>
          <td class="num">${Math.round(e.row.cc)}</td>
          <td class="num">${fmtInt(e.row.n)}</td>
          <td class="num">${fmtInt(e.row.isl)}/${fmtInt(e.row.osl)}</td>
          <td class="num">${f2(e.row.ttft)}s</td>
          <td class="num">${(e.row.tpot * 1000).toFixed(1)}ms</td>
          <td><input type="number" data-mi="${i}" min="256" step="256" value="${e.mnbt != null ? e.mnbt : ''}"></td>
          <td><input type="number" data-si="${i}" min="1" step="1" value="${e.mns != null ? e.mns : ''}"></td>
          <td>${flag}</td><td>${res}</td></tr>`;
      });
      html += '</table>';
    }
    html += '<div class="btnRow"><button id="btnJoint" class="primary"' + (S.jointRunning ? ' disabled' : '') + '>联合校准（多工况）</button>' +
      '<span id="jointProgress" style="font-size:11px;color:#6b7075;align-self:center;line-height:1.6"></span></div>' +
      '<div id="jointOut">' + jointOutHtml() + '</div>';
    $('condPanel').innerHTML = html;
    $('condPanel').querySelectorAll('input[type=checkbox][data-ci]').forEach(el =>
      el.addEventListener('change', () => {
        const e = cl.entries[+el.dataset.ci];
        e.use = el.checked;
        renderCondPanel();
      }));
    $('condPanel').querySelectorAll('input[data-mi]').forEach(el =>
      el.addEventListener('change', () => {
        const v = parseInt(el.value, 10);
        const e = cl.entries[+el.dataset.mi];
        e.mnbt = isFinite(v) && v > 0 ? v : (e.svc && e.svc.mnbt != null ? e.svc.mnbt : null);
        e.res = null;
      }));
    $('condPanel').querySelectorAll('input[data-si]').forEach(el =>
      el.addEventListener('change', () => {
        const v = parseInt(el.value, 10);
        const e = cl.entries[+el.dataset.si];
        e.mns = isFinite(v) && v > 0 ? v : (e.svc && e.svc.mns != null ? e.svc.mns : null);
        e.res = null;
      }));
    const bj = $('btnJoint');
    if (bj) bj.addEventListener('click', runJointCal);
  }

  function jointOutHtml() {
    const j = S.joint;
    if (!j) {
      return '<div class="stNote" style="font-size:11px;color:#9aa0a6;line-height:1.8">联合校准说明：单工况校准只有 TTFT/TPOT 两个观测目标，(F, pd) 拆分欠定（F 被钉死在 TPOT 锚上）、pp 视为常数——离开基准工况做 what-if（调 mnbt / mns）误差放大（三组 2k2k 实测 TTFT +21% / +30%）。联合校准用 CSV 历史轮次的多工况观测同时拟合四个速度参数，并把 pp(mnbt) 幂律批效应带入 what-if。前提：已在「导入 aisbench 实测结果」导入含 TTFT/TPOT 的结果（基准工况），且工况库覆盖 ≥2 个不同 mnbt（β 可辨识）与不同批宽。</div>';
    }
    const rp = j.report;
    const nKeep = rp.conds.filter(c => !c.dropped && !c.simfail).length;
    const nDrop = rp.conds.filter(c => c.dropped).length;
    const nFail = rp.conds.filter(c => c.simfail).length;
    return `<div class="jp">✓ 联合校准完成：F = ${(rp.params.F * 1000).toFixed(1)}ms · pd = ${(rp.params.pd * 1e6).toFixed(0)}µs/tok · pp = ${(rp.params.ppRef * 1e6).toFixed(0)}µs/tok @mnbt=${fmtInt(rp.refMnbt)} · β = ${rp.params.beta.toFixed(2)}（pp(mnbt) = ppRef×(${fmtInt(rp.refMnbt)}/mnbt)^β）</div>` +
      `<div class="jp">保留 ${nKeep} 工况 · 平均误差 ${(rp.err * 100).toFixed(1)}%/指标${nDrop ? ' · 稳健剔除 ' + nDrop + ' 个离群工况（第一遍残差 >20%，退化轮/混轮）' : ''}${nFail ? ' · ' + nFail + ' 个工况仿真失败已排除' : ''} · ${fmtInt(rp.evals)} 次仿真评估（${(rp.ms / 1000).toFixed(0)}s）${rp.fitBeta ? '' : ' · β 不可辨识（保留工况仅一个 mnbt，幂律批效应未锁定——补测其它 mnbt 工况可解锁）'}</div>` +
      `<div class="jp">已应用到当前仿真：what-if 调 mnbt / mns 的 TTFT/TPOT 外推使用拟合速度模型（工作负载假设面板可见校准状态；改 ISL/OSL/TPOT 锚或清除工况库后回退单工况校准）</div>`;
  }

  async function runJointCal() {
    if (S.jointRunning) return;
    if (!S.condLib || !S.ds) return;
    const st = S.obsStats && S.obsStats.data;
    if (!(st && st.ttft && st.ttft.mean != null && st.tpot && st.tpot.mean != null)) {
      $('jointOut').innerHTML = '<span class="err">需要先在「导入 aisbench 实测结果」导入含 TTFT 与 TPOT 均值的结果（基准工况的观测目标）</span>';
      return;
    }
    const use = S.condLib.entries.filter(e => e.use && e.mnbt > 0 && e.mns > 0);
    if (!use.length) {
      $('jointOut').innerHTML = '<span class="err">请至少勾选 1 个工况（基准工况 + 其它 (mnbt, mns) 或批宽 cc 的工况才能约束四参数）</span>';
      return;
    }
    const obsTtft = st.ttft.mean * (st.ttft.unit === 's' ? 1 : 0.001);
    const obsTpot = st.tpot.mean * (st.tpot.unit === 's' ? 1 : 0.001);
    const p0 = readParams();
    const conds = [{ tag: '基准（主导入）', params: p0, obs: { ttftMean: obsTtft, tpotMean: obsTpot } }];
    use.forEach(e => {
      e.tag = e.row.time.slice(5) + ' · ' + fmtInt(e.mnbt) + '/' + fmtInt(e.mns) + ' · cc' + Math.round(e.row.cc);
      conds.push({
        tag: e.tag,
        params: Object.assign({}, p0, { mnbt: e.mnbt, mns: e.mns, clientC: Math.round(e.row.cc), reqNum: e.row.n }),
        obs: { ttftMean: e.row.ttft, tpotMean: e.row.tpot },
      });
    });
    // 干净标定初值出发（单工况 calibrateSpeed 的 (F, pd) 欠定拆分会把坐标下降
    // 拉向锚的等效值——联合拟合自己决定四个参数）
    const cal0 = VPE.calibrate(S.ds, readCalOpts());
    S.jointRunning = true;
    renderCondPanel();
    const t0 = Date.now();
    try {
      const res = await VPE.calibrateJoint(cal0, conds, {
        onProgress: info => {
          const el = $('jointProgress');
          if (el) el.textContent = `第 ${info.phase === 'pass1' ? '一' : '二'}遍 · 第 ${info.round} 轮 · 当前平均误差 ${(info.loss * 100).toFixed(1)}%/指标 · 已用 ${((Date.now() - t0) / 1000).toFixed(0)}s`;
        },
      });
      if (!res.ok) {
        $('jointOut').innerHTML = '<span class="err">联合校准失败：' +
          (res.reason === 'need_conditions' ? '有效工况不足（需 ≥2 个可仿真工况）' : '全部工况仿真无法完成——检查 mnbt ≥ ISL / mml / KV 约束后重试') + '</span>';
      } else {
        S.joint = { params: res.report.params, refMnbt: res.report.refMnbt, speedCalib: res.cal.speedCalib, report: res.report };
        for (const c of res.report.conds) {
          const e = use.find(x => x.tag === c.tag);
          if (e) e.res = c;
        }
        scheduleRecal(0);   // recalibrate 重放 joint 参数 → runSim（指标卡立即用新模型）
      }
    } finally {
      S.jointRunning = false;
      renderCondPanel();
    }
  }

  // =====================================================================
  // 面板绑定
  // =====================================================================
  function bindPair(numId, rngId) {
    $(numId).addEventListener('input', () => {
      const v = parseFloat($(numId).value);
      if (isFinite(v)) $(rngId).value = v;
      scheduleSim();
    });
    $(rngId).addEventListener('input', () => { $(numId).value = $(rngId).value; scheduleSim(); });
  }

  function syncRowVisibility() {
    $('row_srf').hidden = $('p_policy').value !== 'srf';
    $('row_prefixHit').hidden = !$('p_prefix').checked;
  }

  function bindPanel() {
    bindPair('p_mnbt', 'p_mnbt_r');
    bindPair('p_mns', 'p_mns_r');
    bindPair('p_mml', 'p_mml_r');
    bindPair('p_rate', 'p_rate_r');
    ['p_kv', 'p_longTh', 'p_srfTh', 'p_longWait', 'p_prefixHit', 'p_reqnum'].forEach(id =>
      $(id).addEventListener('input', scheduleSim));
    // Request Rate：编辑即切到速率驱动（用户意图 = 按 rate 注入）
    $('p_rate').addEventListener('input', () => {
      if ($('p_mode').value !== 'rate') { $('p_mode').value = 'rate'; syncRowVisibility(); }
      scheduleSim();
    });
    $('p_rate_r').addEventListener('input', () => {
      if ($('p_mode').value !== 'rate') { $('p_mode').value = 'rate'; syncRowVisibility(); }
      scheduleSim();
    });
    // Max Concurrency：编辑即切回闭环（并发槽位只在闭环模式生效）
    $('p_clientC').addEventListener('input', () => {
      if ($('p_mode').value !== 'closed') { $('p_mode').value = 'closed'; syncRowVisibility(); }
      scheduleSim();
    });
    ['p_chunked', 'p_policy', 'p_mode', 'p_prefix'].forEach(id =>
      $(id).addEventListener('change', () => { syncRowVisibility(); scheduleSim(); }));
    // 模块复位（summary 内的按钮需 preventDefault，避免触发 details 折叠）
    const bindReset = (id, fn, recal) => $(id).addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      fn();
      recal ? scheduleRecal(0) : scheduleSim(0);
    });
    bindReset('btnResetTest', resetTestParams, true);   // 含 ISL/OSL → 需重标定
    bindReset('btnResetSvc', resetServiceParams, false);
    bindReset('btnResetAdv', resetAdvancedParams, false);
    bindReset('btnResetWl', resetWorkload, true);
    $('btnResetAll').addEventListener('click', resetAll);
    // 工作负载假设（ISL/OSL 在测试参数配置区，同样触发重标定）
    ['p_isl', 'p_osl', 'w_cv', 'w_fixed', 'w_tpot'].forEach(id => $(id).addEventListener('input', scheduleRecal));
    $('btnAutoTpot').addEventListener('click', () => { $('w_tpot').value = ''; scheduleRecal(0); });
    $('btnRecal').addEventListener('click', () => scheduleRecal(0));
    $('btnSuggest').addEventListener('click', () => { applySuggest(); $('p_clientC').value = S.cal.C0; scheduleSim(0); });
    // 显示选项
    $('showBase').addEventListener('change', renderAll);
    $('showObs').addEventListener('change', renderAll);
  }

  function bindDatasetSelect() {
    $('dsSelect').addEventListener('change', () => {
      const v = $('dsSelect').value;
      const ds = v.indexOf('imp') === 0 ? S.impDs[v] : window.DEMO_DATASETS[+v];
      if (ds) loadDataset(ds);
    });
  }

  // =====================================================================
  // 初始化
  // =====================================================================
  function init() {
    const sel = $('dsSelect');
    (window.DEMO_DATASETS || []).forEach((d, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = d.name;
      sel.appendChild(o);
    });
    bindPanel();
    bindBase();
    bindImport();
    bindImportClear();
    bindGantt();
    bindDatasetSelect();
    let rz = null;
    window.addEventListener('resize', () => {
      clearTimeout(rz);
      rz = setTimeout(renderAll, 150);
    });
    if (window.DEMO_DATASETS && window.DEMO_DATASETS.length) {
      loadDataset(window.DEMO_DATASETS[0]);
    }
    renderStatsPanel();   // 「aisbench 测试结果」初始占位（无 obsStats 时显示导入引导）
  }

  function slimMetrics(m) {
    if (!m) return null;
    return {
      n: m.n, done: m.done, capped: m.capped, preempts: m.preempts,
      breakReason: m.breakReason, simDur: m.simDur,
      ttftMean: m.ttftMean, ttftP50: m.ttftP50, ttftP90: m.ttftP90, ttftP99: m.ttftP99,
      tpotMean: m.tpotMean, tpotP50: m.tpotP50, tpotP90: m.tpotP90,
      e2eMean: m.e2eMean, e2eP50: m.e2eP50,
      throughput: m.throughput, outTok: m.outTok
    };
  }
  function getApiState() {
    var m = S.sim && S.sim.metrics;
    return {
      ready: !!(S.cal && S.sim),
      dataset: (S.ds && S.ds.name) || null,
      nReqs: S.cal && S.cal.nReqs,
      C0: S.cal && S.cal.C0,
      lam: S.cal && S.cal.lam,
      isl: S.cal && S.cal.isl,
      hasLog: !!S.logBase,
      hasObsStats: !!S.obsStats,
      params: S.params,
      metrics: slimMetrics(m),
      error: (m && m.breakReason && m.breakReason !== 'all_done') ? m.breakReason : null
    };
  }
  function applyParams(over) {
    over = over || {};
    if (over.mnbt != null || over.max_num_batched_tokens != null) {
      setPair('p_mnbt', 'p_mnbt_r', over.mnbt != null ? over.mnbt : over.max_num_batched_tokens);
    }
    if (over.mns != null || over.max_num_seqs != null) {
      setPair('p_mns', 'p_mns_r', over.mns != null ? over.mns : over.max_num_seqs);
    }
    if (over.mml != null || over.max_model_len != null) {
      setPair('p_mml', 'p_mml_r', over.mml != null ? over.mml : over.max_model_len);
    }
    if (over.kvTokens != null) $('p_kv').value = over.kvTokens;
    if (over.blockSize != null) $('p_bs').value = over.blockSize;
    if (over.chunked != null) $('p_chunked').checked = !!over.chunked;
    if (over.longTh != null) $('p_longTh').value = over.longTh;
    if (over.policy) $('p_policy').value = over.policy;
    if (over.mode) $('p_mode').value = over.mode;
    if (over.rate != null) { $('p_rate').value = over.rate; if ($('p_rate_r')) $('p_rate_r').value = over.rate; }
    if (over.clientC != null || over.max_concurrency != null) {
      $('p_clientC').value = over.clientC != null ? over.clientC : over.max_concurrency;
    }
    if (over.reqNum != null) $('p_reqnum').value = over.reqNum;
    if (over.isl != null) { $('p_isl').value = over.isl; recalibrate(); }
    if (over.osl != null) { $('p_osl').value = over.osl; recalibrate(); }
    runSim();
    return getApiState();
  }
  window.VPA = { getState: getApiState, applyParams: applyParams, runSim: runSim };
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'pae-theme' && d.theme) {
      var dark = d.theme === 'dark';
      document.documentElement.classList.remove('pae-theme-light', 'pae-theme-dark');
      document.documentElement.classList.add(dark ? 'pae-theme-dark' : 'pae-theme-light');
      document.documentElement.classList.toggle('dark', dark);
    }
  });

  init();
})();
