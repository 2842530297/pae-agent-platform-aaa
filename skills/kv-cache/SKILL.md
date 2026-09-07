---
name: "kv-cache"
description: "推理显存建模：按模型、并行和 KV Cache 估算单卡显存。工具嵌在平台「显存计算」页。"
---

# 显存计算

本 Skill 是内嵌工具，没有本地 Profiling 查询。

## tool_call

1. `activate_skill`，id = `kv-cache`
2. 调用 `skill_detect`（无需 data_path）
3. 请用户查看中间主区的「显存计算」页；`hint` 是同一工具的地址

不要编造显存数字。
