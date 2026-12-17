# PAE 本地分析 MCP 服务器

把 pae-agent-platform-aaa 的**平台专属分析能力**做成一个本地 stdio MCP 服务器，供 Codex、Claude Code 及其他支持 MCP 的客户端使用。服务器只在本机进程内读写用户显式授权的分析数据根，不起监听端口，独立使用时不需要浏览器/Gradio/聊天网关/模型 API Key，也不会上传原始数据。可选的“网页联动”会复用平台前端新增的同源中继，让 Agent 读取网页当前数据组与选择，并把分析结果定位回网页图表。

实现复用仓库已有分析代码，而不是重写公式：

- Profiling：`frontend/workload-analysis/js/{csv,models,stats,seg,dataset,parse.worker,scanner}.js` 与 `frontend/query/profiling.js`、`frontend/query/host_api.js`
- 显存：`frontend/kv-calculator/js/{engine,catalog,models,device}.js` 与 `frontend/query/kv_calculator.js`
- 调度：`frontend/vllm-scheduler/js/{engine,parser}.js` 与 `frontend/query/vllm_scheduler.js`、`frontend/query/servicelog_map.js`
- Host：`frontend/host-analysis/js/analyzer.js`（同一套 ftrace/perf/tracing JSON/表格解析与聚合口径）
- 社区：`frontend/community_prs.py` 的筛选语义与本地快照格式
- 技能：仓库 `skills/catalog.json`
- 网页联动：`frontend/web_link.py`（同源中继）与 `frontend/query/web_link.js`、`frontend/workload-analysis/js/ui.js` 的现有选择与定位逻辑

协议与进程边界由 Node 侧薄层负责；`mcp/` 是独立包。网页联动只对原有页面做向后兼容的增量修改，不改变原有页面操作和右侧聊天助手的行为。

## 安装与启动

要求：Node.js ≥ 22（本仓库开发机为 v24.x），npm。

```powershell
cd mcp
npm ci
npm test
npm run lint
node bin/pae-mcp.js          # 以 stdio MCP 服务器启动
```

- 依赖只有官方 `@modelcontextprotocol/sdk`，版本锁在 `package-lock.json`（1.32.2）。
- 启动后走标准 MCP stdio（stdin/stdout 只承载 JSON-RPC），结构化日志只写 stderr，不会污染 stdout。
- 需要手工准备数据时运行 `node scripts/prepare-group.mjs`（参数见下文“数据组”）。

## 配置

| 配置 | 说明 |
| --- | --- |
| `PAE_MCP_DATA_ROOT` | **必需**的本地分析数据根目录（绝对路径）。所有数据组位于其下；使用工作台自动登记时，必须与网页“选择本地数据根”授权的是同一个目录（MCP 以根内 `.pae-mcp-root.json` 的 `root_id` 核对）。未配置时数据工具返回 `missing_data_root`，技能与说明类工具、不传 `group` 的社区查询仍可用。 |
| `PAE_MCP_GROUP` | 默认数据组名，缺省 `default`。所有数据工具也接受单次调用参数 `group`，优先级：参数 > 环境变量 > `default`。 |
| `PAE_MCP_COMMUNITY_URL` / `--community-url` | 可选的**可信**社区服务平台地址，仅启动时由用户配置，只接受 http/https。设置后社区查询会请求该地址；不可达时提示并用本地同格式快照兜底。不会根据工具参数构造任何地址。 |
| `PAE_MCP_COMMUNITY_SNAPSHOT` / `--community-snapshot` | 可选的全进程默认社区快照文件路径（同格式 JSON），无需配置数据根即可使用。显式 `group` 时该组清单里的 `community` 优先于它。 |
| `PAE_MCP_WEB_URL` / `--web-url` | 可选的可信 PAE 网页服务基址（http/https，例如本机 `http://127.0.0.1:3000`，或远程部署的 `https://pae.example.com`）。设置后才启用网页联动工具；工具参数不能改地址。远程部署带路径前缀时把前缀包含在基址里。 |
| `PAE_MCP_WEB_PAIR_CODE` / `--web-pair-code` | 可选的配对码，必须同时配置 `PAE_MCP_WEB_URL`；配置后首次网页工具调用自动用该码配对。配对码只来自网页联动面板，配对得到的令牌只保存在 MCP 进程内存里，不写入磁盘或回包。 |

不支持的客户端配置/环境变量不会被读取；没有任何工具接受任意 URL、命令、文件读取路径或内部路径。

## 数据组（本地数据入口）

### 工作台自动登记（推荐）

