# 昇腾 Profiling 模型结构耗时可视化

平台工作台挂载 Profiling 目录；本页在平台里只做可视化（`?embed=1` 隐藏导入）。也可单独用 Chrome / Edge 打开 `index.html` 在页内导入。通过 `http://IP` 部署时没有 File System Access API（只在 HTTPS / localhost 提供），页面会回退到系统文件夹选择器。导入后把 `kernel_details.csv` 解析成 **模型结构分层 + 逐算子耗时 + 利用率统计**（结构树 / 算子时间条带 / 算子统计表），数据全部留在本机。

---

## 1. 使用

1. 在平台工作台**当前数据组**内挂载目录；或用 **Chrome / Edge** 单独打开本页导入。服务器部署请用 HTTPS（或接受 HTTP 下的文件夹选择器回退）。
2. 平台内嵌时为空态 → 「当前数据组未挂载 Profiling 目录」。单独打开时点「选择文件夹导入」授权读取：
   - 选择**整模型输出目录**（目录本身或子目录含 `ASCEND_PROFILER_OUTPUT`），或
   - 选择 **PP 分卡 run 根目录**（≥2 个 `dpX_ppX_tpX_dcpX_epX_rankX_<后缀>_ascend_pt` 子目录）。
3. 确认导入清单后开始导入（模态进度 + 滚动日志实时回显）：
   - **① 显式读取**：逐目标读取 `ASCEND_PROFILER_OUTPUT/` 内的 kernel 明细 CSV ——
     文件名含 `kernel_detail` 即模糊命中（大小写不敏感，**兼容用户重命名**，如
     `kernel_details_1024.csv`；精确名 `kernel_details.csv` 最优先，其余 `.csv` 后缀
     次之，多候选取字典序最小，日志回显实际命中的文件名），字节进度条 + 逐文件
     `✓ 读取成功（大小 · 行数）` / `✗ 读取失败（原因）` 日志行；
   - **② 语义解析** 并压缩缓存进 IndexedDB → 打开。
   读取/解析失败会弹出**结果对话框**逐条回显失败目标与原因，附完整日志（可展开、
   可一键复制）；整模型单文件失败则中止并精确提示。
4. 界面（自上而下 / 自左而右）：
   - **最上 模块分层耗时汇总条**：把主模型分层耗时按模块聚合（SWA / C4A / C128A 注意 /
     MoE 阶段；GLM 另有 Dense 层/DSA 注意，Qwen 另有 LA 线性注意/FA 全注意 + FFN/MoE 阶段，
     MiniMax-M3 另有 FA 全注意/SA 稀疏注意 + MoE 阶段，
     whole 另附前处理 / 后处理 / 窗间未归属），耗时降序、大字号
     chip + 占比 + 堆叠比例条，首位高亮「耗时最高」——一眼看出哪个模块最耗时。
     run 形态**整体 = 全部 chunk各 stage 代表卡相加**（卡间时间轴独立，占比
     仅供参考），其下方展开**分 chunk明细**：每 chunk 一行（模块 chip + 耗时 +
     占比 + 迷你堆叠条），**点行即选中该 chunk**（联动树/条带，自动展开所在链）；
     chunk > 6 个时默认折叠，点标题行展开/收起；命中 DeepSeek 时摘要条另显
     **「MoE 形态」**KV（如 `MegaMoE 全融合` / `Dispatch+Combine（MC2 未启用）`），
     有投机步时模组条附注「投机推理 MTP×N（SWA+MoE，未计入占比）」；GLM5.2 为
     `Indexer+SFA+MoE`。
   - **左上 模型架构示意图**：每层 1 个色块（色 ∝ 层注意类型 SWA/C4A/C128A），块间仅
     跨类型段留缝（C4A/C128A 交替连排），hover 出层号/类型/算子繁忙，**点击定位到
     结构树对应层并联动条带/统计表**；下方注记给出结构计数（如 `C4A×21 · C128A×20`，
     DeepSeek 另附实测 MoE 形态，如 `· MoE 形态 MegaMoE 全融合`）。
     **超深模型溢出防护**：左列内容宽约 272px，单行极限 48 层（格最小 2px + 缝 3px）；
     更深模型（如 GLM5.1 78 层）自动切**网格多行均分**（≤96 层 2 行、更深 3 行，
     `repeat(ceil(n/行数), 1fr)`，层序逐行从左到右），≤48 层保持单行不变。
   - **左下 结构树**：模型层结构（层 → 单位 → 类型标注 SWA/C4A/C128A）；每个对窗层可
     展开出**两行半层窗子行**：注意半行 = **层型专属名**（LA 层 LinearAttention、FA 层
     FullAttention、SA 层 SparseAttention、SWA 层 SlidingWindowAttention，代号型层型
     C4A/C128A/DSA 原样；FA 单窗层（MiniMax-M3）无阶段子行）、
     后半行 = FFN/MoE 阶段（点击即选中该半层作用域）；
     whole 另有前处理 / 后处理 / 投机锚 / **chunk 序列（按 Prefill/Decode 分组：Prefill 组内
     每个 chunk = 一个 Chunk、Decode 组内每个 chunk = 一次解码迭代、采样/未标注 chunk 单列一组）**；run 为
     stage → **卡（N）**（tp/ep 并行副本逐卡列出、点卡即切换）→ chunk（**同样按
     Prefill/Decode 分组**）→ 层（全局层号）——**单 stage（无 PP 切分）节点直接标「N 卡并行」，
     不冠 pp 前缀**（多 stage 才以 pp 区分）。点行选中作用域（含「整份文件」）；
     树下方**图例按当前模型裁剪**：仅显示命中模型实际具备的层型（Qwen3.5 = LA/FA、
     MiniMax-M3 = FA/SA，无 SWA/C4A/C128A 等）+ 通用条目，未命中模型不显示层型。
   - **最右 分析助手**：导入后可问热算子 / 模块耗时 / chunk 对比。查询在浏览器完成，不上传 CSV。需平台配置 `OPENAI_*`。
   - **右侧上 算子条带**：所选范围内算子按时间轴画条（宽 ∝ Duration、色 ∝ 类别），
     底部青色带 = 主导利用率（ratio，0–1 / 0–100 自动折算）；hover 出详情，点击打开
     原始列抽屉；下方列出类别计数与时间轴范围。
   - **右侧下 算子统计表**：作用域切换 **[A 当前范围 | B 所在 chunk 全段 | C 整份文件]**；
     **表头点击排序**（▲ 升序 → ▼ 降序 → 取消，Name/Count/Duration/util 列均可，
     null 值恒置末），筛选框按 **Name / Input Shapes 子串**过滤（防抖实时，✕ 清除，
     合计行随筛选重算）；支持「复制 TSV / 下载 CSV（UTF-8 BOM）/ 下载 JSON」。
   - **ratio 列两族单色**：利用率占比列按核引擎分**两族各一色** —— 暖橙 = aic（cube
     核：mac/scalar/mte1/mte2/fixpipe）、冷青 = aiv（vector 核：vec/scalar/mte2/mte3），
     专用于直观看 cube / vector 核利用率；表头同族淡染、单元格底色深浅 ∝ 占比值；
     **每行占比最高的那一格实底加亮**（合计行同规则）；表格上方有图例说明；
     数据未采集利用率列时（见 §4）该位置改为**高亮警示条**（warn 配色加粗），
     引导开启 PipeUtilization 重新采集，不静默缺列。
5. 顶部可切换数据集、删除数据集（级联清缓存）。

### 支持的目录形态

| 所选目录 | 判定 | 解析方式 |
|---|---|---|
| 自身含 `ASCEND_PROFILER_OUTPUT` | whole | 单文件整模型语义（需求 3.1） |
| 子目录都是文件夹，且任意一个的下一层是 `ASCEND_PROFILER_OUTPUT` | whole（恰一个）或 run（多于一个） | 目标是含该输出的子目录，不要求 rank 目录名 |
| ≥2 个 rank 目录（pp 分卡 run） | run | 逐卡独立解析 → 按 pp/chunk 序重建整模型层序 |
| 均不满足 | 拒绝 | 错误口径见下 |

错误口径（界面原文）：

- 所选对象不是已解析的 Profiling → **「此份Profiling未解析，请解析后导入」**
- 有 ASCEND 输出但目录内无任何文件名含 `kernel_detail` 的文件 → **「该目录缺少 kernel_detail*.csv，无法解析」**
  - whole 单目标缺表头文件 → 致命中断；run 中某卡缺 → 记 `err` 警告跳过，其余卡照常。

---

## 2. 解析语义（与 README 图表口径一致）

**窗口（window）= 半个层**：`HcPre…HcPost` 包住一个注意力或 MoE 半层；
模型库层与窗口按**交替校验配对**（相邻窗 attn/moe 相异或未知，且为偶数）→ 层单位；
否则每窗即一层单位（单窗层）。引擎层单位数与模型库匹配 ⇒ exact。

**DeepSeek-V4（Hc 工具链）层型证据 / MoE 形态 / 投机步（`SEMANTICS.markers.hc`，
Name 子串包含；仅 hc 方案生效，旧工具链数据无证据时一切照旧）**
- **层型证据**（窗内算子抽样，上限 400 行）：`Indexer`（如 VllmQuantLightningIndexer）
  → C4A；`Compressor`（无 Indexer）→ C128A；`SparseAttn`（+Matmul，无 Indexer/Compressor）
  → SWA。窗记 `idx/comp/sa`（slim 投递）。消歧：`aclnnIndex_Index*` 前处理算子在
  HcPre/HcPost 窗外且名内无 `Indexer` 子串；IndexCheck 不含 `IndexAiCore_Index` 子串。
- **层型校验（仅告警不降级）**：exact 命中 hc 族后逐层比对证据型 vs 模型库层型
  （记录级门 = 全数据无 idx/comp 证据则不校验；单层无证据跳过该层，避免算子改名误报），
  不符仅出警告（汇总 + 逐层明细：层号、预期/实测、原因提示，上限 10 条），命中与
  置信不变；PP 末段分片按全局层号偏移后比对；run 多卡形态本版不校验（后续项）。
- **MoE 形态**（MoE 半层窗，4 种版本形态，优先级序）：`MegaMoE` 全融合（新）→
  `MoeTokenUnpermute` → `DispatchFFNCombine` → 同窗 `Dispatch`+`Combine` 两算子
  （旧版，= **MC2 未启用**）；窗记 `moeForm`（slim 投递），whole/run 按窗数取众数 →
  `summary.moeForm`；UI 摘要「MoE 形态」KV + 架构注记（Dispatch+Combine 标
  「MC2 未启用」）。
- **hc MTP 投机步**：主 chunk 末窗后首个 ArgMax（主采样）→ 下一主 chunk 首窗之间的窗口按
  ArgMax 分组；有效步判据 = 组内 ≤3 窗且注意证据（idx/comp/sa 或 attn）与 MoE 证据
  齐备——普通采样尾的 ArgMax 落在窗内部、永不闭合分组，天然区分。命中窗标
  `spec/specStep`（短窗），首窗带 `specPreS/E`（主 ArgMax 末~首窗起 = 步前处理）、
  末窗带 `specPostS/E`（末窗末~闭组 ArgMax 末 = 步后处理，含 verify）；步数 =
  `mtpN`（**不计层数**）；verify/sample 双 ArgMax 空组跳过；步号按主 chunk 重置。
