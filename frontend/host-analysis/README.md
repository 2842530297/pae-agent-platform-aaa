# Host 线程调度分析

导入 Host CPU scheduler trace，由 `tools/trace_analyzer.py` 解析后按线程 Top N 展示运行 / 睡眠 / 可执行时长，以及被其它线程打断、资源受限（D 状态）、硬中断/软中断打断、上下文切换与 CPU 迁移。

- 嵌入：`/host-analysis/?embed=1&theme=light|dark`
- 工作台：本机精确选单个 trace / xlsx 文件 → `POST /api/v1/host-analysis/parse`（不同于 Profiling 选目录；任意 PC 打开页面均可选自己机器上的文件）
- 支持：Linux ftrace 文本、`perf script`、Chrome / Perfetto tracing JSON、`.gz` / `.zip`，以及已解析的 `.xlsx` / `.csv`；**无扩展名**（如 `cpu_trace_all`）也可以。上限约 2 GB。

## 使用

1. 工作台新建数据组后添加「Host CPU 文件」，或侧栏打开 **Host分析**
2. 精确选择 `cpu_trace_all` / ftrace / 已解析表等单个文件
3. 左侧默认只列出 **vllm-ascend 相关**线程（含 `vllm` / `ZMQbg` / `hccl` / `hccn` / `npu` / `RT_RECYCLE` / `MONITOR` / `Plog` / `hccp`，以及 `WatchdogMonitor`、`AtraceMonitor`、`PlogFlush`、`python3`、`acl_thread`、`release_thread`、`CaffeTaskThread`、`adx_data_dump_t`、`TraceClientRecv`、`REPORT_RAS`，或 comm 以 `dev` 开头）；没有匹配时退回全部。点「线程说明」可看这些名字的含义。搜索线程名，或用「筛选」取消「仅 vllm-ascend」、点「隐藏常见内核线程」/「显示全部」。右侧指标表字段名与数值同列等宽、无列间隙；字段名旁 ? 看口径，表头最右侧 ↓ 从大到小排序。默认显示全部字段，「显示字段」可隐藏列。占比大于 5% 标蓝、大于 10% 标红，表示存在性能问题。CPU 下拉只列出当前线程出现过的核。底部每幅柱状图都带 pid 横坐标。

## 口径

| 指标 | 来源 |
|------|------|
| 运行 | `sched_switch` 上 CPU 区间 |
| 被线程打断 | `prev_state=R` 被切走，直到再次上 CPU / 仍在 runqueue |
| 资源受限 | `prev_state=D`（不可中断睡眠）直到 wakeup |
| 被中断打断 | 该线程在 CPU 上时的 `irq_handler_*` / `softirq_*` |
| 睡眠 / 可执行 | S 等睡眠态；wakeup 后尚未上 CPU 记入可执行 |
| 切换 / 迁移 | `sched_switch` 次数；`sched_migrate_task` + 跨 CPU 上线 |

idle / swapper 不进入 Top N。JSON 若只有 CPU 切片、没有 `sched_switch`，仅估算运行时长并告警。每个 pid 另带 `byCpu`：默认卡片/图用全核合计，下拉某一核时只看该核桶。

## 命令行

```bash
python frontend/host-analysis/tools/trace_analyzer.py TRACE --json -o out.json --top 10
```

## 回归

```bash
PYTHONPATH=. python test/host-analysis/test_analyzer.py
```
