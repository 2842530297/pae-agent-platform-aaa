# vllm-ascend 请求调度可视化平台

平台页：`/vllm-scheduler/?embed=1`，侧栏 hash `#vllm-scheduler`。助手经 `PA.query.get('scheduler')` 读数。也可单独打开本目录 `index.html`。

基于 **vLLM V1 统一调度语义**（昇腾平台约束）的请求调度 what-if 仿真平台。
面向昇腾 NPU 性能测试场景：导入服务化日志与 aisbench 请求分布图后，调节 vllm-ascend
服务化参数，实时观察请求分布 / 调度行为的变化，以及 **TTFT、TPOT 如何优化或劣化**，
指导性能优化。

## 使用方法

**无需安装、无需联网**：直接双击 `index.html` 用浏览器打开（Chrome / Edge 均可，
纯前端实现，file:// 离线可用）。

```
可视化平台/
├── index.html        # 入口（双击打开）
├── demo-data.js      # 内置示例数据（来自真实 aisbench 分布图）
├── js/
│   ├── parser.js     # 输入解析：aisbench Plotly HTML + 服务化日志
│   ├── engine.js     # 调度仿真引擎（V1 统一调度语义）
│   ├── charts.js     # Canvas 图表原语
│   └── app.js        # 主逻辑：状态 / 面板 / 交互 / 渲染
└── tools/            # Node 调试工具与回归测试（详见下文）
```

## 工作流

