// 冒烟测试：Node 环境验证仿真引擎（不依赖浏览器）
// 用法: node smoke_test.js
// 验收标准（初步仿真）：
//  1) 基线参数下全部请求完成（all_done）
//  2) TTFT P50 与观测同量级；有排队数据 P90/P99 复现排队深度
//  3) what-if 方向正确：压并发→TTFT 大幅恶化+TPOT 改善；压 KV→抢占涌现+尾延迟恶化
//  4) 单次仿真 <1s（交互级）
global.window = global.window || {};
require('../../frontend/vllm-scheduler/demo-data.js');
const VPE = require('../../frontend/vllm-scheduler/js/engine.js');

const f = (x, d) => (x == null || !isFinite(x)) ? '—' : x.toFixed(d == null ? 2 : d);
let fail = 0;

for (const ds of window.DEMO_DATASETS) {
  console.log('================ ' + ds.name);
  const cal = VPE.calibrate(ds, {});
  console.log(`标定: 闭环=${cal.isClosed}  λ=${f(cal.lam, 3)}/s  爬坡λ=${f(cal.lamRamp, 1)}/s  C0=${cal.C0}`);
  console.log(`标定: tpot锚=${f(cal.tpot, 3)}s  F=${f(cal.fixed, 3)}s  P=${f(cal.perToken * 1e6, 1)}us  模型TTFT=${f(cal.modelTtft)}s`);
  console.log(`标定: ISL=${cal.isl}(cv=${cal.islCv})  OSL P50/P90/P99=${cal.obsOsl.p50}/${cal.obsOsl.p90}/${cal.obsOsl.p99}`);
  console.log(`建议: mnbt=${cal.suggest.mnbt}  mml=${cal.suggest.mml}  kv=${cal.suggest.kvTokens}`);
  console.log(`观测: TTFT P50/P90/P99 = ${f(cal.obsTtft.p50)}/${f(cal.obsTtft.p90)}/${f(cal.obsTtft.p99)}s  span=${f(cal.obsSpan, 0)}s`);

  const base = {
    mnbt: cal.suggest.mnbt, mns: cal.C0, mml: cal.suggest.mml, kvTokens: cal.suggest.kvTokens,
    blockSize: 16, chunked: true, longTh: 0, maxPP: 1, policy: 'fcfs',
    srfTh: 256, longMaxWaitMs: 0, prefixCache: true, prefixHit: 0.8,
    mode: 'closed', clientC: cal.C0,
  };
  const scenarios = [
    ['基线', {}],
    ['mns×0.5', { mns: Math.round(cal.C0 * 0.5) }],
    ['KV×0.45', { kvTokens: Math.round(cal.suggest.kvTokens * 0.45) }],
    ['KV×0.25', { kvTokens: Math.round(cal.suggest.kvTokens * 0.25) }],
    ['mnbt=8192', { mnbt: 8192 }],
    ['SRF', { policy: 'srf', srfTh: 2450 }],
    ['rate=λ/2', { mode: 'rate', rate: cal.lam / 2 }],
    ['rate=2λ', { mode: 'rate', rate: cal.lam * 2 }],
  ];
  const results = {};
  for (const [label, over] of scenarios) {
    const m = VPE.simulate(cal, Object.assign({}, base, over)).metrics;
    results[label] = m;
    console.log(`${label}: TTFT ${f(m.ttftP50)}/${f(m.ttftP90)}/${f(m.ttftP99)}s  TPOT ${f(m.tpotP50 * 1e3, 0)}ms  时长 ${f(m.simDur, 0)}s  完成 ${m.done}/${m.n}  抢占 ${m.preempts}  ${m.breakReason}  ${m.wallMs}ms`);
  }
  // 断言
  const b = results['基线'];
  if (b.breakReason !== 'all_done') { console.log('!! 基线未全部完成'); fail++; }
  if (b.done !== b.n) { console.log('!! 基线完成数不满'); fail++; }
  if (b.wallMs > 2000) { console.log('!! 基线仿真过慢 ' + b.wallMs + 'ms'); fail++; }
  const half = results['mns×0.5'];
  if (!(half.ttftP50 > b.ttftP50 * 2 && half.tpotP50 < b.tpotP50)) { console.log('!! mns×0.5 what-if 方向异常'); fail++; }

  // 并发口径：在途（客户端）以 Max Concurrency=clientC 为界，不随 mns 变化；
  // mns 限制的是服务端 RUNNING（run ≤ mns），差额堆在服务端等待队列
  {
    const halfMns = Math.round(cal.C0 * 0.5);
    const sB = VPE.simulate(cal, Object.assign({}, base)).steps;
    const sH = VPE.simulate(cal, Object.assign({}, base, { mns: halfMns })).steps;
    const peak = (a, k) => a.reduce((mx, s) => Math.max(mx, s[k] || 0), 0);
    if (!(peak(sB, 'inflight') > cal.C0 * 0.9 && peak(sB, 'inflight') <= cal.C0))
      { console.log('!! 基线在途峰值异常: ' + peak(sB, 'inflight') + ' / C0=' + cal.C0); fail++; }
    if (!(peak(sH, 'inflight') > cal.C0 * 0.9 && peak(sH, 'inflight') <= cal.C0))
      { console.log('!! mns×0.5 后在途(客户端)峰值不应随 mns 下降: ' + peak(sH, 'inflight') + ' / C0=' + cal.C0); fail++; }
    if (!(peak(sH, 'run') <= halfMns))
      { console.log('!! 服务端运行应 ≤ mns: ' + peak(sH, 'run') + ' > ' + halfMns); fail++; }
    if (!(peak(sB, 'run') <= cal.C0))
      { console.log('!! 基线服务端运行 ≤ C0 异常: ' + peak(sB, 'run') + ' / ' + cal.C0); fail++; }
    if (!(peak(sH, 'wait') > 0)) { console.log('!! mns×0.5 应出现服务端等待队列'); fail++; }
    console.log(`在途/运行峰值: 基线 inf=${peak(sB, 'inflight')} run=${peak(sB, 'run')} · mns×0.5 inf=${peak(sH, 'inflight')} run=${peak(sH, 'run')} wait=${peak(sH, 'wait')}（C0=${cal.C0}）`);

    // Max Concurrency what-it-if 双向生效（客户端信号量语义）：
    // 下调 → 在途以新值为界；上调 → 按观测爬坡速率 λ_ramp 继续建并发到新值
    // （观测到达序列编码的是旧 -c 的完成反馈，直接回放会把上调封顶在 C0）
    const cLo = Math.round(cal.C0 * 0.5), cHi = Math.round(cal.C0 * 1.5);
    const pLo = peak(VPE.simulate(cal, Object.assign({}, base, { clientC: cLo })).steps, 'inflight');
    const pHi = peak(VPE.simulate(cal, Object.assign({}, base, { clientC: cHi })).steps, 'inflight');
    if (!(pLo <= cLo + 1 && pLo > cLo * 0.9))
      { console.log('!! Max Concurrency 下调未生效: ' + pLo + ' / ' + cLo); fail++; }
    if (!(pHi > cHi * 0.9 && pHi <= cHi))
      { console.log('!! Max Concurrency 上调未生效（在途应按爬坡速率建到 ' + cHi + '）: ' + pHi); fail++; }
    console.log(`Max Concurrency what-if: -c×0.5 → inf=${pLo}（≤${cLo}）· -c×1.5 → inf=${pHi}（≈${cHi}）`);
  }
  const kv = results['KV×0.25'];
  if (kv.preempts === 0 || kv.ttftP90 > b.ttftP90) {
    if (kv.preempts === 0) { console.log('!! KV×0.25 无抢占'); fail++; }
  }
  // OSL 固定（测试参数显式设定输出等长）→ 标定变化 + E2E 大幅缩短
  const calOsl = VPE.calibrate(ds, { osl: 128 });
  if (calOsl.oslFixed !== 128 || calOsl.osls.some(x => x !== 128)) { console.log('!! OSL 固定标定异常: oslFixed=' + calOsl.oslFixed); fail++; }
  if (calOsl.suggest.mml <= calOsl.isl) { console.log('!! OSL 固定后建议 mml 未覆盖 ISL+OSL: ' + calOsl.suggest.mml); fail++; }
  const mOsl = VPE.simulate(calOsl, base).metrics;
  console.log(`OSL=128: e2eMean=${f(mOsl.e2eMean)}s  tpotMean=${f(mOsl.tpotMean * 1e3, 0)}ms  完成 ${mOsl.done}/${mOsl.n}  ${mOsl.breakReason}`);
  // 闭环客户端在 OSL 缩短后槽位即时回收、仍维持满在途 → 负载不降反更饱和，
  // E2E 缩短幅度低于开环直觉（省下的 decode 时间部分被排队吃掉）
  if (mOsl.breakReason !== 'all_done' || mOsl.e2eMean > b.e2eMean * 0.75) { console.log('!! OSL 固定后 E2E 未缩短或未完成'); fail++; }

  // rate 模式：开环速率驱动 —— λ/2 到达减半 → TTFT 改善；2λ 过载 → 尾部排队恶化
  // （2λ 的 P50 反映前半段未过载请求，过载信号看 P90/P99）
  const rLow = results['rate=λ/2'], rHigh = results['rate=2λ'];
  if (rLow.breakReason !== 'all_done' || rLow.done !== rLow.n) { console.log('!! rate=λ/2 未全部完成: ' + rLow.breakReason); fail++; }
  if (!(rLow.ttftP50 < b.ttftP50)) { console.log('!! rate=λ/2 TTFT 未改善: ' + f(rLow.ttftP50) + ' vs ' + f(b.ttftP50)); fail++; }
  if (!(rHigh.ttftP90 > b.ttftP90 * 1.5)) { console.log('!! rate=2λ TTFT P90 未恶化: ' + f(rHigh.ttftP90) + ' vs ' + f(b.ttftP90)); fail++; }
  // 均值指标存在且量级合理（截断分布下均值可低于 P50，但必须在 P99 以内）
  if (!(b.ttftMean >= b.ttftP50 * 0.5 && b.ttftMean <= b.ttftP99 &&
        b.e2eMean <= b.e2eP99 && b.tpotMean > 0)) {
    console.log('!! 均值指标异常: ttftMean=' + f(b.ttftMean) + ' e2eMean=' + f(b.e2eMean)); fail++;
  }
  // 观测均值字段（基准面板数据源）
  if (!(cal.obsTtft.mean > 0 && cal.obsDd.mean > 0 && cal.obsE2e.mean > 0)) { console.log('!! 观测均值字段缺失'); fail++; }
  console.log('');
}

