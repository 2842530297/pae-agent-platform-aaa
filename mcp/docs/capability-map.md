# 网页 Agent 与外部 MCP 能力对照表（PAE AI 负载可视化平台）

外部 Agent 通过 MCP（stdio 或 Streamable HTTP `/mcp`）接替网页内置 Agent 的平台内读取、分析与操作。
对照口径：网页 Agent 实际注册的工具（`frontend/agent/src/main.js` `makeTools`）、按场景启用的 Skill
（`skills/*/SKILL.md`）、当前数据组上下文、工具对页面产生的效果；逐项给出外部 MCP 入口。

验收基线（2026-12-18，独立工作树 `codex/pae-mcp-remote`）：

- `node mcp/test/*.test.mjs`：64/64 通过
- `python test/test_web_link.py`：21/21 通过
- `node test/agent/web-link.e2e.mjs`：118 项检查（真实浏览器 + 真实 stdio MCP，连跑 5 次通过）
- `node test/agent/local-root.e2e.mjs`：71 项检查
- `node test/agent/mcp-capability.e2e.mjs`：52 项检查（外部 MCP 客户端全链路，见下文场景）
- `node mcp/scripts/lint.mjs`：45 个 JS 文件通过

## 一、能力对照表

| 能力域 | 网页入口（网页 Agent 工具） | MCP 入口（外部 Agent） | 数据来源 | 是否更新页面 | 联动 / 本地数据根要求 | 验收结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 工作台挂载清单 | 页面工作台（`PA.group.list/get` + `PA.localRoot.statusOf`，非 Agent 工具） | `get_workbench_mounts`（新增） | 网页工作台实际显示的组与挂载源（profiling/log/logP/logD/plot/stats/host 显示文件名、mcp 登记状态） | 否（只读） | 需配对网页会话；**无需数据根/绑定**，未登记也返回清单与登记失败原因 | 通过（见场景一） |
| 网页当前上下文 | `get_web_context`（网页 Agent 无此工具，页面状态经快照注入） | `get_web_context` | 配对会话的 `page/page_state/recent_actions`、组/卡/选择/版本、绑定 | 否（只读） | 需配对；数据根可选 | 通过 |
| 网页配对 / 绑定 | 页面联动面板（非 Agent 工具） | `pair_web_session`、`bind_web_group` | 中继会话 | 否 | 需 `PAE_MCP_WEB_URL`；绑定需本地数据根 | 通过 |
| 网页定位 | 网页 Agent 无定位工具（图表点击由用户做） | `locate_web` | 网页当前图表 | **是**（网页实际选中目标） | 需配对、浏览器在线、选择版本匹配 | 通过 |
| 显存计算（读） | `get_memory_context` | `get_memory_context` | 显存计算页表单/result（网页在线时）或数据组清单/服务日志（本地） | 否 | 网页在线时无需数据根；离线需数据根+绑定 | 通过 |
| 显存计算（试算） | `estimate_memory` | `estimate_memory` | 本地 KV Cache 引擎 + 网页/日志预填 | 否（不碰表单） | 无网页也能算；网页在线时按网页参数 | 通过 |
| 显存计算（应用） | 页面表单（用户操作） | `apply_memory_params`（新增） | 网页显存页 | **是**（写表单、触发重算，回执含 result） | 需配对且当前页为显存计算页 | 通过 |
| 调度仿真（读基线） | `get_scheduler_context` | `get_scheduler_context` | 数据组 serviceLog（plot/log/stats）+ 服务日志参数 | 否 | 需数据根+组（网页绑定可注入组） | 通过 |
| 调度仿真（试算/比较） | `simulate_scheduler` | `simulate_scheduler` | 同一份请求分布图（本地引擎） | 否（不改表单） | 需数据根+组；`clientC/mode` 固定负载、返回均值与 p50/p90/p99 尾延迟 | 通过 |
| 调度仿真（应用） | 调度页表单（用户操作） | `apply_scheduler_params`（新增） | 网页调度页（写准确值、触发重仿真） | **是**（回执含实际应用值/done/preempts/带单位 TTFT·TPOT） | 需配对且当前页为调度仿真页、组未切换 | 通过 |
| Profiling（14 项） | `get_overview`…`compare_host_apis` | 同名 14 个工具 | 数据根该组 Profiling（或网页绑定组注入卡/选择） | 否 | 数据根+组；网页绑定时缺省用网页卡/选择 | 通过 |
| Host 分析 | `get_host_context` | `get_host_context` | 数据根该组 Host trace | 否 | 数据根+组 | 通过 |
| 服务化日志 | `get_servicelog_context` | `get_servicelog_context` | 数据根该组 serviceLog 日志 | 否 | 数据根+组 | 通过 |
| 社区日报 | `search_community_prs` | `search_community_prs` | 平台服务（`PAE_MCP_COMMUNITY_URL`）或组内/启动级快照 | 否 | 服务地址启动时配置；快照可离线 | 通过 |
| Skill 发现/激活 | `list_skills`、`activate_skill`、`read_skill_file`、`skill_detect` | 同名 4 个工具 | 同一份 `skills/` 目录 | 否 | 无（读仓库 skills/） | 通过 |
| 网页抓取/分页 | `fetch_url`、`read_fetch` | —（见「宿主提供能力」） | 浏览器网络 | 否 | 宿主能力 | 说明见下 |
| 数据组清单（本地） | 网页 Agent 无（工作台展示） | `list_data_groups` | 本地数据根组清单与挂载域 | 否 | 数据根 | 通过 |

