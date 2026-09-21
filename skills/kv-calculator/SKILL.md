---
name: "kv-calculator"
description: "本地 KV Cache 计算器：估算每 rank 可用 KV / 权重 / 并发。用户问显存、KV Cache 或 memory 时使用。数字只能来自 estimate_memory，不要编造 GiB。"
---

# 显存计算

工具在浏览器跑，与中间「显存计算」页同一套离线公式。模型 config 已内置，不访问 ModelScope。

## tool_call

1. `get_servicelog_context`：当前数据组**已挂服务化日志时即启用**，不必 `activate_skill`。返回映射后的 KV 预填（`ready` / `params` 含 modelId、dp/tp/pp/ep、mml/mns、kv_tokens / max_conc / kv_avail_gib 等）。不打开显存页。未挂载时该 tool 不可见。
2. `get_memory_context`：看当前模型、设备、卡数、TP，以及 `profiling`（Profiling 并行摘要）与 `servicelog`（与上同一份 get_context）。日志锚点只引用这两处，不要编。
3. `estimate_memory`：取预算链 GiB、KV 池 tokens、并发。可覆盖 tp / num_npus / 长度 / 量化。需要按日志预填表单时先让页面 `apply({from:'servicelog'})`（与表单同一 get），再 `estimate_memory`。
4. 若返回 `error`：请用户打开中间页改参数，不要编数字

导入 Profiling 后 Flash / Pro 会映射到同名模型；DP/TP 来自 rank 目录名。PP/EP 只作提示。