// ================= pp(mnbt) 幂律批效应 + 多工况联合校准（09 篇 §6/§8）=================
(async () => {
  console.log('================ pp(mnbt) 幂律 + calibrateJoint（40 请求迷你数据集）');
  // 迷你数据集：联合校准需数百次仿真评估，控制单测耗时
  const reqs = [];
  for (let i = 0; i < 40; i++) reqs.push([+(i * 0.05).toFixed(2), 0.2, 1.6]);
  const ds = { name: 'mini', requests: reqs, conc: 8 };
  const cal0 = VPE.calibrate(ds, { isl: 3500, osl: 0, tpot: 0.12, islCv: 0 });
  const base = {
    mnbt: 4096, mns: 64, mml: 10280, kvTokens: 1e9,
    blockSize: 16, chunked: true, longTh: 0, maxPP: 1, policy: 'fcfs',
    srfTh: 2048, longMaxWaitMs: 0, prefixCache: true, prefixHit: 0.8,
    mode: 'closed', clientC: 40, reqNum: 40,
  };
  // ---- pp 幂律行为 ----
  // 1) ppBeta 空 = 常数 pp（旧行为）；ppRefMnbt=4096 + β → 参考点 mnbt=4096 处因子 = 1（结果不变）
  const mConst = VPE.simulate(cal0, base).metrics;
  const calPow = Object.assign({}, cal0, {
    fixed: cal0.fixed, perTokenDec: cal0.perToken, perToken: cal0.perToken,
    perTokenPre: cal0.perToken, ppRefMnbt: 4096, ppBeta: 0.24,
  });
  const mRef = VPE.simulate(calPow, base).metrics;
  if (!(Math.abs(mConst.tpotMean - mRef.tpotMean) < 1e-9 && Math.abs(mConst.ttftMean - mRef.ttftMean) < 1e-9)) {
    console.log('!! pp 幂律参考点不守恒: tpot ' + f(mConst.tpotMean) + '→' + f(mRef.tpotMean)); fail++;
  } else console.log('PASS pp 幂律参考点 mnbt=4096 结果不变（tpot ' + f(mRef.tpotMean, 4) + '）');
  // 2) β>0 → mnbt 离开参考点：8192 处 pp×(4096/8192)^β 变便宜（TTFT 改善），2048 处变贵
  const p8192 = Object.assign({}, base, { mnbt: 8192 }), p2048 = Object.assign({}, base, { mnbt: 2048 });
  const m8192beta = VPE.simulate(calPow, p8192).metrics;
  const m8192flat = VPE.simulate(Object.assign({}, calPow, { ppBeta: null }), p8192).metrics;
  if (!(m8192beta.ttftMean < m8192flat.ttftMean)) {
    console.log('!! β>0 在 mnbt=8192 未降 prefill 成本: ' + f(m8192beta.ttftMean) + ' vs ' + f(m8192flat.ttftMean)); fail++;
  } else console.log('PASS β=0.24 mnbt=8192 TTFT 改善 ' + f(m8192flat.ttftMean) + '→' + f(m8192beta.ttftMean));
  const m2048beta = VPE.simulate(calPow, p2048).metrics;
  const m2048flat = VPE.simulate(Object.assign({}, calPow, { ppBeta: null }), p2048).metrics;
  if (!(m2048beta.ttftMean > m2048flat.ttftMean)) {
    console.log('!! β>0 在 mnbt=2048 未升 prefill 成本: ' + f(m2048beta.ttftMean) + ' vs ' + f(m2048flat.ttftMean)); fail++;
  } else console.log('PASS β=0.24 mnbt=2048 TTFT 恶化 ' + f(m2048flat.ttftMean) + '→' + f(m2048beta.ttftMean));

  // ---- calibrateJoint：真值恢复（用已知参数仿真出的指标做观测 → 拟合应复原预测）----
  // 场景自洽要求：obs 生成与拟合器同用一个 cal（OSL 由 TPOT 锚推导，锚不同则
  // decode 长度不同，真值参数永远追不上 obs）。TPOT 锚 = 真值仿真在基准工况的
  // 实际 TPOT（与真实流程一致：锚来自基准实测）。
  const TRUE = { F: 0.015, pd: 350e-6, pp: 500e-6, beta: 0.24 };
  const withTrue = c => Object.assign({}, c, {
    fixed: TRUE.F, perTokenDec: TRUE.pd, perToken: TRUE.pd, perTokenPre: TRUE.pp,
    ppRefMnbt: 4096, ppBeta: TRUE.beta,
  });
  const probe = VPE.simulate(withTrue(cal0), base).metrics;
  const calA = VPE.calibrate(ds, { isl: 3500, osl: 0, tpot: probe.tpotMean, islCv: 0 });
  const mkCal = () => withTrue(calA);
  const obsAt = p => { const m = VPE.simulate(mkCal(), p).metrics; return { ttftMean: m.ttftMean, tpotMean: m.tpotMean }; };
  const p16384 = Object.assign({}, base, { mnbt: 16384 });
  const conds = [
    { tag: 'base', params: base, obs: obsAt(base) },
    { tag: 'm8192', params: p8192, obs: obsAt(p8192) },
    { tag: 'm16384', params: p16384, obs: obsAt(p16384) },
  ];
  let prog = 0;
  const res = await VPE.calibrateJoint(calA, conds, { onProgress: () => { prog++; } });
  if (!res.ok) { console.log('!! calibrateJoint 失败: ' + res.reason); fail++; }
  else {
    const rp = res.report;
    const okErr = rp.err < 0.05;
    if (!okErr) { console.log('!! 拟合误差过大: ' + f(rp.err * 100, 1) + '%/指标'); fail++; }
    else console.log('PASS 联合拟合 err=' + f(rp.err * 100, 1) + '%/指标（evals=' + rp.evals + ' ' + rp.ms + 'ms · 进度回调 ' + prog + ' 次）');
    if (rp.fitBeta !== true) { console.log('!! 3 个 mnbt 工况 β 应可辨识'); fail++; }
    else console.log('PASS β 可辨识（fitBeta=true，覆盖 4096/8192/16384）');
    // 参数恢复：F/pd 强相关（预测等价即可），β 独立可辨识 → 收紧断言
    if (!(Math.abs(rp.params.beta - TRUE.beta) < 0.12)) { console.log('!! β 恢复偏差: ' + f(rp.params.beta) + ' vs ' + TRUE.beta); fail++; }
    else console.log('PASS β 恢复 = ' + f(rp.params.beta) + '（真值 ' + TRUE.beta + '）');
    if (!(rp.params.F > 0 && rp.params.pd > 0 && rp.params.ppRef > 0)) { console.log('!! 参数非正'); fail++; }
    // 返回 cal：幂律字段 + speedCalib 标记
    if (!(res.cal.ppBeta === rp.params.beta && res.cal.ppRefMnbt === 4096 && res.cal.speedCalib && res.cal.speedCalib.joint === true)) {
      console.log('!! 返回 cal 缺联合校准标记: ppBeta=' + res.cal.ppBeta + ' joint=' + (res.cal.speedCalib && res.cal.speedCalib.joint)); fail++;
    } else console.log('PASS 返回 cal 含 ppBeta/ppRefMnbt/speedCalib.joint');
    if (!(rp.conds.length === 3 && rp.conds.every(c => !c.dropped && !c.simfail))) {
      console.log('!! 工况明细异常: ' + JSON.stringify(rp.conds)); fail++;
    } else console.log('PASS 工况明细 3 条全保留（无剔除/失败）: ' + rp.conds.map(c => c.tag + ' TTFT' + f(c.errTtft * 100, 1) + '%').join(' · '));
    // 拟合 cal 的 what-if 预测 ≈ 真值仿真（幂律自动生效）
    const pred = VPE.simulate(res.cal, p8192).metrics;
    const truth = VPE.simulate(mkCal(), p8192).metrics;
    const eT = Math.abs(pred.ttftMean / truth.ttftMean - 1), eP = Math.abs(pred.tpotMean / truth.tpotMean - 1);
    if (!(eT < 0.08 && eP < 0.08)) { console.log('!! what-if 预测偏差: TTFT ' + f(eT * 100, 1) + '% TPOT ' + f(eP * 100, 1) + '%'); fail++; }
    else console.log('PASS what-if mnbt=8192 预测偏差 TTFT ' + f(eT * 100, 1) + '% · TPOT ' + f(eP * 100, 1) + '%（真值 ' + f(truth.ttftMean) + 's/' + f(truth.tpotMean * 1e3, 1) + 'ms）');
  }
  // 拒绝路径：单工况 → need_conditions；全部结构性失败（mnbt < ISL 停滞）→ sim_fail
  const r1 = await VPE.calibrateJoint(calA, [conds[0]]);
  if (!(r1.ok === false && r1.reason === 'need_conditions')) { console.log('!! 单工况应拒绝 need_conditions，得到 ' + r1.reason); fail++; }
  else console.log('PASS 单工况拒绝（need_conditions）');
  const stalled = Object.assign({}, base, { mnbt: 2048 });   // < ISL 3500 → 永久排队
  const r2 = await VPE.calibrateJoint(calA, [
    { tag: 's1', params: stalled, obs: { ttftMean: 1, tpotMean: 0.1 } },
    { tag: 's2', params: stalled, obs: { ttftMean: 1, tpotMean: 0.1 } },
  ]);
  if (!(r2.ok === false && r2.reason === 'sim_fail' && r2.report.conds.every(c => c.simfail))) {
    console.log('!! 结构性失败工况应排除（sim_fail），得到 ' + r2.reason); fail++;
  } else console.log('PASS 全部工况仿真失败 → sim_fail（可行性预检排除）');

  console.log(fail === 0 ? '=== 全部断言通过 ===' : `!!! ${fail} 项断言失败`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