1. **导入数据**（四个独立导入框）
   - **导入服务化日志**（拖放或点击，`.log` / `.txt` 等任意文本）：支持两种日志形态——
     `non-default args: {...}` 启动参数字典（Python repr 格式，含嵌套 dict 与
     `KVTransferConfig(...)` 等对象构造）与逐行 `key=value`（config.py 打印）。
     自动识别 `max_num_batched_tokens`、`max_num_seqs`、`max_model_len`、
     `block_size`、`enable_prefix_caching`、`# NPU KV cache size`、
     `long_prefill_token_threshold`、`gpu_memory_utilization`、模型名与部署形态
     （TP×PP×节点、量化）与**启动时刻**（时间戳行），填入左侧参数面板并作为**基准徽标**；
     同时统计日志中 `Running / Waiting` 峰值。两种形态并存时以
     non-default args 为权威（它就是实际生效的非默认参数）。
   - **导入 aisbench 请求分布图**（`.html`）：解析 Plotly 分布图中每请求的到达时间 /
     TTFT / Decode 时长与并发曲线，作为仿真负载（观测基准）。内置两个真实示例：
     plot_128（8124 请求 · 并发 960 · 无排队）与 plot_2（2000 请求 · 并发 1024 · 重排队）。
   - **导入 aisbench 实测结果**（`.md` / `.txt` / `.log` / `.csv` 文本）：提取压测聚合统计
     → 右侧「**aisbench 测试结果**」面板。支持四种形态：
     - **aisbench.log 打屏 box 表**（│ 分隔 + ╒╞╘ 边框，"Performance Results of task:"
       之后的 Performance Parameters 表与 Common Metric 表首尾相接）：E2EL / TTFT /
       TPOT / ITL / InputTokens / OutputTokens / OutputTokenThroughput ×
       Average / Min / Max / Median / P75 / P90 / P99 / N；
     - **aisbench 汇总表**（转置表，与 aisbench 原始输出同构）：表头 = 指标列
       （E2E / TPOT / InputTokens / OutputTokens / OutputTokenThroughput 及
       Benchmark Duration / Total Requests / Request Throughput / 各类 Token
       Throughput 等 Common Metrics），首列 = 统计量（Average / Min / Median /
       P75 / P90 / P99 / value）；
     - **常规 markdown 表格**：`| TTFT(s) | 0.76 | 0.72 | … |`（表头含 mean/P50/…）；
     - **键值行**：`TTFT mean=0.76 p50=0.72 …` / `Throughput: 2150.45 token/s`。
     **自动锚定**：含实测 TPOT → 锚定步时（消除观测无法确定的自由度假设）；含实测
     Input / Output Tokens → 直接锚定 ISL / OSL（替代业务负载假设，重新标定）；含
     request rate → 锚定 Request Rate（= 用户配置 rr；闭环压测 rr=0 表示客户端不限速，
     **如实取 0**，不用实测 QPS / Request Throughput 冒充——配置速率与实测吞吐是两个
     概念；无 rr 字段的形态如汇总表 / markdown 表格不锚定）。
     图片格式无法提取数值（纯前端离线、无 OCR），导入时明确报错提示。
   - **导入多工况历史（工况库）**（多选：`aisbench_result.csv` + 各轮服务化启动日志）：
     客户端按时间累积的历史压测轮次表（CSV，每行一轮：时刻 / 并发 / 请求数 / ISL /
     OSL / TTFT / TPOT）+ 服务化启动日志给出的「启动时刻 → (mnbt, mns) 配置」时间轴。
     CSV 行按时间归属到配置，每行成为一个工况观测点；图片跳过。面板给出逐轮状态：
     **无归属**（早于首个服务启动）/ **异负载**（ISL/OSL 偏离当前锚 >10%，如 8k1k
     测试混入）/ **基准同轮**（n、cc、TPOT 与主导入实测匹配——与基准工况重复，跳过），
     其余默认勾选参与联合校准（mnbt / mns 归属值可逐行手工修正）。**同轮校验**：
     分布图请求数 ≠ 实测 Total Requests 时顶部警示「非同轮」（分布图与实测结果
     来自不同轮次，对比口径不一致——真实数据常见，如实提示而非掩盖）。
   - **清除**：每个导入框在导入成功后显示「已导入：文件名」标记与右上角 **✕ 清除**
     按钮，点击回到该框的未导入状态（不影响另外三框）：
     - 清除服务化日志 → 参数基准失效（徽标回「未导入」），服务化 / 高级参数回建议值；
     - 清除请求分布图 → 移除下拉中全部导入数据集，正在看导入数据集时回第一个内置示例；
     - 清除实测结果 → 「aisbench 测试结果」面板回占位，本次导入锚定的参数回默认假设
       （TPOT 锚回自动 · ISL 回 3500 · OSL 回自动 · Request Rate 回数据集 λ ·
       Max Concurrency 回观测 C0 · Request Num 回全部）并重新标定；
       指标卡的「vs 实测」对比行随之移除（回观测参照）；
     - 清除工况库 → 多工况校准结果作废（回退单工况校准），面板隐藏。
       清除实测结果同样使联合校准失效（基准工况观测目标没了）。
     清除失败 / 未识别的导入不会出现按钮（未改变任何状态）。
2. **核对工作负载假设**（面板底部，可折叠）：ISL 变异系数、TPOT 锚（默认自动 =
   TTFT P50 × 0.5，文本导入实测 TPOT 后自动填入）、步时固定开销占比。
   面板显示步时模型（F + P_dec×decode + P_pre×prefill）与标定自检；导入含
   TTFT/TPOT 的实测结果后自动做**速度模型校准**（基准复现 TTFT/TPOT，见下文），
   并显示校准状态行。导入工况库后可点「**联合校准（多工况）**」升级为四参数
   联合拟合（见下文「多工况联合校准」）。
3. **调节参数**：修改任意参数后 400ms 自动重仿真（ISL/OSL/工作负载假设触发重标定）；
   左侧出现 ⚠ 警示（如 mnbt 小于 ISL 将停滞）、顶部出现红色告警条（仿真停滞 /
   队列不收敛）时按提示调整。
4. **对比基线**：调参前点「设为基线」，之后每次修改都能在指标卡上看到
   绿色 ▼/▲（改善）或红色（劣化）的百分比变化，并发图叠加基线曲线。

## 界面布局

