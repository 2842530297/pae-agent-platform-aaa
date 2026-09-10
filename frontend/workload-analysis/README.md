# 昇腾 Profiling 模型结构耗时可视化

平台工作台挂载 Profiling 目录；本页在平台里只做可视化（`?embed=1` 隐藏导入）。也可单独用 Chrome / Edge 打开 `index.html` 在页内导入。通过 `http://IP` 部署时没有 File System Access API（只在 HTTPS / localhost 提供），页面会回退到系统文件夹选择器。

---

## 1. 使用

1. 在平台**工作台**挂载目录；或用 **Chrome / Edge** 单独打开本页导入。服务器部署请用 HTTPS（或接受 HTTP 下的文件夹选择器回退）。
2. 平台内嵌时为空态 → 「请先在工作台挂载」。单独打开时点「选择文件夹导入」授权读取：
   - 选择**整模型输出目录**（目录本身或子目录含 `ASCEND_PROFILER_OUTPUT`），或
   - 选择 **PP 分卡 run 根目录**（≥2 个 `dpX_ppX_tpX_dcpX_epX_rankX_<后缀>_ascend_pt` 子目录）。
3. 确认导入清单后开始导入（模态进度 + 滚动日志实时回显）：
   - **① 显式读取**：逐目标读取 `ASCEND_PROFILER_OUTPUT/kernel_details.csv` ——
     字节进度条 + 逐文件 `✓ 读取成功（大小 · 行数）` / `✗ 读取失败（原因）` 日志行；
   - **② 语义解析** 并压缩缓存进 IndexedDB → 打开。
   读取/解析失败会弹出**结果对话框**逐条回显失败目标与原因，附完整日志（可展开、
   可一键复制）；整模型单文件失败则中止并精确提示。
4. 界面（自上而下 / 自左而右）：
   - **最上 模块分层耗时汇总条**：把主模型分层耗时按模块聚合（层型含 SWA / C4A /
     C128A / Dense / DSA / LA / FA / SA，后接 MoE 或 FFN 阶段，whole 另附前处理 /
     后处理 / 窗间未归属），耗时降序、大字号 chip + 占比 + 堆叠比例条，首位高亮
     「耗时最高」——一眼看出哪个模块最耗时。
     run 形态**整体 = 全部 chunk（层遍）各 stage 代表卡相加**（卡间时间轴独立，占比
     仅供参考），其下方展开**分 chunk（层遍）明细**：每 chunk 一行（模块 chip + 耗时 +
     占比 + 迷你堆叠条），**点行即选中该 chunk**（联动树/条带，只展开该 chunk、合拢同级其它）；
     chunk > 6 个时默认折叠，点标题行展开/收起。
   - **左上 模型架构示意图**：每层 1 个色块（色 ∝ 层注意类型），块间仅跨类型段留缝，
     hover 出层号/类型/算子繁忙，**点击定位到结构树对应层并联动条带/统计表**；下方注记
     给出结构计数（如 `C4A×21 · C128A×20`、`Dense×3 · DSA×75`）。超深模型（>48 层，
     如 GLM5.1 78 层）自动切**网格多行布局**（层序逐行均分）；单卡 whole 的 PP 分片
     未覆盖层灰显半透明（`na`，不可点击）。
   - **左下 图例（动态）**：按当前命中模型的层型裁剪渲染（如 Qwen3.5 = LA/FA，不显示
     SWA/C4A/C128A/Dense/DSA/SA），外加通用项（FFN/MoE 阶段、通信、Cast、ArgMax、
     Hc 标记[仅 Hc 方案]、其他）；未命中模型时不显示层型项。
   - **左下 结构树**：模型层结构（层 → 单位 → 类型标注 SWA/C4A/C128A）；每个对窗层可
     展开出 **「注意力阶段 / MoE 阶段」两行半层窗子行**（点击即选中该半层作用域）；
     whole 另有前处理 / 后处理 / 投机锚 / 各遍；run 为 stage（pp）→ chunk（遍）→
     层（全局层号）。点 chunk 只展开当前这一项并合拢同级其它 chunk；点行选中作用域（含「整份文件」）。
   - **最右 分析助手**：导入后可问热算子 / 模块耗时 / chunk 对比。查询在浏览器完成，不上传 CSV。需平台配置 `OPENAI_*`。
   - **右侧上 算子条带**：所选范围内算子按时间轴画条（宽 ∝ Duration、色 ∝ 类别），
     底部青色带 = 主导利用率（ratio，0–1 / 0–100 自动折算）；hover 出详情，点击打开
     原始列抽屉；下方列出类别计数与时间轴范围。
   - **右侧下 算子统计表**：作用域切换 **[A 当前范围 | B 所在遍全段 | C 整份文件]**；
     **表头点击排序**（▲ 升序 → ▼ 降序 → 取消，Name/Count/Duration/util 列均可，
     null 值恒置末），筛选框按 **Name / Input Shapes 子串**过滤（防抖实时，✕ 清除，
     合计行随筛选重算）；支持「复制 TSV / 下载 CSV（UTF-8 BOM）/ 下载 JSON」。
   - **ratio 列两族单色**：利用率占比列按核引擎分**两族各一色** —— 暖橙 = aic（cube
     核：mac/scalar/mte1/mte2/fixpipe）、冷青 = aiv（vector 核：vec/scalar/mte2/mte3），
     专用于直观看 cube / vector 核利用率；表头同族淡染、单元格底色深浅 ∝ 占比值；
     **每行占比最高的那一格实底加亮**（合计行同规则）；表格上方有图例说明。
