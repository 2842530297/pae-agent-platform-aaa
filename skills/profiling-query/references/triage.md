# 归因规则

问慢卡、快慢卡、瓶颈在计算还是通信、或 Host 下发时使用。先取证，再归类。一类证据不够时并列写出。数字只引用工具返回值，并写上卡的 `label` 或 `cardKey`。

## 顺序

1. `list_cards` 或快照 `cards`：有几张卡、哪张是代表卡、`pp` / `tp` / `ep`。
2. 多卡时 `compare_cards`：每张卡的 `pp`、`totalUs`、`commUs`、`top`。
3. 按下面四类收口。总耗时更短的卡先不要叫快卡。
4. 选定一张卡后再下钻：`get_module_breakdown`、`get_hot_ops`（`scope=file`）、需要 shape 时 `search_ops`。集合通信用 `get_comm`。同一张卡的 chunk 差异用 `compare_chunks`。都传 `card`。
5. 问题指向下发、抢占、CPU，或用户已经打开 Host trace：`activate_skill("host-analysis")` 后 `get_host_context`。Host 微秒和这张卡的 device 耗时分开引用。

当前组没有 Profiling 时停在第 1 步，请用户先挂载。

## 先看卡，再看算子

`compare_cards` 的 `totalUs` 是这张卡已解析算子的合计微秒，`commUs` 只是其中 HCCL/hcom 集合通信。占比用这两个整数。回答里引用同条的 `totalDur`、`commDur` 字符串。MoE 的 dispatch / combine 算在合计里，不进 `commUs`，名字在 `top` 或 `get_hot_ops` 里。

同一 `pp` 的 TP/EP 卡是同一层的不同切分。`pp` 不同时，先说明 stage 不同，再比较同 stage 的卡。

## 四类现象

只在工具数字对得上时使用对应说法。

**计算型慢卡。** 各卡 `commUs / totalUs` 接近，某一张卡 `totalUs` 更高。用两张卡的 `top`：同名算子 `count` 接近而 `avg` 更高，是单卡执行更慢；`count` 明显不同，是负载切分不同。再用这张卡的 `search_ops` 看 shape 是否分叉。要确认同一个位置的调用是不是变慢，用 `align_op` 的 `index`、`durUs` 和 `shape`。第 i 次对第 i 次，开始时间不同也算同一位置。不要拿合计 `avg` 当成这一次。某一侧次数更多时看 `unmatchedN`。

**通信占比高。** 多张卡的 `commUs / totalUs` 都高，且 `commCount` 同量级。用 `get_comm` 列出耗时最高的集合通信名。某一张卡 `commUs` 单独高、其余卡接近，只说明这张卡的集合通信更长。没有 wait 与 transit，不能写成慢链路或带宽不足。名字里带 `Mc2AicpuKernel` 或 `AICPU` 时，写明通信展开出现在 AICPU 上，到此为止。

**负载偏斜。** 同名算子在两张卡上 `count` 差一截，或模块合计（`get_module_breakdown`）一边集中在 MoE、另一边集中在 Attention。写出次数和模块名。

**证据不足。** 只有一张卡、明细未解析、或各卡 `totalUs` 与 `top` 接近。直接说看不出快慢卡。合计更短不能单独当成快卡：短合计也可能是这张卡的算子更少。device Free 不在这次数据里。

## 单卡下钻

先 `get_module_breakdown`，再 `get_hot_ops`。不要只报第一名算子。

- 同一个名字占了合计的大头：报 `durTotal`、`count`、`avg`，有 `shapes` 就附上。
- 热表里连续出现大量短时 `Cast`、`Transpose`、`TransData`：可以写成融合候选。kernel 表没有 stream，不要把时间相邻说成同一条执行链。
- Attention、MLA、Indexer、MoE dispatch/combine、GroupedMatmul 分开报。

`compare_chunks` 只用于同一张卡上的 chunk。快照里的 `overview.phases` / `devicePhases` 属于 `defaultCard`。要另一张卡的段差异时，用这张卡的 `compare_chunks` 和 `get_module_breakdown`。

## Host 与下发

`get_host_context` 看下发相关线程：运行时长、`prev_state=R` 的抢占、`prev_state=D` 的资源等待、IRQ/softirq、迁移次数。

抢占或 D 状态变长，只说明这台机器上的线程被打断或在等资源。没有 Free 区间，不能把 device 合计偏短写成 Host Bound。

绑核、NUMA、cpuset 不在这次数据里。可以建议用户另做只读核对，不要给出要执行的 taskset 或 numactl。

## 回答里要有的四句

1. 看了哪些卡（label，以及 `pp`）。
2. 归到上面哪一类，或写证据不足。
3. 支撑这句的 `totalUs` / `commUs` / 算子 `count` 与 `avg`，或 Host 微秒。
4. 这次没有的量：Free、wait/transit、带宽、MFU，缺哪项写哪项。不要调用 msprof。

## 工具范围

- `get_comm` 只含 hcom / Hccl / allReduce / allGather / alltoall / reduceScatter。
- kernel_details 这条链路没有 device Free、step 准备时间、通信 wait/transit、带宽、链路类型、block dim、mac_ratio。空着就写「这次 Profiling 里没有这项」。
