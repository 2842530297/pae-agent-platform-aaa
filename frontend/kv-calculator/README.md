# KV Cache 容量计算器(昇腾 NPU)

类似 [kvcache.ai KV cache size calculator](https://kvcache.ai/tools/kv-cache-size-calculator/) 的纯静态网页工具,计算引擎移植自 [kv-cache-analyse](../kv-cache-analyse)(vLLM-Ascend 结构推导口径)。**零依赖、零构建、离线可用**——双击 `index.html` 即可运行。

- 嵌入：`/kv-calculator/?embed=1&theme=light|dark`
- 助手：`frontend/query/kv_calculator.js` → `PA.query.get('memory')`（`get_context` / `estimate` / `apply`）
- 联动：父页 `postMessage({ type: 'pae-memory-init', action: 'refresh'|'cleared', …Profiling 非日志字段 })`，页内 `refreshPrefill` 预填表单
- **数据来源标注**：「选择模型」下一行状态 chips——挂载时显示 `服务化日志` / `Profiling`（日志蓝、挂载绿），未挂载时显示 `模型参考默认` 并提示"未挂载服务化日志 / Profiling"；日志 HBM 推断设备时第二行显示名义值（如 `设备 HBM 64 GiB,推断为 A2`）
- **服务化日志预填**：工作台挂载服务化日志后，壳 [`scheduler_host.js`](../query/scheduler_host.js) 注册 `PA.query.get('servicelog')`；`get_context()` 把 `found` 映射为 KV 字段（模型/TP/DP/PP/EP/mml/mns/mnbt/util/block_size/MTP/前缀缓存/异步调度及 kv_tokens 等锚点）。表单与 `PA.memory.apply({from:'servicelog'})` 都读这一源，日志为权威基准、覆盖 Profiling 同名字段。助手 `get_servicelog_context` 同源且不必打开显存 iframe。**设备推断**：日志含 `# NPU memory: total=X GiB` 时按容量映射（112/128→950PR、96/144→950DT、64→A2；64G 双 die=A3 日志不可判，默认 A2 并提示手动切换）。**实测口径渲染**：日志锚点存在时，KPI 三个 tile 与「KV Cache Memory 估算」面板切到 vLLM 记账实测口径——优先用 `worker.py:819` 显存分解行全组件实测（NPU HBM 名义（设备表）− OS 预留（=名义−设备可见总量，如 64−60.96=3.04）= 设备可见总量 × util → vLLM 预算 − 权重/峰值激活/non-torch = 可用 KV，链路精确自洽；NPU graph 预算外未计入；PP/TP 逐 stage 实测表、绑定 rank（可用 KV 最小）标注）；无 819 行时回退 Available KV/权重反解口径；无锚点时维持名义估算口径。**口径单值三态**：有日志且对齐 → 日志实测；有日志且参数偏离 → 混合（无可锚定组件退纯预估）；无日志 → 纯预估——KPI 与面板均只显示一个值，不再并列「日志+预估」双值（括号估算对照已移除）。**口径偏离（混合口径）**：预填完成瞬间对表单口径做基线快照（`js/log_caliber.js` 的口径键集合）；此后参数偏离**不一刀切切回预估**——按预算链组件的依赖分组逐项判定，依赖组未偏离的组件把日志实测值作为锚点注入引擎（OS=名义HBM−设备可见走既有 `os_reserved_gb`；权重/峰值激活/non-torch 走引擎 `log_anchor_*` defaults 键，JS-only 扩展、golden 输入不含故对拍不变），偏离组件按当前表单参数预估。**改量化只重估「权重(每卡)」、改 gpu_memory_utilization 只重估预算链、其余参数按各自依赖组重估对应项**；可用 KV / KV Cache Size 由引擎按混合链精确推导（tokens/分块/布局随当前输入）。依赖分组：设备→HBM/OS；设备+util+os覆盖→vLLM 预算；模型/量化/TP/EP/DP/PP/MTP/卡数/自定义config→权重；模型/act覆盖→峰值激活；模型/nt覆盖/设备→non-torch。KPI 单行三态（对齐=日志实测、偏离=混合值标「预估」、无可锚定/无日志=纯预估）；面板混合链逐行标注「日志/预估/推算」；助手 `estimate`/`apply` 返回 `caliber: "mixed"|"estimate"` 同口径。改回与日志一致即恢复实测口径为主，「重置」回挂载预填（重新对齐）。长度/mml/mns/mnbt/前缀缓存不影响显存构成不触发偏离；block_size 触发偏离但不锚定任何组件（仅布局重算）。模型名支持去后缀模糊命中（`DeepSeek-V4-Flash-w8a8-mtp` → DeepSeek-V4-Flash），未命中时模型选择下方红字警告
- 数据桥：`PA.memory.apply(args)` 读取数据(显式参数 / Profiling 上下文)传输给计算器预填表单并执行 kvcache 分析,同步返回精简结果;`estimate` 只算不动表单
- 回归：`node test/kv-calculator/unit.mjs`（仓库根，不访问网络）；口径对齐判定另见 `node test/kv-calculator/log_caliber.mjs`

## 使用

```
直接双击 index.html(或拖入浏览器)。
无需任何服务器、无需联网、无需安装任何东西。
```

- **选择模型**:左栏「选择模型」先选 **模型** → 再选 **模型选择**(共 43 模型 / 7 家族,清单对齐 kvcache.ai 中引擎可准确计算的架构),选完自动填入参考部署默认
  - **DeepSeek(5)**:V4-Pro、V4-Flash、V3.2、V3、R1
  - **GLM(3)**:GLM-5.2、GLM-5.1、GLM-5
  - **Kimi(3)**:K2.6、K2.5、K2(~1T MLA MoE)
  - **MiniMax(4)**:M2.7、M2.5、M2.1、M2(230B GQA MoE)
  - **Qwen(24)**:3.8-2.4T-A95B;3.6-35B-A3B、3.6-27B;3.5-397B-A17B、122B-A10B、35B-A3B、27B、9B、4B、2B、0.8B;3-235B-A22B、32B、30B-A3B、14B、8B、4B、1.7B、0.6B;2.5-72B、Coder-32B、32B、14B、7B
  - **Llama(3)**:3.3-70B、3.1-70B、3.1-8B(dense GQA)
  - **Cohere(1)**:Command-R-V01(35B MHA)
  - config 均为官方 ModelScope 拉取并离线内置(`tools/model_configs/`);Kimi 系列的 mla override 与 Qwen3.8/MiniMax 参数量由工具级扩展补齐(结构可推导,见 build_presets.py 注释);kvcache.ai 有但引擎不兼容的架构(Kimi-K3/GLM-5.3 KDA、MiniMax-M3 MSA、Gemma/Cohere-A/MiMo 混合 SWA 等)未收录
- **量化格式**:下拉选择 bf16 / w8a8 / w4a8 / fp8,与模型解耦
- 选完模型自动填入参考部署默认(设备/卡数/长度/TP/launch 参数/MTP/c8 开关),**改任意参数即重算**
- **并行字段(TP/DP/EP/PP)相互独立、无自动联动**:改任何一个(含卡数/设备)都不反推其它字段;值与卡数或彼此不自洽时计算报错提醒——TP 须整除 world_size、PP 须整除 world÷TP、DP×TP×PP 须等于 world_size、EP 须整除 DP×TP。空值走引擎缺省:TP=world、PP=1、DP=world÷TP÷PP、EP=TP×DP;EP=0 表示无专家并行(专家按 TP 切分)。导入数据(Profiling/查询层)同样原样回填、不派生不纠错
- **自定义模型**:展开「自定义模型 config.json」,粘贴或上传任意 HF config.json(覆盖所选模型结构)
- **并行组合对比**:勾选 TP 候选(自动取 world_size 因子,A3 双 die 自动 ×2),逐组合全链路评估
- 主题:嵌入平台时跟随壳的深浅切换(iframe `?theme=` + `pae-theme` 消息),独立打开跟随系统(`data-theme="auto"`),页内不提供切换
- 「重置」:有工作台挂载的 Profiling 时回到挂载预填状态(模型/DP/TP/EP),否则回到当前模型的参考默认

## 结果视图

| 区块 | 内容 |
|---|---|
| KPI 计算器 | 可用 KV(GiB)/ KV 池 tokens / 每 token KV / block_size / 每请求 blocks / 三口径并发（KV Cache Memory/Size 单行三态：对齐=日志实测、偏离=混合值标「预估」、无日志=预估） |
| 权重分片 | 组件 / 全量权重 / 分片规则 / 每卡权重(全量列由规则推导:÷EP/÷TP×N、复制×1) |
| KV Cache Memory 估算 | 显存构成环形图(扇区/图例 hover 双向联动:悬停扇区上浮凸显、其余退隐)+ 显存预算链表格(HBM → −OS → ×util → −权重/激活/non-torch → 可用 KV)+ KV 估算明细(每请求内存典型/@mml、池容量、并发) |
| 命中率×并发曲线 | 11 档前缀命中率扫描,hover 看共享前缀 blocks / 私有长度 / 每请求 blocks |
| 预估明细 | Per Token Size 预估（逐架构公式代入：V4 层元组页/GLM full+shared 页/GQA 公式，含 c8/页对齐口径） |
| Deploy Config | 当前表单状态反向生成 deploy-config.md(基本参数 + vllm serve 命令),一键复制可回灌 kv-cache-analyse 工作流 |

## 计算 JS 引擎 vs Python 引擎:golden 对拍

公式以 [kv-cache-analyse](../kv-cache-analyse) 的 Python 引擎为准,JS 为逐函数对译,**11 个 golden case + 7 个合成边界 case 逐字段位级对拍(strict 模式零容差)**,含 profile 中间层 fixture。对拍覆盖三个架构分支(V4 结构 / GLM-DSA 结构 / GQA 单常数)、A3 双 die、A5(950PR/DT)、A5+c8 拒绝路径、hybrid 缺维度回退、marketed fallback。

```bash
# 对拍 + 单测(需 Node ≥ 18;--src 指向源仓库)
node ../../test/kv-calculator/golden.mjs --src D:/work/auto_tune/kv-cache-analyse
node ../../test/kv-calculator/unit.mjs

# 一键
npm test
```

对拍含 contentHash 时效检查:源仓库 golden 输入/references 更新后,测试会提示重跑构建。

## 重新生成内置数据

模型库与数据表由构建脚本从源仓库(只读)生成:

```bash
D:/anaconda3/python tools/build_presets.py [--src D:/work/auto_tune/kv-cache-analyse] [--only presets|data|fixtures|all]
```

产物:`js/models.js`(模型库:family → 干净名模型 + config + 参考部署默认)、`js/presets.js`(11 golden case,对拍测试用)、`js/engine/data.js`(memory_defaults + model_params_b)、`tests/fixtures/`(对拍 fixture)。源仓库 golden 变更后必须重跑。

**模型默认值口径**:每个模型的参考默认(设备/卡数/长度/launch 参数/spec/c8/prefix)取自其 config 在源仓库 golden 中的第一个部署 case,选中模型即复现该参考部署的数字(已验证 4 模型权重/可用 KV/并发与 golden 位级一致;GLM-5.2 的 per_request_kv_gb 审计字段因 mla override 表键带量化后缀而与原名口径略有差异,核心指标不受影响)。

## 口径说明(摘要)

- HBM 按 GiB=2^30;预算名义链 `(npu_hbm − os_reserved) × gpu_memory_utilization`,按 die/rank 口径(A3 每卡 2 die)
- 可用 KV = vLLM 预算 − 权重/每rank − 峰值激活 − non-torch;per-rank,不 × TP(MLA 复制、GQA 按 kv_heads/tp 分片)
- 并发三口径:vLLM(admission)、typical(实际占用)、memory(保守下界);有效并发扫描不与 max_num_seqs 取 min(仅提示)
- 结果为容量估算,实际部署以 vLLM 启动日志为准

## 目录结构

```
index.html            入口(经典 script 引入,无模块/无 CDN)
assets/style.css      主题(浅/深双模式,CSS 变量)
js/engine/            计算引擎(与 Python 逐函数对译,零 DOM,Node 可 require)
js/models.js          【生成】模型库(family → 模型,干净名,8 模型)
js/views/             KPI / 瀑布图 / 并发曲线 / 组合表 / 结构分解
js/app.js             表单编排(级联选择/重算)
js/log_caliber.js     日志口径对齐判定(纯函数,零 DOM,Node 可 require)
tools/build_presets.py 构建脚本(读源仓库,只读)
tools/model_configs/  额外模型的官方 config(ModelScope 拉取,离线内置)
../../test/kv-calculator/golden.mjs  golden 对拍(29 case,strict 零容差)
../../test/kv-calculator/unit.mjs    纯函数单测
../../test/kv-calculator/log_caliber.mjs  口径对齐判定单测
```

## 维护纪律

- **改任何公式 → 必须重跑 `node ../../test/kv-calculator/golden.mjs`**(对拍即 golden 回归)
- 引擎输出 JSON 保持 Python 的 snake_case 字段名(对拍零转换);只有 UI 层用驼峰
- 图表配色/规范遵循 dataviz 方法(slot1 蓝 #2a78d6/#3987e5,扣减项 muted,数值标签用文本色)