5. 顶部可切换数据集、删除数据集（级联清缓存）。

### 支持的目录形态

| 所选目录 | 判定 | 解析方式 |
|---|---|---|
| 自身含 `ASCEND_PROFILER_OUTPUT` | whole | 单文件整模型语义（需求 3.1） |
| 恰 1 个 rank 目录（其内含 ASCEND 输出） | whole | 同上（该 rank 目录） |
| ≥2 个 rank 目录（pp 分卡 run） | run | 逐卡独立解析 → 按 pp/遍序重建整模型层序 |
| 均不满足 | 拒绝 | 错误口径见下 |

错误口径（界面原文）：

- 所选对象不是已解析的 Profiling → **「此份Profiling未解析，请解析后导入」**
- 有 ASCEND 输出但缺 `kernel_details.csv` → **「该目录缺少 kernel_details.csv，无法解析」**
  - whole 单目标缺表头文件 → 致命中断；run 中某卡缺 → 记 `err` 警告跳过，其余卡照常。

---

## 2. 解析语义（与 README 图表口径一致）

**窗口（window）= 半个层**：`HcPre…HcPost` 包住一个注意力或 MoE 半层；
模型库层与窗口按**交替校验配对**（相邻窗 attn/moe 相异或未知，且为偶数）→ 层单位；
否则每窗即一层单位（单窗层）。引擎层单位数与模型库匹配 ⇒ exact。

**遍（pass）**：按 HcPre 起点间隙聚类切分（对数直方图主峰 + 评分，K1=2.5、K2=100µs，
阈值 `max(p90×2.5, p50+100µs)`）；短窗（≤ 模型窗 p30 分位×0.3）与低采样窗归为采样遍。
匹配层数的遍 = **主模型遍（primary）**，余为采样/投机遍。

**整模型（whole，需求 3.1 口径）**
- 主模型起 = 主遍内首个 `GeScalar_CastAiCore_Cast` 的 Start（缺 → 首窗 HcPre 起点 + 警告）；
- 主模型止 = 末窗结束后首个 `ArgMaxV2AiCore_ArgMaxV2`（缺 → 回退末窗 HcPost 结束 + 警告）；
- 前处理 = [文件首, 主模型起)；后处理 = (末窗 HcPost 末, 主模型止]；
- **投机推理** = 主模型止之后每个 ArgMax 计 1 次；
- 无 HcPre/HcPost（旧工具链）→ 退化视图：全文件算子序列 + 全模型统计表 + 警告条。

**分卡（run）**
- 每卡独立做遍分割；同 pp 多卡（tp/ep/dcp 并行副本）取**层窗最多的最小 rank** 为代表，
  副本进入 altKeys（摘要条显示 n/m 卡成功；统计来源 = 当前选中卡，不做跨卡求和）；
- 跨 pp 对齐：Σ_各stage 遍 k 层单位数 ≡ 模型层数 且各卡遍数齐 → **exact** 重建
  （全局层号 = 逐 stage 连续切分，ranges 展示于顶部）；否则 **weak**：放弃整模型树，
  仅逐卡 chunk 视图并显著提示（可单击「警告」按钮看明细）。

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

