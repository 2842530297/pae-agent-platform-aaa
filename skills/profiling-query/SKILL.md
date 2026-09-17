---
name: "profiling-query"
description: "查询浏览器本地已导入的昇腾 Profiling：热算子、模块拆分、chunk 对比。用户问算子耗时、层、MoE、chunk 或整体 Profiling 时使用。数据留在浏览器，不上传 CSV。"
---

# Profiling 本地查询

按需激活。工具在浏览器执行，只读**当前数据组**已挂载的 Profiling。没有当前组或本组未挂 Profiling 时 tool 会返回 error，请用户先在工作台处理。

详细用法见 `references/query.md`（用 `read_skill_file`，id=`profiling-query`，path=`references/query.md`）。

## 工具

- 热算子 → `get_hot_ops`（整体传 `scope=file`）
- 模块耗时 → `get_module_breakdown`（指定 chunk 时传 `chunkK`）
- 按名 / shape 搜 → `search_ops`
- chunk 对比 → `compare_chunks`
- 概览已在快照里，不要调用 `get_overview`

## 其它 Skill

用户若问显存 / KV Cache：`activate_skill` id = `kv-calculator`，再用 `estimate_memory`。不要编造显存数字。

用户若问改 mnbt / mns 之后的 TTFT / TPOT：`activate_skill` id = `vllm-scheduler`，时延只引用 `simulate_scheduler`。本组同时挂了 Profiling 时，用本 Skill 解释算子，不要用算子表代替调度 metrics。
