# 归因规则

问慢卡、快慢卡、瓶颈在计算、通信还是下发时使用。先认出快慢卡，再判断差距属于哪一类。一类证据不够时并列写出。数字只引用工具返回值，并写上卡的 `label` 或 `cardKey`。

## 顺序

1. `list_cards` 或快照 `cards`：有几张卡、哪张是代表卡、`pp` / `tp` / `ep`。
2. 多卡时 `compare_cards`：每张卡的 `pp`、`totalUs`、`commUs`、`top`。先按下一节写出慢卡和快卡。这一步还不要下计算、通信或下发的结论。
3. 快慢卡已经点名之后，再判断差距属于计算快慢卡、通信快慢卡、下发快慢卡中的哪一类。可以并列。
4. 下钻只服务这个判断：`get_module_breakdown`、`get_hot_ops`（`scope=file`）、`search_ops`、`get_comm`、`align_op`。下发用 `get_host_apis` 或 `compare_host_apis`。都传这对卡的 `card`。
5. 用户已经打开 ftrace 时，`activate_skill("host-analysis")` 后 `get_host_context`，只用来解释下发为什么慢。

当前组没有 Profiling 时停在第 1 步，请用户先挂载。只有一张卡、明细未解析、或各卡 `totalUs` 接近时，直接说看不出快慢卡，后面三类都不写。

## 先识别快慢卡

同一 `pp` 的卡放在一起比。`pp` 不同时，先说明 stage 不同，再在同一个 stage 里认快慢卡。

`compare_cards` 的 `totalUs` 是这张卡已解析算子的合计微秒，`commUs` 只是其中 HCCL/hcom 集合通信。占比用这两个整数。回答里引用同条的 `totalDur`、`commDur` 字符串。MoE 的 dispatch / combine 算在合计里，不进 `commUs`，名字在 `top` 或 `get_hot_ops` 里。

慢卡是同一 stage 里 `totalUs` 更高、且热算子 `count` 同量级的卡。快卡是同组里 `totalUs` 更低的那张。点名时写出两张卡的 label、`pp` 和 `totalUs`。

合计更短仍可能是算子更少。同名算子 `count` 差一截，或模块合计一边集中在 MoE、另一边集中在 Attention 时，写成负载偏斜，先不要叫快卡。写出次数和模块名。

## 再判断是哪一种快慢卡

只在快慢卡已经点名、并且工具数字对得上时使用对应说法。

**计算快慢卡。** 两张卡 `commUs / totalUs` 接近。慢卡 `top` 里同名算子 `count` 接近而 `avg` 更高。用 `align_op` 看同一个位置：第 i 次对第 i 次，开始时间不同也算同一位置；慢卡该位置 `durUs` 更高就是这一次算得更慢。不要拿合计 `avg` 当成这一次。某一侧次数更多时看 `unmatchedN`。shape 分叉用慢卡的 `search_ops`。

**通信快慢卡。** 慢卡的 `commUs` 明显高于快卡，或慢卡 `commUs / totalUs` 明显高于同 stage 的其它卡，且 `commCount` 同量级。用 `get_comm` 列出慢卡耗时最高的集合通信名，并和快卡的同名通信对照。没有 wait 与 transit，不能写成慢链路或带宽不足。名字里带 `Mc2AicpuKernel` 或 `AICPU` 时，写明通信展开出现在 AICPU 上，到此为止。

**下发快慢卡。** 慢卡和快卡的 device 同位置 `durUs` 接近，慢卡也不是通信快慢卡。device 和 Host 都要查到，只看其中一边就不写下发快慢卡。Host 用这对卡的 `compare_host_apis` 或各自的 `get_host_apis`（`launch`、`aclrtLaunchKernel`、`aclrtLaunchKernelWithHostArgs`，以及和热算子同名的 `aclnn*`）。没有这份缓存时，请用户重新挂载同一 Profiling 目录，先不要下结论。

