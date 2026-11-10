# KV Cache 容量计算器(昇腾 NPU)

类似 [kvcache.ai KV cache size calculator](https://kvcache.ai/tools/kv-cache-size-calculator/) 的纯静态网页工具,计算引擎移植自 [kv-cache-analyse](../kv-cache-analyse)(vLLM-Ascend 结构推导口径)。**零依赖、零构建、离线可用**——双击 `index.html` 即可运行。

- 嵌入：`/kv-calculator/?embed=1&theme=light|dark`
- 助手：`frontend/query/kv_calculator.js` → `PA.query.get('memory')`（`get_context` / `estimate` / `apply`）
- 联动：父页 `postMessage({ type: 'pae-memory-init', action: 'refresh'|'cleared', …Profiling 非日志字段 })`，页内 `refreshPrefill` 预填表单
- **数据来源标注**：「选择模型」下一行状态 chips——挂载服务化日志或 Profiling 时显示对应来源，未挂载时显示 `模型参考默认`；只用于说明参数从哪来
- **服务化日志 / Profiling 预填**：唯一作用是把日志里的参数（模型名、TP/DP/PP/EP、mml/mns/mnbt/util/block_size/spec/async 等）填进表单当默认值
  - 模型名只在当前模型白名单内匹配（含去量化/MTP 后缀的模糊命中），未命中则保持当前选择并在提示行标警告
  - 日志里的显存实测字段（`kv_avail_gib` / `weights_gb` / `mem_lines` / `kv_tokens` 等）**不参与任何计算**；页面数字与不挂日志时完全一致（同一套预算链与 KPI）
- 数据桥：`PA.memory.apply(args)` 读取数据(显式参数 / Profiling 上下文)传输给计算器预填表单并执行 kvcache 分析,同步返回精简结果;`estimate` 只算不动表单
- 回归：`node test/kv-calculator/unit.mjs`（仓库根，不访问网络）

## 使用

```
直接双击 index.html(或拖入浏览器)。
无需任何服务器、无需联网、无需安装任何东西。
```

- **选择模型**:左栏「选择模型」先选 **模型家族** → 再选 **模型**,选完自动填入参考部署默认
  - **当前只展示 DeepSeek-V4 五档**:`DeepSeek-V4-Flash`、`DeepSeek-V4-Flash-0731`、`DeepSeek-V4-Pro`、`DeepSeek-V4-Pro-0813`、`DeepSeek-V4.1-Flash-1017`(白名单在 `js/app.js` 的 `MODEL_WHITELIST`;两个 `-0731/-0813` 官方变体由 `installOfficialVariants()` 运行时从基础条目克隆派生)
    - `DeepSeek-V4.1-Flash-1017` 使用独立 `layout_v41`：40 层、384 experts、hidden 5120、compress_ratios 0/1/2、kv_source `[2,8,14,20]`、4 个 layer tuple、A5 packed cache；默认部署为 950DT · DP8/TP1/EP8 · util 0.60 · mml 500,000 · mns 80 · spec 5。权重/KV/并发锚点来自 2026-11 实测（46.97 GiB、KV 2.85 GiB、steady 137、transient 129、admission 856、38/rank）。并发口径 `conc(p)=1+⌊(num_blocks−required(p)−shared(p))/avg(steady,transient)⌋`，命中率扫描按私有长度重算 required/steady/transient、共享前缀只占一份块（p=0 与单点口径一致）。
    - `DeepSeek-V4-Flash-0731` 的默认值取**集群实测部署**(`run_dsv4flash_0731.sh`):w8a8 · A2 · TP8/EP8 · `max_num_seqs 64` · block 128 · **DSpark spec 7** · 前缀缓存统一按开启计算（实测脚本是 `--no-enable-prefix-caching`）(`max_model_len` 统一默认取 config 的 `max_position_embeddings` = 1,048,576,实测脚本的 755,200 需手动填);config 按真实 checkpoint 打了补丁——`compress_ratios` 44 → 46 条(43 主层 + **3 个 draft 层**,`dspark_target_layer_ids [40,41,42]`、`dspark_markov_rank 256`、`dspark_block_size 5`),峰值激活用实测 1.45 GiB
    - `DeepSeek-V4-Pro-0813` 仍是官方 MXFP8/MXFP4 口径(fp4+fp8 · 950PR),**参数待核**
    - `js/models.js` 里其余 41 个模型仍在,把族名/模型加进白名单即可放开

  - config 均为官方 ModelScope 拉取并离线内置(`tools/model_configs/`);kvcache.ai 有但引擎不兼容的架构(Kimi-K3/GLM-5.3 KDA、MiniMax-M3 MSA、Gemma/Cohere-A/MiMo 混合 SWA 等)未收录
- **量化格式**:bf16 / w8a8 / w4a8 / fp8 / **fp4**（官方 DSV4 混合权重用「量化格式 fp8 + 专家量化 fp4」表达），与模型解耦
  - **专家量化**:默认「跟随量化格式」；可显式选 fp4 / fp8 / w8a8。不设置时不做任何隐式推断（不读 config 的 `expert_dtype`）
  - **设备门禁**：FP8 / FP4（含混合）仅 **950PR / 950DT** 支持；选 A2 / A3 时这三个选项自动置灰，当前值无效会回退到 `w8a8`（引擎侧也会抛错，避免 API 绕过）
  - **字节口径**：bf16 = 2、w8a8 / fp8 = 1、w4a8 / fp4 = 0.5（fp4 结构推导用 0.537 = 4bit + 1/32 scale + padding；引擎 API 仍兼容 `fp4+fp8` 的 0.5125 混合口径）
  - **权重表口径**：w8a8 / fp8 / w4a8 / fp4 / fp4+fp8 / bf16 **全部走同一套逐模块结构推导**（模块 / 计算式 / 全模型 B / 分片 / 每卡 B），不再有 marketed 回退表
- **DP>1 的并发口径**：`max_num_seqs` 是每个 DP engine 的槽位；`Max Concurrency`、`max_concurrency_memory`、前缀命中率曲线的 `effective_concurrency` 现在都按 `Σ DP` 展示（`kpi.js` 用 `effective_concurrency.max_num_seqs = mns × DP` 封顶）。DP=1 时数值不变。
- **KV Cache Memory(手动指定,GiB/卡)**:标签带 `(GiB)` 单位;填值后**跳过预算链**,每卡可用 KV 直接取该值(等价 vLLM 的 `--kv-cache-memory`);留空 = 按 `(HBM − OS) × util − 权重 − 激活 − non-torch` 推导。PP 部署时该值应用到每个 stage。填值后 KV Cache Memory 面板改为「手动指定」口径
- **默认值**:`gpu_memory_utilization` 固定默认 **0.9**;`max_model_len` 默认取模型 config.json 的 **`max_position_embeddings`**(DSV4 系列 = 1,048,576),都可在表单里改
- **请求方式 / thinking**:两下拉合成模板 token 增量(只对 DSV4 模板成立)
  - 请求方式 `chat` + thinking `开`:`/v1/chat/completions` 默认行为,`+83` token = 1 BOS + 79 提示词 + 3 特殊 token
  - 请求方式 `chat` + thinking `关`:`enable_thinking=false`,只加 BOS + 两个角色标记 + `</think>`,`+4` token
  - 请求方式 `非 chat`:`/v1/completions`,不走模板,`+0`(此时 thinking 下拉自动置灰)
  - 增量加在「输入长度」上再送进引擎(每请求 blocks / steady 页数 / 并发都跟着变)。取值依据:在 vllm-ascend v0.30.0 + DeepSeek-V4 容器里渲染空内容得到的固定 token 数,与用户内容无关
  - UI 自己会把增量折算进 `input_len`;走引擎 API 时也可以传**原始** `input_len` + `chat_template`(`chat-thinking` = +83、`chat-no-thinking` = +4、`none` = 0),由引擎统一补。transient 的 `min(prompt, async_depth×mnbts)` 在 +83 后仍会被 `2×8192=16,384` 封顶,所以 T 不变;+83 只抬高稳态的 L′
- **spec 方式 / spec tokens**（同一行）：`不开 spec` / `MTP` / `DSpark` 三选一，右侧 spec tokens 是**投机 token 数**（`num_speculative_tokens`）；DSpark 的 **draft 层数由 checkpoint 决定**（0731 = 3 层），不来自这个输入框
  - `不开 spec`：不发投机旗标，spec tokens 输入框置灰（值按 0 送引擎）；draft 层既不计权重也不建 KV
  - `MTP`：deploy config 输出 `--speculative-config '{"num_speculative_tokens": N, "method": "mtp"}'`
  - `DSpark`：deploy config 输出 `--speculative-config '{"method": "dspark", "num_speculative_tokens": N, "enforce_eager": true}'`（与官方 0731 脚本一致；`dspark_block_size` 是模型 config 字段，不是 CLI 参数）
- 选完模型自动填入参考部署默认(设备/卡数/长度/TP/launch 参数/spec 方式与 token 数/c8 开关),**改任意参数即重算**
- **DSA CP / 权重分片口径**：`DSA CP` 默认「开」= `wq_b` 走 ReplicatedLinear、TP 复制（DSV4 的 vLLM 默认）；选「关」= `wq_b` 走 ColumnParallel、按 TP 切分，权重分片表对应行显示 `÷tensor_parallel_size(N)`，deploy config 输出 `--additional-config '{"enable_dsa_cp": false}'`。其余口径：`wq_a/wkv/router gate/compressor/indexer/shared experts` 恒复制（全量）；`wo_a/wo_b`、`embed`、`lm_head` 恒 ÷TP；`routed experts` ÷EP；MXFP4/MXFP8 的 MTP/DSpark 混合；DP 每组复制一整套（每卡不变，整机 ×DP）；PP 按 stage 切片后取 binding stage 展示。DeepSeek-V4.1-Flash-1017 走 `layout_v41`：`wq_b`/`wo_a`/`wo_b`、DSpark 的 `wq_b`/`wo_a`/`wo_b`、`embed` 按 TP 切；`wq_a`/`wkv`（`fused_wqa_wkv` 是 ReplicatedLinear/`disable_tp`）、`compressor`（同样 `disable_tp`）、`indexer`、`shared/gate/hc/norms` 复制；`routed experts` 与 `DSpark routed` ÷EP；`engram` 走 host（依据 vLLM `models/deepseek_v41/attention.py` 与 checkpoint header 逐模块字节）
- **prefix caching**：表单不再提供开关，统一按**开启**计算（deploy config 输出 `--enable-prefix-caching`；服务化日志里的前缀缓存状态只作为信息，不再回填表单）
- **并行字段(TP/DP/EP/PP)相互独立、无自动联动**:改任何一个(含卡数/设备)都不反推其它字段;值与卡数或彼此不自洽时计算报错提醒——TP 须整除 world_size、PP 须整除 world÷TP、DP×TP×PP 须等于 world_size、EP 须整除 DP×TP。空值走引擎缺省:TP=world、PP=1、DP=world÷TP÷PP、EP=TP×DP;EP=0 表示无专家并行(专家按 TP 切分)。导入数据(Profiling/查询层)同样原样回填、不派生不纠错
- **自定义模型**:展开「自定义模型 config.json」,粘贴或上传任意 HF config.json(覆盖所选模型结构)
- **并行组合对比**:勾选 TP 候选(自动取 world_size 因子,A3 双 die 自动 ×2),逐组合全链路评估
- 主题:嵌入平台时跟随壳的深浅切换(iframe `?theme=` + `pae-theme` 消息),独立打开跟随系统(`data-theme="auto"`),页内不提供切换
- 「重置」:有工作台挂载的 Profiling 时回到挂载预填状态(模型/DP/TP/EP),否则回到当前模型的参考默认

## 结果视图

| 区块 | 内容 |
|---|---|
| KPI 计算器 | **显示四个指标**:KV Cache Memory / Max Concurrency / Per Token Size / **KV Cache Size**（池 token 数 = 准入并发 × max_model_len，与 vLLM 日志同一口径）。每卡权重的明细保留在「权重分片」面板，KPI 不再单列 |
| 权重分片 | 组件 / 全量权重 / 分片规则 / 每卡权重(全量列由规则推导:÷EP/÷TP×N、复制×1) |
| KV Cache Memory 估算 | 显存构成环形图(扇区/图例 hover 双向联动:悬停扇区上浮凸显、其余退隐)+ 显存预算链表格(HBM → −OS → ×util → −权重/激活/non-torch → 可用 KV)+ KV 估算明细(每请求内存典型/@mml、池容量、并发) |
| 命中率×并发曲线 | 11 档前缀命中率扫描,hover 看共享前缀 blocks / 私有长度 / 每请求 blocks |
| 预估明细 | Per Token Size 预估（逐架构公式代入：V4 层元组页/GLM full+shared 页/GQA 公式，含 c8/页对齐口径） |
| KV Cache Size 预估 | 独立面板：`num_gpu_blocks → 每请求准入块数 → 准入并发 → 准入并发 × max_model_len`，与 vLLM 日志同口径（KPI 的 KV Cache Size 同源） |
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
- **V4 层元组(含 DSpark)**:`num_layer_tuples = 主层桶 gcd + draft 层数`。gcd 只拿**主层**的 `compress_ratios` 算——checkpoint 尾部多出的 draft 行(ratio 0)若参与 gcd，0731 的 22 会被推到 23，层元组 25 就错算成 24(pool 每 block 少 1/25、num_blocks 多 4%)。draft 层数 = `compress_ratios.length − num_hidden_layers`(普通 MTP 1 条、0731 DSpark 3 条)，spec 关闭时为 0
- **DSpark 权重**:draft 复用 target 层(`dspark_target_layer_ids`)的 MoE，新增的是 1 个 MTP 整层 + 3 层 attention(复制)+ `main_proj`(复制、量化)+ markov head(`markov_w1` BF16 / `markov_w2` 量化，**不切 TP**)+ 独立 embed/lm_head(÷TP)
- **V4 稳态(源码口径)**:逐组 `held = cdiv(L + 2·spec, bs) − ⌊(L − f − window)/bs⌋`(full-history 组不回收)。分配 token 是 `L+2spec`：`need=(L−1)+(1+spec)+spec`（decode pad 的 `num_new_tokens=1+spec` 已含 draft，lookahead 又加一遍）。`f=num_in_flight_tokens` 典型 `1+spec`(一个 batch 在飞；950DT 实测 f=6，977/977 decode 样本)，峰值 `2×(1+spec)`。不再使用 `base + draftReserve` 的经验项
- **V4 并发口径(以桌面推导文档为准)**:`transient = Σ_g ⌈min(prompt, async_depth × mnbts) / 组 block_size⌉`(6 组、每请求),`conc = 1 + ⌊(num_blocks − transient − shared(p)) / steady(L')⌋`(+1 = 正在 prefill 的请求)。命中率扫描里 `transient` 不随 p 下降(保守);最高是 `max_num_seqs` 封顶前的值。**golden 对拍**里 DSV4 的这些并发字段已按口径分歧跳过(源仓库 Python 仍是 v0.23 池级公式),由 `test/kv-calculator/v4_formula.mjs` 单独锁定
- **与实测的已知偏差**:名义预算链与 vLLM profiling 的实测可用 KV 相差约 1%。2026-10-30 实测(V4-Flash/w8a8/A2/TP8/EP8/16k+1k):权重 38.56 GiB、num_gpu_blocks 17,799、chat 模板下并发 37、裸 prompt 峰值 38、per token 26,542 B。本页默认(自动预算,可用 KV 14.27)给 39;把「KV Cache Memory」填 **14.08** 后即与实测一致:chat 模板 37、裸 prompt 38
- **2026-11-02 实测(V4-Flash-**0731**/w8a8/A2/TP8/EP8 · block 128 · mml 755,200 · DSpark spec 7 · 16k+1k)**:权重 39.13 GiB、可用 KV 13.77、`num_gpu_blocks 4,002`、层元组 25(pool 3,692,800 B)、per token 28,850 B、**Running 24**、准入 0.92x / KV Cache Size 694,943。实测每请求稳态占块 50~52(4 个 decode 请求 ≈ 204 块、24 并发时 30.0% × 4,002 = 1,200 块)，模型按 vLLM 源码口径算 52(held=cdiv(L+2spec)−floor((L−f−window)/bs))。本页在「KV Cache Memory」填 **13.77** 时给出 num_blocks 4,003、**并发 23**(实测 Running 24，−4.2%)、KV Cache Size 695,117。自动预算(名义链 54.45)给 13.34 / 3,878 / 并发 20

- **2026-11-03 实测(V4-Flash-**0731**/fp8+FP4 experts/4×950DT/TP4/EP4 · block 32 · mml 1,048,576 · mnbts 16,384 · mns 256 · DSpark spec 5 · 16k+1k)**:权重 **42.67 GiB/卡**、可用 KV **34.005**、`num_gpu_blocks 61,674`、层元组 25、pool **592,000 B**、transient **13,515**、Running 峰值 **234**(Waiting 22 / KV usage 96.7%)、KV Cache Size 1,840,501。本页选 950DT + fp8 + expert auto(fp4)时给出相同链路(42.69 / 33.99 / 61,644 / 13,515 / 并发 239,均 ≤5%)

- **2026-11-04 修正口径**(对应 `v4_formula.mjs` 61 断言):
  - **A5 页表**:`get_dsv4_block_sizes()` 的 compressed 表修正为 `[4224, 19456]/[8448, 38912]/[16896, 77824]`(旧值 20,480 偏大);新增 **A5_BF16** 表(`[4224, 32768]…`)。V4 的 main/SWA/状态页直接取 `pad2`、indexer 取 `pad1`,不再用 `block×head_dim×2` 反推。UI 新增「KV 缓存精度」(auto/fp8/bf16)
  - **量化权重**:结构模型扩展为逐模块 dtype——`fp8`、`w8a8`、`fp4`(0.537 B/param = 4bit + 1/32 scale + padding)；`fp4+fp8` 混合仍由引擎 API 支持(attn=fp8、experts=fp4)，但 UI 不再提供该选项。**专家量化不设置 = 与量化格式相同**，不再隐式读取 `config.expert_dtype`；0731 官方 checkpoint 需显式选「专家量化 fp4」
  - **芯片内存**:950DT 使用可见 HBM **91.75 GiB**(OS 0)、V4 峰值激活 **2.89**、non-torch **3.01**;A2/A3 仍走名义链 `(64−3.5)×0.9`
  - **并发**:稳态按源码 `cdiv(L+2spec, bs) − ⌊(L−f−window)/bs⌋`，`f=1+spec` 典型（950DT 实测 f=6，977/977 decode 样本；峰值 12）。950DT 0731 spec5 → S=202，`conc = 1 + ⌊(N−T)/S⌋` 给 **239**（实测 234，+2.1%；实测峰值对应 decode 中段 S≈197）。A2 37 配置（spec3，f=4）→ S=181、并发 36（实测 37，−2.7%）。`effective_concurrency` 统一 `min(max_num_seqs, …)` 并截断负值
  - **数据位置提醒**:`js/engine/data.js` 头部仍写「生成」,本轮新增的 `device_visible_hbm_gb` / `v4_*_by_device` 是手工补的;重跑 `tools/build_presets.py` 前需要把这三张表同步进生成器,否则会被覆盖

- 结果为容量估算,实际部署以 vLLM 启动日志为准

## 目录结构

```
index.html            入口(经典 script 引入,无模块/无 CDN)
assets/style.css      主题(浅/深双模式,CSS 变量)
js/engine/            计算引擎(与 Python 逐函数对译,零 DOM,Node 可 require)
js/models.js          【生成】模型库(family → 模型,干净名,8 模型)
js/views/             KPI / 瀑布图 / 并发曲线 / 组合表 / 结构分解
js/app.js             表单编排(级联选择/重算)
tools/build_presets.py 构建脚本(读源仓库,只读)
tools/model_configs/  额外模型的官方 config(ModelScope 拉取,离线内置)
../../test/kv-calculator/golden.mjs  golden 对拍(29 case,strict 零容差)
../../test/kv-calculator/unit.mjs    纯函数单测
```

## 维护纪律

- **改任何公式 → 必须重跑 `node ../../test/kv-calculator/golden.mjs`**(对拍即 golden 回归)
- 引擎输出 JSON 保持 Python 的 snake_case 字段名(对拍零转换);只有 UI 层用驼峰
- 图表配色/规范遵循 dataviz 方法(slot1 蓝 #2a78d6/#3987e5,扣减项 muted,数值标签用文本色)