```
┌──────────────────────────────────────────────────────────────┐
│  数据导入（4 个独立框：服务化日志 + aisbench 请求分布图           │
│           + aisbench 实测结果 + 多工况历史（工况库），             │
│           拖放/点击 · 导入后各带 ✕ 清除）                        │
├──────────────┬───────────────────────────────────────────────┤
│ ▢ 测试参数配置 │  仿真结果指标（单行 8 卡：TTFT/TPOT/E2EL/输出吞吐   │
│  ISL / OSL   │    ——四张关键指标高亮—— + 总时长                    │
│  Request Rate│    + 完成/抢占/仿真耗时；卡片右上基线Δ/实测Δ 徽章    │
│  Max Concurr.│    （红=增长▲ 绿=降低▼ 灰=持平≈，五卡统一）         │
│  Request Num │  ┌ 请求分布图数据 ────┐┌ aisbench 测试结果 ───┐ │
│  Arrival Mode│  │ 总体小格 + 分位数  ││ Performance          │ │
│  Arrival Mode│  │ 矩阵表(E2EL 口径) ││ Parameters 同构表    │ │
│ ▢ 服务化参数   │  │ + TPOT/OSL 来源   ││ + Common Metrics 总体│ │
│  max-num-    │  └───────────────────┘│ + 实测锚定徽标        │ │
│  batched-    │  多工况联合校准（工况库导入后显示：工况表+拟合）   │
│  tokens …    │  请求时间线 Gantt（与 aisbench 原图同向：        │
│ ▢ 高级参数/    │    X = Relative Time(s)，Y = Request Index，   │
│ ▢ 工作负载假设 │    #0 在底部向上增大）                          │
│ ▢ 基线与显示  │    滚轮缩放 · 拖拽平移 · 双击复位 · 悬停详情      │
│               │  并发曲线（在途·客户端 / 运行·服务端 vs 观测）    │
│               │  每步 token 构成 · KV 使用率（横排）            │
│               │  TTFT 分布 · TPOT 分布（横排）                  │
└──────────────┴───────────────────────────────────────────────┘
```

左侧为灰底 + 白色圆角卡片的明显分区（▢ = 独立卡片，高级参数 / 工作负载假设可折叠），
每个模块标题栏右侧有「↺ 初始」模块复位按钮。

### 参数基准徽标

每个可调参数右上角有基准徽标，用于对比当前仿真值与基准值的偏差：

- **服务化参数**（`max-num-batched-tokens` / `max-num-seqs` / `max-model-len`）：
  基准来自**导入的服务化启动日志**。未导入日志时声明「基准 未导入」；
  导入后显示基准值，与当前值偏差 ≥0.5% 时以橙色标注（如「基准 8,192 · 当前 +75%」）。
  切换数据集时日志参数重新生效（日志是权威基准）。
- **测试参数**（ISL / OSL / Request Rate / Max Concurrency / Request Num）：
  默认基准来自**当前数据集实测值**（λ = 观测到达速率、C0 = 观测峰值并发），
  始终可用、只读展示。导入含对应字段的实测结果后，基准切换为实测值——
  ISL / OSL ← Input·Output Tokens Average，Request Rate ← **用户配置 rr**
  （闭环 rr=0 = 不限速，如实取 0，徽标显示「0（闭环不限速）」），Max Concurrency ←
  Max Concurrency（number of `-c`），Request Num ← Total Requests
  （number of dataset）。

### 测试参数配置区（客户端压测侧）