- **前处理锚点**：hc 前处理 = 首窗前最后一个 `aclnnIndex_IndexAiCore_Index`
  （`markers.hc.preStart`）~ 首窗 HcPre；缺 Index 回退 Cast（合法版本差异，不告警），
  两锚皆缺才告警。详见下文 whole 口径。

**GLM 工具链（无 HcPre/HcPost 标记，按算子链切窗；`SEMANTICS.markers.glm`，Name 子串包含；
两代工具链 seg.js 按事件结构自动判别，A3 优先）**
- **A2（单 ANB 层）**：**Dense 层（整层单窗）** = `Contiguous_Slice`（可选，早于 RmsNorm）
  或 `RmsNorm` 起 → `AddRmsNormBias` 之后的 `MatmulCommon_MatMulV2`（Start+Duration）止，
  `role='single'`；**DSA 半层** = Slice（可选）/RmsNorm 起 → `QuantBatchMatmulV3` 止；
  **MoE 半层** = AddRmsNormBias 起 → 其后 MatmulCommon_MatMulV2 止，两半层对窗
  `role='attn'/'moe'`。判别：QBM3 出现在 AddRmsNormBias 之前 ⇒ DSA+MoE 对窗层；未出现而
  其后见 MoE 提示算子（MoeGatingTopK/DispatchFFNCombine/MegaMoE…）⇒ QBM3 缺失的 DSA 层
  回退（注意半层止于 AddRmsNormBias 起点）；两者皆无 ⇒ Dense 单窗。兜底：层尾 MatMulV2
  缺失 → 以下一层起点（或文件末行）封窗并记警告；
