---
name: "kv-cache"
description: "指向平台内嵌的 Memory Planner，估算 KV Cache / 单卡显存。用户问显存、KV Cache 或 memory 时使用。不要编造 GiB 数字。"
---

# 显存计算

本 Skill 是内嵌工具入口，没有本地 Profiling 查询。

## tool_call

1. 调用 `skill_detect`（无需 data_path）
2. 请用户查看中间主区的「显存计算」页；`hint` 是同一工具的地址

不要编造显存数字。