1. 用 Chromium/Edge 打开平台（需安全上下文：HTTPS 或 localhost），在工作台首页“MCP 本地数据根”区域点击“选择本地数据根”，由用户授权一个本地目录。页面在根内写入 `.pae-mcp-root.json`（含稳定 `root_id`），以后刷新会复用该授权；授权不足或撤销时页面显示“需要重新授权”。
2. 新建数据组并用组内弹窗添加本机数据源。工作台把原始文件复制到 `<根>/<网页组稳定 ID>/src-*`，并生成 `pae-group.json`。移除挂载或删除工作台数据组只更新登记目录/清单，不会删除用户原始文件。Profiling 目录复制 `ASCEND_PROFILER_OUTPUT` 下的 `kernel_detail*.csv` 与可选 `api_statistic*.csv`；Host、服务日志、请求分布图、实测结果按原文件复制。
3. 启动 MCP 时把 `PAE_MCP_DATA_ROOT` 指向同一根。MCP 校验根标记与清单的 `web_group_id`：网页组重命名不改 ID，清单属于另一个网页组时返回 `web_group_mismatch`，根 ID 不一致时返回 `web_root_mismatch`，不会按同名组串数据。
4. 页面按组显示登记状态：“MCP 已登记，Codex / Claude Code 可联动”、“MCP 正在登记当前组数据源…”、“MCP 未登记：请重新选择/导入数据源”、“MCP 需重新授权本地数据根”等。只有已登记（`ready`）的当前网页组才会自动建立网页联动绑定；待补数据源或需授权时应先在页面处理。
5. 自动登记清单额外包含 `web_group_id` 和内部 `_sync` 元数据；这些由浏览器维护，不需要手工修改。下面手工布局仍用于脚本、旧组迁移或没有工作台的环境。

数据组是分析数据的命名单位，对应原平台浏览器数据组（`pa:group:*`，当前组存在 `pa:group:active`，成员 `profiling/log/plot/stats/host`）。平台把原始文件存在浏览器 IndexedDB，MCP 服务器不读取浏览器存储；迁移方式是**把同一批原始文件放进一个本地组目录并写一份清单**：

```
<PAE_MCP_DATA_ROOT>/
  <group>/
    pae-group.json
    profiling/...        # 原始 Profiling 目录或解压后的 rank 目录 / kernel_details.csv
    logs/...             # 服务化启动日志（或 P 节点日志）
    sch/plot.html        # aisbench 请求分布图
    sch/aisbench.log     # 可选：实测结果文本
    host/trace.ftrace    # 或 .xlsx/.csv/perf/tracing.json/.gz/.zip
    community/snapshot.json
```

`pae-group.json` 结构（各节按需挂载；路径相对数据组目录，限制在组目录内）：

```json
{
  "name": "本地组名",
  "description": "可选说明",
  "profiling": { "path": "profiling", "name": "GLM5.1 双卡" },
  "serviceLog": {
    "log": { "path": "logs/service.log", "name": "服务化日志" },
    "plot": { "path": "sch/plot.html", "name": "请求分布" },
    "stats": { "path": "sch/aisbench.log", "name": "实测结果" }
  },
  "host": { "path": "host/trace.ftrace", "name": "Host trace" },
  "community": { "path": "community/snapshot.json", "name": "社区日报快照" },
  "memory": { "model": "Qwen3-32B", "tp": 2 }
}
```

- 单机服务日志用 `serviceLog.log`；PD 分离用 `serviceLog.logP` + `serviceLog.logD`（必须成对），`plot` 是请求分布图（仿真必需），`stats` 可选（实测锚点）。PD 形态从 P/D 日志自动识别，也可由日志解析结果判断；没有实测或没有日志、但提供 plot 时仍可仿真，缺失输入会在结果中明确区分。
- `profiling` 既可以是目录路径字符串，也可以是 `{path,name}`。目录里接受原平台浏览器接受的形态：整模型 run（多个 rank 子目录，含 `ASCEND_PROFILER_OUTPUT/kernel_details.csv`）、解压后的单一 rank 目录、或直接的 `kernel_details.csv`；原始 zip 也支持（上限 1 GiB，仅内存解压，不落盘）。Host API 来自同目录 `api_statistic.csv`。`test/workload-analysis/fixtures/` 的真实 zip 即为此布局。
- `host` 接受原分析器支持的 ftrace、perf script、Chrome tracing JSON、已解析 csv/xlsx（xlsx 用内置解析）、gz/zip 封装。
- `community` 是 `frontend/community_prs.py` 同格式快照：`{generatedAt, today:{day}, history:{groups:[{days:[{items:[{kind:"pr"/"issue", number, title, titleZh, url, mergedAt/updatedAt, progressAction}]}]}]}}`。
- 组目录、`pae-group.json` 清单和所有数据文件都做 realpath 越界校验；清单或文件是指向组外的符号链接/目录联接时返回 `path_outside_root`，不泄漏本地路径。
- `memory` 是该组的显式预览参数（如 `model/quantization/device_type/num_npus/tp/dp/ep/input_len/output_len/...`），用于在未导入 Profiling/日志时给出显式预填。

`prepare-group.mjs` 可以从本机原始文件一键建组并复制文件：

```powershell
node mcp/scripts/prepare-group.mjs `
  --root D:\pae-data --group demo `
  --profiling D:\raw\ascend_prof\run_dir `
  --service-log D:\raw\vllm.log --plot D:\raw\plot.html --stats D:\raw\aisbench.log `
  --host D:\raw\cpu.ftrace --community D:\raw\snapshot.json --memory D:\raw\memory.json
```

- `--root`、`--group` 必需；`--force` 才允许覆盖已有组清单；`--log-p/--log-d` 用于 PD 分离，和 `--service-log` 互斥；`--plot/--stats` 需要配合日志参数。
- 清单里的路径都做了根目录约束与符号链接越界拒绝（路径穿越或链接到组外一律拒绝），工具回包不包含内部绝对路径。