- 内置 9 个模型（含新算子链族）：
  - **DeepSeek-V4-Flash**（43 层 = SWA×2 + (C4A,C128A)×20 + C4A，块边界 `[0,2,42,43]`）、
    **DeepSeek-V4-Pro**（61 层 = SWA×2 + (C4A,C128A)×29 + C4A，边界 `[0,2,60,61]`）；
  - **GLM5.1**（78 层 = Dense×3 + DSA×75，`chain:'glm'`，`singleTypes:['Dense']`
    声明前 3 层整层单窗、其余对窗，形态逐位校验）；
  - **Qwen3.5-27B**（48 层 = 12 周期 × [LA×3 + FA×1]，`denseFFN` 后半为 FFN）、
    **Qwen3.5-35B**（40 层）、**Qwen3.5-122B**（48 层，与 27B 同层数，靠 FFN/MoE
    证据表决区分）、**Qwen3.5-397B**（60 层，15 周期）——`chain:'qwen'`、恒对窗
    （`unitForm:'pair'`），MoE 变体声明 `moeFFN`；
  - **MiniMax-M3**（60 层 = FA×3 + SA×57，`chain:'mm3'`，与 GLM5.1 同构混合形态；
    与同为 60 层 MoE 的 Qwen3.5-397B 靠单位形态 + 链族门控双向区分）。
  「架构示意图 / 每层阶段子行 / 模块汇总条 / 图例」的类型标注与配色均读本库展开层表。
- 新模型：复制条目改 `id/layers/blocks`（repeat 结构，注意交替收尾层需与真实层序一致），
  保存刷新即可；结构结论只来自层窗硬计数，匹配失败显示
  **「未知模型（实测 N 层）」** 仍完整渲染。
- `SEMANTICS.markers`（models.js）：改 `layerStart/layerEnd`（前缀容差 `HcPre_<hash>_0`）、
  `mainStart`（Cast 子串）、`mainEnd`（ArgMax）匹配规则；`utilCols` 为统计表 util 列配置。

---

## 4. 算子统计表（24 列口径）

- 分组键 = **(Name 精确值, Input Shapes 截断值)**；Count = 行数。
- 5 引导列：`Name | Input Shapes | Count | Duration(us)(总) | Duration(us)(平均)`，
  其后 19 列 util 按需求顺序追加（表头实际存在才显示）：
  - **time 列（10）**：aic_mac / aic_scalar / aic_mte1 / aic_mte2 / aic_fixpipe / aiv_vec /
    aiv_scalar / aiv_mte2 / aiv_mte3 / aic —— `SUM` 聚合（缺值记 0 并角标缺省行数）；
  - **ratio 列（9）**：aic_mac / aic_scalar / aic_mte1 / aic_mte2 / aic_fixpipe / aiv_vec /
    aiv_scalar / aiv_mte2 / aiv_mte3 —— **耗时加权平均** Σ(ratio×dur)/Σdur（缺 ratio 行剔除并记缺省数；
    全缺显示 `—`）。
- **关于 `aic_mac_time(us)` 只出现一次**：需求清单中 `aic_mac_time(us)` 重复列出两次，
  而实际 profiling 表头与语义均为同一列，故按**表头去重一次**处理，不生成重复列。
- 平均列当部分行缺 Duration 时给出加权分子分母口径并在缺失行数时用角标提示（`N 缺`）。
- 底行合计 = 当前作用域全部行合计。

## 5. 数据与存储（隐私说明）

- 全程本机：读取目录句柄（授权后可复用，需授予的权限不丢失）、`kernel_details.csv`
  按 rank **gzip 压缩**存 IndexedDB（库 `pa-prof-agent`），打开时优先读缓存，无需重扫磁盘；
- 导入即解析缓存：结构树秒开（精简 seg 快照），算子明细在打开后解压懒解析；
- **记录内模型快照导入时刻固化，打开时按 id 自动重链当前模型库**（如 C128A 交替
  结构更新后，旧缓存数据集无需重新导入即按新结构渲染类型标注/架构图/模块汇总条）；
- 删除数据集级联清除 blob/快照/记录；配额 >60% 顶部提示、>90% 拒写；
- 不联网、不上传任何数据；换浏览器/清站点数据即需重新导入。

---

## 6. 开发 / 测试 / 目录结构

### 测试