| 参数 | 含义 | 基准 |
|---|---|---|
| ISL 输入序列长度 | 平均输入 token 数（业务负载假设，修改后重新标定） | 实测 InputTokens Average |
| OSL 输出序列长度 | 平均输出 token 数；**空 = 自动**（按观测 Decode ÷ TPOT 逐请求推导），设定后输出等长 what-if | 实测 OutputTokens Average |
| Request Rate | 开环注入速率（req/s，均匀到达，间隔 1/rate）；闭环压测配置 rr=0 时如实显示 0（不限速，实际到达由 Max Concurrency 槽位语义决定） | 实测 rr（0 = 闭环不限速） |
| Max Concurrency | 压测客户端最大并发（aisbench `-c`/`batch_size` = 客户端在途信号量）· 并发图「在途」曲线以此值为界；调低/调高实测 C0 均生效：下调直接截断，上调按观测爬坡速率 λ_ramp 继续建并发（观测到达序列编码的是旧 -c 的完成反馈，直接回放会把上调封顶在 C0） | 实测 Max Concurrency |
| Request Num | 仿真请求总数（aisbench number of dataset / total requests）；**空 = 数据集全部**，填 N = 截断数据集前 N 个请求（小样本快速 what-if） | 实测 Total Requests |
| Arrival Mode | closed 闭环 / open 回放观测到达 / rate 速率驱动 | — |

交互约定：编辑 Request Rate 自动切换到 rate 模式；编辑 Max Concurrency
自动切回 closed 模式；下拉可显式切换。rate 模式下 λ/2 → TTFT/TPOT 均改善，
2λ → 过载排队（TTFT P90/P99 大幅恶化）。OSL 设定（如 128）→ E2E 大幅缩短，
用于回答「输出变短/等长时调度如何变化」类问题。

### 复位按钮

调参调乱后可分层恢复，**「初始值」= 当前数据集的默认配置**：

- **模块级**（各区块标题右侧「↺ 初始」）：
  - 测试参数配置 → rate=实测 λ、并发=实测 C0、Request Num 空（全部）、闭环模式、
    ISL=3500、OSL 自动（触发重标定）
  - vllm-ascend 服务化参数 → 已导入日志时回**日志基准值**，否则回建议参数
  - 高级参数 → KV=建议值、chunked 开、longTh=0、FCFS、前缀缓存 0.8
  - 工作负载假设 → CV=0.2、TPOT 自动、固定占比 0.5，并重新标定
- **全局**（页面右上角「↺ 恢复初始状态」）：上述全部 + 清除基线 + Gantt 回全视野；
  当前数据集与已导入的服务化日志保留（避免重复导入）。

### aisbench 请求分布图数据面板

导入（或选择内置）aisbench 分布图后，图表区第二块面板（左）列出**实测**关键指标，
作为后续修改服务化参数时的对比基准（表格化布局）。面板名「aisbench 请求分布图数据」
即其数据来源：全部数值由请求分布图解析得出：

- **总体**（横排小格）：请求总数、最大并发 C0（及平均并发）、总时长、到达速率 λ、压测模式
- **分位数矩阵表**：行 = TTFT / Decode / **E2EL**（指标名与 aisbench 打屏对齐：E2EL =
  单请求端到端总耗时 = TTFT + Decode 生成段），列 = **均值（高亮）** + P25 / P50 / P75 /
  P90 / P99；导入含实测 TPOT 的 aisbench 结果后追加「TPOT 每 token 间隔 (ms)·实测」行
  （= Decode ÷ (OutputTokens−1)，分布图不含 token 数、无法自算，仅实测可得）
- **TPOT / OSL**（来源感知）：未导入实测结果时为假设推导（TPOT 由锚假设默认自动 =
  TTFT P50 × 0.5；排队数据集按 OSL≈256 推导，OSL = Decode ÷ TPOT；测试参数区设定
  OSL 后为固定值）；导入含 TPOT / OutputTokens 的 aisbench 结果后标注「实测」；
  指标卡上 E2E / TTFT / 总时长的「观测 x」副标题即取自这里

### aisbench 测试结果面板

与 aisbench 请求分布图数据横向并排的独立面板，数据来源 =「导入 aisbench 实测结果」文本
（未导入时显示引导占位），排布与 aisbench.log 打屏同构（box 表原样复刻）：