数据隔离：每次工具调用按（数据根、组名、清单文件 mtime/size）确定一组数据；组之间不共享解析状态，切换组或重启进程不会把上一组的记录带进下一组；工具可以并发调用，解析缓存按组隔离且只是只读缓存。

## 网页联动（可选）

网页联动把浏览器里当前的数据组、卡、chunk/层/算子选择同步给本机 MCP，并允许 MCP 把网页定位到某个图表位置。它复用现有 PAE 网页前端：`frontend/web_link.py` 在原有 FastAPI 应用里新增同源 `/api/v1/web-link/*` 路由，不新起端口、不新起服务；浏览器页面带一个“MCP 联动”面板（左下角），MCP 通过启动时配置的网页地址访问这个中继。跨端只同步选择、定位指令和必要摘要，不传输原始数据、CSV 或 trace。

### 启动与配对

1. 按仓库原有方式启动平台（`docker/start.sh` 或根 `README.md` 的 Docker 命令），打开页面。入口是左下角“MCP 联动”按钮。
2. 点开面板，面板会为新标签页显示一次性配对码（默认有效期 600 秒，过期后页面自动轮换）。每个标签页有自己的网页会话、选择版本和配对码。已配对后（含当前网页组尚未绑定本地组时）仍可点“重新生成配对码”：旧码立即失效、新码显示有效期与复制按钮，生成期间当前连接和数据组绑定继续可用；同一会话同时只保留一个已配对客户端，新客户端用新码配对成功后才替换旧连接。
3. 在 MCP 客户端配置 `PAE_MCP_WEB_URL`（本机默认 `http://127.0.0.1:3000`，远程填实际可访问的网页地址）。推荐同时用 `PAE_MCP_WEB_PAIR_CODE` 在启动配置里放配对码（它等价于首次调用 `pair_web_session`）；也可以在对话中让 Agent 调用 `pair_web_session`，把面板里的配对码作为 `code` 传入。
4. 在工作台按“数据组”章节完成本地数据根授权、建组并从网页导入数据源后，页面会随联动上下文上报当前组的登记状态。中继只在 `mcp.status === "ready"` 且 `registered === true`、`local_group` 等于网页当前组 ID 时建立**自动绑定**（source 为 `auto`），不需要再手工指定组名，也不会按同名关联。`bind_web_group` 仍可用于手工搭建的本地组或显式覆盖（例如 `{"group":"local-beta"}`）；手动绑定优先于自动绑定保留。
5. 之后分析工具省略 `group` 时自动使用绑定组；Profiling 工具在 `card` 等参数省略时使用网页当前卡/选择，显式参数仍然优先。`get_web_context` 可查看当前会话状态、`mcp` 登记状态（`status/registered/local_group/root_id/root_name`）、选择版本、网页组与绑定关系，以及下述页面上下文。

### 页面上下文与最近操作

已配对标签页只需调用 `get_web_context`，即可拿到站内当前页面与当页核心状态，无需再逐个查询：

- `page`：`{id, title, route}`，例如 `{id:"vllm-scheduler", title:"调度仿真", route:"#vllm-scheduler"}`。所有导航页都有稳定页面名，标题以网页壳层发布为准，并由中继按固定清单校验。
- `page_state`：按页面裁剪后的结构化状态快照：
  - `workload-analysis`：数据组、数据集、选中项/卡/标签、层数与 rank 数；
  - `vllm-scheduler`：仿真参数（mnbt/mns/mml/kv/块大小/mode/rate 等）、TTFT/TPOT/E2E/吞吐等仿真摘要、日志与实测挂载状态；
  - `kv-calculator`：模型、量化、设备、TP、输入/输出长度等参数，以及计算结果的预算链、可用 KV 与并发摘要；
  - `host-analysis`：文件名、格式、解析摘要、当前选中线程与 Top 线程。
- `recent_actions`：最近的业务操作，如切页 `navigate`、切组 `group_switch`、负载选中 `selection`、调度参数 `scheduler_params`/仿真摘要 `scheduler_result`、显存参数 `memory_params`/结果 `memory_result`、Host 文件 `host_file`/线程 `host_thread`；其中 `scheduler_params` 与 `memory_params` 还带 `changes:[{key,before,after}]`（最多 5 项，只接受白名单字段和数字/布尔/短字符串等基本类型），可直接回答“哪个值从多少改成多少”。动作只保存在当前标签页内存中，最多 8 条，带 `kind/page_id/title/summary/at`。

上下文与旧版 `get_web_context` 回包字段兼容，旧定位版本与回执语义不变。前后端都只转发白名单业务字段：不传令牌、绝对路径、输入框原始文本或原始文件内容；iframe 迟到消息在读取时校验来源页面，配对会话之间互不共享页面状态。

### 工具