```bash
# 在仓库根目录
node test/workload-analysis/test.js               # 引擎无头回归 —— 274 项全绿
node test/workload-analysis/accept-smoke.js       # 浏览器无头验收（需 Chrome；CHROME 环境变量可指定）
                           #   file:// 打开 → 空态 → 合成 whole/run 真实渲染管线断言
                           #   含新功能：架构图 43 格联动定位/模块汇总条 chip/
                           #   阶段子行展开选中/表头排序三态/筛选清除
                           #   优化：分 chunk 明细 3 行 + 点 chunk 2 联动 / ratio 列
                           #   两族单色(暖橙 aic=cube/冷青 aiv=vector，色相通道归属
                           #   判定+表头同族淡染恰两色)/行内最高实底加亮/图例行
                           #   回归：旧数据集过时模型快照 → mount 重链后偶数层 C128A
                           #   / 汇总条含 C128A（层 3/5=C4A、层 4/6=C128A 双形态断言）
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
  seg.js           语义核心：标记定位/遍切分/层窗/主模型锚点（纯函数）
  stats.js         算子统计聚合（纯函数）
  dataset.js       whole/run 组装、模型匹配、层区间重建（纯函数）
  scanner.js       FSA 目录扫描、rank 名解析、形态判定（`dpX_ppX_…_rankX_`）
  parse.worker.js  classic worker 入口（主线程回退亦可用）
  store.js         IndexedDB（kv / 数据集级 / gzip blob / 精简 seg）
  importer.js      导入编排（逐 rank 解析 → 记录 → 缓存），Node 可测
  md.js            Markdown → HTML（测试与独立页仍可引用；壳加载 `/agent/md.js`）
  ui.js            渲染层：树(含层→注意力/MoE 阶段子行)/架构示意条带/模块汇总条/
                   条带(canvas)/统计表(排序+筛选)/抽屉/对话框
  main.js          应用编排 + 浏览器自启动
```

助手源码与产物在 **`frontend/agent/`**（`npm run build` → `dist/agent.bundle.js`），不在本目录。

```
probe.js / probe-report.*   阶段 0 样本校准（本目录）
```

自动化测试在仓库根 `test/workload-analysis/`（`test.js`、`accept-smoke.js`）。

### 验收对照

| 项 | 内容 | 手段 |
|---|---|---|
| A1 | file:// 打开、空态引导、导入 run（8 rank 分卡） | 真实目录需手动授权；import 管线（显式读取 ✓/✗ 日志 + 失败回显对话框 + 部分失败后打开）由 accept-smoke 场景 3 stub 目录选择器覆盖 |
| A2 | 导入整模型单 rank → whole；缺 `kernel_details.csv` → 精确文案 | test.js 覆盖文案；手动走权限流 |
| A3 | 无 ASCEND 输出目录 → 「此份Profiling未解析，请解析后导入」 | test.js（scanner/UI 文案同一常量源） |
| B1 | 摘要卡数字与 probe 报告一致（主模型起止/前处理/后处理/投机） | test.js 引擎断言 + accept-smoke 合成渲染 |
| B2 | 结构树 / 条带宽 ∝ Duration / 统计表三作用域列序 | accept-smoke DOM/渲染断言 + 手动核对 |
| B3 | 复制 TSV / 下载 CSV（BOM） | 浏览器手动（Blob URL） |
| B4 | 模型库结构（DeepSeek C4A×21/C128A×20、Pro 30/29；GLM5.1 Dense×3+DSA×75；Qwen3.5 周期 LA×3+FA×1；MiniMax-M3 FA×3+SA×57） | test.js 结构断言 |
| B5 | 架构图 43 格 + 点击联动定位 / 阶段子行展开选中 / 模块汇总条 chip 高亮 / 排序 ▲▼ 三态 / 筛选清除（whole+run 双形态） | accept-smoke DOM/点击/输入断言 |
| B6 | 旧缓存数据集（模型库更新前导入）打开即按当前库重链渲染：偶数层 C128A、模块汇总条含 C128A chip | accept-smoke stale 快照回归断言 |
| B7 | run 整体汇总 = Σ 全部 chunk；整体条下方逐 chunk 模块明细（chip/占比/迷你条），点行联动树/条带选中该 chunk | accept-smoke 分 chunk 场景（3 行 + 点击 chunk 2 断言） |
| B8 | 统计表 ratio 列两族单色（暖橙 aic=cube / 冷青 aiv=vector，底色∝占比、表头同族淡染）+ 行内占比最高格实底加亮 + 图例 | accept-smoke ratio 场景（aic/aiv 色相通道归属 ≥1 / 表头淡染恰 2 色 / td.ut.top / 图例含 cube+vector） |
| C1 | 重启秒开（缓存结构树）→ 懒解析算子 | 浏览器手动 |
| C2 | A2 全流程、prof_0728 退化视图（noMarkers）不崩 | test.js real 数据 + 浏览器手动 |
| C3 | 删除级联、配额提示 | store.js 单测 + 手动 |

**已知说明**：导入需要目录授权（Chrome/Edge 提示）；页面不可跨浏览器共享数据。