- **Performance Parameters 表**（每请求分布）：行 = E2EL / TTFT / TPOT / ITL /
  Decode / 输入·输出 Tokens / 每请求输出吞吐（box 打屏导入时**保留原指标名**，
  如 InputTokens / OutputTokenThroughput；其他形态用中文标签），列 = **Average
  （高亮）** / Min / Max / Median / P75 / P90 / P99 / N（按导入内容自动出现的行）；
  **TTFT / TPOT 行的均值单元格高亮**（与关键吞吐小格同为对焦重点）
- **Common Metrics（总体）**小格：Benchmark Duration、Total / Failed / Success
  Requests、Concurrency / Max（平均并发 / 客户端最大并发）、Request Throughput、
  Total Input / Generated Tokens、Prefill / Input / **Output / Total Token
  Throughput**——四个吞吐小格 + Request Throughput **高亮**（压测结论核心指标）
- **实测锚定徽标**：导入内容含 TPOT / Input·Output Tokens / request rate /
  Max Concurrency / Total Requests 时自动锚定步时、ISL / OSL、Request Rate、
  Max Concurrency 与 Request Num（填入测试参数配置与工作负载假设区并重新
  标定）——即用实测 token 分布与压测配置替代默认负载假设（ISL=3500 等）。
  box/Common 表缺失时从日志尾部 python 汇总字典兜底（`'max_cc'` / `'total_req'`）

修改参数 → 400ms 自动重仿真 → 指标卡的仿真值与「观测」参照（及设基线后的 Δ）对比。

### 多工况联合校准面板（工况库）

导入多工况历史后，图表区出现「多工况校准」面板（工况表 + 联合校准按钮）。
单工况速度校准只有 TTFT/TPOT 两个观测目标，(F, pd) 拆分欠定、pp 视为常数——
离开基准工况做 what-if（调 mnbt / mns）误差放大。联合校准用 CSV 历史轮次的
多工况观测同时拟合**四个速度参数**：

- **拟合对象**：F（步时固定开销）、pd（decode 每 token 成本）、ppRef（基准 mnbt 下
  prefill 每 token 成本）、β（**pp(mnbt) 幂律批效应指数**：pp(mnbt) =
  ppRef×(refMnbt/mnbt)^β——mnbt 越大 prefill 每 token 越便宜，真实 2k2k 数据
  β≈0.23）。基准工况（主导入三件套的实测）+ 勾选的 CSV 工况一起进拟合；
- **稳健拟合**：第一遍修剪损失（每次评估剔掉最差 25% 残差再平均，退化轮不参与
  梯度）→ 按 20% 残差阈值剔除离群工况（退化轮 / 混轮，真实数据剔 4 个
  TPOT~90ms 轮）→ 第二遍在保留工况上精拟。基准工况永不剔除；工况数 <3 不剔；
  结构性失败工况（mnbt < ISL 停滞等，速度参数改不动调度死锁）在可行性预检排除；
- **β 可辨识条件**：保留工况覆盖 ≥2 个不同 mnbt（补测 16384 可进一步收紧）；
  不足时如实提示「β 不可辨识」；
- **结果应用**：四参数 + 幂律写入速度模型，what-if 调 mnbt/mns 的 TTFT/TPOT 外推
  自动启用批效应（工作负载假设面板显示「多工况联合校准」状态与参数）；改
  ISL/OSL/TPOT 锚（负载 what-if）或清除工况库 / 实测结果后自动回退单工况校准。
  真实三组 2k2k 数据全流程：拟合 err 4.1%/指标，基准复现 +0.5%/+0.7%，
  what-if mnbt=8192 → +3.7%/+2.8%、mns=16 → +10.0%/+9.8%；
- **耗时**：真实 12 工况约 1.5~2 分钟（数百次仿真评估，进度实时显示），期间按钮
  防重入；合成小数据集数秒完成。

### 仿真结果指标卡与「vs 实测」对比

