---
name: "profiling-query"
description: "AI负载分析页的本地查询 Skill：热算子、模块拆分、chunk 对比。数据留在浏览器，不上传 CSV。"
---

# Profiling 本地查询

本 Skill 始终启用。工具在浏览器执行，只读当前已导入的 Profiling。

## 何时用哪些 tool_call

- 当前范围 / 整份文件热算子 → `get_hot_ops`（整体传 `scope=file`）
- 模块耗时 → `get_module_breakdown`；指定 chunk 时传 `chunkK`
- 按算子名或 shape 搜索 → `search_ops`
- 两个 chunk 模块差 → `compare_chunks`
- 概览已在快照里，不要调用 `get_overview`

问「整体 Profiling」时用快照里的 `hotOpsFile`、`chunkModules`、`overview`。

## 其它 Skill

用户若问显存 / KV Cache：`activate_skill` id = `kv-cache`，再 `skill_detect`。不要编造显存数字。