| 工具 | 作用 |
| --- | --- |
| `pair_web_session` | 用面板配对码把本 MCP 进程与一个网页会话配对；`agent_name` 可选。再次配对另一个配对码会把本进程切换到新会话。 |
| `get_web_context` | 返回配对/连接状态、网页当前组、卡、选择与版本、绑定关系，以及 `page/page_state/recent_actions` 页面上下文；未配置/未配对/断线返回可操作提示，不含令牌或路径。 |
| `get_workbench_mounts` | 读取网页工作台实际显示的挂载清单：每个数据组的 id/名称、挂载源类型（profiling/log/logP/logD/plot/stats/host）与显示文件名、该组本地登记状态（`mcp.status/registered/local_group/error`）与绑定。**即使 `PAE_MCP_DATA_ROOT` 未配置或该组未登记，只要网页仍持有挂载信息就能返回清单**；原始文件与本机路径不上报。 |
| `bind_web_group` | 把当前网页组（或显式 `web_group_id`）绑定到本地具名数据组 `group`；绑定属于当前会话。工作台自动登记后通常无需手动调用，此工具仍可用于手工本地组或显式覆盖。 |
| `locate_web` | 让已配对网页定位到 `kind=file/pass/chunk/layer/op` 等目标，带 `expected_version`（默认当前选择版本），等待网页应用后回执，`wait_ms` 默认 5000、最大 15000。 |
| `apply_scheduler_params` | 把调度参数**正式应用**到网页调度仿真页：写入准确值（不被滑块步长舍入，如 `mnbt=8888`）、触发网页重新仿真，返回回执（实际应用参数、`done` 完成请求数、`preempts` 抢占数、带单位 `s` 的 TTFT/TPOT 均值与 `p50/p90/p99` 尾延迟）。预试算用 `simulate_scheduler`（本地 what-if，不改表单）；本工具仅当网页当前在调度仿真页且数据组未切换时生效，组/页切换返回 `group_mismatch`/`page_not_ready`。 |
| `apply_memory_params` | 把显存参数**正式应用**到网页显存计算页：写入准确值、触发页面重算，返回回执（页面 `result`：gib / pool / concurrency）。预试算用 `estimate_memory`（不碰表单）；仅当网页当前在显存计算页时生效。 |

绑定与注入规则：

- `get_overview` 到 `compare_host_apis` 的 14 个 Profiling 工具、`get_memory_context`、`estimate_memory`、`get_scheduler_context`、`simulate_scheduler`、`get_servicelog_context`、`get_host_context` 在**没有显式传 `group`** 且网页已配对、浏览器在线时，会查询当前网页组的绑定。当前网页组未绑定时这些调用返回 `web_group_unbound`（提示先完成工作台登记/绑定，或显式传 `group` 脱离网页独立分析）。登记未就绪或根/组不一致时返回 `web_group_not_ready`、`web_group_missing`、`web_group_mismatch`、`web_root_mismatch`，不会退回同名组。
- 只有 Profiling 工具会进一步套用网页当前卡与选择（含 `passIdx`/`chunkK`/`layerJ` 等）；显式传 `card`/`cards`/`a`/`b`/`scope` 等时以显式参数为准。未配对、未配置或浏览器断线时，分析工具退回原有行为，不注入网页选择。
- `locate_web` 成功返回 `status: "applied"` 与网页回执；目标不存在、已切组、版本过期或尝试覆盖新选择时返回 `rejected`/`timeout` 及错误码（如 `stale_selection`），网页不会应用旧请求。网页当前选择版本可通过 `get_web_context` 读取；网页每次选择变化都会递增版本。
- `apply_scheduler_params` / `apply_memory_params` 与试算工具分离：`simulate_scheduler` / `estimate_memory` 只做本地 what-if、不改网页表单；应用工具走网页联动桥，由浏览器执行明确授权的写表单 + 重算动作并返回回执。应用按标签页/会话/数据组隔离：签发后页面或数据组切换，服务端与浏览器双重校验拒绝把旧请求写到新目标（`stale_selection` / `group_mismatch` / `page_not_ready`），不会静默应用。
- 浏览器每 900ms 轮询中继。超过约 15 秒没有轮询时状态变为 `browser_disconnected`，分析工具停止注入，定位返回明确错误。刷新同一标签页时页面用 `sessionStorage` 恢复原会话和自动/手动绑定；新标签页是新会话，需要重新配对，但工作台已登记的组在配对后会按稳定网页组 ID 自动绑定，不再必须手工 `bind_web_group`。
- 工作台自动登记要求同一个数据根同时被网页和 `PAE_MCP_DATA_ROOT` 指向；网页只上报登记状态和 `root_id`，不传绝对路径或原始数据。目录权限不足、挂载源缺失或登记中断时，页面显示需要授权/重选/重试，MCP 不会越过浏览器直接读取原始数据。
- 一个 MCP 进程同一时间只配对一个网页会话；多个标签页并行联动时，为每个标签页运行各自的 MCP 进程/客户端实例，各用该标签页的配对码。中继按会话隔离选择、绑定、版本和定位命令。
- 中继只接受同源浏览器请求与配对后的 agent 令牌：同一会话同一时间只有一个已配对客户端，新客户端配对成功后旧令牌立即失效；请求体上限 32 KB、最多 128 个会话、每条会话最多 8 条待处理定位命令、命令超时 30 秒。它不提供任何任意 URL 代理、文件读取或命令执行能力。
- 刷新页面不会丢会话；关闭标签页约 15 秒后旧会话进入断线状态，重新配对/重新加载会得到新会话。原页面用户数据组、图表和被分析数据都留在用户本机；MCP 只按自己的 `PAE_MCP_DATA_ROOT` 读取本地组。
- 远程部署时，把平台按原方式部署在可被本机访问的地址；MCP 所在机器仍需能访问本地数据根。`PAE_MCP_WEB_URL` 指向该可信网页地址即可（需同时能访问 `/api/v1/web-link/*`）。当前中继状态保存在前端进程内存，部署需保持单个前端进程（仓库现有 Docker/start.sh 形态就是单进程）；多 worker 部署不在当前支持范围。