- **E2EL 均值卡**（原名「E2E 均值」）= **单个请求的平均端到端耗时**
  （= 该请求 arrival → 完成，含排队 + prefill + decode，与 aisbench E2EL 同口径），
  ≠ 全部请求执行完毕的总耗时（那是「总时长」卡，与 Benchmark Duration 同性质）。
- 导入实测结果后，五个关键卡（TTFT / TPOT / E2EL / 输出吞吐 / 总时长）副标题
  从「观测 x」切换为「**实测 x**」，并在**卡片右上（标题行右侧）**显示 **±% 徽章**。
  徽章颜色五卡统一按**方向**着色：**红 = 增长 ▲、绿 = 降低 ▼、灰 = 持平 ≈**
  （|Δ| < 0.5% 显示灰底「≈ 实测」）——不按"改善/劣化"分别着色，避免「吞吐 ▲ 绿」
  与「TPOT ▲ 红」并存的不一致观感；增减方向看箭头，好坏判断看指标本身
  （TTFT/TPOT/E2EL/总时长降为优，吞吐升为优）。设基线后同理显示「±% 基线」徽章。
  徽章不占独立行，卡区保持紧凑——请求时间线（Gantt）尽量留在首屏。
  清除实测后徽章移除（回观测参照）。

### 如何读「观测首字包络」（Gantt 绿线）

每个请求 #i 的实测首 token 绝对时刻（= 到达时间 + 实测 TTFT）画在其行高上连成的曲线：

- **水平距离 = 实测 TTFT**：请求行起点（到达）到绿线的水平距离即该请求实测 TTFT
  （排队 + prefill）。绿线贴行起点 → 无排队；整段右移 → 严重排队。
- **校验仿真**：仿真里「等待/Prefill → Decode」的分界即仿真首字时刻。绿线不随参数
  变化，是固定实测参照——仿真分界贴着绿线 → 复现良好；跑到绿线右侧 → 该参数使 TTFT
  比实测差；左侧 → 更好。闭环模式下仿真按观测到达顺序回放，行序一一对应，可逐行比较。

### 如何读「并发曲线」（在途 vs 运行）

aisbench 观测曲线测的是**客户端在途并发**（已发出、未完成的请求数）——闭环压测下
以用户配置的最大并发（`-c N`，即 Max Concurrency）为上界，稳态贴着 N 运行。因此：

- **在途（客户端）**（蓝粗线）：仿真口径与观测一致 = 已发出未完成。闭环下**不随
  max-num-seqs 变化**，以 Max Concurrency 为界——压低 mns 不会让客户端并发下降。
- **运行（服务端）**（浅蓝细线）：服务端 RUNNING 队列，受 `max-num-seqs` 与 KV
  容量限制。mns < 客户端并发时该线压在 mns，差额堆积在**等待队列**（灰线）。
- **mns 的真实作用**因此体现在：TTFT/E2E 恶化（等待队列变长）与吞吐变化，而不是
  客户端并发曲线本身——这正是与观测对比时应有的口径。
- **调 Max Concurrency（-c）则直接改这条蓝粗线的界**：下调截断在途；上调按观测
  爬坡速率 λ_ramp 继续建并发到新值（观测绿线不动，仍反映旧测试配置）。一句话：
  **-c 是客户端载荷旋钮（在途上限），mns 是服务端批宽度旋钮（RUNNING 上限）**，
  两者口径独立、互不替代。

## 参数与调度语义（与源码的对应）

