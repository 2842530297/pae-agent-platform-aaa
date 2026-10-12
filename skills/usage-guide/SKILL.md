---
name: "usage-guide"
description: "平台使用说明与提问场景。用户问怎么用、使用场景、使用说明，或不知道该问什么时使用。不要编造测量数字。"
---

# 使用说明

侧栏「使用说明」有操作顺序。这里只回答可以怎么问。数字必须来自对应 Skill 的 tool；当前组没挂上数据时，先告诉用户去工作台哪一步，不要编算子耗时、GiB、TTFT 或线程时长。

## 使用场景

- 看负载：当前组已挂 Profiling。可以问「Prefill 最耗时的算子是哪些」「这一层 Decode 比 Prefill 慢在哪里」。取值先 `activate_skill("profiling-query")`。
- 算显存：可以问「按现在的卡数和 TP，每 rank 还能放多少 KV」「输入长度改成 8192，并发大概是多少」。数字只来自 `estimate_memory`。
- 做调度仿真：当前组已挂请求分布图。可以问「把 mnbt 从 4096 调到 8192，TTFT 和 TPOT 会怎么变」，以及和 aisbench 实测差多少。数字只来自 `simulate_scheduler`。
- 看 Host：已导入 trace 或解析表。可以问「python3 被抢占了多久、CPU 迁移有多少次」「哪条 vLLM 线程运行最久」。数字只来自 `get_host_context`。

同一时间只有一组数据生效。不要跨组借数，也不要回答访问量和意见反馈。