Host 侧对得上，是下面一条：

- **接口更长。** 慢卡这些接口的 `durUs` 或 `avgUs` 高于快卡，或 `durUs` 相对慢卡自己的 device `totalUs` 占得上。同名 `aclnn*` 的 Host `durUs` 大于这张卡同名核的 device 合计，也算。
- **下发更晚。** 接口耗时可以不比快卡更长。device 同位置 `durUs` 接近，但慢卡这一次开始得更晚：`align_op` 里慢卡的 `startUs - minStart` 更大，或 `get_op_instances` 里慢卡这次 `startUs` 减去上一次的 `startUs + durUs` 更大。各卡时钟起点不同，不要直接拿两张卡的原始 `startUs` 相减。这一条仍然要写出慢卡和快卡的 Host 接口 `name`、`durUs`、`count`、`avgUs`。ftrace 已打开时，再用 `preemptUs`、`resourceUs`、`migrations` 说明下发线程有没有被推迟。

下发快慢卡的回答里同时写：慢卡和快卡的 label、同位置 `durUs`；Host 接口两边的 `name`、`durUs`、`count`、`avgUs`。更晚时再写 `index`、`startUs`、`minStart`，或这次与上一次之间的间隔。

`aclrtSynchronizeStream` 以及名字里带 Synchronize 的接口包含等待设备，不拿来当下发差距。`api_statistic.csv` 是整段汇总，没有逐次时间，不能按 `align_op` 的序号去对某一次 launch。

`get_host_context` 不按卡拆开。`preemptUs` 是 `prev_state=R` 的抢占，`resourceUs` 是 `prev_state=D` 的资源等待，`irqUs` 是 IRQ/softirq，`migrations` 是迁移。这些数字只说明这台机器上的下发线程被打断或在等资源。单独有抢占，不能把某一张卡写成下发慢卡。trace 没打开时，下发快慢卡仍按 device 与 Host 接口判断，并写明抢占、D 状态、迁移这次没有。

绑核、NUMA、cpuset 不在这次数据里。可以建议用户另做只读核对，不要给出要执行的 taskset 或 numactl。

## 单卡下钻

快慢卡点名之后，先 `get_module_breakdown`，再 `get_hot_ops`。不要只报第一名算子。

- 同一个名字占了合计的大头：报 `durTotal`、`count`、`avg`，有 `shapes` 就附上。
- 热表里连续出现大量短时 `Cast`、`Transpose`、`TransData`：可以写成融合候选。kernel 表没有 stream，不要把时间相邻说成同一条执行链。
- Attention、MLA、Indexer、MoE dispatch/combine、GroupedMatmul 分开报。

`compare_chunks` 只用于同一张卡上的 chunk。快照里的 `overview.phases` / `devicePhases` 属于 `defaultCard`。要另一张卡的段差异时，用这张卡的 `compare_chunks` 和 `get_module_breakdown`。

## 回答里要有的四句

1. 慢卡和快卡的 label、`pp`，以及各自的 `totalUs`。看不出快慢卡时停在这里。
2. 差距属于计算快慢卡、通信快慢卡、下发快慢卡，或负载偏斜，或证据不足。
3. 支撑这句的 `totalUs` / `commUs` / 算子 `count` 与 `avg`。若是下发快慢卡，同时写出两边 Host 接口的 `name`、`durUs`、`count`、`avgUs`，以及同位置的 `durUs`；更晚时再写 `index`、`startUs` 与 `minStart`。
4. 这次没有的量：Free、wait/transit、带宽、MFU，缺哪项写哪项。不要调用 msprof。

## 工具范围

- `get_comm` 只含 hcom / Hccl / allReduce / allGather / alltoall / reduceScatter。
- kernel_details 这条链路没有 device Free、step 准备时间、通信 wait/transit、带宽、链路类型、block dim、mac_ratio。空着就写「这次 Profiling 里没有这项」。