| 参数 | 语义 | 源码依据 |
|---|---|---|
| `max-num-batched-tokens` | 每步 token 预算，prefill+decode 共享；RUNNING（decode，1 tok/req）优先分配，剩余预算收 WAITING 新 prefill | vllm `scheduler.py` schedule() |
| `max-num-seqs` | RUNNING 队列上限；压低 → TTFT 恶化 / TPOT 改善（经典权衡） | 同上 |
| `max-model-len` | ISL+OSL 上限，超出截断（capped） | engine 配置 |
| KV cache 容量 | block_size 块粒度（vllm 默认 16，昇腾常见 128，可从日志导入）；WAITING 准入做 full-ISL 块检查，不足不收（不抢占）；RUNNING 相不足则**抢占 running 队尾（全量重算，预算回滚）** | `scheduler.py:678-727 / :1100-1107` |
| `long-prefill-token-threshold` | 单请求单次调度 chunk 上限 | `scheduler.py:598/:994` |
| `max-num-partial-prefills` | **昇腾平台强制为 1**（ROCm 优化参数），长请求不跨多步切块 → mnbt < ISL 时长请求永远无法入场（平台会警示） | vllm-ascend `platform.py:697-702` |
| chunked prefill | 关闭后整段放不进预算直接不收新请求 | `scheduler.py:999-1005` |
| 调度策略 FCFS / SRF | FCFS 默认；SRF 短请求优先（ISL ≤ 阈值），可设长请求超时防饿死 | vllm-ascend 调度策略梳理 07 篇 |
| 前缀缓存 | 简化为抢占恢复的 computed 起点（命中比例可调） | 简化模型 |
| 到达模式 | closed = 客户端槽位语义（aisbench `-c`/`batch_size`：到达按观测爬坡回放、超出爬坡窗口按 λ_ramp 外推、在途占满 Max Concurrency 即止、请求完成槽位释放立即补发——与 aisbench 的信号量/常驻流实现一致）；open = 按观测到达时间轴回放；rate = 开环速率驱动（Request Rate 可调，均匀到达间隔 1/rate） | 观测数据特征 |

统一调度核心：**computed 计数模型**，无 prefill/decode 阶段之分——喂入第 ISL 个 token
时产出第 1 个输出 token，完成时共喂 ISL+OSL-1 个。抢占为全量重算：computed 清零
（前缀缓存可部分保留）、已生成输出并入重放目标、prepend 回 WAITING 队头、
本步有抢占不再收新请求。

## 仿真模型与局限（重要）

- **步时模型（双速）**：`stepDur = F + P_dec×nDecode + P_pre×nPrefill`——prefill
  （compute-bound）与 decode（memory-bound）每 token 成本分离。数学上 (F, P) 存在
  **观测无法确定的自由度**（产出守恒对任意步时自洽），因此必须锚定 TPOT；
  闭环稳态数据无法反推该组合。默认 TPOT = TTFT P50 × 0.5，F:P = 0.5，
  未校准时 P_pre = P_dec（线性近似）。
- **速度模型校准（实测 TTFT/TPOT 双目标）**：导入含 TTFT 与 TPOT 均值的实测结果、
  且当前负载假设仍 = 实测锚定值时，自动做阻尼固定点迭代，联合调整 (P_pre, P_dec)
  使**基准场景仿真的 TTFT/TPOT 均值同时匹配实测**——把 prefill/decode 混跑干扰
  （实测 prefill 有效速率 ≈ 理论 1/16）校准进速度模型。2k2k 实测验证：校准后
  TTFT/TPOT/E2EL/输出吞吐/总时长五项偏差从 -29.5%/-5.3%/-6.8%/+11.4%/-10.2%
  全部收敛到 **±3% 以内**。校准锁定硬件速度模型：之后调整服务化参数（mnbt/mns/
  KV…）只重仿真、不重校准——what-if 的性能变化全部来自调度机制，这正是平台的
  核心用途（省去逐轮实测验证参数收益）。用户改动 ISL/OSL/TPOT 锚（负载 what-if）
  后实测 TTFT 不再适用 → 自动回退线性近似。工作负载假设面板显示校准状态
  （P_dec/P_pre、基准复现偏差、prefill 成本倍数）。