## 工具与覆盖表

`tools/list` 暴露 33 个工具。原 Agent `makeTools` 的 27 项领域能力中，25 项由 MCP 工具保留，2 项（`fetch_url`、`read_fetch`）属于宿主通用联网/分页能力，本服务器明确不实现；另新增 `list_data_groups` 与 7 个网页联动工具（含工作台清单与应用工具）。覆盖测试 `mcp/test/coverage.test.mjs` 锁定工具清单与缺失/禁止项。

| 原 Agent 能力 | MCP 工具 | 说明 |
| --- | --- | --- |
| Profiling `get_overview` | `get_overview` | 模型/层数/卡/阶段/总耗时概览 |
| `get_module_breakdown` | `get_module_breakdown` | 模块耗时拆分，支持 chunkK/card |
| `get_hot_ops` | `get_hot_ops` | 热算子，scope=current/file |
| `search_ops` | `search_ops` | 按名称或 Input Shapes 搜索 |
| `compare_chunks` | `compare_chunks` | 两 chunk 对比 |
| `list_cards` | `list_cards` | 卡列表、加载状态 |
| `get_comm` | `get_comm` | 集合通信核耗时 |
| `compare_cards` | `compare_cards` | 多卡总耗时/通信/热算子（最多 8 张） |
| `compare_card_chunks` | `compare_card_chunks` | 跨卡 chunk 快慢归因（最多 32 张） |
| `get_op_instances` | `get_op_instances` | 算子每次调用实例（每卡最多 30 条） |
| `align_op` | `align_op` | 按调用位置对齐同名算子 |
| `get_host_apis` | `get_host_apis` | 某卡 Host API 耗时 |
| `search_host_apis` | `search_host_apis` | Host API 搜索 |
| `compare_host_apis` | `compare_host_apis` | 多卡 Host API 对比 |
| `get_memory_context` | `get_memory_context` | Profiling/服务日志/显式参数的显存预填上下文 |
| `estimate_memory` | `estimate_memory` | KV Cache/权重/预算链估算，无 Profiling 也能算；支持 TP/DP/EP/并发/长度/量化/设备等覆盖 |
| `get_scheduler_context` | `get_scheduler_context` | 调度当前状态、参数、精度档、指标 |
| `simulate_scheduler` | `simulate_scheduler` | 调度 what-if（mnbt/mns/mml/kvTokens/mode/rate/clientC/policy 等） |
| `get_servicelog_context` | `get_servicelog_context` | 服务化日志映射后的 KV 预填参数 |
| `get_host_context` | `get_host_context` | Host CPU trace 解析结果与 Top 线程 |
| `search_community_prs` | `search_community_prs` | 社区 PR 筛选，在线服务或本地快照 |
| `list_skills` | `list_skills` | 技能发现（无需浏览器激活门控） |
| `activate_skill` | `activate_skill` | 读取 SKILL.md 正文与工具清单 |
| `read_skill_file` | `read_skill_file` | 只读 `references/` 补充材料 |
| `skill_detect` | `skill_detect` | 按该组已挂载数据识别可用工具与领域说明 |
| `fetch_url` / `read_fetch` | — | **由宿主提供**联网/分页；本服务器不暴露 |
| — | `list_data_groups` | 列出本地数据根下的组与已挂载域 |
| — | `pair_web_session` | 用网页联动面板配对码配对当前 MCP 进程（新增） |
| — | `get_web_context` | 读取网页会话当前组/卡/选择/版本与绑定（新增） |
| — | `get_workbench_mounts` | 读取网页工作台挂载清单（组/源类型/显示文件名/登记状态），无数据根也能读（新增） |
| — | `bind_web_group` | 将网页组显式绑定到本地数据组（新增） |
| — | `locate_web` | 请求网页定位到卡/chunk/层/算子并等待回执（新增） |
| — | `apply_scheduler_params` | 把调度参数正式应用到网页并取回执（试算用 simulate_scheduler）（新增） |
| — | `apply_memory_params` | 把显存参数正式应用到网页并取回执（试算用 estimate_memory）（新增） |

领域语义说明：

- 原有 `list_skills/activate_skill/read_skill_file/skill_detect` 的领域含义保留为同名 MCP 工具；取消浏览器激活门控，每次调用直接返回正文/信息。`skill_detect` 的已挂载数据识别改为读取当前数据组清单（profiling/serviceLog/host/community/memory），返回 `availableTools`、`hostProvidedTools` 与领域说明，不再返回页面地址。`fetch_url`/`read_fetch` 只作为技能声明里的 host-provided 工具列出（并附映射说明）。
- 聊天历史、上下文压缩、模型网关、交互 UI/确认框属于宿主能力，本服务器不提供；原平台的 stats/feedback 运维端点也不暴露。
- 领域使用说明与案例随工具说明、技能目录与 `activate_skill` 读取的 `SKILL.md` 提供，不依赖 MCP resources。
- 网页联动是新增的平台-本机桥接能力，不替代原 Agent 的任何工具；它只把网页当前选择作为分析工具的缺省输入，并把定位作为显式调用。原 Agent 的浏览器激活门控与页面聊天入口保持不变。

