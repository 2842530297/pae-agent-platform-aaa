---
name: "profiling-query"
description: "查询浏览器本地已导入的昇腾 Profiling：热算子、模块拆分、chunk 对比，并按卡查看通信和多卡差异。用户问算子耗时、层、MoE、chunk、多卡对比、通信、慢卡或瓶颈在计算还是通信时使用。慢卡归因顺序在 references/triage.md。数据留在浏览器。"
---

# Profiling 本地查询

按需激活。工具在浏览器执行，只读**当前数据组**已挂载的 Profiling。没有当前组或本组未挂 Profiling 时 tool 会返回 error，请用户先在工作台处理。

问慢卡、快慢卡、瓶颈在计算还是通信、或 Host 下发时，先读 `references/triage.md`（`read_skill_file`，id=`profiling-query`，path=`references/triage.md`），再按其中顺序取证。

详细用法见 `references/query.md`（path=`references/query.md`）。

## 工具

- 热算子 → `get_hot_ops`（整体传 `scope=file`；其他卡传 `card`）
- 模块耗时 → `get_module_breakdown`（指定 chunk 时传 `chunkK`，其他卡传 `card`）
- 按名 / shape 搜 → `search_ops`（其他卡传 `card`）
- chunk 对比 → `compare_chunks`（其他卡传 `card`）
- 卡列表 → `list_cards`。快照里的 `cards` / `defaultCard` 已够用时不必再调
- 通信核 → `get_comm`（传 `card` 看指定卡）
- 多卡对照 → `compare_cards`（传 `a`/`b` 或 `cards`；都不传时最多对比 8 张卡的总耗时、通信耗时和热算子）。这是整卡合计，不能代替同一次调用
- 同一位置的同名算子 → `align_op`（传 `q`；可选 `cards`、`index`）。各卡按执行顺序的第 i 次是同一位置，开始时间可以不同。只看第几次时传 `index`（从 1 开始）
- 某张卡上每次调用的开始时间 → `get_op_instances`（传 `q`；可选 `cards`、`t0`、`t1`）
- 概览已在快照里，不要调用 `get_overview`

`card` 可以用 label（如 `tp1·ep1·rank1`）、`rank1` 或卡的 key。不传 `card` 时结果属于默认卡。引用数字时带上卡名。

Host 线程时长只来自 `get_host_context`，不按 NPU 卡拆开。用户要把 Host 和某张卡对照时，用 `card` 取这张卡的算子或通信，再单独引用 Host 数字。

## 其它 Skill

用户若问显存 / KV Cache：`activate_skill` id = `kv-calculator`，再用 `estimate_memory`。不要编造显存数字。

用户若问改 mnbt / mns 之后的 TTFT / TPOT：`activate_skill` id = `vllm-scheduler`，时延只引用 `simulate_scheduler`。本组同时挂了 Profiling 时，用本 Skill 解释算子，不要用算子表代替调度 metrics。