## 二、场景一：外部 Agent 问「数据组 2 有什么数据」

- 命令：`get_workbench_mounts`（MCP 数据根未配置也可调用）。
- 返回：每个数据组的 `web_group_id / name / sources[{type,name}] / mcp{status,registered,local_group,error}`，
  外加 `data_root_configured` 与当前 `binding`。
- 覆盖验收要求：即使 `PAE_MCP_DATA_ROOT` 未登记，只要网页仍持有挂载信息即返回清单；本机登记失败
  （如未授权根 → `mcp.status='needs_root'`、`registered=false`）与已挂载记录同时返回。
- 实测：网页挂载 `log2.log`（服务化日志）、`gsm8kdataset_plot.html`（请求分布图）、`aisbench.log`（实测）后，
  `get_workbench_mounts` 返回三类 `sources` 与显示文件名、`needs_root` 状态；未配置数据根的客户端同样读到清单。
  命令：`node test/agent/mcp-capability.e2e.mjs`（第 1-17 项检查）。

## 三、场景二：外部 Agent 调参让 TTFT 尽可能低

1. 读基线：`get_scheduler_context`（绑定组后注入）或 `get_web_context` 的 `page_state`。
2. 比较候选（试算，不改表单）：`simulate_scheduler({mnbt, clientC, mode:'closed'})` 批量比较；
   固定客户端负载（`clientC=64`、`mode='closed'`），返回 `ttftMean` 与 `ttftP90/P99`（均值与尾延迟分开）。
   实测试算后网页表单 `mnbt` 保持基线不变。
3. 应用最佳参数：`apply_scheduler_params({mnbt:8888, client_c:64, mode:'closed'})` →
   回执 `applied_params.mnbt === 8888`（数字输入不被滑块步长舍入）、`done` 完成请求数、`preempts` 抢占数、
   `ttft{unit:'s', mean_s, p50_s, p90_s, p99_s}`、`tpot{unit:'s', mean_s,...}`。
4. 读回网页结果：`get_web_context` 的 `page_state.params.mnbt === 8888`、`metrics.ttft_mean` 与回执一致。
5. 隔离：页面切到别的数据组后 `apply_scheduler_params` 返回 `group_mismatch`；离开调度页返回 `page_not_ready`。

命令：`node test/agent/mcp-capability.e2e.mjs`（第 18-45 项检查）；单元级
`node mcp/test/web-apply.test.mjs`（5/5 通过）与 `python test/test_web_link.py`（21/21 通过）。

## 四、宿主提供能力与等效说明

| 网页能力 | 外部 Agent 的等效能力 |
| --- | --- |
| `fetch_url` / `read_fetch`（web-fetch Skill） | 属于宿主通用联网/分页能力，MCP 服务器不实现；外部 Agent 用自己的联网工具抓取。`list_skills`/`activate_skill` 返回 `hostProvidedTools` 标注，说明由宿主提供。 |
| 聊天历史 / 上下文压缩 / 模型网关 / 交互 UI / 确认框 | 宿主（Agent 客户端）能力；MCP 只提供工具面。 |
| 平台 stats/feedback 运维端点 | 不在 MCP 工具面暴露（与网页 Agent 口径一致）。 |
| 浏览器本地 IndexedDB / File System Access | 网页工作台自动登记会把分析文件复制到授权数据根并写清单；MCP 只读数据根。未登记时通过 `get_workbench_mounts` 读挂载元数据（不含原始文件）。 |

## 五、隔离与边界（实现要点）

- 联动按**标签页、会话、数据组**隔离：配对码单会话、`bindings` 按会话存储、指令带 `expected_version`
  与 `expected_group_id`，服务端 `/apply` 与浏览器 `handleCommand` 双重校验，组/页切换后拒绝应用旧请求。
- 工作台摘要只上报必要元数据（组名、源类型、显示文件名、登记状态）；不传令牌、绝对路径、输入框原文与原始文件内容。
- 试算与应用分离：`simulate_scheduler` / `estimate_memory` 本地 what-if（不改表单）；
  `apply_scheduler_params` / `apply_memory_params` 走网页联动桥，页面执行明确授权的写表单+重算并回执。
- 原始文件与本机路径按既有授权边界：`PAE_MCP_DATA_ROOT` 只读服务端目录；浏览器上的文件不因启用 HTTP 而可供服务端读取。
- 旧 stdio 客户端兼容：`bin/pae-mcp.js` 保持；Streamable HTTP `/mcp`（`bin/pae-mcp-http.js`）默认环回绑定、强制 Bearer，
  每个 HTTP 会话独立配对上下文；`PAE_MCP_WEB_PAIR_CODE` 仅限 stdio。

## 六、验收命令

```bash
# 全量回归（隔离环境，合成数据）
cd mcp && node --test test/*.test.mjs && node scripts/lint.mjs
cd .. && python test/test_web_link.py            # 需 fastapi/uvicorn 解释器（PAE_PYTHON 可指定）
node --test test/agent/unit/*.test.mjs

# 真实浏览器 + 真实 stdio MCP 全链路
node test/agent/web-link.e2e.mjs                 # 118 项（需 PAE_PYTHON=带 fastapi 的 python）
node test/agent/local-root.e2e.mjs               # 71 项

# 外部 MCP 客户端能力验收（工作台清单 → 基线 → 候选比较 → 应用 → 读回 → 组/页切换拒绝 → HTTP 抽查）
node test/agent/mcp-capability.e2e.mjs           # 52 项
```