- **未建模**：异步调度重叠、投机解码、跨请求前缀共享、DP 多 rank 均衡。
- **what-if 外推的精度边界**（三组 2k2k 实测对照验证，详见专项 09 篇）：单工况校准
  在基准工况上拟合得很好（+0.4%/+1.8%），但离开基准工况后误差放大——mnbt 翻倍场景
  TTFT +21%（实测 -3%，**方向反**）、mns 压到 16 场景 TTFT +28%/TPOT +30%。根因：
  (F, pd, pp) 单工况欠定（F 被固定为 0.5×TPOT 锚、从不迭代）+ pp 随 mnbt 的批效应
  （pp(8192) 比 pp(4096) 低 18%，模型视为常数）+ 分布图可能与实测结果非同轮。
  **已修复（多工况联合校准，见下节）**：真实三组数据 UI 全流程实测，what-if 误差
  mnbt=8192 场景 TTFT +3.7%/TPOT +2.8%、mns=16 场景 TTFT +10.0%/TPOT +9.8%
  （修复前 +21.3%/+28.3%）；mns 场景剩余 ~10% 是模型结构极限（深排队 1:1 传导的
  线性近似），方向与量级均正确。
- **已知偏差**（内置示例上）：基线 TTFT P50 与观测同量级（0.51 vs 0.72s）、
  重排队场景 P90/P99 几乎完美复现（226/277 vs 235/264s）；但爬坡期边缘请求偏保守
  （无排队示例的 P90 偏大）、总时长普遍 -15~-20%。**结果用于参数 what-if 的方向性
  判断（TTFT/TPOT 优化还是劣化、抢占是否涌现），不是精确性能预测。**
- **未导入实测 TTFT 时的系统性偏差**：线性近似（P_pre=P_dec）低估高并发混跑下
  prefill 的真实成本——2k2k 场景未校准时 TTFT -29.5% / 吞吐 +11%（方向一致偏乐观）；
  未导入实测 TPOT 时锚为假设值（自动锚 1425ms vs 实测 72ms，差 20 倍）。
  **做绝对值对比前务必导入实测结果**（触发速度模型校准，见上条：校准后五项 ±3%）。
- 建议参数（应用建议参数按钮）：`mnbt = ceil((爬坡λ×ISL×TPOT+C0)/1024)×1024`
  （消化观测爬坡速率）、`mml = ISL + OSL_P99 + 256`、`KV ≈ 1.25×C0×(ISL+OSL_P90)`。

## tools/（Node.js 调试与回归，可选）

```bash
node tools/smoke_test.js    # 引擎回归：基线 all_done、what-if 方向、OSL 固定、性能 <2s
node tools/parser_test.js   # 解析器回归：合成日志 + 真实 aisbench HTML + box 打屏/汇总表/文本统计
node tools/stats.js         # 观测数据统计（标定方程数值基础）
```

两个 UI 端到端测试是**浏览器页面**（断言打印在页面 `#out` 块），双击打开查看，
或无头 Edge 跑（把路径换成 `ui_test.html` 同理；结果在 dump-dom 输出里找 PASS/FAIL）：

```bash
msedge --headless=new --disable-gpu --allow-file-access-from-files \
       --virtual-time-budget=300000 --dump-dom "file:///<tools 绝对路径>/e2e_real.html"
```

- `ui_test.html`：合成数据全交互回归（4 导入框 + 四锚定 + 工况库 + 清除，数秒完成）
- `e2e_real.html`：真实三组 2k2k 数据端到端——导入 → 联合校准 → what-if 对照实测
  （约 3-4 分钟真实 CPU）

`e2e_real.html` 依赖 `性能分析日志/vLLM-Ascend调度平台日志/Qwen3.5-27B-TP2 2k2k测试`
下的三组实测文件（分布图 / aisbench.log / log2~log4 / aisbench_result.csv），验证
what-if 精度不回退（A mnbt=8192 <±12% · B mns=16 <±18%）。
`decode_aisbench.js` / `parse_plotly.js` / `make_demo_data.js` 为生成内置示例数据的工具链。
