---
name: "host-analysis"
description: "Host CPU 线程调度分析：工作台本机精确选单个文件导入 ftrace / perf script / tracing JSON / 已解析 xlsx/csv 后查看 Top N 运行时长、被线程打断、资源受限、中断、切换与迁移。用户问 host trace、线程抢占、CPU 迁移时使用。数字只能来自 get_host_context，不要编造时长。"
---

# Host 线程分析

与中间「Host分析」页同一套解析结果。用户在该页本地打开 trace 后才能取值（文件不上传）。不走数据组，也不要把 Profiling CSV 当成 host trace。

和某一张卡的 device 耗时对照时，Host 数字仍只来自 `get_host_context`。慢卡、通信和计算的归类先 `activate_skill("profiling-query")`，再用 `read_skill_file`（id=`profiling-query`，path=`references/triage.md`）。没有 device Free 时间时，不要把线程抢占写成 Host Bound。

## tool_call

1. `get_host_context`：当前文件、format、summary、已选线程与 Top 列表（微秒）
2. 若 `ready=false`：请用户打开 Host分析页，在本地选择 trace，不要编数字
3. 口径：
   - 被线程打断 = `prev_state=R` 被切走
   - 资源受限 = `prev_state=D`
   - 被中断打断 = 该线程在 CPU 上时的 IRQ/softirq
   - idle/swapper 不进 Top N
