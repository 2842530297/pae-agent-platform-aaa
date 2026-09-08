/* models.js — 模型结构库 PA_MODELS + 语义常量 PA_SEMANTICS（<script> 注入的全局常量）
 *
 * 注意：file:// 下浏览器禁止 fetch 本地 JSON，因此模型库以 JS 文件形式注入；
 * 新增模型 / 调整切分启发式 / 增删统计列，只需修改本文件。纯数据 + 少量展开函数。 */
(function (root) {
  'use strict';

  /* ---------------- 模型结构库 ----------------
   * 结构语义（对齐需求原文与 cc192 实测）：
   *   1 个模型层 = 1 条 parts 项 = 该卡上 1 个注意半层窗 + 1 个 MoE 半层窗
   *   （HcPre..HcPost 两窗，每层内「注意力阶段 + MoE 阶段」；窗口级 alternation
   *   由 seg/数据给出，非此处断言）。
   *   blocks[i] = { repeat: n, parts: [['SWA',1],...] } → 该块重复 n 次，
   *   每次按 parts 顺序追加层；parts 项 [type, cnt] = 连续 cnt 层同 type。
   *   layers == Σ(repeat × Σparts.cnt)，按块展开即层序（每层 attention 类型）：
   *     Flash: SWA×2（前 2 层）→ 自第 3 层起 C4A 与 C128A 交替
   *          = (C4A,C128A)×20 + C4A 收尾 = C4A×21 + C128A×20 + SWA×2 = 43 层
   *     Pro:   SWA×2 + (C4A,C128A)×29 + C4A = C4A×30 + C128A×29 + SWA×2 = 61 层
   * typeHints 仅供「未知模型」时对层窗 body 内算子做类型灰字猜测，不参与结构断言 */
  var PA_MODELS = [
    {
      id: 'DeepSeek-V4-Flash',
      layers: 43,
      blocks: [
        { repeat: 2,  parts: [['SWA', 1]] },
        { repeat: 20, parts: [['C4A', 1], ['C128A', 1]] },
        { repeat: 1,  parts: [['C4A', 1]] }
      ],
      typeHints: {
        SWA: ['SparseAttention', 'FlashAttentionScore', 'FlashAttn', 'PagedAttention', 'Fmha', 'Attn'],
        C4A: ['C4A', 'C4', 'FusedAttention', 'Mla', 'DecodeAttn'],
        C128A: ['C128A', 'C128', 'FusedAttention', 'Mla', 'DecodeAttn'],
        MoE: ['Moe', 'MoE', 'MegaMoe', 'Experts', 'GatedFFN', 'FFN']
      }
    },
    {
      id: 'DeepSeek-V4-Pro',
      layers: 61,
      blocks: [
        { repeat: 2,  parts: [['SWA', 1]] },
        { repeat: 29, parts: [['C4A', 1], ['C128A', 1]] },
        { repeat: 1,  parts: [['C4A', 1]] }
      ],
      typeHints: {
        SWA: ['SparseAttention', 'FlashAttentionScore', 'FlashAttn', 'PagedAttention', 'Fmha', 'Attn'],
        C4A: ['C4A', 'C4', 'FusedAttention', 'Mla', 'DecodeAttn'],
        C128A: ['C128A', 'C128', 'FusedAttention', 'Mla', 'DecodeAttn'],
        MoE: ['Moe', 'MoE', 'MegaMoe', 'Experts', 'GatedFFN', 'FFN']
      }
    }
  ];

  /* ---------------- 语义常量 ----------------
   * markers: 层/主模型边界标记算子。匹配规则（seg.js 使用）：
   *   layerStart/layerEnd: Name 精确等于该值，或 startsWith(value + '_')——
   *     实测新工具链 A2 组为 'HcPre_<hash>_0' 哈希后缀形态（js/models.js 头部注释）。
   *   mainStart/mainEnd/mainEndAlt: Name 包含子串（实测 pp0 为精确 'GeScalar_CastAiCore_Cast'、
   *     pp3 为 'aclnnGeScalar_CastAiCore_Cast'，子串兼容两者） */
  var PA_SEMANTICS = {
    markers: {
      layerStart: { kind: 'exact', value: 'HcPre' },
      layerEnd:   { kind: 'exact', value: 'HcPost' },
      mainStart:  { kind: 'contains', value: 'GeScalar_CastAiCore_Cast' },
      mainEnd:    { kind: 'contains', value: 'ArgMaxV2AiCore_ArgMaxV2' },
      mainEndAlt: { kind: 'contains', value: 'ArgMax' } // 旧工具链回退（命中时 warning）
    },
    splitProfile: {
      /* 阶段0 探测校准（probe-report.md 结论段）定稿，勿随意改：
       * K1/K2 — 遍(处理片)切分：层窗边界间隙(前一 HcPost 结束→后一 HcPre 起点)样本
       *   T = max(p90×K1, p50+K2) µs；间隙 > T → 遍界。
       *   实测 pp0-2: p50≈32/p90≈42 → T≈132；pp3: p50≈34/p90≈132 → T≈330，
       *   每 stage 12 遍、cv=0.000（pp3 切成 12×(20 层窗 + 6 采样窗)）。 */
      K1: 2.5,
      K2: 100,
      /* shortWindowFrac — 窗级短窗判定：窗耗时 < 文件众数窗耗时 × 此系数 → 「采样/投机解码窗」
       *   （不计入模型层数）。实测 pp3 短窗 0.37–0.70ms vs 大窗 ≥3.6ms，比值 >5×。 */
      shortWindowFrac: 0.3,
      /* samplingPassFrac — 遍级兜底：遍总耗时 < 中位遍总耗时 × 此系数 → 整遍采样遍
       *   （个别采样窗可超过窗级阈值，遍级修正）。cc192 pp3：层遍 100-160ms vs 采样遍 3-4ms。 */
      samplingPassFrac: 0.5,
      /* 模型层匹配：整模型一遍的层窗对数、或分卡 Σ_s(各 stage 层遍的层窗对数) == 模型层数 → exact；
       * 也接受一遍恰为 layers 个层窗（单窗=整层形态）。与层数不符 → unknown 实测 N 层；
       * 遍间漂移 → weak。层区间按连续切分假设重建（pp0→1..n1, pp1→n1+1..n2, …）。 */
      altClusterFactor: 2,
      exactTime: false
    },
    headers: {
      /* kernel_details.csv 目标列别名（按 exact→fuzzy 优先级查找） */
      kernel: {
        name:   { exact: ['Name'] },
        type:   { exact: ['Type'] },
        core:   { exact: ['Accelerator Core'], fuzzy: 'acceleratorcore' },
        stream: { exact: ['Stream ID'], fuzzy: 'stream' },
        start:  { exact: ['Start Time(us)'], fuzzy: 'starttime' },
        dur:    { exact: ['Duration(us)'], fuzzy: 'duration' },
        wait:   { exact: ['Wait Time(us)'], fuzzy: 'waittime' },
        shapes: { exact: ['Input Shapes'], fuzzy: 'inputshapes' }
      }
    },
    utilCols: {
      /* kernel_details.csv 利用率列：key -> {exact 别名列表} */
      byKey: {
        aicore_time:    { exact: ['aicore_time(us)', 'aicore_time'] },
        aic_mac_time:   { exact: ['aic_mac_time(us)', 'aic_mac_time'] },
        aic_mac_ratio:  { exact: ['aic_mac_ratio'] },
        aic_scalar_time:{ exact: ['aic_scalar_time(us)', 'aic_scalar_time'] },
        aic_scalar_ratio:{ exact: ['aic_scalar_ratio'] },
        aic_mte1_time:  { exact: ['aic_mte1_time(us)', 'aic_mte1_time'] },
        aic_mte1_ratio: { exact: ['aic_mte1_ratio'] },
        aic_mte2_time:  { exact: ['aic_mte2_time(us)', 'aic_mte2_time'] },
        aic_mte2_ratio: { exact: ['aic_mte2_ratio'] },
        aic_fixpipe_time:{ exact: ['aic_fixpipe_time(us)', 'aic_fixpipe_time'] },
        aic_fixpipe_ratio:{ exact: ['aic_fixpipe_ratio'] },
        aiv_time:       { exact: ['aiv_time(us)', 'aiv_time'] },
        aiv_vec_time:   { exact: ['aiv_vec_time(us)', 'aiv_vec_time'] },
        aiv_vec_ratio:  { exact: ['aiv_vec_ratio'] },
        aiv_scalar_time:{ exact: ['aiv_scalar_time(us)', 'aiv_scalar_time'] },
        aiv_scalar_ratio:{ exact: ['aiv_scalar_ratio'] },
        aiv_mte2_time:  { exact: ['aiv_mte2_time(us)', 'aiv_mte2_time'] },
        aiv_mte2_ratio: { exact: ['aiv_mte2_ratio'] },
        aiv_mte3_time:  { exact: ['aiv_mte3_time(us)', 'aiv_mte3_time'] },
        aiv_mte3_ratio: { exact: ['aiv_mte3_ratio'] }
      },
      /* 需求 3.2 表格列模型（列顺序按需求原文，重复出现的 aic_mac_time(us) 已去重一次，
       * 见 README）：kind time→SUM 聚合、ratio→时长加权平均 */
      tableCols: [
        { key: 'name',   label: 'Name',            agg: 'group' },
        { key: 'shapes', label: 'Input Shapes',    agg: 'group' },
        { key: 'count',  label: 'Count',           agg: 'group' },
        { key: 'durTotal',  label: 'Duration(us)(总)', agg: 'group' },
        { key: 'durAvg',    label: 'Duration(us)(平均)', agg: 'group' },
        { key: 'aic_mac_time',   label: 'aic_mac_time(us)',  kind: 'time' },
        { key: 'aiv_time',       label: 'aiv_time(us)',      kind: 'time' },
        { key: 'aic_mac_ratio',  label: 'aic_mac_ratio',  kind: 'ratio' },
        { key: 'aic_scalar_ratio', label: 'aic_scalar_ratio', kind: 'ratio' },
        { key: 'aic_mte1_ratio', label: 'aic_mte1_ratio', kind: 'ratio' },
        { key: 'aic_mte2_ratio', label: 'aic_mte2_ratio', kind: 'ratio' },
        { key: 'aic_fixpipe_ratio', label: 'aic_fixpipe_ratio', kind: 'ratio' },
        { key: 'aiv_vec_ratio',  label: 'aiv_vec_ratio',  kind: 'ratio' },
        { key: 'aiv_scalar_ratio', label: 'aiv_scalar_ratio', kind: 'ratio' },
        { key: 'aiv_mte2_ratio', label: 'aiv_mte2_ratio', kind: 'ratio' },
        { key: 'aiv_mte3_ratio', label: 'aiv_mte3_ratio', kind: 'ratio' },
        { key: 'aic_scalar_time', label: 'aic_scalar_time(us)', kind: 'time' },
        { key: 'aic_mte1_time', label: 'aic_mte1_time(us)', kind: 'time' },
        { key: 'aic_mte2_time', label: 'aic_mte2_time(us)', kind: 'time' },
        { key: 'aic_fixpipe_time', label: 'aic_fixpipe_time(us)', kind: 'time' },
        { key: 'aiv_vec_time', label: 'aiv_vec_time(us)', kind: 'time' },
        { key: 'aiv_scalar_time', label: 'aiv_scalar_time(us)', kind: 'time' },
        { key: 'aiv_mte2_time', label: 'aiv_mte2_time(us)', kind: 'time' },
        { key: 'aiv_mte3_time', label: 'aiv_mte3_time(us)', kind: 'time' }
      ],
      /* 该组 key 是否「时间」（SUM）还是「比值」（时长加权平均） */
      kindOf: function (key) { /* 由下方闭包填充 */ }
    },
    ui: {
      maxShapeLen: 300
    }
  };

  // utilCols.kindOf 闭包
  (function () {
    var map = {};
    var cols = PA_SEMANTICS.utilCols.tableCols;
    for (var i = 0; i < cols.length; i++) if (cols[i].kind) map[cols[i].key] = cols[i].kind;
    PA_SEMANTICS.utilCols.kindOf = function (key) { return map[key] || null; };
  })();

  /* ---------------- 展开层表 ----------------
   * expandModel(m) → layerSpec[0..layers]，下标 1..layers = {no,type} */
  function expandModel(m) {
    var spec = [null];
    var no = 0;
    for (var bi = 0; bi < m.blocks.length; bi++) {
      var b = m.blocks[bi];
      for (var r = 0; r < b.repeat; r++) {
        var parts = b.parts;
        for (var pi = 0; pi < parts.length; pi++) {
          var type = parts[pi][0];
          var cnt = parts[pi][1];
          for (var c = 0; c < cnt; c++) { no++; spec.push({ no: no, type: type }); }
        }
      }
    }
    spec.layers = no;
    return spec;
  }

  /* 预展开 + 块边界（Flash: [0,2,22,43]；Pro: [0,2,32,61]） */
  for (var i = 0; i < PA_MODELS.length; i++) {
    var m = PA_MODELS[i];
    m._expanded = expandModel(m);
    var acc = [0], cur = 0;
    for (var j = 0; j < m.blocks.length; j++) {
      cur += m.blocks[j].repeat * m.blocks[j].parts.reduce(function (s, p) { return s + p[1]; }, 0);
      acc.push(cur);
    }
    m.blockBoundaries = acc;
  }

  root.PA = root.PA || {};
  root.PA_MODELS = PA_MODELS;
  root.PA_SEMANTICS = PA_SEMANTICS;
  root.PA.models = { MODELS: PA_MODELS, SEMANTICS: PA_SEMANTICS, expandModel: expandModel };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { MODELS: PA_MODELS, SEMANTICS: PA_SEMANTICS, expandModel: expandModel };
  }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self
  : this);
