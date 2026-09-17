# 查询用法

快照已含：数据集概览（含 Prefill/Decode 相位计数与均时 `overview.phases`）、`devicePhases`（调度混合档用）、当前树选中范围的模块/热算子 Top8、整份文件热算子 Top8、各 chunk 模块合计（最多 6 个）。

- 问整体 / 全文件 / 整份 Profiling：用 snapshot 的 `overview`、`hotOpsFile`、`chunkModules`，不要只用当前层或当前 chunk。
- Prefill / Decode **段耗时**用 `devicePhases` / `overview.phases`（NPU chunk，不是请求 TTFT/TPOT）。混部 Prefill 标签可能含 decode。
- 快照不够时再调工具：更多热算子 `get_hot_ops`（整体 `scope=file`）；按名/shape 搜 `search_ops`（整体同样 `scope=file`）；其它 chunk/层 `get_module_breakdown` 或 `get_hot_ops`；chunk 对比 `compare_chunks`。
- 不要调用 `get_overview`。引用数字时带上范围（哪个 chunk / 层）。
