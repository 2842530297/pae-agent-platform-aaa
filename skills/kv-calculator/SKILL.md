---
name: "kv-calculator"
description: "本地 KV Cache 计算器：估算每 rank 可用 KV / 权重 / 并发。用户问显存、KV Cache 或 memory 时使用。数字只能来自 estimate_memory，不要编造 GiB。"
---

# 显存计算

工具在浏览器跑，与中间「显存计算」页同一套离线公式。模型 config 已内置，不访问 ModelScope。

## tool_call

1. `get_memory_context`：看当前模型、设备、卡数、TP，以及是否已从 Profiling / 服务化日志预填（`profiling` 含日志实测锚点 kv_tokens / max_conc / kv_avail_gib / weights_gb 可对拍）
2. `estimate_memory`：取预算链 GiB、KV 池 tokens、并发。可覆盖 tp / num_npus / 长度 / 量化；`apply({from:'servicelog'})` 可按当前数据组挂载的服务化日志预填表单并返回结果
3. 若返回 `error`：请用户打开中间页改参数，不要编数字

导入 Profiling 后 Flash / Pro 会映射到同名模型；DP/TP 来自 rank 目录名。PP/EP 只作提示。