## Profiling 数据口径

- 复用 `profiling.js` 的 `withState` 与后端 `host_api.js`，输出字段、聚合、过滤与排序沿用原实现；只删掉 `dir` 等内部路径字段，并对长字符串/条数做限额（如模块拆分 < 30 KB、算子实例每卡最多 30 条）。
- 网页联动时，网页卡按 rank 元组/标签映射到本地卡 key（网页 `r0` 与本地 `whole`/`card-N` 不按名字对应）；网页选择按既有 `sel` 语义映射到本地 `passIdx`、`chunkK`、窗口/层索引。`get_overview` 等只读查询不会因为注入而重置到默认选择；`get_module_breakdown` 在未显式传 `chunkK` 且网页选中 chunk 时使用该 chunk。
- 真实数据验证：`test/workload-analysis/fixtures/dp0_..._rank0_...zip` 经 stdio 调用得到模型 `GLM5.1`、78 层、prefill 27 段、`AivKernel` 729 次 / 412702.33 µs；双卡目录验证 783 条通信、2 卡对比、27 个 chunk 对比及 Host API 对比。
- 错误：无数据组返回 `missing_data`（如“未挂载 Profiling”），无效卡名返回 `invalid_argument`（包含“没有这张卡”），不返回堆栈或绝对路径。

## 显存、调度、Host、社区

- 显存复用 `evaluateFromConfig` 与内置模型/硬件目录，覆盖量化、设备、TP/DP/EP、并发、长度、投机/MTP、KV 内存等；缺输入时返回可读错误，计算为 0 与“缺失”区分开。Profiling/服务日志/`memory` 节中的参数会按优先级预填到 `get_memory_context`；`estimate_memory` 始终可显式计算。
- 调度复用 `parseAisbenchHtml/parseServiceLog/parseAisbenchText`、VPE 标定与 `simulate`；单机/PD 分离、有/无实测、what-if 指标都有测试；数据来自 `test/vllm-scheduler/fixtures/4096_128`（168 请求、TTFT/TPOT 锚点、mnbt=4096/mns=128/mml=133120/kvTokens=775476/tp=2 等）。PD 分离当前沿用引擎的并行与混合建模（引擎注释未对 PD 分离单独建模），测试锁定的是分离形态和 P/D 日志被正确识别并进入仿真，而不是声称有两套独立公式。
- Host 复用 `analyzer.js` 的 `analyzeBytes/analyzeText/analyzeFile`，保留运行、被抢占、资源受限、中断、上下文切换、迁移等线程字段；测试覆盖 ftrace 与 xlsx。
- 社区：线上地址只来自启动配置，`fetch` 采用超时与按字节读取的响应限额（覆盖无 `Content-Length` 的流式响应）；不可达、未配置、快照缺失分别给出明确来源与原因。传 `group` 时严格校验该组，并优先用组内快照兜底，其次启动级快照；不传 `group` 时无需数据根，若环境里配置的默认组可用则仍优先其快照，否则独立用启动级平台地址或启动级快照查询。测试使用仓库合成快照与本地 HTTP stub，不接触生产内容。

## 客户端接入

### Codex（stdio）

在 Codex 配置 `config.toml` 中（或用 `codex mcp add` 生成；仅改你指定的配置，本仓库未修改用户全局配置）：

```toml
[mcp_servers.pae]
command = "node"
args = ["/abs/path/pae-agent-platform-aaa/mcp/bin/pae-mcp.js"]
env = { PAE_MCP_DATA_ROOT = "/abs/path/pae-data", PAE_MCP_GROUP = "demo" }
# 可选：PAE_MCP_COMMUNITY_URL = "http://127.0.0.1:8000"
# 可选网页联动：PAE_MCP_WEB_URL = "http://127.0.0.1:3000"
# 可选：PAE_MCP_WEB_PAIR_CODE = "ABCD-EFGH"（由网页面板显示，过期需刷新）
```

本仓库实测（2026-12-17，隔离临时配置，仅使用合成数据）：Codex 0.174.0 在 `codex exec` 中经 stdio 自动发现 33 个工具，并完成自然语言端到端验证。模型依次调用 `get_web_context`、`get_hot_ops`、`get_module_breakdown`、`get_overview` 与多次 `get_op_instances`，分析网页当前选中的 pp1 / Prefill 2，再调用 `locate_web`；网页图标实际选中 `SparseAttentionSparseAttnSoftmaxFusionOp` 并回执 `applied`，测试未修改用户全局配置。

### Claude Code（stdio）

```powershell
claude mcp add --transport stdio pae `
  --env PAE_MCP_DATA_ROOT=D:\pae-data --env PAE_MCP_GROUP=demo `
  -- node C:\path\to\pae-agent-platform-aaa\mcp\bin\pae-mcp.js
```

需要网页联动时，在上面的 `--env` 参数里再加入 `--env PAE_MCP_WEB_URL=http://127.0.0.1:3000`（配对码可用 `--env PAE_MCP_WEB_PAIR_CODE=ABCD-EFGH`，也可以启动后调用 `pair_web_session`）。

项目级 `.mcp.json` 等价写法：

