---
name: "vllm-scheduler"
description: "本地 vllm-ascend 请求调度 what-if 仿真：调节 max-num-batched-tokens / max-num-seqs 等，观察 TTFT、TPOT、E2EL。用户问调度、排队、并发、mnbt、mns 时使用。数字只能来自 simulate_scheduler，不要编造时延。"
---

# 调度仿真

工具在浏览器跑，与中间「调度仿真」页同一套 V1 统一调度引擎。内置 aisbench 示例；用户可再导入服务化日志与实测结果。

## tool_call

1. `get_scheduler_context`：看当前数据集、服务化参数、最近一次仿真指标
2. `simulate_scheduler`：覆盖 mnbt / mns / KV / 到达模式等后重仿真，取 TTFT / TPOT / E2EL / 吞吐
3. 若返回 `error`：请用户打开中间页导入数据或改参数，不要编数字

口径：`max_num_seqs` 是服务端 RUNNING 上限；压测 `-c` / Max Concurrency 是客户端在途上限。详见 `read_skill_file` → `references/concurrency.md`。配置项见 `references/config.md`。
