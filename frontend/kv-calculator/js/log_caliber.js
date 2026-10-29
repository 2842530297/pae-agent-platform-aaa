/* log_caliber.js — 服务化日志口径对齐判定(纯函数,零 DOM,浏览器与 node 单测共用)。
   口径相关参数 = 决定显存构成(预算链各项)的输入:模型/量化/设备/卡数 + 并行拓扑
   (TP/EP/DP/PP + PP 分层)+ util/MTP/block_size + defaults 覆盖 + 自定义 config;
   长度/mml/mns/mnbt/前缀缓存等不影响显存构成,不参与判定。
   预填完成瞬间对表单口径做快照(baseCaliber);此后表单口径与快照不一致 = 偏离
   (diverged)。混合口径:按 DEP_GROUPS 逐组件判定——依赖组未偏离的组件沿用
   日志实测锚点注入引擎,偏离组件按当前表单参数预估(如改量化只重估每卡权重,
   改 util 只重估预算链);可用 KV 由引擎按混合链推导。改回与快照一致即恢复
   实测口径为主。 */
(function (root) {
  'use strict';

  var BASIC_KEYS = ['model', 'quantization', 'device_type', 'num_npus'];
  var SERVING_KEYS = ['tp', 'ep', 'enable_expert_parallel', 'dp',
    'pipeline_parallel_size', 'gpu_memory_utilization', 'num_speculative_tokens',
    'block_size', 'pp_layer_partition'];
  var DEFAULTS_KEYS = ['os_reserved_gb', 'peak_activation_gb', 'peak_activation_gb_v4',
    'non_torch_gb', 'kv_dtype_bytes_default', 'v4_non_torch_gb'];

  // 预算链组件的依赖参数组:组内任一口径键偏离 → 该组件改按当前参数预估,
  // 其余组件沿用日志实测锚点(混合口径)。未入组的口径键(num_npus 在 weight 组
  // 保守纳入——卡数变化会改派生 DP/EP 缺省从而影响每 rank 权重;block_size 等
  // 只影响布局,不锚定任何实测组件,由引擎按当前输入重算 tokens)。
  var DEP_GROUPS = {
    device: ['device_type'],
    budget: ['device_type', 'gpu_memory_utilization', 'os_reserved_gb'],
    weight: ['model', 'quantization', 'custom_config', 'tp', 'ep', 'enable_expert_parallel',
      'dp', 'pipeline_parallel_size', 'pp_layer_partition', 'num_speculative_tokens',
      'device_type', 'num_npus'],
    act: ['model', 'custom_config', 'peak_activation_gb', 'peak_activation_gb_v4'],
    nonTorch: ['model', 'custom_config', 'non_torch_gb', 'v4_non_torch_gb', 'device_type']
  };

  function norm(v) {
    if (v === undefined || v === null) return null;
    if (Array.isArray(v)) return v.join(',');   // pp_layer_partition → 可比较串
    return v;
  }

  /** 从 buildEffInput() 产物提取口径快照。
   *  defaults 传生效 defaults 表(buildDefaultsOverride() 或 KVC.DATA.memoryDefaults),
   *  hasCustomConfig 传 state.customConfig !== null。 */
  function captureCaliber(input, defaults, hasCustomConfig) {
    var inp = input || {};
    var serving = inp.serving || {};
    var def = defaults || {};
    var out = {};
    BASIC_KEYS.forEach(function (k) { out[k] = norm(inp[k]); });
    SERVING_KEYS.forEach(function (k) { out[k] = norm(serving[k]); });
    DEFAULTS_KEYS.forEach(function (k) { out[k] = norm(def[k]); });
    out.custom_config = hasCustomConfig ? true : false;
    return out;
  }

  /** 基线与当前口径逐键比较:任一键不同 = 偏离(返回 false)。
   *  无基线(未挂日志)视为对齐;undefined/null 归一后比较。 */
  function caliberAligned(base, cur) {
    if (!base || !cur) return true;
    return divergedKeys(base, cur).length === 0;
  }

  /** 偏离的口径键列表(快照键名;undefined/null 归一)。 */
  function divergedKeys(base, cur) {
    if (!base || !cur) return [];
    var seen = {};
    Object.keys(base).forEach(function (k) { seen[k] = 1; });
    Object.keys(cur).forEach(function (k) { seen[k] = 1; });
    var out = [];
    Object.keys(seen).forEach(function (k) {
      if (norm(base[k]) !== norm(cur[k])) out.push(k);
    });
    return out;
  }

  /** 逐依赖分组判定偏离:返回 {device, budget, weight, act, nonTorch} 布尔。
   *  组偏离 → 该组件按当前参数预估;组未偏离 → 沿用日志实测锚点(混合口径)。 */
  function divergedGroups(base, cur) {
    var keys = divergedKeys(base, cur);
    var out = {};
    Object.keys(DEP_GROUPS).forEach(function (g) {
      out[g] = DEP_GROUPS[g].some(function (k) { return keys.indexOf(k) >= 0; });
    });
    return out;
  }

  var api = {
    captureCaliber: captureCaliber,
    caliberAligned: caliberAligned,
    divergedKeys: divergedKeys,
    divergedGroups: divergedGroups,
    BASIC_KEYS: BASIC_KEYS,
    SERVING_KEYS: SERVING_KEYS,
    DEFAULTS_KEYS: DEFAULTS_KEYS,
    DEP_GROUPS: DEP_GROUPS
  };
  root.KVC = root.KVC || {};
  root.KVC.logCaliber = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this);
