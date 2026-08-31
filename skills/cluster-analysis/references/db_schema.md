# cluster_analysis.db 数据库结构参考

## 概述

`cluster_analysis.db` 是 Ascend 集群性能分析（msprof-analyze）生成的集群级性能数据库，通常位于 `cluster_analysis_output/` 下。提取脚本按下列表名与字段工作。

## ClusterStepTraceTime

Step 级时间统计。分析 Rank 时使用 `type = 'rank'`；`index` 是 SQL 保留字，查询时需写成 `"index"`。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| step | TEXT | Step 名称 |
| type | TEXT | 类型（rank/stage） |
| index | TEXT | Rank 索引 |
| computing | REAL | 计算时间（μs） |
| communication_not_overlapped | REAL | 未重叠通信时间（μs） |
| overlapped | REAL | 重叠时间（μs） |
| communication | REAL | 总通信时间（μs） |
| free | REAL | 空闲时间（μs） |
| stage | REAL | Stage 总时间（μs） |
| bubble | REAL | Bubble 时间 |
| communication_not_overlapped_and_exclude_receive | REAL | 排除接收的未重叠通信 |
| preparing | REAL | 准备时间 |

## ClusterCommunicationTime

| 字段名 | 类型 | 说明 |
|--------|------|------|
| step | TEXT | Step 名称 |
| rank_id | INTEGER | Rank ID |
| hccl_op_name | TEXT | HCCL 操作名 |
| group_name | TEXT | 通信组名 |
| start_timestamp | REAL | 开始时间戳 |
| elapsed_time | REAL | 总耗时（μs） |
| transit_time | REAL | 传输时间（μs） |
| wait_time | REAL | 等待时间（μs） |
| synchronization_time | REAL | 同步时间（μs） |
| idle_time | REAL | 空闲时间（μs） |
| synchronization_time_ratio | REAL | 同步时间比例 |
| wait_time_ratio | REAL | 等待时间比例 |

## ClusterCommunicationBandwidth

| 字段名 | 类型 | 说明 |
|--------|------|------|
| step | TEXT | Step 名称 |
| rank_id | INTEGER | Rank ID |
| hccl_op_name | TEXT | HCCL 操作名 |
| group_name | TEXT | 通信组名 |
| band_type | TEXT | 带宽类型（HCCS/RDMA/SDMA/SIO） |
| transit_size | REAL | 传输大小（MB） |
| transit_time | REAL | 传输时间（μs） |
| bandwidth | REAL | 带宽（GB/s） |
| large_packet_ratio | REAL | 大包比例 |
| package_size | REAL | 包大小 |
| count | INTEGER | 计数 |
| total_duration | REAL | 总持续时间 |

## ClusterCommunicationMatrix

| 字段名 | 类型 | 说明 |
|--------|------|------|
| step | TEXT | Step 名称 |
| hccl_op_name | TEXT | HCCL 操作名 |
| group_name | TEXT | 通信组名 |
| src_rank | REAL | 源 Rank |
| dst_rank | REAL | 目标 Rank |
| transport_type | TEXT | 传输类型 |
| op_name | TEXT | 操作名 |
| transit_size | REAL | 传输大小（MB） |
| transit_time | REAL | 传输时间（μs） |
| bandwidth | TEXT | 带宽（GB/s） |

## CommunicationGroupMapping

| 字段名 | 类型 | 说明 |
|--------|------|------|
| type | TEXT | 类型（collective/p2p） |
| rank_set | TEXT | Rank 集合 |
| group_name | TEXT | 通信组名 |
| group_id | TEXT | 通信组 ID |
| pg_name | TEXT | 进程组名 |

## 带宽类型说明

| 类型 | 说明 | 典型带宽 |
|-----|------|---------|
| HCCS | 华为芯片间高速互联（节点内） | 30-120 GB/s |
| RDMA | 远程直接内存访问（跨节点） | 10-25 GB/s |
| SDMA | 系统 DMA（节点内） | 50-100 GB/s |
| SIO | 串行 IO | 50-100 GB/s |

## HCCL 操作类型

| 操作类型 | 说明 |
|---------|------|
| allReduce | 全规约操作 |
| allGather | 全收集操作 |
| reduceScatter | 规约散射操作 |
| broadcast | 广播操作 |
| batchSendRecv | 批量发送接收 |
| alltoall | 全对全通信 |

## 提取策略

1. 优先查找 `cluster_analysis.db`，其次 `cluster_communication_analyzer.db`
2. 检查表是否存在：`SELECT name FROM sqlite_master WHERE type='table'`
3. 检查列名：`PRAGMA table_info(table_name)`
4. 按上表字段读取；若某表为空则跳过并记录