- **A3（双 ANB 层；实测【GLM5.1】Prefill-PP4DP1TP8-A3 双机）**：每层 2 个
  AddRmsNormBias（后注意 **#1** / 后 FFN·MoE **#2**）。层起 = RmsNorm 族算子（**首个为准**
  ——chunk 首额外 RmsNorm 与层内 KvRmsNormRopeCache 均吸收，不另开窗）；注意半层
  [层起 → #1 起)，后半 [#1 → #2 止]（#1 归后半首算子）；后半含 MoE 提示算子 ⇒ DSA+MoE
  对窗，无 ⇒ Dense 整层单窗；chunk 末层实测无 #2（其后直接跨机通信间隙进下一 chunk）→ 以下一层
  RmsNorm/文件末**兜底封窗**，终点取最近标记算子结束（通信间隙不入层窗）；
  **A3 与 A2 的关键差异（曾致 A2 链在 A3 数据上不成立 → noMarkers 退化）**：MM2 改名
  `MatMulCommon_MatMulV2`（大写 M——子串匹配大小写敏感，A2 尾标记不命中）且只在注意
  半层内出现；QBM3 每层多个；Slice 层中间也有 → 三者均不再作边界；
- **A2/A3 判别**：相邻两个 AddRmsNormBias 之间无 RmsNorm（`probe.anbPair` > 0，实测每层
  2 ANB）⇒ A3 层链，优先于 A2（A2 另要求尾算子命中）。方案守卫：含任何 HcPre/HcPost →
  优先 DeepSeek 方案。GLM 主模型起 = `GeScalar_CastAiCore_Cast`，止/投机计数口径同 whole。

**Qwen 工具链（GemmaRmsNorm/AddRmsNormBias 模块链；`SEMANTICS.markers.qwen`，Name 子串包含）**
- **链起点** = `GemmaRmsNorm`（主模型首层；投机草模型首层同式）；**模块边界** = `AddRmsNormBias`：
  相邻边界之间为一个模块，注意模块（LA 层 GDN 线性注意 / FA 层 GQA 全注意）与 FFN/MoE 模块
  严格交替 → 每层 = 对窗（`role='attn'/'moe'`）；模块终点 = 边界算子前一行的 Start+Duration
  （前序行结束时刻的最大值，不越过下一边界起点）；
- **FA 判别** = 注意模块内出现 `FusedInferAttentionScore` → GQA 全注意（窗记 `fa` 标记），
  否则 GDN 线性注意；
- **MoE 证据判别** = 模块内出现 MoE 证据算子（`MoeGatingTopK` 典型特征 + vllm-ascend 各版本
  `MoeTokenUnpermute` / `DispatchFFNCombine`（旧版 Dispatch+Combine 两算子）/ `MegaMoE` 全融合；
  窗记 `moe` 标记，slim 投递）→ **Qwen3.5-27B（Dense FFN）与 122B（MoE）同为 48 层**，
  匹配时按对窗 w1 的 MoE 证据多数表决区分（whole 逐层校验 / run 跨 stage 累计表决）；
- **模型尾窗（tail）**：链以注意模块起、层恒 注意+FFN/MoE 成对 ⇒ 链内模块数**奇数（≥3）**
  ⟺ 链末模块无配对 = 主模型 final norm（`AddRmsNormBias`）+ lm_head 开出的**模型尾**，
  该窗置 `tail` 标记 —— **不算层结构**（层单位 / whole·run 同口径剔除），耗时归**后处理**
  （实测 35B 每个 chunk 81 窗 = 40 对层 + 1 尾窗；修复前多出的 1 个幻影单位致 41≠40 无法匹配）；
- **断链** = `ArgMaxV2`（主模型止 / 一次投机推理止），其后新链首窗置 `brk` 硬断 chunk；
  下一主 chunk 起点 = `IndexAiCore_Index` 后的 `_compute_slot_mapping_kernel`（投机 FA+FFN
  不得并入下一 chunk）；
- **前处理** = `IndexAiCore_Index` ~ 首个 `GemmaRmsNorm`（缺 Index 回退 Cast）；
- **方案优先级**：HcPre/HcPost > **A5-Step（fused_add_rms_norm_cast + rope/SFA 证据）** >
  **MiniMax（GemmaRmsNorm+AddRmsNormBias+SA 证据齐备）** >
  Qwen（GemmaRmsNorm+AddRmsNormBias 齐备）> GLM ——
  两代 Gemma 工具链同用 GemmaRmsNorm/AddRmsNormBias，MiniMax 以 SA 证据算子
  （split_qkv_rmsnorm_rope / MsaIndexScore / SparseAttentionScore）区分；SA 证据缺 →
  MiniMax 链不成立、退 Qwen 模块链（noMarkers 自诊断同样提示）；GLM 尾算子
  `MatmulCommon_MatMulV2` 为通用算子（Qwen 文件亦含），不能单独定性；
  GemmaRmsNorm 名内含 RmsNorm 子串，事件判定先于 GLM RmsNorm（k=12 先于 k=7）。
  主模型起/止/投机计数口径同 whole。
- **结构未识别自诊断**：四套方案（Hc/MiniMax/Qwen/GLM）均不成立（或标记有但链未成形）
  → noMarkers 退化视图，
  警告条直接给出**标记普查**（`GemmaRmsNorm×N、RmsNorm×N…` Name 子串命中行数）与
  **近似命中提示**（如「GemmaRmsNorm 有而 AddRmsNormBias 缺 → Qwen/MiniMax 模块链
  不成立」「SA 证据缺 → MiniMax 模块链不成立（退 Qwen 模块链）」）
  及四方案成立条件；whole 退化记录透传该警告，run 无分层 stage 亦附普查（区别纯通信卡）。
  命令行可用 `node frontend/workload-analysis/diag.js <Profiling根目录>` 复现整套导入管线并逐卡打印
  标记普查 / seg 方案与窗形 / whole·run 层数与模型命中，定位「导入后未识别模型结构」
  的具体卡点（无标记 / 链不完整 / 层数不在库 / 形态校验拒绝）。

**MiniMax 工具链（GemmaRmsNorm + AddRmsNormBias + SA 证据模块链；`SEMANTICS.markers.mm3`，
Name 子串包含；mm3 状态机）——MiniMax-M3 = 3 FullAttention 层 + 57 (SparseAttention+MoE) 层**
- **FA 全注意层（前 3 层，整层单窗 `role='single'`）**：`GemmaRmsNorm` 对（输入 norm + q norm，
  GQA per-head norm）起 → 层内含 FA 证据（`DynamicQuantV2`+`QuantBatchMatmulV3` 起始、
  `_triton_rope` Partial RoPE、`FusedInferAttentionScore` GQA、`ClippedSwiglu`/SwiGLU MLP）；
- **SA 稀疏注意层（第 4-60 层，注意+MoE 对窗）**：attn 半层 [`AddRmsNormBias` → 下一个
  AddRmsNormBias)，含 SA 证据（`split_qkv_rmsnorm_rope_kernel` QKV+norm+RoPE 融合 /
  `MsaIndexScore` 稀疏索引 / `SparseAttentionScore`）+ 吸收层内 q/k Gemma 对；moe 半层
  [ANB → ANB]（`MoeGatingTopK` / `MoeTokenUnpermute` / `DispatchFFNCombine` / `MegaMoE` 全融合
  ——与 Qwen MoE 证据同库；SA 层共享专家 `ClippedSwiglu` 归 moe 半层窗）；
- **链起点判别**：`GemmaRmsNorm` 对 run ≥ 3（embedding norm 紧邻 FA1 输入对，每个 chunk 恰 1 个）
  = 新 chunk/链起点 —— 无 ArgMax 的 prefill PP 卡亦可靠此切 chunk；
- **模型尾窗（tail）**：末 SA moe 半层后 ANB 止于 `ArgMaxV2` → final norm + lm_head chunk 尾窗
  （`tail` 标记，不计层，耗时归后处理；与 Qwen tail 同口径）；
- **投机 MTP 单窗**：ArgMaxV2 断链后首个普通 `RmsNorm`（实测 MTP 输入 norm 非 Gemma 同名）
  开投机单窗（`brk`+`short`，`role='single'`），独立成采样 chunk；decode 文件投机 chunk 可占多数
  （实测 87/116），中位 chunk 总耗时被拉到投机量级 → **mm3 chunk 级两分类修正**：改按
  「chunk 内全部窗均 short」判采样 chunk（主 chunk 60 层窗 + tail 恒非全短），不受时长阈值影响；
- **主模型起/止**：起 = 主 chunk 内首个 `GeScalar_CastAiCore_Cast`；止 = 末层窗结束后
  `ArgMaxV2AiCore_ArgMaxV2`（Start+Duration）——与 whole 通用口径一致；**投机计数** =
  主模型止之后每个 ArgMax 计 1 次：实测 decode 每个 chunk 5 个 ArgMax = 1 主采样 + 1 verify +
  3 MTP 段止 → specCount 4（比结构口径的 3 个 MTP 短窗多 1 = verify 计入）；prefill PP
  末段卡每个 chunk 4 个（无 verify）→ specCount 3 = 结构窗 3 个 MTP，两口径一致。
- **SA 证据缺 → 不成立**：退 Qwen 模块链（Gemma+ANB 仍在；此时若层数/形态不匹配则
  noMarkers 退化 + 近似命中提示「SA 证据（split_qkv/MsaIndex/SparseAttentionScore）缺」）。

**chunk（pass）**：按 HcPre 起点间隙聚类切分（对数直方图主峰 + 评分，K1=2.5、K2=100µs，
阈值 `max(p90×2.5, p50+100µs)`）；短窗（≤ 模型窗 p30 分位×0.3）与低采样窗归为采样 chunk。
匹配层数的 chunk = **主模型 chunk（primary）**，余为采样/投机 chunk。混含 prefill/decode chunk 的 GLM
文件：decode chunk 内窗间间隙可达 prefill 的 5-7×（A3 双机实测 ≈42µs vs 205-295µs），阈值被
占多数的 prefill 间隙标定过低 → decode chunk 被切碎成假「采样 chunk」——**Cast 锚定合并**：
GLM 工具链每个处理片起点均有 Cast（主模型起标记），chunk 边界间隙区（前 chunk 末窗结束 → 本 chunk
首窗起点）内无 Cast 的切分并回前一 chunk。仅限 GLM 方案（Hc 的采样突发段独立成 chunk 是
probe-report 校准行为、Qwen chunk 边界为 ArgMax 断链硬断，均不经此路径）；Cast < 2 或不足
chunk 数一半（合成数据/无标记工具链）不启用，既有数据行为不变。

**chunk 相位（Prefill / Decode）**：先按 `SEMANTICS.phaseHints` 算子名子串计数（prefill：
GDN 分块扫描 `ChunkGatedDeltaRule` / `ChunkFwdO`、FA `PromptFlashAttention`、DSA 稀疏注意
`SparseFlashAttention` / `SparseAttnSharedkv` / `LightningIndexer`；decode：
`RecurrentGatedDeltaRule` 递归、`PagedAttention`）—— **prefill 证据优先**（chunked prefill
迭代内可混 decode 算子 → 整个 chunk 归 Prefill），仅 decode 证据 → decode。
`_compute_slot_mapping_kernel` = **下一 Prefill chunk 或 Decode 的起点**。
再按时长兜底：Decode 的前处理+主模型+后处理明显短于 Prefill（主模型 chunk 最长/最短
≥ `phaseDurRatio`，默认 5）→ 短侧 Decode；未标注的长侧 Prefill。层窗数与 Prefill
同量级的短 Decode **不得**因耗时短被当成采样 chunk。证据来源：Qwen3.5-35B（20260903，Chunk*/Recurrent*）、
GLM5.1 A3 双机（20260610，SparseFlashAttention/LightningIndexer，25 chunk 全 Prefill）、
DeepSeek-V4 cc192（20260825，SparseAttnSharedkv/VllmQuantLightningIndexer，12 chunk 全
prefill chunk，Input Shapes 首维 1094-2024 token）——三族链全覆盖；GLM/DeepSeek 的 decode
算子待实测（当前 decode chunk 只有 Qwen 样本）。
**UI chunk 序列 / chunk 树按相位分组**：whole「chunk 序列（N）」下分 **Prefill（n chunk · 分块预填充）
/ Decode（n chunk · 自回归解码）/ 采样·未标注** 三组（仅渲染存在的组，组内保持时序）——Prefill
组内每个 chunk = chunked prefill 的一个 **chunk**（标 `Chunk k`，相位内 1 起编号），Decode 组内每个 chunk
= 一次自回归解码迭代（标 `Decode k`），采样 chunk 与未标注 chunk 保留 `chunk N` 标签；run 各 stage 内
chunk 同规则分组。全部 chunk 无相位（旧配置/未知链）→ 平铺 `chunk N` / `chunk N` 零改动；分 chunk
明细行相位化标签不变（Prefill 1 / Decode 2）。长序列开 ChunkPrefill 后 Prefill 阶段分出的
多 chunk 即 Prefill 组下的 Chunk 1、Chunk 2…（实测 35B：prefill chunk Chunk 类×60 / decode chunk
Recurrent×30，混合迭代归 Prefill）。

**整模型（whole，需求 3.1 口径）**
- 主模型起 = 主 chunk 内首个 `GeScalar_CastAiCore_Cast` 的 Start（缺 → 首窗 HcPre 起点 + 警告）；
  **hc 链例外**：DeepSeek-V4 主模型起 = 首窗前最后一个 `aclnnIndex_IndexAiCore_Index` 的
  Start（`modelStartUs` = 锚点起点、`preUs` = 锚点~首窗 HcPre；IndexCheck 不含该子串不
  误判；缺 Index 回退 Cast，合法版本差异不告警）；
- 主模型止 = 末窗结束后首个 `ArgMaxV2AiCore_ArgMaxV2`（缺 → 回退末窗 HcPost 结束 + 警告）；
- 前处理 = [文件首, 主模型起)；后处理 = (末窗 HcPost 末, 主模型止]；
- **投机推理两口径**：`specCount` = 主模型止之后每个 ArgMax 计 1 次（计数口径，verify 亦
  计入）；`mtpN` = 结构化投机步数（Qwen 草稿链 / hc 主 ArgMax 后 SWA+MoE 短窗组 + ArgMax
  分组，见上文各链节），**不计层数**；无投机证据的 profile 两值均为 0，界面按需隐藏；
- 无 HcPre/HcPost 且 MiniMax/Qwen/GLM 链标记亦不齐 → 退化视图：全文件算子序列 + 全模型统计表 +
  警告条（含标记普查与近似命中提示，见上文「结构未识别自诊断」）。
- **单卡 PP 前缀分片识别**（整模型未命中时回退，用户实测【GLM5.1】Prefill-PP4DP1TP8-A3
  双机：单卡只见前 20/78 层）：单卡实测层数 L 落在候选模型层数 1/s 段的
  `[floor(layers/s) − slack, ceil(layers/s) + slack]` 区间（`SEMANTICS.splitProfile.
  ppStages = [2,3,4,6,8,16]`、`ppSlack = 2` —— floor/ceil 覆盖均分取整，±2 容差覆盖
  非均分切分；实测 MiniMax-M3 PP2 即 28+32 非均分：floor(60/2)=30±2 同时覆盖 28 前缀
  与 32 末段）且**前 L 层单位形态逐位吻合（前缀）/ 末 L 层逐位吻合（末段）+ 链族门控**
  （本卡解析链方案与候选 `chain` 一致，消解 20 层 GLM 分片同时落在 DeepSeek-Pro PP3
  前缀区间的跨族碰撞；MoE 证据表决同整模型口径）→ 仍按整模型命中，`rec.layers` =
  整模型层数、置信标 `exact（分片推断）`；卡内含 ArgMax 采样头 → 判**末段**（覆盖尾部
  [total-L+1, total]，树/统计层号全局化偏移），否则前缀段 [1, L]。UI：摘要条「PP 分片」
  KV、架构图按整模型层数渲染（未覆盖层淡格不可点）、警告「单卡为 PP [末段]分片…导入同
  run 全部 stage 卡目录可得完整结构」。run 多卡路径不走此回退（跨卡 Σ 对齐重建已覆盖）；
  GLM 中后段全对窗形态与前缀不符 → 不命中（保守不猜中段）。

**分卡（run）**
- 每卡独立做 chunk 分割；同 pp 多卡（tp/ep/dcp 并行副本）取**层窗最多的最小 rank** 为代表，
  副本进入 altKeys。stage 节点标注 **「N 卡并行 · 代表 tpX·epX·rankX」**（**单 stage =
  无 PP 切分，直接标「N 卡并行」不冠 pp**），其下 **「卡（N）」组逐卡列出**（短卡名 +
  分层/无标记/解析失败状态 + 代表 tag，失败卡灰显不可点）；**点卡即切到该卡**的条带/
  统计（算子明细未就绪时后台按需解析，条带先显示占位）；摘要条形态显示「N 卡并行
  run（无 PP 切分）」（多 stage 才显示「PP 分卡 run」）、n/m 卡成功；统计来源 = 当前
  选中卡，不做跨卡求和；
- 跨 pp 对齐：Σ_各stage chunk k 层单位数 ≡ 模型层数 且各卡 chunk 数齐 → **exact** 重建
  （全局层号 = 逐 stage 连续切分，ranges 展示于顶部）；否则 **weak**：放弃整模型树，
  仅逐卡 chunk 视图并显著提示（可单击「警告」按钮看明细）。
- **profiler 丢行 chunk 剔除（对齐前置容差）**：个别 chunk 因 Profiler 丢行致某 stage 层数缺失、
  Σ ≠ 模型层数（实测 MiniMax-M3 PP2 prefill 部分 pp0 chunk 丢层窗）——不完整个 chunk 占比 < 20%
  时各 stage **同步剔除**这些残 chunk（保序号对齐，警告「N/M 个 chunk 层数不完整（疑似
  profiler 丢行），已剔除不参与层对齐」），其余 chunk 照常 exact 重建；占比 ≥ 20% 仍走 weak。

---

## 3. 模型结构库（models.js 扩展）

`js/models.js` 顶部 `MODELS` 数组为**配置源**（classic script 常量，file:// 下可改）：

```js
{ id: 'DeepSeek-V4-Flash', layers: 43,
  blocks: [
    { repeat: 2,  parts: [['SWA', 1]] },      // 前 2 层 SWA
    { repeat: 20, parts: [['C4A', 1], ['C128A', 1]] }, // 自第 3 层起 C4A/C128A 交替
    { repeat: 1,  parts: [['C4A', 1]] }       // 收尾 1 层 C4A
  ],
  typeHints: { SWA: [...], C4A: [...], C128A: [...], MoE: [...] } }
  // 每 parts 项 = 1 层注意；该层 MoE 半层隐含。typeHints 仅供未知模型窗口灰字猜测
```

- 内置：`DeepSeek-V4-Flash`（43 层 = SWA×2 + (C4A,C128A)×20 + C4A，即 **C4A×21 +
  C128A×20 + SWA×2**，块边界 `blockBoundaries=[0,2,42,43]`）、`DeepSeek-V4-Pro`
  （61 层 = SWA×2 + (C4A,C128A)×29 + C4A，即 C4A×30 + C128A×29，边界 `[0,2,60,61]`）；
  「架构示意图 / 每层阶段子行 / 模块汇总条」的类型标注与配色均读本库展开层表。
- **DeepSeek 层型证据校验（`hcStructureCheck`，ver 9 起）**：exact 命中 hc 族且记录内有
  窗级证据（`idx`/`comp`）时逐层比对——`idx`→C4A、`comp`（无 idx）→C128A、皆无跳过
  （避免算子改名的 C4A 层与无证据的 SWA 层误报）；不符仅警告（层号 + 预期/实测 +
  原因，明细上限 10 条），命中/置信不变（「保持命中 + 详细警告」口径）；PP 末段分片
  按全局层号偏移 `模型层数 − 卡内层数` 后比对；记录无证据直接返回（旧数据零影响）；
  run 多卡形态本版不校验（后续项）。MoE 实测形态聚合 `dominantMoeForm`（众数）→
  `summary.moeForm`。
- 内置：`GLM5.1`（78 层 = **Dense×3 + DSA+MoE×75**，块边界 `[0,3,78]`）。Dense 层为整层
  **单窗**（`singleTypes:['Dense']`），DSA 层为注意+MoE **对窗**——匹配时除层数外还逐位
  校验单位形态（`_unitKinds` 预展开 78 项：count 相同但形态不符 → 未知 + 「单位形态不符」
  警告；DeepSeek 均匀形态模型不做形态校验）。`typeHints.Dense:['SwiGLU','Gelu']`、
  `DSA:['LightningIndexer','SparseFlashAttention']` 亦作**模型专属条带/模块配色**来源，
  仅当前数据集模型为 GLM5.1 时生效（避免 DeepSeek 的 DequantSwiGLU 被 SwiGLU 子串误染）。
- 内置：`GLM5.2`（78 层 + 1 MTP 不计层 = **DSA×21 + SFA×57**，块边界 `[0,3,75,78]`）。
  与 GLM5.1 同 78 层同 glm 链，靠单位形态互斥：5.1 = 3 单窗 Dense + 75 对窗；5.2 = **全对窗**
  （前 3 层 DSA+FFN 亦注意+FFN 对窗，非 Dense 整层单窗）。层型序 DSA×3 → 18×(SFA×3+DSA)
  → SFA×3；DSA = LightningIndexer+SparseFlashAttention，SFA = 仅 SparseFlashAttention。
  前处理 = `IndexAiCore_Index` ~ 首个 RmsNorm（`preIndex`）；MoE 形态同 hc（MegaMoE /
  Unpermute / DispatchFFNCombine / Dispatch+Combine = MC2 未启用）；ArgMax 后模糊 MTP
  （Indexer+SFA+MoE）。层数不符时摘要提示 PP；结构证据不符仅告警不降级。
- 内置：`Qwen3.5-27B`（48 层 = **LA×36 + FA×12**，12 周期 × [LA×3 + FA×1]，块边界 `[0,48]`；
  Dense 模型，每层恒 注意+FFN **对窗**）。前处理 = `IndexAiCore_Index` ~ 首个 `GemmaRmsNorm`
  （缺 Index 回退 Cast）；chunk 起点 = Index 后 `_compute_slot_mapping_kernel`。
  投机 = Gemma 起 GQA（QuantMatmul / `split_qkv_rmsnorm_mrope` / FusedInferAttention）+
  FFN（QuantBatchMatmul / SwiGlu），重复 n 次 = n 步，**不并入下一 chunk**。
  `unitForm:'pair'` 声明实测须全对窗（count 相同但
  含单窗单位 → 未知 + 形态不符警告）；`denseFFN:true` 声明后半层为 FFN —— UI 阶段子行/
  模块汇总条显示「**FFN 阶段**」而非「MoE 阶段」。`typeHints.LA:['GDN','DeltaNet'…]`、
  `FA:['FusedInferAttentionScore']` 亦作模型专属条带/模块配色（FFN 算子归 MoE 色桶，
  模型专属不污染跨模型联合关键字）。若需 64 层变体（16 周期），仅改一处
  `layers:64, repeat:16` 即可。
- 内置：`Qwen3.5-35B / 122B / 397B`（**MoE 结构**，与 27B 同一套模块链与周期
  **10×(3×(GDN+MoE)+1×(GQA+MoE))** 即 [LA×3 + FA×1]，后半模块 FFN→MoE）：**35B = 10
  周期 40 层（LA×30+FA×10）、122B = 12 周期 48 层（LA×36+FA×12）、397B = 15 周期
  60 层（LA×45+FA×15）**。  `preIndex:true`；chunk 起点 = `_compute_slot_mapping_kernel`
  （下一 Prefill chunk 或 Decode）。GQA 证据为 `FusedInferAttentionScore`
  （Prefill / Decode 同算子）。`moeFFN:true` 声明后半层为 MoE —— UI
  显示「MoE 阶段」，匹配要求对窗 w1 的 MoE 证据
  算子过半（**27B 与 122B 同为 48 层，正靠此区分**；无证据 → 拒 MoE 声明 / Dense 声明
  须无过半证据）。397B 层数按周期数 15×4=60（需求原文「15*4=48层」为笔误——122B 已占
  48 层；若实际 48 层则与 122B 结构全同、无法区分，改 `layers:48, repeat:12` 一处即可）。
- 内置：`MiniMax-M3`（**60 层 = FA×3 + SA×57**，块边界 `[0,3,60]`；块定义
  `{repeat:3, parts:[['FA',1]]}` + `{repeat:57, parts:[['SA',1]]}`，`chain:'mm3'`、
  `singleTypes:['FA']`、`moeFFN:true`）。FA 层整层**单窗**（GQA + Partial RoPE + SwiGLU
  一体），SA 层 SparseAttention+MoE **对窗**——混合形态模型（与 GLM5.1 同为逐位形态校验：
  count 相同但形态不符 → 未知 + 「单位形态不符」警告）。**60 层 MoE 与 Qwen3.5-397B 同
  层数同 FFN 形态** → 靠链族门控区分（本卡 scheme='mm3' 只允许匹配 chain:'mm3' 候选；
  397B chain:'qwen'，实测两方向互斥验证）。`typeHints.FA:['FusedInferAttentionScore',
  '_triton_rope'…]`、`SA:['split_qkv_rmsnorm_rope','MsaIndexScore',
  'SparseAttentionScore']` 作模型专属条带/模块配色（仅当前数据集模型为 MiniMax-M3 时
  生效）。UI：架构注记「FA×3 · SA×57 · 每层含注意+MoE 两阶段」、层格 tooltip「FA 全注意
  （GQA）/ SA 稀疏注意（MoE 层，SparseAttention）」、图例「FA 全注意层/SA 稀疏注意层」、
  阶段子行名 SparseAttention（`ATTN_PHASE_NAME`）、摘要「层形态 3 单窗 + 57 对窗」、
  60 格 > 48 层 → 架构图 2 行网格 `repeat(30,1fr)`。实测：decode（64k cc16 3s）29 主 chunk
  ×(3 FA + 57 SA 对 + tail + 3 MTP 投机) + 87 采样 chunk；prefill 128k PP2 = **28+32 非均分**
  （pp0 4 chunk × 28 层无采样头前缀段 / pp1 32 层 + 3 MTP 末段段）。
- 内置：`A5-Step`（**47 层 = 11×(DSA×3+SFA)+DSA×3**，块边界 `[0,44,47]`；
  `{repeat:11, parts:[['DSA',3],['SFA',1]]}` + `{repeat:3, parts:[['DSA',1]]}`，
  `chain:'step'`、`unitForm:'pair'`）。DSA 层 = 全注意（`FusedInferAttentionScore`）+
  Dense FFN（`_swiglustep_kernel` + `MatMulV3` + `hcom_allReduce`）；SFA 层 =
  稀疏注意（`_indexer_qkz_kv_norm_rope_kernel` / `_csa_prefill_*` / `_sparse_attn_prefill_kernel`）
  + MoE（`MoeGatingTopK` / `GroupedMatmul` / `MoeInitRoutingV3` / `MoeFinalizeRouting` +
  `hcom_reduceScatter`）。层窗来自 **step 模块链**：首层 Q 的 `RmsNorm` 起链，其后模块界 =
  `_fused_add_rms_norm_cast_kernel`（层 2 起 Q-norm 与进入 FFN/MoE 共用，严格交替
  注意/后半）。前处理 = 连续 `_compute_slot_mapping_kernel` ~ 首个 `RmsNorm`；后处理 =
  第 47 层结束后至下一 `slot_mapping`（同一 chunk）。`typeHints.DSA/SFA/FFN/MoE` 作
  模型专属条带配色。UI：架构注记「11×(DSA×3+SFA)+DSA×3 · DSA=注意+FFN，SFA=注意+MoE」。
- 每模型另有 `chain: 'hc' | 'glm' | 'qwen' | 'mm3' | 'step'`（链族）——供**单卡 PP 前缀分片回退**门控：
  回退只尝试与本卡解析出的链方案同族的候选模型（见 §2 whole 口径），层数碰撞时不出跨族
  误报；改模型名（如 GLM5.1 → GLM5.2）也只需改 `id` 一处（缓存记录打开时按 id 重链）。
- 新模型：复制条目改 `id/layers/blocks`（repeat 结构，注意交替收尾层需与真实层序一致），
  保存刷新即可；结构结论只来自 HcPre/HcPost 硬计数，匹配失败显示
  **「未知模型（实测 N 层）」** 仍完整渲染。
- `SEMANTICS.markers`（models.js）：改 `layerStart/layerEnd`（前缀容差 `HcPre_<hash>_0`）、
  `mainStart`（Cast 子串）、`mainEnd`（ArgMax）匹配规则；`markers.hc`（DeepSeek 层型 /
  MoE 形态证据子串，含 `moeForms` 形态判定序）见 §2 hc 节；`utilCols` 为统计表 util 列配置。

---

## 4. 算子统计表（24 列口径）

- 分组键 = **(Name 精确值, Input Shapes 截断值)**；Count = 行数。
- 5 引导列：`Name | Input Shapes | Count | Duration(us)(总) | Duration(us)(平均)`，
  其后 19 列 util 按需求顺序追加（表头实际存在才显示）：
  - **time 列（10）**：aic_mac / aic_scalar / aic_mte1 / aic_mte2 / aic_fixpipe / aiv_vec /
    aiv_scalar / aiv_mte2 / aiv_mte3 / aiv —— `SUM` 聚合（缺值记 0 并角标缺省行数）；
  - **ratio 列（9）**：aic_mac / aic_scalar / aic_mte1 / aic_mte2 / aic_fixpipe / aiv_vec /
    aiv_scalar / aiv_mte2 / aiv_mte3 —— **耗时加权平均** Σ(ratio×dur)/Σdur（缺 ratio 行剔除并记缺省数；
    全缺显示 `—`）。
- **关于 `aic_mac_time(us)` 只出现一次**：需求清单中 `aic_mac_time(us)` 重复列出两次，
  而实际 profiling 表头与语义均为同一列，故按**表头去重一次**处理，不生成重复列。
- **模板为模型无关公共模块**：`stats.js aggregate` + `models.js utilCols/tableCols`
  不区分模型，凡算子数据（kernel_details.csv）实际存在这些列即按上述固定列序自动呈现
  （表头存在性驱动）；新版工具链数据（DeepSeek-V4 / Qwen3.5 实测）19 列全展示。
- **数据未采集利用率列 → 高亮警示条**（任意模型同规则，aic/aiv 列全缺即触发）：
  「⚠ 当前Profiling数据中未包含vec_time、vec_ratio等参数，请显示开启PipeUtilization。」
  （warn 配色加粗，不静默缺列）。旧版 Profiling 工具链（如 2026-06 GLM5.1 A3 双机实测）
  的 kernel_details.csv 及伴生文件（operator_details.csv / op_statistic.csv /
  trace_view.json / ascend_pytorch_profiler_*.db SQLite）均不含任何 aic/aiv 时长与占比列
  → 无源可取；需开启 PipeUtilization 重新采集 profiling 才能获得利用率数据。
- 平均列当部分行缺 Duration 时给出加权分子分母口径并在缺失行数时用角标提示（`N 缺`）。
- 底行合计 = 当前作用域全部行合计。

## 5. 数据与存储（隐私说明）

- 全程本机：读取目录句柄（授权后可复用，需授予的权限不丢失）、`kernel_details.csv`
  按 rank **gzip 压缩**存 IndexedDB（库 `pa-prof-agent`），打开时优先读缓存，无需重扫磁盘；
- 导入即解析缓存：结构树秒开（精简 seg 快照），算子明细在打开后解压懒解析——
  打开记录时进度框呈现「解析算子明细（本地解压 + 语义解析）」逐卡进度，**完成后
  短暂停留即自动关闭直接展示界面**（无需点「完成」；对话框被替换时自动跳过防误关）；
- **记录内模型快照导入时刻固化，打开时按 id 自动重链当前模型库**（如 C128A 交替
  结构更新后，旧缓存数据集无需重新导入即按新结构渲染类型标注/架构图/模块汇总条）；
- **引擎版本戳 + 打开时自动迁移**：解析/组装语义升级（如 Qwen 模型尾窗剔除、chunk 相位
  证据扩充、GLM A3 链识别、退化 whole schema 补全、单卡 PP 分片识别、MiniMax-M3 链
  识别、DeepSeek-V4 结构口径、GLM5.2 结构口径）会 bump `dataset.ENGINE_VER`（当前 18：
  Prefill/Decode 含主模型+投机推理，左树不再把 MTP 与 Prefill 平级成组；Decode 另按
  Input Shapes 第一维小（token 维）判定，三族共用；17 =
  Qwen3.5-35B 按 10×(3×(GDN+MoE)+1×(GQA+MoE)) 识别；slot_mapping 单独即切下一 Prefill
  chunk / Decode；Decode 耗时短但层数同 Prefill 不得当采样；16 =
  Prefill 中 Index+slot 在 MTP 之前时投机不并入下一 chunk；Qwen GDN 优先于 MiniMax，
  避免 27B 投机 mrope 被认成 61 层；15 = Index 后 slot_mapping 为跨族 chunk 起点），
  记录组装时戳
  `rec._ver`——旧引擎导入固化的缓存记录（如修复前 35B 的「未知模型 实测 41 层」、
  A3 修复前的退化 whole）在**重新打开时自动用缓存的 CSV blob 重解析
  重组装**（`importer.remigrate`，无需重新授权目录/重新导入），记录与精简快照一并刷新；
  缓存不可用时沿用旧记录并提示重新导入；
- 删除数据集级联清除 blob/快照/记录；配额 >60% 顶部提示、>90% 拒写；
- 不联网、不上传任何数据；换浏览器/清站点数据即需重新导入。

---

## 6. 开发 / 测试 / 目录结构

### 测试

```bash
# 在仓库根目录
node test/workload-analysis/test.js               # 引擎无头回归（CSV/语义/统计/数据集/导入编排/迁移）—— 1118 项全绿
                           #   含 GLM5.1：算子链切窗 153 窗/QBM3 缺失回退/尾缺失兜底/
                           #   Hc 方案守卫/形态感知匹配（count 相同形态不符拒配）
                           #   含 GLM5.1 A3（双 ANB 层链）：切窗 153 窗（3 单+75 对）/
                           #   chunk 首额外 RmsNorm 吸收进 L1 窗/chunk 末层无 #2 兜底封窗/
                           #   anbPair 判别优先于 A2（MM2 改名大小写敏感 0 命中）/
                           #   78 层 exact GLM5.1（layerRefs/主模型锚点）
                           #   含 Cast 锚定合并：混含 prefill/decode chunk（间隙 5.75×）→
                           #   decode chunk 8 碎片并回 25 chunk/无 Cast 不启用（32 chunk 8 采样）
                           #   含退化 whole schema 补全：noMarkers → passes/layerRefs/
                           #   markers/primaryIdx 字段齐备（打开崩溃回归，renderSummary 口径）
                           #   含 Qwen3.5-27B：模块链切窗 98 窗（12 周期 LA×3+FA×1）/
                           #   ArgMax 断链 brk 硬断 chunk/无 ArgMax 回退/Hc·GLM 共存守卫
                           #   （Qwen 优先）/全对窗形态校验/slim role 投递
                           #   含 Qwen3.5-35B/122B/397B（MoE）：MoE 证据窗标记
                           #   （GatingTopK/TokenUnpermute/旧版 Dispatch+Combine）/
                           #   48 层 Dense/MoE 同层数证据表决（whole+run 双路径）/
                           #   40·60 层周期展开/slim moe 投递
                           #   含 kernel CSV 模糊匹配（重命名兼容）：pickKernelName
                           #   精确名/.csv 后缀优先/字典序去歧/空集容错
                           #   含结构未识别自诊断：scheme/probe 标记普查字段/
                           #   noMarkers 警告普查+近似命中提示（Qwen/MiniMax/GLM 链不成立）/
                           #   whole 退化透传 seg 警告/run 无分层 stage 附普查/slim 携带
                           #   含 Qwen3.5 模型尾窗：链末奇数模块 = final norm+lm_head →
                           #   tail 标记/层单位剔除/耗时归后处理（35B 81 窗 = 40 对+尾）
                           #   含 chunk 相位：phaseOfPass 算子名证据判定（prefill 优先/仅
                           #   decode 证据/皆无→null）+ phaseHints 三族实测证据
                           #   （Qwen Chunk/Recurrent、GLM SparseFlashAttention、
                           #   DeepSeek SparseAttnSharedkv·VllmQuantLightningIndexer、
                           #   LightningIndexer 两族通吃）+ slim/whole/run 投递
                           #   含单卡 PP 前缀分片：GLM5.1 前 20/78 层（PP4）→ exact 整模型
                           #   回退（链族门控消解 20 层跨族碰撞/无 scheme 不回退/全对窗
                           #   形态拒配）+ Qwen 35B 分片 + MoE 证据表决 + 末段判别
                           #   （ArgMax 有无 → 层号全局化 33..43）+ ppStages 候选
                           #   含 MiniMax-M3：mm3 模块链切窗 121 窗（3 FA 单 + 57 SA/MoE
                           #   对 + tail + 3 MTP 投机短窗）/Gemma 对 run≥3 chunk 起点/
                           #   60 层链族门控（与同 60 层同 MoE 的 Qwen3.5-397B 双向互斥）/
                           #   PP 分片 28 前缀 + 32 末段（28+32 非均分，±2 容差；末段
                           #   layerRefs 29..60 全局层号）/多 chunk decode 投机计数不跨 chunk
                           #   累计（specCount=4/chunk）/PP2 run 组装 28+32=60 exact/
                           #   profiler 丢行残 chunk 剔除（pp0 1/6 chunk 缺 8 层 → 同步剔除
                           #   保 exact + 警告，chunkN 剔除后口径）/
                           #   SA 证据缺 → 退 Qwen 模块链
                           #   含引擎迁移：assemble 戳 ENGINE_VER / remigrate 用缓存
                           #   blob 重解析（旧「未知模型 41 层」恢复 exact 35B、保留
                           #   id/name/createdAt、err 卡保留、无缓存 → null）
                           #   含 DeepSeek-V4 层型证据（typed fixture）：窗级 idx/comp/sa
                           #   （Indexer→C4A/Compressor→C128A/SparseAttn→SWA）+ 4 种
                           #   MoE 形态（MegaMoE/MoeTokenUnpermute/DispatchFFNCombine/
                           #   Dispatch+Combine 两算子=MC2 未启用）+ slim 透传
                           #   （idx/comp/sa/moeForm/hcPreStart）
                           #   含 DeepSeek-V4 层型校验：不符仅告警不降级（C4A↔C128A
                           #   明细 + Indexer 改名提示/SWA 专属提示/旧 fixture 证据门
                           #   零扰动）+ PP 前缀·末段分片全局层号偏移告警（层 40）
                           #   含 DeepSeek-V4 Index 前处理锚：preUs = 锚~首窗/
                           #   modelStartUs = 锚起点/IndexCheck 不误判/无 Cast 仅 Index
                           #   不告警/缺锚回退 Cast 原口径
                           #   含 DeepSeek-V4 MTP 投机步：3×(SWA+MoE) 突发段 →
                           #   spec/specStep 1..3/specPre·specPost 段归属/chunk 级
                           #   mtp+specStep=3/43 层不被污染/mtpN=3·specCount=5（verify
                           #   串计入）/mtp:0 无标记·旧采样尾窗不误判
                           #   含 unknown 层数警告 PP 提示（单卡仅含部分层 → 导入
                           #   全 stage 卡重建）+ hc 谓词导出断言（Indexer/PreStart/
                           #   Compressor/SparseAttn/MoeHint 消歧矩阵）
                           #   含 GLM5.2：78 全对窗 exact（≠ 5.1 混合形态）/ DSA×21+SFA×57
                           #   周期 / AddRmsNorm（可与 DynamicQuantV2 融合）FFN 半层界 /
                           #   Index 前处理锚 / MegaMoE·DispatchFFNCombine·Dispatch+Combine
                           #   形态 / ArgMax 后 MTP×2（不计层）/ 周期不符拒配 + PP 提示 /
                           #   单卡前 20/78 层 PP4 分片 + slim 透传 dsa/sfa/ffn
node test/workload-analysis/accept-smoke.js       # 浏览器无头验收（需 Chrome；CHROME 环境变量可指定）—— 205 项
                           #   file:// 打开 → 空态 → 合成 whole/run 真实渲染管线断言
                           #   含新功能：架构图 43 格联动定位/模块汇总条 chip/
                           #   阶段子行展开选中/表头排序三态/筛选清除
                           #   优化：分 chunk 明细 3 行 + 点 chunk 2 联动 / ratio 列
                           #   两族单色(暖橙 aic=cube/冷青 aiv=vector，色相通道归属
                           #   判定+表头同族淡染恰两色)/行内最高实底加亮/图例行
                           #   回归：旧数据集过时模型快照 → mount 重链后偶数层 C128A
                           #   / 汇总条含 C128A（层 3/5=C4A、层 4/6=C128A 双形态断言）
                           #   GLM5.1：合成 78 层整模型（Dense×3 单窗 + DSA×75 对窗）
                           #   架构注记/树标签/阶段子行/模块 chip/层形态 KV 全链断言
                           #   GLM5.1-A3：双 ANB 层链合成 78 层 exact（MM2 改名识别）/
                           #   anbPair=77 判别/架构 Dense×3·DSA×75/树阶段子行全链断言
                           #   GLM5.1-A3 单卡 PP 分片：合成前 20/78 层无采样头 → exact
                           #   整模型回退（ppPrefix{stage:4}/层 1-20 警告/架构 78 格 =
                           #   20 实 + 58 淡格 .na/tooltip 覆盖层可点·未覆盖层标注/
                           #   摘要 exact（分片推断）+ PP 分片 KV/树仅层 1-20）
                           #   chunk 序列相位分组：whole 树 Prefill/Decode/采样三组 + Prefill
                           #   组内 Chunk k（点层带标题 Prefill 1 链路）/run chunk 分组
                           #   （Qwen：Prefill（1 · 分块预填充）|Chunk 1|Decode|Decode 1）
                           #   打开进度框自动关闭：迁移场景重开后算子明细解析完成 →
                           #   进度框自动关闭（无需点击「完成」直接展示界面）
                           #   架构图超深溢出防护：GLM A3 78 层（整模型 + 单卡分片）
                           #   单行溢出 → 网格 2 行均分 repeat(39,1fr)
                           #   统计表无利用率列数据（旧版工具链表头）：高亮警示条
                           #   「未包含vec_time、vec_ratio等参数，请显示开启
                           #   PipeUtilization」+ warn 底色样式断言，不静默缺列
                           #   退化 whole 打开：noMarkers → schema 补全渲染「主 chunk 0/0」
                           #   + 旧缓存记录（缺 passes/layerRefs 字段）打开不崩回归
                           #   Qwen3.5-27B：合成 48 层整模型（LA×36+FA×12 全对窗 +
                           #   投机链 2 窗）——FFN 阶段标签（非 MoE）/LA·FA chip/
                           #   树 tag/架构注记/条带图例全链断言
                           #   Qwen3.5-122B（MoE）：同 48 层合成 + 后半模块 MoE →
                           #   exact 122B（非 27B，slim moe 证据端到端）/MoE 阶段
                           #   标签·chip（非 FFN）/架构注记注意+MoE 两阶段
                           #   Qwen3.5-35B run（4 卡 tp 副本单 stage）：模型尾剔除
                           #   端到端 exact 40 层 / Prefill·Decode 相位标签（树 chunk
                           #   节点+分 chunk chip+折叠头计数）/「卡（4）」组逐卡可见
                           #   （tp/ep 并行副标题+代表 tag）且点 tp1 卡即切条带
                           #   注意阶段行层型专属名：Flash=C4A、GLM=DSA、Qwen=
                           #   LinearAttention/FullAttention（通用「注意力阶段」不再
                           #   出现于已命中模型）/ 单 stage（无 PP 切分）节点与摘要
                           #   不冠 pp·PP 字样 / 条带标题「chunk N」去「模型 chunk」后缀
                           #   图例按模型裁剪：Flash 含 SWA/C4A/C128A+Hc 标记、GLM 含
                           #   Dense/DSA、Qwen 含 LA/FA+FFN/MoE 阶段（无 SWA 等未具备条目）
                           #   MiniMax-M3 整模型：合成 60 层 exact（mm3 链命中，非同 60
                           #   层同 MoE 的 Qwen3.5-397B）/121 窗 4 chunk/投机 4·ArgMax 5/
                           #   架构图 60 格 2 行网格 repeat(30,1fr) 溢出防护/架构注记
                           #   FA×3·SA×57/层格 tooltip FA 全注意(GQA)·SA 稀疏注意/
                           #   树层 1 tag FA·层 4 tag SA/FA 单窗层无阶段子行·SA 层
                           #   SparseAttention/MoE 阶段子行/层形态 3 单窗+57 对窗/
                           #   图例 FA/SA（无 LA/Dense/Hc）
                           #   MiniMax-M3 单卡 PP 末段分片：合成后 32/60 层（无 verify）
                           #   → exact 整模型（ppPrefix{stage:2,tail:true} 后缀匹配）/
                           #   架构 60 格=32 实+28 淡格 .na/tooltip 覆盖层可点·未覆盖
                           #   标注/树层 29-60 全局层号（无层 28）/警告单卡为 PP 末段
                           #   分片/摘要 exact（分片推断）+后 32/60 层
                           #   DeepSeek-V4 typed：86 窗 + Index 锚 + MTP×2 + MegaMoE
                           #   渲染全链；Dispatch+Combine 第二挂载标「MC2 未启用」
                           #   GLM5.2：合成 78 对窗 exact（DSA×21·SFA×57 / DSA+FFN 前 3 层
                           #   / Index 前处理 / MegaMoE + MTP×2 Indexer+SFA+MoE）/
                           #   图例 DSA/SFA（无 Dense）/ 单卡前 20/78 层 PP 分片
                           #   引擎迁移：篡改记录为旧版本（_ver=1 + 未知模型 41 层）→
                           #   重新打开自动用缓存重解析恢复，_ver 刷新为当前引擎
                           #   修复回归：kernel_details.csv 重命名（kernel_details_
                           #   0925.csv）模糊命中端到端导入 + 无命中精确文案
                           #   DeepSeek-V4-Flash 层型证据：合成 typed 86 窗（SWA/C4A/
                           #   C128A 按层序 + MegaMoE）+ Index 锚 + IndexCheck 干扰 +
                           #   MTP×2（SWA+MoE 对窗 + verify 串）→ exact 43 层/零警告/
                           #   preUs·mtpN·moeForm 摘要「MoE 形态 MegaMoE 全融合 ·
                           #   MTP×2（SWA+MoE）」/架构注记 C4A×21 + MoE 形态/树
                           #   「投机步 1·2」「投机推理（MTP×2 · SWA+MoE）」「SWA 注意」/
                           #   modbar 未计入占比注记/图例 MTP 投机（SWA+MoE）
                           #   DeepSeek-V4 Dispatch+Combine 形态：第二挂载 → 摘要与
                           #   架构注记「Dispatch+Combine（MC2 未启用）」
```

`node test/workload-analysis/test.js real <目录>` 可对真实 Profiling 目录跑集成（阶段 0 的 cc192/A2/0728 数据另有
本目录 `probe.js` / `probe-report.md` 校准报告）。

### 架构

```
index.html         入口（file:// 直开；不用 ES module 以规避 CORS）
js/
  util.js          常量/格式化
  csv.js           RFC4180 稳健解析（BOM/CRLF/引号/尾随 \t/N-A）+ 新旧表头归并
  models.js        模型库 + 语义常量（§3）
  seg.js           语义核心：标记定位/chunk 切分/层窗/主模型锚点（纯函数；scheme/probe
                   方案普查与 noMarkers 自诊断警告；Qwen 模型尾窗 tail 标记、
                   MiniMax mm3 状态机（FA 单窗/SA 对窗/MTP 投机短窗）、
                   chunk 相位 Prefill/Decode 算子名证据判定）
  stats.js         算子统计聚合（纯函数）
  dataset.js       whole/run 组装、模型匹配、层区间重建（纯函数；ENGINE_VER 版本戳，
                   解析语义升级时 bump → 旧记录打开自动迁移）
  scanner.js       目录扫描（FSA 优先，HTTP 回退 webkitdirectory）、rank 名解析、
                   形态判定（`dpX_ppX_…_rankX_`）、kernel CSV 模糊匹配
                   （文件名含 kernel_detail 即命中，重命名兼容）
  parse.worker.js  classic worker 入口（主线程回退亦可用）
  store.js         IndexedDB（kv / 数据集级 / gzip blob / 精简 seg）
  importer.js      导入编排（逐 rank 解析 → 记录 → 缓存）+ remigrate 缓存重解析迁移，
                   Node 可测
  md.js            Markdown → HTML（测试与独立页仍可引用；站点环境壳加载 `/agent/md.js`
                   与 `dist/agent.bundle.js`——**file:// 下跳过挂载**，避免静态根路径引用
                   报 ERR_FILE_NOT_FOUND，控制台保持零错误；ui 侧 PA.agent 判空防护）
  ui.js            渲染层：树(含层→注意(层型专属名)/MoE·FFN 阶段子行)/架构示意条带/
                   模块汇总条/条带(canvas)/统计表(排序+筛选)/抽屉/对话框
  main.js          应用编排 + 浏览器自启动 + 旧记录打开时 _ver 比对自动迁移
diag.js            真实 Profiling 结构识别诊断（node frontend/workload-analysis/diag.js
                   <根目录>；标记普查 → 逐卡 seg 方案/窗形 → whole/run 模型命中）
probe.js / probe-report.*   阶段 0 样本校准
```

助手源码与产物在 **`frontend/agent/`**（`npm run build` → `dist/agent.bundle.js`），不在本目录。
自动化测试在仓库根 `test/workload-analysis/`（`test.js` 1118 断言、`accept-smoke.js` 205 项）。

### 验收对照

| 项 | 内容 | 手段 |
|---|---|---|
| A1 | file:// 打开、空态引导、导入 run（8 rank 分卡） | 真实目录需手动授权；import 管线（显式读取 ✓/✗ 日志 + 失败回显对话框 + 部分失败后打开）由 accept-smoke 场景 3 stub 目录选择器覆盖 |
| A2 | 导入整模型单 rank → whole；CSV 被重命名（文件名含 `kernel_detail`）仍可读取；无任何命中 → 精确文案 | test.js 覆盖模糊匹配与文案（12 项）；accept-smoke 场景 3 含重命名文件端到端导入；手动走权限流 |
| A3 | 无 ASCEND 输出目录 → 「此份Profiling未解析，请解析后导入」 | test.js（scanner/UI 文案同一常量源） |
| B1 | 摘要卡数字与 probe 报告一致（主模型起止/前处理/后处理/投机） | test.js 引擎断言 + accept-smoke 合成渲染 |
| B2 | 结构树 / 条带宽 ∝ Duration / 统计表三作用域列序 | accept-smoke DOM/渲染断言 + 手动核对 |
| B3 | 复制 TSV / 下载 CSV（BOM） | 浏览器手动（Blob URL） |
| B4 | 模型库交替结构（C4A×21/C128A×20、Pro 30/29、第3层起严格交替） | test.js 结构断言 |
| B5 | 架构图 43 格 + 点击联动定位 / 阶段子行展开选中 / 模块汇总条 chip 高亮 / 排序 ▲▼ 三态 / 筛选清除（whole+run 双形态） | accept-smoke DOM/点击/输入断言 |
| B6 | 旧缓存数据集（模型库更新前导入）打开即按当前库重链渲染：偶数层 C128A、模块汇总条含 C128A chip | accept-smoke stale 快照回归断言 |
| B7 | run 整体汇总 = Σ 全部 chunk；整体条下方逐 chunk 模块明细（chip/占比/迷你条），点行联动树/条带选中该 chunk | accept-smoke 分 chunk 场景（3 行 + 点击 chunk 2 断言） |
| B8 | 统计表 ratio 列两族单色（暖橙 aic=cube / 冷青 aiv=vector，底色∝占比、表头同族淡染）+ 行内占比最高格实底加亮 + 图例 | accept-smoke ratio 场景（aic/aiv 色相通道归属 ≥1 / 表头淡染恰 2 色 / td.ut.top / 图例含 cube+vector） |
| B9 | GLM5.1 算子链整模型：3 Dense 单窗 + 75 DSA+MoE 对窗 = 78 层/153 窗；QBM3 缺失回退、层尾缺失兜底、Hc 共存守卫；架构图 Dense×3·DSA×75、树「层 N」标签与阶段子行差异、模块 chip Dense/DSA/MoE、层形态 KV、模型专属配色 | test.js 引擎断言（87 项）+ accept-smoke GLM 场景（合成 78 层渲染全链断言） |
| B10 | Qwen3.5-27B 模块链整模型：GemmaRmsNorm 起链 + AddRmsNormBias 模块边界 → 48 层（12 周期 LA×3+FA×1）×(注意+FFN) 对窗 = 98 窗 + 投机链断链硬断 chunk；FIA→FA 判别；方案优先 Hc>Qwen>GLM；全对窗形态校验；Dense 模型 FFN 阶段标签/chip（非 MoE）、LA/FA 专属配色与条带图例 | test.js 引擎断言（94 项）+ accept-smoke Qwen 场景（合成 48 层渲染全链断言，含前/后处理与投机摘要） |
| B11 | Qwen3.5 MoE 系列（35B=40 层/122B=48 层/397B=60 层，周期同 [LA×3+FA×1]）：后半模块 MoE 证据算子（MoeGatingTopK/MoeTokenUnpermute/旧版 Dispatch+Combine/MegaMoE）→ 窗 moe 标记（slim 投递）；**27B 与 122B 同为 48 层 → 对窗 w1 证据多数表决区分**（whole 逐层 / run 跨 stage 累计 + matchModel ffnForm 过滤）；MoE 阶段标签/chip（非 FFN）；vllm-ascend 各版本算子名兜底 | test.js 引擎断言（80 项：三模型整模型 + 旧版形态 + 证据多数/过半边界 + run 双路径 + slim moe）+ accept-smoke Qwen MoE 场景（合成 48 层 MoE 渲染全链断言） |
| B12 | 结构未识别自诊断：四方案（Hc/MiniMax/Qwen/GLM）均不成立或链未成形 → noMarkers 退化时警告条给出标记普查（GemmaRmsNorm×N…）+ 近似命中提示（差哪类标记：Gemma+ANB 缺 SA 证据 → MiniMax 不成立退 Qwen；Gemma 缺 ANB → Qwen/MiniMax 不成立）+ 四方案成立条件；whole 退化记录透传 seg 警告；run 无分层 stage 附普查（区别纯通信卡）；`node frontend/workload-analysis/diag.js <根目录>` 命令行复现导入管线逐卡定位 | test.js 引擎断言（scheme/probe 字段、普查计数回显、Qwen/MiniMax/GLM 链不成立提示、whole/run 透传、slim 携带） |
| B13 | Qwen3.5 模型尾窗：链末奇数模块（final norm + lm_head）→ `tail` 标记，不算层单位（层结构 / 后处理同口径剔除，whole postUs 用末个模型窗），修复 35B 每个 chunk 41 单位不匹配 → exact 40 层；`ChunkGatedDeltaRuleFwdH` 等 GDN 算子随 exact 命中归 LA 线性注意（模型专属 typeHints 门控，跨模型关键字不误染） | test.js 引擎断言（尾窗判定 + postUs 口径 + slim tail 投递 + 平衡链回归）+ accept-smoke Qwen run 场景（4 卡 × 81 窗 → 40 对 exact） |
| B14 | chunk 相位（Prefill/Decode）：chunk 内算子名子串证据判定（`phaseHints` 配置；prefill 优先于 decode、皆无 → null）→ 树 chunk 节点 / 分 chunk 明细 chip / 折叠头计数均按相位化标签（Prefill 1、Decode 2…，无相位回退 chunk N） | test.js 引擎断言（phaseOfPass 边界 + phaseHints + whole/run/slim 投递）+ accept-smoke Qwen run 场景（passPhases [prefill,decode] + 标签/chip/折叠头断言） |
| B15 | 图例按模型裁剪：仅显示命中模型实际具备的层型（Qwen3.5=LA/FA、GLM=Dense/DSA、DeepSeek=SWA/C4A/C128A）+ 通用条目（FFN/MoE 阶段、通信、Cast、ArgMax、其他；Hc 标记仅 Hc 方案数据出现）；未命中模型不显示层型（与条带 catOf 模型门控一致） | accept-smoke 图例断言（Flash / GLM / Qwen-27B / Qwen-35B 四场景正反断言） |
| B16 | run tp 副本卡展示：stage 节点「N 卡并行 · 代表 tpX·epX·rankX」（单 stage 无 PP 切分直接标「N 卡并行」不冠 pp，摘要「N 卡并行 run（无 PP 切分）」）+「卡（N）」组逐卡列出（短卡名 / 分层·无标记·失败状态 / 代表 tag）；点卡切到该卡条带/统计，算子明细未就绪时 main.ensure 后台按需解析（条带先显示「解析算子明细中…」占位） | accept-smoke Qwen run 场景（卡组 4 行 + tp/ep 并行副标题 + 恰一代表 tag + 点 tp1 卡切条带断言；单 stage 无 pp 前缀 + 摘要文案断言） |
| B17 | 引擎版本戳与旧记录自动迁移：assemble 戳 `rec._ver = dataset.ENGINE_VER`（解析语义升级时 bump）；打开旧引擎导入固化的缓存记录（_ver 不符，如修复前 35B「未知模型 实测 41 层」）→ 自动用缓存 CSV blob 重解析重组装（importer.remigrate，保留 id/name/createdAt、err 卡容忍、精简快照一并刷新），无需重新授权导入；缓存不可用沿用旧记录并提示 | test.js 引擎断言（版本戳 + remigrate 恢复 exact 35B + err 卡保留 + 无缓存 null）+ accept-smoke 迁移场景（篡改 _ver=1/41 层/unknown → 重开恢复） |
| B18 | 注意半层阶段行层型专属名：LA 层 LinearAttention、FA 层 FullAttention、SWA 层 SlidingWindowAttention（代号型层型 C4A/C128A/DSA 原样；未命中模型回退通用「注意力阶段」），条带标题同步「chunk N · 层 j · 层型名」；「模型 chunk」后缀移除（树/条带标题统一「chunk N」/「Prefill·Decode N」/「chunk N」） | accept-smoke 四场景断言（Flash=C4A、GLM=DSA、Qwen=LinearAttention/FullAttention 且通用名不再出现；bandTitle「chunk 1」） |
| B19 | GLM5.1 A3 工具链（双 AddRmsNormBias 层链，实测 Prefill-PP4DP1TP8-A3 双机）：层起 RmsNorm 首个为准（chunk 首额外 RmsNorm 吸收）、注意半层止于 ANB#1、后半 [#1→#2 止]、后半 MoE 提示 → DSA 对窗 / 无 → Dense 单窗、chunk 末层无 #2 兜底封窗；MM2 改名 MatMulCommon_MatMulV2（大写 M）+ QBM3 多个 + Slice 层中 → 均不作边界；anbPair>0 判 A3 优先于 A2；**Cast 锚定合并**：混含 prefill/decode chunk 时 decode chunk 内间隙 5-7× 被过切 → chunk 边界间隙区无 Cast 的切分并回前一 chunk（仅 GLM 方案，Hc 采样突发段/Qwen brk 硬断不受影响） | test.js 引擎断言（A3 切窗/判别/78 层 exact + 合并 25 chunk/无 Cast 32 chunk 对照 + A2 fixture anbPair=0 回归，66 项）+ accept-smoke GLM A3 场景（合成 78 层 exact 渲染全链）+ A3 双机 2 份真实数据 diag 验证（25/27 chunk × 37 窗，role 425/425/75 精确） |
| B20 | 退化 whole 记录 schema 补全与打开防崩（用户实测「打开失败：Cannot read properties of undefined (reading 'length')」）：noMarkers 退化时 buildWhole 补齐 passes/layerRefs/markers/primaryIdx 字段，ui.renderSummary 对 rec.passes 判空（缺字段旧记录同样可开）；ENGINE_VER bump → 3，修复前导入的退化记录重新打开自动迁移重解析 | test.js 引擎断言（退化 schema 字段 + renderSummary 口径 0/0）+ accept-smoke 退化 whole 场景（新记录渲染「主 chunk 0/0」+ 旧记录缺 passes/layerRefs 字段打开不崩） |
| B21 | 单卡 PP 前缀分片模型识别（用户实测【GLM5.1】Prefill-PP4DP1TP8-A3 双机：单卡 whole 只见前 20/78 层 → unknown）：整模型未命中后回退匹配——层数 L ∈ [floor(layers/s), ceil(layers/s)]（`ppStages=[2,3,4,6,8,16]`）+ 前 L 层单位形态逐位吻合 + **链族门控**（本卡链方案 = 候选 `chain`，消解 20 层 GLM/DeepSeek-Pro/Qwen35B 跨族层数碰撞）+ MoE 证据表决 → 命中整模型（`exact（分片推断）`，`rec.layers`=整模型层数）；卡内 ArgMax 采样头 → **末段**判别（覆盖 [total-L+1, total]，树/统计/定位层号全局化），否则前缀段；UI 摘要「PP 分片」KV、架构图整模型层格（未覆盖淡格 .na 不可点 + 注记）、警告引导导入全部 stage；run 多卡路径不走回退；ENGINE_VER bump → 4 | test.js 引擎断言（GLM 20 层分片 exact/门控反证 hc 族命中 Pro/无 scheme 不回退/全对窗拒配 + Qwen35B 分片 + MoE 表决 + 末段 layerRefs 33..43 + ppStages 候选 + cc192 真实 11 层 Flash stage4，33 项）+ accept-smoke GLM A3 分片场景（合成 20/78 层：ppPrefix/78 格 58 淡格/摘要与架构标注/树层 1-20，10 项）+ 真实数据 diag（A3 双机 2 份 → 前 20/78；cc192 8 卡 → 6×前 11/43 + 2×末段后 10/43 层 34-43） |
| B22 | chunk 序列相位分组（三族通用）：whole chunk 序列按 **Prefill（n chunk · 分块预填充）/ Decode（n chunk · 自回归解码）/ 采样·未标注** 三组呈现（仅渲染存在的组、组内保持时序），Prefill 组内每个 chunk 标 **Chunk k**（相位内序号，与分 chunk 明细 chip 一致）、Decode 组内标 **Decode k**、采样/无相位 chunk 归末组保留「chunk N」；run 树 stage 内 chunk 同规则分组；无相位 chunk（nPhased=0）→ 平铺回退零改动；phaseHints 补 GLM/DeepSeek 实测 prefill 算子（SparseFlashAttention / SparseAttnSharedkv / VllmQuantLightningIndexer / LightningIndexer 两族通吃）——GLM/DeepSeek chunk 此前全部无相位；ENGINE_VER bump → 5（旧记录打开自动迁移获相位） | test.js 引擎断言（phaseHints 三族配置 + phaseOfPass GLM/DeepSeek 证据 + 合成 A3 3 chunk 全 prefill + buildWhole 投递，6 项）+ accept-smoke（whole 树分组标签 + 点层带标题「Prefill 1」链路 + Qwen run chunk 分组标签，3 项）+ 真实数据 diag（A3 双机 25 chunk 全 prefill；cc192 pp0-2 12 chunk 全 prefill + pp3 24 chunk 含采样） |
| B23 | 打开记录的算子明细解析进度框完成即自动关闭（用户实测：切换数据集后须点「完成」才能关闭进度框，不易用）：`progressBox.done(msg, autoCloseMs)` 第二参给定时完成态停留后自动关闭（打开记录后台解析 400ms、引擎迁移成功 800ms、取消 300ms）——加载过程照常呈现逐卡进度、完成后直接展示界面；**对话框替换防护**（alive 检查：done/fail 前校验本模态仍挂在当前对话框，被新 showDlg 替换则不动新框，修复旧迁移 800ms 定时器误关后续解析框/旧 done 向新框注入「完成」按钮的竞态）；导入流程（带日志回显）保留「完成」按钮供查阅 | accept-smoke 迁移场景收尾断言（重开 → 算子明细解析完成 → 进度框自动关闭无需点击，修复前该断言超时失败） |
| B24 | 架构图超深模型溢出防护（用户实测 GLM5.1 78 层：前 3 Dense + 后 75 DSA、PP 高亮 20 层，单行渲染尾部溢出左列）：左列内容宽 ~272px，层格最小 2px + 缝 3px → 单行极限 48 层；`renderArch` 超出即切**网格多行均分**（`#arch.multi` CSS + 行内 `repeat(ceil(n/行数), 1fr)`：≤96 层 2 行、更深 3 行，层序逐行从左到右），≤48 层保持原单行 flex 布局零变化；整模型与单卡 PP 分片（78 格含淡格）同规则 | accept-smoke GA/GS 断言（archCls 含 multi + archGrid = `repeat(39, 1fr)`，整模型 + 分片双场景） |
| B25 | 算子统计列模板公共化确认 + 无利用率列数据高亮警示（用户实测 GLM A3 视图只见 Name/Input Shapes/Count 等列，期望与 DeepSeek-V4/Qwen3.5 一致展示 aic_mac_ratio 等 19 列）：模板本就是模型无关公共模块（`stats.js aggregate` 按 CSV 表头存在性驱动、`models.js utilCols/tableCols` 列序 = 需求清单，`aic_mac_time(us)` 重复列去重），time 列 SUM / ratio 列耗时加权平均；排查结论——2026-06 GLM A3 双机实测的 kernel_details.csv 及全部伴生文件（operator_details.csv / op_statistic.csv / trace_view.json / SQLite db TASK·COMPUTE_TASK_INFO 表）均无任何 aic/aiv 列 → `present=0`，界面在图例位显示**高亮警示条**「⚠ 当前Profiling数据中未包含vec_time、vec_ratio等参数，请显示开启PipeUtilization。」（warn 配色加粗、任意模型同规则、不静默缺列）；新版工具数据自动展示全部 19 列 | 真实数据端到端验证（Qwen3.5 实测 CSV present=19、SUM/加权值正确；GLM A3 实测 CSV present=0）+ accept-smoke GA 断言（警示文案两关键词 + warn 底色非透明样式，fixture 切换为旧版工具链 4 列表头） |
| B26 | MiniMax-M3 模块链整模型：`GemmaRmsNorm`+`AddRmsNormBias`+SA 证据（split_qkv_rmsnorm_rope / MsaIndexScore / SparseAttentionScore）→ **mm3 链优先于 Qwen 方案**（同用 Gemma/ANB，以 SA 证据区分；证据缺退 Qwen 链 + 近似命中提示）；**3 FA 全注意层单窗**（GQA `FusedInferAttentionScore`、Partial RoPE `_triton_rope`、起始 `DynamicQuantV2`+`QuantBatchMatmulV3`、`ClippedSwiglu`）+ **57 SA 稀疏注意层对窗**（attn 半层 ANB 起 + moe 半层 `MoeGatingTopK`/`MegaMoE`…）= 60 层 / 121 窗（+tail final norm·lm_head 不计层 + 3 MTP 投机单短窗独立采样 chunk）；Gemma 对 run≥3 = chunk 起点（无 ArgMax 的 PP 卡可靠此切 chunk）；**60 层 MoE 与 Qwen3.5-397B 同层数同 FFN → 链族门控双向互斥**；投机 chunk「全窗均 short」两分类（decode 投机 chunk 占多数 87/116，时长阈值失效）；投机计数 = 主模型止后 ArgMax 数（decode specCount 4 = verify+3 MTP；PP 末段无 verify → 3）；单卡 PP 分片 28 前缀 / 32 末段（**28+32 非均分**，±2 容差 + 末段 ArgMax 判别 + 末 L 层形态逐位）；run 对齐 profiler 丢行残 chunk 剔除（<20% 同步剔除保 exact）；UI：架构注记 FA×3·SA×57、层格 tooltip、FA/SA 图例、SparseAttention 阶段名、层形态 3 单窗+57 对窗、60 格 2 行网格 | test.js 引擎断言（96 项：切窗 121 窗/链族门控双向/PP 前缀+末段分片 layerRefs/多 chunk decode 投机计数/PP2 run 组装 28+32=60/丢行残 chunk 剔除/SA 证据缺退化）+ accept-smoke MiniMax 双场景（整模型 60 层 exact 渲染全链断言 + PP 末段分片 60 格 32 实 28 淡格/树层 29-60，23 项）+ 真实数据 diag 验证（decode 64k cc16 3s：29 主 chunk + 87 采样 chunk，主 chunk 3 FA+57 SA 对+tail+3 MTP，specCount=4/chunk；prefill 128k PP2：pp0 4 chunk × 28 层前缀 / pp1 32 层末段 + 3 MTP 无 verify） |
| B27 | DeepSeek-V4-Flash 结构识别增强（层型证据 / MoE 形态 / Index 锚 / MTP 投机步）：hc 窗内算子证据（`markers.hc`）标 `idx/comp/sa`（Indexer→C4A、Compressor→C128A、SparseAttn→SWA）+ `moeForm`（4 种版本形态，优先级 MegaMoE > MoeTokenUnpermute > DispatchFFNCombine > Dispatch+Combine 同窗两算子 = **MC2 未启用**），slim 透传；exact 命中后**层型校验仅告警不降级**（记录级证据门（无 idx/comp 直接返回）+ 无证据层跳过 + 逐层明细上限 10 条；PP 末段按全局层号偏移 `模型层数−卡内层数`；run 多卡本版不校验）；hc 前处理 = `aclnnIndex_IndexAiCore_Index` 锚（IndexCheck 不含该子串天然消歧；缺则回退 Cast，合法版本差异不告警）；hc MTP 投机步 = 主 ArgMax 后 SWA+MoE 短窗组逐 ArgMax 闭合成步（`spec/specStep` + 首末窗 `specPre/PostS/E` 段归属；`mtpN` **不计层数**；普通采样尾窗 ArgMax 落在窗内永不闭合，天然区分）；UI：摘要「MoE 形态」KV（Dispatch+Combine 标「MC2 未启用」）+ 架构注记、「MTP×N（SWA+MoE）」标签（摘要/树分组/modbar 未计入占比注记/图例）、树「投机步 N」子节点与「SWA 注意」阶段名；unknown 层数警告附 PP（流水线并行）提示；`index.html` 修复：`/agent/*` 脚本 file:// 下条件挂载（消除双击打开时控制台 404，站点环境加载不变）；ENGINE_VER bump → 9（旧记录打开自动迁移） | test.js 引擎断言（223 项：typed 层型证据 + 4 形态 + slim 透传 + 校验仅告警 + PP 前缀/末段分片偏移 + Index 锚消歧与 Cast 回退 + MTP 步/段归属/层数不污染 + mtp:0 兼容 + PP 提示 + 谓词消歧矩阵）+ accept-smoke DeepSeek-V4 双场景（typed 86 窗 + Index 锚 + MTP×2 + MegaMoE 渲染全链断言；dispatchpair 第二挂载「MC2 未启用」标注，16 项） |
| B28 | GLM5.2 结构识别（78 层全对窗 + 1 MTP 不计层）：`3×(DSA+FFN)+18×(SFA×3+DSA)+SFA×3` = DSA×21+SFA×57，与 GLM5.1（3 单窗 Dense+75 对窗）同 78 层同 glm 链靠形态互斥；DSA+FFN 半层界 = AddRmsNorm（非 Bias，可与 DynamicQuantV2 融合）+ QuantMatmul；SFA = SparseFlashAttention 无 Indexer；MoE 形态同 hc（含 Dispatch+Combine = MC2 未启用 / MegaMoE 全融合）；前处理 Index~首 RmsNorm；ArgMax 断主模型后模糊 MTP（Indexer+SFA+MoE）；层数不符提示 PP，结构证据不符仅告警；run 多卡拼单位形态但不走 PP 前缀回退；ENGINE_VER bump → 10 | test.js 引擎断言（模型库展开/整模型 exact+Index+MegaMoE+MTP/DispatchFFNCombine/Dispatch+Combine/融合 FFN/周期拒配+PP 提示/20 层 PP4 分片+slim）+ accept-smoke GLM5.2 双场景（78 对窗渲染全链 11 项 + 前 20/78 分片 3 项） |
| B29 | 跨族 chunk 起点：`aclnnIndex_IndexAiCore_Index` 后的 `_compute_slot_mapping_kernel` 对随后首窗打 brk（GLM/Qwen/hc/mm3 共用），投机段不得并入下一 chunk；GLM 不再用 Cast 结束 MTP（Cast 常夹在 ArgMax 与投机之间，会把 MTP 算进下一 chunk → 81 层无法识别）；Cast/Index/slot 仍作 GLM decode 过切合并锚。ENGINE_VER bump → 15 | test.js 引擎断言（GLM5.2 Index+slot 硬断 + ArgMax 后夹 Cast 仍 78 层；Qwen3.5-27B 投机 FA+FFN 不并入下一 chunk） |
| B30 | Prefill 投机粘连：Index+slot 出现在 MTP 之前时保持 afterMain，投机标 spec 后再硬断下一主 chunk（78+3≠81）；Qwen3.5-27B 的 `split_qkv_rmsnorm_mrope` 不再命中 MiniMax SA（GDN 优先于 mm3），避免被切成约 61 层未知。左树 Prefill/Decode 子项统一为 `Chunk k/n`。ENGINE_VER bump → 16 | test.js（GLM slotThenMtp 仍 78；Qwen mrope 仍 qwen/48）+ accept-smoke Chunk k/n 标签 |
| B31 | Qwen3.5-35B：结构 10×(3×(GDN+MoE)+1×(GQA+MoE))=40 层；`_compute_slot_mapping_kernel` 单独即切下一 Prefill chunk 或 Decode；Decode 层窗数与 Prefill 同量级不得因耗时短被标采样；Prefill/Decode = 算子名（Chunk* 优先 / Recurrent*）+ 时长兜底（Decode 前处理+主模型+后处理明显短于 Prefill）；GQA = FusedInferAttentionScore（Prefill/Decode 同算子）。ENGINE_VER bump → 17 | test.js（35B 周期展开 / FIA 为 GQA / 无 Index 双 Prefill 各 40 层 / Prefill+短 Decode 相位与不当采样） |
| B32 | Prefill/Decode 含主模型+投机推理：全 spec 的 MTP 并入上一主 chunk，左树挂在所属 Chunk 下（不再与 Prefill 平级「投机推理」组）；切界仍是 `_compute_slot_mapping_kernel`。Decode 另按 Input Shapes 第一维小（≤16 或同文件大/小维差 ≥8×）判定，三族共用；时长兜底仍覆盖含投机后的 Prefill ≫ Decode。ENGINE_VER bump → 18 | test.js（GLM/Qwen/DeepSeek MTP 并入主 chunk；形状首维 Prefill/Decode）+ accept-smoke 树标签仍见 MTP 步、DSV 1 个主 chunk |
| B33 | A5-Step 结构识别（47 层全对窗）：`11×(DSA×3+SFA)+DSA×3` = DSA×36+SFA×11；step 模块链（首层 `RmsNorm` + `_fused_add_rms_norm_cast_kernel` 交替注意/FFN·MoE）优先于 MiniMax/Qwen/GLM；DSA = `FusedInferAttentionScore`+Dense FFN，SFA = `sparse_attn_prefill`/indexer+MoE；前处理 = 连续 `slot_mapping` ~ 首个 RmsNorm；后处理 = 末层至下一 slot_mapping；链族门控 `chain:'step'`；周期不符拒配；PP 前缀 12 层（3 周期）分片推断。ENGINE_VER bump → 29 | test.js（模型库展开 / 谓词 / 整模型 exact+slot 前处理 / 双 chunk / 周期拒配 / PP12 分片 / slim） |
| C1 | 重启秒开（缓存结构树）→ 懒解析算子 | 浏览器手动 |
| C2 | A2 全流程、prof_0728 退化视图（noMarkers）不崩 | test.js real 数据 + 浏览器手动 |
| C3 | 删除级联、配额提示 | store.js 单测 + 手动 |

**已知说明**：导入需要目录授权（Chrome/Edge 提示）；页面不可跨浏览器共享数据。
