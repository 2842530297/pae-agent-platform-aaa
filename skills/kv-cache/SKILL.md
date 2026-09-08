---
name: "kv-cache"
description: "平台同源 Memory Planner：估算 KV Cache / 单卡显存。用户问显存、KV Cache 或 memory 时使用。数字只能来自 estimate_memory，不要编造 GiB。"
---

# 显存计算

工具在浏览器跑，与中间「显存计算」页同一套公式。权重 header 从 ModelScope 拉，不上传 Profiling。

## tool_call

1. `get_memory_context`：看是否已选权重、是否已从 Profiling 联动（Flash / Pro 会带 DP/TP）
2. `estimate_memory`：取分项 GiB。可覆盖 tokens / sequences / 精度 / batch
3. 若返回 `error`（未选权重或 ModelScope 失败）：请用户打开中间页手选权重，不要编数字

EP 按 TP×DP；Profiling 的 PP/EP 只是提示。