```json
{
  "mcpServers": {
    "pae": {
      "command": "node",
      "args": ["/abs/path/pae-agent-platform-aaa/mcp/bin/pae-mcp.js"],
      "env": {
        "PAE_MCP_DATA_ROOT": "/abs/path/pae-data",
        "PAE_MCP_GROUP": "demo",
        "PAE_MCP_WEB_URL": "http://127.0.0.1:3000"
      }
    }
  }
}
```

本仓库实测（2026-12-17）：Claude Code 2.1.337 从官方 Windows 平台包解压到临时目录，使用临时 `--mcp-config` 与 `--strict-mcp-config` 运行时完成真实 CLI 的 stdio 握手：`hasTools: true`、30 个工具、协议 `2025-11-25`、serverVersion `pae-mcp 1.0.0`。但本机配置的模型网关返回 HTTP 400，错误信息为 missing `tools.function` parameter（分别尝试 `deepseek-v4.1-flash` 与默认模型），未进入工具调用；这是模型网关限制，需换用支持工具调用的网关复验自然语言链路。逐能力域调用与错误路径由下方 MCP 测试与浏览器 E2E 覆盖。

### 其他 stdio MCP 客户端（通用 JSON）

```json
{
  "command": "node",
  "args": ["C:\\path\\to\\pae-agent-platform-aaa\\mcp\\bin\\pae-mcp.js"],
  "env": { "PAE_MCP_DATA_ROOT": "C:\\pae-data", "PAE_MCP_GROUP": "demo" }
}
```

启动后最简 JSON-RPC 流程：`initialize` → `notifications/initialized` → `tools/list` → `tools/call`（例如 `{"name":"get_overview","arguments":{"group":"demo"}}`）。可选参数 `--community-url`、`--community-snapshot`。所有成功结果同时提供 `content[0].text`（JSON 字符串）与 `structuredContent`；错误返回 `isError: true` 与结构化 `content`/`structuredContent`（`code`: `invalid_argument`/`missing_argument`/`missing_data`/`missing_data_root`/`unavailable`/`tool_error` 等）。

## 测试与自验

### 远程 Streamable HTTP `/mcp`（可选）

`node bin/pae-mcp-http.js` 启动远程入口（默认 `127.0.0.1:8787`，强制 `PAE_MCP_HTTP_TOKEN`）。
每个 HTTP 客户端独立配对网页会话；`PAE_MCP_WEB_PAIR_CODE` 仅限 stdio。健康检查 `GET /healthz`。
Codex / Claude Code / Cursor / VS Code 配置、反代与运维说明见 [`docs/remote.md`](docs/remote.md)；
HTTP 外层错误码登记见 [`error-codes.md`](error-codes.md)。

```powershell
cd mcp
npm test
npm run lint
cd ..
node test/query/local_root.js       # 浏览器本地数据根登记逻辑（Node 模拟 FSA 句柄）
node test/agent/web-link.e2e.mjs    # 旧网页联动链路回归（需 Edge/Chrome 与带 fastapi/gradio 的 Python，可用 PAE_PYTHON 指定）
node test/agent/local-root.e2e.mjs  # 工作台授权/自动登记/自动绑定真实浏览器 + 真实 stdio MCP 端到端
node test/agent/mcp-capability.e2e.mjs  # 外部 MCP 客户端能力验收：工作台清单→基线→候选比较→应用→读回→组/页切换拒绝→HTTP 抽查（52 项）
bash test/run.sh   # 仓库回归（若当前环境缺少依赖会如实说明并跑对应替代）
```

`test/run.sh` 已包含 `test/query/local_root.js` 与 `test/test_web_link.py`；设置 `PAE_BROWSER_TEST=1` 时还会跑 `test/agent/browser-compare.test.mjs --new`、`test/agent/web-link.e2e.mjs` 与 `test/agent/local-root.e2e.mjs`。端到端测试会自起临时前端与无头浏览器、使用仓库合成 CSV 数据组，不读取或改动用户配置与生产数据。

测试覆盖：

- `handshake.test.mjs`：真实 stdio 握手、tools/list、错误路径
- `profiling.test.mjs`：真实单卡 zip 与双卡目录，14 个 Profiling 工具的数值/粒度/缺卡/缺数据
- `memory.test.mjs`：估算、覆盖参数、无 Profiling 计算、预填、错误边界
- `scheduler.test.mjs`：真实 4096_128 样本、单机/PD、无实测/无 plot、原 vllm-scheduler 数值口径
- `host.test.mjs`：ftrace/xlsx、字段与缺失
- `community.test.mjs` / `groups.test.mjs` / `skills.test.mjs` / `coverage.test.mjs`：快照筛选、在线/快照/不可达区分、无数据组独立查询、响应字节上限、清单越界拒绝、技能语义、覆盖表、`prepare-group` 脚本与组隔离
- `web-link.test.mjs`：模拟中继下的网页联动（未配置、配对不泄令牌、显式绑定、注入与显式 group 覆盖、多卡映射、旧版本拒绝、超时、断线回退、页面上下文白名单与最近操作）
- `web-memory.test.mjs`：已配对在线且当前页为显存计算时，get_memory_context 返回网页实时状态（无数据根/绑定也可用，group:null 视为未传）；estimate_memory 无显式 group 按网页已验证参数计算、显式参数覆盖；仅校验通过的最新 result 才继承每卡权重与 max_model_len/gpu_memory_utilization/chat_template/max_num_seqs_per_rank/block_size，换 model/quantization/并行即丢弃旧权重；页面空白/失败不静默回退默认组；断线/不可达报告可操作状态；其他页有有效绑定时沿用旧合同
- `web-apply.test.mjs`：get_workbench_mounts 无数据根也能读网页工作台挂载清单与本地登记状态（含未配对可操作提示）；apply_scheduler_params 回执保留精确值 8888（不被滑块步长舍入）、返回 done/preempts 与带单位 s 的 TTFT/TPOT 均值及 p50/p90/p99 尾延迟、固定客户端负载；空参数/组切换 409/页面拒绝回执透传；apply_memory_params 回执返回页面 result（gib/concurrency）
- `http.test.mjs`：真实 SDK 经 Streamable HTTP 完成 initialize/list/call、GET SSE 与 DELETE；无令牌/错误令牌 401、Origin 默认拒绝与白名单放行；两客户端分别配对互不可见、并发不串会话；DELETE 与断线恢复后旧会话 404；外层错误恰为顶层 code/中文 message/requestId；流式超长请求体可靠返回 413；HTTP 模式禁止全局配对码
- `test/test_web_link.py`：同源中继接口、令牌校验、会话隔离、配对码过期与重新生成（旧码失效、替换前连接与绑定可用、跨会话隔离）、版本过期、组绑定与定位回执、工作台挂载清单上下文（未登记根也保留组/源/登记状态）、/apply 参数应用生命周期（精确值、点号键并入并行嵌套、组切换/版本过期拒绝、页面拒绝回执透传）
- `test/query/local_root.js`：数据根授权、根标记、源复制与清单、重命名/移除/重试/撤销/并发/删除组等登记语义（55 项检查）
- `test/agent/web-link.e2e.mjs`：真实浏览器页面与真实 stdio MCP 全链路（真实点击组卡/选择/定位、同一标签页切页、调度参数修改与仿真摘要、Host 选文件/线程、显存参数与结果、工作台切组、多标签隔离、断开与刷新重连），自验通过 118 项检查
- `test/agent/local-root.e2e.mjs`：网页授权根、建组并添加数据源后的自动登记/自动绑定、按稳定 ID 切组查询、定位回执、重命名、移除 Host、刷新、第二标签页与空组未绑定，自验通过 71 项检查
- `test/agent/mcp-capability.e2e.mjs`：外部 MCP 客户端能力验收（详见 [`docs/capability-map.md`](docs/capability-map.md)）：未绑定数据根读工作台清单、读调度基线、批量比较候选不改表单、应用 mnbt=8888 精确写入并读回网页结果、组切换 `group_mismatch` 与离开调度页 `page_not_ready` 拒绝、Streamable HTTP 入口手动配对后同样读取，自验通过 52 项检查
- 所有测试先以失败用例形式落地再实现；`npm run lint` 对全部源文件做语法/风格检查。

## 已知限制与范围

- 默认是本地 stdio 服务；另可选 Streamable HTTP `/mcp` 入口（`bin/pae-mcp-http.js`，见 [`docs/remote.md`](docs/remote.md)），HTTP 模式强制 Bearer、默认只监听 localhost。不实现任何终端命令、代理、任意文件读取或漏洞利用工具。
- 不直接读取浏览器 IndexedDB；工作台自动登记会把原始分析文件复制到授权数据根并写清单，手工方式则按上面的清单放入原始文件。MCP 只读数据根，网页离线时已登记数据仍可独立分析。
- 工作台自动登记依赖支持 File System Access API 的 Chromium/Edge 与安全上下文（HTTPS 或 localhost）；首次选择根、刷新或权限被撤销后可能需要用户在页面手势重新授权，MCP 不能代选目录或绕过浏览器权限。只复制分析必需文件，移除挂载/删除组不删除用户原始文件。
- 调度 PD 分离的速度/指标与混合共用的调度引擎建模一致（引擎本身未对 PD 做单独公式），输出形态与输入识别已区分。
- 显存估算的每卡权重支持显式 `checkpoint_weight_gb_per_npu` 与从内置模型目录/ModelScope 元数据推导（需要本机可访问对应权重元数据；离线且无权重信息时会明确报“无法计算每卡权重”，不会用 0 冒充）。
- 社区在线模式只访问启动时配置的地址；本仓库测试仅使用本地/合成数据。
- 客户端自然语言实测：Codex 0.174.0 已完成真实端到端验证（见上）；Claude Code 2.1.337 已完成真实 CLI 的 stdio 握手与工具发现，但模型网关返回 400 `missing tools.function`，未能执行自然语言工具调用；逐能力域调用与错误路径由 MCP 测试（39 项）和真实浏览器 E2E 覆盖。
- 网页联动只支持单个前端进程（中继会话在进程内存中）；一个 MCP 进程同一时间只配对一个网页会话，多标签并行需各自独立的 MCP 进程/客户端实例。绑定属于会话级，新标签页或断线后的新会话仍需重新配对；但工作台已登记组会自动绑定，只有手工组才需要再次 `bind_web_group`。
- 网页联动只同步网页当前数据组/选择、页面状态与最近操作的白名单摘要及定位指令；MCP 仍只从 `PAE_MCP_DATA_ROOT` 读取本地数据。未配置 `PAE_MCP_WEB_URL` 或浏览器未连接时，联动工具返回可操作提示，原有独立分析工具不受影响。
