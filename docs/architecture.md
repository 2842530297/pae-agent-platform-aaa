# 平台架构

平台只有四项能力：

- **AI负载分析**：本地解析昇腾 Profiling 目录，不上传 CSV
- **显存计算**：同源 KV Cache 计算器，模型 config 离线内置
- **调度仿真**：同源 vllm-ascend 请求调度 what-if，不上传日志原文
- **Host分析**：浏览器本地解析 Host CPU trace（ftrace / xlsx），不上传原文

右侧助手只调用白名单 tool 复述页面已经算出的数。后端不解析 Profiling，也不跑显存公式；藏住 API Key 把对话转到 OpenAI 兼容网关，并落盘整站与各功能页访问量（累计 / 本月 / 今日，按月留在 `/opt/atomgit/pageviews.json`）。

怎么加 Skill / 工具 / 页面见 [extending.md](extending.md)。

## 两个进程

| 进程 | 入口 | 端口 | 职责 |
|------|------|------|------|
| 前端 | `frontend/app.py` | **3000** | Gradio 三列壳、静态页、Skill 目录、同源对话代理 |
| 后端 | `backend.main:app` | **8000** | 持有 `OPENAI_API_KEY`，转发 `/api/v1/profiling-openai`，落盘整站 PV |

浏览器只打 `:3000`。助手请求 `/api/v1/profiling-openai/*`，由 `frontend/chat_proxy.py` 转到容器内的 `127.0.0.1:8000`。密钥不进前端、不进页面。

Docker 用一个容器同时拉起这两个进程，只把 3000 映射到宿主机。`./frontend`、`./skills` 和 `./data` 都挂进这个容器：静态文件改完刷新即可。**改 `app.py` 的挂载或中间件必须重启容器**，否则新 URL 会变成 FastAPI `{"detail":"Not Found"}`。

## 架构图

上两层展示与提问，中间 query 取数，底下才是数据。CSV 不出浏览器。

```
┌────────────────────────────────────────────────────────────────────┐
│ 前端界面                                                             │
│  壳导航 · 工作台数据组 · 负载分析 · 显存页 · 调度仿真 what-if · Host 线程分析     │
├────────────────────────────────────────────────────────────────────┤
│ Agent：白名单 tool；Skill profiling-query / kv-calculator / vllm-scheduler / host-analysis / usage-guide │
│         PA.query.get('profiling' | 'memory' | 'scheduler' | 'servicelog' | 'hostcpu') │
├────────────────────────────────────────────────────────────────────┤
│ query 层：core 总线 · 数据组 · host/pipeline · profiling · memory · scheduler · servicelog │
├────────────────────────────────────────────────────────────────────┤
│ 数据层：IndexedDB（数据组 + Profiling + 调度三源）· KVC.evaluate · VPE.simulate │
└────────────────────────────────────────────────────────────────────┘
```

## 三列壳

`frontend/shell/` 是唯一的页面骨架。左侧 hash 导航，中间主区懒加载 iframe，右侧助手常驻，切页不卸载。

```
:3000  Gradio Blocks（从 shell/index.html 抽出 <body>）
         ├─ HEAD  /query/core.js + group.js + /query/host.js + group_host.js + shell.js + agent
         ├─ 侧栏  #home / #workload-analysis / #kv-calculator / #vllm-scheduler / #host-analysis / #guide
         ├─ 主区  按 hash 显示一个 .view
         │         ├─ 工作台  数据组 → 组内挂载 Profiling + 调度三源
         │         ├─ #frame-workload   → /workload-analysis/?embed=1
         │         ├─ #frame-kv         → /kv-calculator/?embed=1
         │         ├─ #frame-scheduler  → /vllm-scheduler/?embed=1
         │         ├─ #frame-host       → /host-analysis/?embed=1
         │         └─ #frame-guide      → /guide/?embed=1
         └─ 助手  /agent/md.js + /agent/dist/agent.bundle.js
```

Gradio 会去掉壳 HTML 里的 `<script>`，导航和 iframe 懒加载写在 `shell.js`，由 `app.py` 的 `HEAD` 加载。iframe 初始 `src=about:blank`，第一次进入该页（或 `paeEnsureKv` / `paeEnsureWorkload` / `paeEnsureScheduler` / `paeEnsureHost`）才赋值。`gr.HTML` 在进程启动时读入 `shell/index.html`；工作台若看不到新挂载块，重启前端进程。调度挂载框也会从 `/shell/index.html` 补进 DOM，不单依赖这份启动快照。

| 侧栏 hash | 页面目录 | iframe | 查询源 id | Skill |
|-----------|----------|--------|-----------|-------|
| `#home` | 工作台（数据组 + 组内 Profiling / 调度三源） | — | `profiling` / `scheduler` / `servicelog`（当前组） | — |
| `#workload-analysis` | `frontend/workload-analysis/` | `#frame-workload` | `profiling` | `profiling-query` |
| `#kv-calculator` | `frontend/kv-calculator/` | `#frame-kv` | `memory`（表单预填另读 `servicelog`） | `kv-calculator` |
| `#vllm-scheduler` | `frontend/vllm-scheduler/` | `#frame-scheduler` | `scheduler` | `vllm-scheduler` |
| `#host-analysis` | `frontend/host-analysis/` | `#frame-host` | `hostcpu` | `host-analysis` |
| `#guide` | `frontend/guide/` | `#frame-guide` | — | — |

页面 id 和 Skill id 不必相同：负载分析页是 `workload-analysis`，查询 Skill 仍是 `profiling-query`。旧书签 `#profiling-ai` 在 `shell.js` 里映射到 `#workload-analysis`。

## 提问怎么落到数字上

Skill 按三级加载，启动**不**自动激活任何业务 Skill。

1. **Discovery**：读 `/skills/catalog.json` 的 `id` / `name` / `description`，写入系统提示。常驻 tool 只有 `list_skills`、`activate_skill`。
2. **Activation**：`activate_skill(id)` 拉 `/skills/<id>/SKILL.md`，按 catalog 的 `tools` 打开开关。
3. **Execution**：模型发出 `tool_call`；浏览器里对应 `tool()` 的 `execute()` 跑完，把 JSON 字符串交回模型再生成回答。

```
用户发送
  → makeAgent()：instructions = SYSTEM + 当前页 + Discovery + 已激活 SKILL.md + 快照 + 最近抓取暂存
                 tools = makeTools()（全量注册，本轮能看见哪些由 isEnabled 决定）
  → run(历史 user/assistant + 本轮 user, { maxTurns: 16, stream: true })
  → 同源 POST /api/v1/profiling-openai/chat/completions
       （messages + 当前可见 tools 的 JSON Schema）
       → backend :8000 → 网关
  → 模型返回文本，或 tool_call
       → execute() 只在浏览器：读 PA.query.get(...) ，或读 /skills/，或 web-fetch
       → tool 结果作为下一条消息再发给模型
  → 最终 Markdown 写进右侧对话；成功后把本轮问答写入内存历史
```

可变上下文由 **`CONTEXT_BUDGET`（默认 48k 字符）** 统一封顶，按比例切分：快照 30% / Skill 正文 15% / 对话历史 30% / fetch 暂存 25%（`BUDGET_RATIO`，见 `frontend/agent/src/context.js`）。只改 `CONTEXT_BUDGET` 即可整体缩放；SYSTEM 另算。

**按需快照**（`frontend/agent/src/snapshot.js`）：组元数据与概览按需取；重型明细按**提问意图组件**选择（hot/module/chunk/phase/file），具体算子名/第 i 次/单卡等窄查询不读热榜、其他 chunk 或模块；显存/调度/Host/网页/用法/社区问题即使已激活 `profiling-query` 也不重型。缓存键覆盖「组 id + 顶层成员槽（profiling/host/log/plot/stats/logP/logD/pdMode）+ 挂载版本 + 选择版本 + 页面 + 组件」，同名重挂载、交互选段变化都会换键，避免串快照。超限用合法结构裁剪（数组收缩 → 逐字段降级 → 最小元数据兜底），绝不产出坏 JSON。

**对话历史与滚动摘要**（`frontend/agent/src/history.js` + `summary.js` + `semantic.js`）：历史按 `X-PAE-Session` + 数据组 + 数据集版本（含 Host/调度槽与挂载版本）隔离，持久化在浏览器 `localStorage`（`pae:agent:v1:*`），刷新/重开页面可恢复，不落 backend。历史超预算时，较早轮次压缩为「事实 + 轮次注记 + 关键约束/决定/待办」摘要（事实来自工具回包与快照的结构化字段，保留原始单位与卡/chunk 来源，晚近完整轮次按原文发送）；同名算子取最新测量，早期唯一事实在没有新值时保留。**restore / 切回旧组**时若持久化版本与当前不一致，旧事件同步失效（不只切组当次分支）。单轮超长输入/响应设硬上限（截断标记），总输入可验证受预算约束。同组换数据/换 Host/换调度源时旧数字从摘要与消息中移除并标注「数据已更换」。

**语义摘要默认开启、阈值触发**（`semantic.js`）：无需控制台 flag。长会话（≥6 轮且较早轮次内容量达标）才调用同一 Chat Completions 网关生成滚动语义摘要，频率限制（每 3 轮至多一次）与失败退避（6 轮）保证**不每轮增加模型调用**；单独限额 3000 字符、20s 超时，失败自动降级为确定性摘要，结构化事实与真实单位始终共存。可关闭：`window.paeAgentSemanticSummary = false` 或 `localStorage['paeAgentSemanticSummary']='0'`（关闭后既不再生成也不再使用历史语义摘要）。存储损坏/配额异常时降级为内存历史并继续对话。

**本轮绑定**（`main.js`）：每次提问绑定「会话 + 组 + 数据集版本」；流式/工具执行期间组或数据版本变化 → 工具越界拦截、结果丢弃（不写入新组），页面提示「数据组在分析期间已切换」。

**工具回包守卫**（`frontend/agent/src/guard.js`）：单次回包 ≤ 6000 字符、单轮累计 ≤ 24000 字符（超出裁剪并标 `omitted`/`truncated`，保留量纲、卡、chunk 与续查提示）；同一工具同参在最近 2 次提问内直接回缓存（执行前判定，不重复跑本地聚合）；`search_ops` 等查询串做长度与保留词拒绝。`fetch_url` 成功后全文进 session **fetch 暂存**（最多 3 篇），每轮 instructions 注入「最近抓取」；未装下的部分用 `read_fetch(id, offset)` 分页（单页 ≤ 5000 字符）。

助手模型层用 `@openai/agents` 0.23.2 + `OpenAIChatCompletionsModel`，继续走现有 Chat Completions 同源网关：SDK 自带的 Responses 压缩会话依赖 `/responses`，与本网关不兼容，所以滚动摘要与持久化由浏览器侧自研（可单测、不额外调用模型）。依赖版本以 `frontend/agent/package-lock.json` 为准。

对话请求可以带 tool schema，**tool 的执行结果不经过 backend**。backend 看不到 CSV，也看不到 GiB 的中间计算。

| 能力 | Skill | 模型可见的 tool | 数字从哪来 |
|------|-------|-----------------|------------|
| 负载分析 | `profiling-query` | `get_overview`、`get_module_breakdown`、`get_hot_ops`、`search_ops`、`compare_chunks`、`list_cards`、`get_comm`、`compare_cards`、`compare_card_chunks` | `PA.query.get('profiling')` 对已导入 CSV 聚合。慢卡 / 瓶颈读该 Skill 的 `references/triage.md`，按段用 `compare_card_chunks` |
| 显存计算 | `kv-calculator` | `get_memory_context`、`estimate_memory`、`skill_detect` | `PA.query.get('memory')` → `KVC.evaluate`（与屏幕同一套公式） |
| 调度仿真 | `vllm-scheduler` | `get_scheduler_context`、`simulate_scheduler`、`skill_detect` | `PA.query.get('scheduler')` → `VPE.simulate`（与屏幕同一套引擎） |
| 网页抓取 | `web-fetch` | `fetch_url`、`read_fetch` | 同源 `POST /api/v1/web-fetch` → backend；全文 session 暂存，instructions「最近抓取」+ 分页 `read_fetch` |

问显存不必先打开中间页：当前组已挂服务化日志时 `get_servicelog_context` 已启用（不必 `activate_skill`），直接读壳上日志源；`estimate_memory` / `get_memory_context` 会先 `paeEnsureKv()` 载入空白 `#frame-kv`。问调度同样：`simulate_scheduler` 会先 `paeEnsureScheduler()`。算子耗时只引用查询 tool / 快照；GiB 只引用 `estimate_memory` 返回的 `gib` / `pool` / `concurrency`；服务化参数与日志 KV 锚点只引用 `get_servicelog_context` / `get_memory_context.servicelog`；TTFT/TPOT 只引用 `simulate_scheduler` 的 `metrics`。公网网页内容只引用 `fetch_url` / `read_fetch` / 提示「最近抓取」。

`catalog.json` 的 `hint`（如 `#workload-analysis`）给 `skill_detect` 指路，不算数。

## 查询总线

壳窗口上的 `PA.query` 是**注册表**，不是负载分析那套 `get_hot_ops`。脚本 `frontend/query/core.js` 进 HEAD。

Profiling 在**当前数据组内挂载**后，由 [`host.js`](../frontend/query/host.js) 读 IndexedDB 并 [`profiling.js`](../frontend/query/profiling.js) `register('profiling')`。调度三源同样写入当前组的 `pa:g:{id}:sched:*`，再 `pae-query source=scheduler` 转给 `#frame-scheduler`。[`scheduler_host.js`](../frontend/query/scheduler_host.js) 同时 `register('servicelog')`：`get_context()` 把当前组 `found` 映射成 KV 预填 `params`（无日志则 `{ ready: false, params: null }`）。无当前组时工作台不提供挂载入口。负载分析页与调度页在 embed 里只负责可视化，不再提供导入。显存页加载 [`kv_calculator.js`](../frontend/query/kv_calculator.js) 后 `register('memory')`；表单与 `apply({from:'servicelog'})` 都读 `PA.query.get('servicelog')`。

```
工作台新建数据组 → 组内选目录 → query/pipeline.js 写入 IndexedDB（pa-prof-agent）
  → 壳 PA.query.register('profiling', api) 仅绑定当前组
助手 / 其它页
  → PA.query.get('profiling').…
```

不要把 `profiling.js` 直接当 `PA.query` 塞进壳：若本窗已有 `register`，只设 `PA.profiling` 并挂到总线。模型可见的仍是各 Skill 的白名单 `tool()`，不要做全局 `query` tool。

## 工具怎么调用

工具分两层，都在 `frontend/agent/src/main.js` 的 `makeTools()` 里注册：

| 层 | 谁调用 | 做什么 |
|----|--------|--------|
| 模型可见 `tool()` | 网关返回的 `tool_call` | 校验参数、`isEnabled`、把结果序列化成 JSON 字符串 |
| 页内 API（经总线） | `execute()` 同步/异步 `PA.query.get(id)` | 真正聚合 CSV 或跑显存公式 |

`makeTools()` **每次提问都重新建一份**。名字始终注册全套；本轮是否出现在发给模型的 tools 列表，看 `isEnabled`：

| tool | 何时可见 | `execute()` 做什么 |
|------|----------|-------------------|
| `list_skills` | 始终 | 返回 catalog 的 id / name / description，以及已激活 id |
| `activate_skill` | 始终 | `GET /skills/<id>/SKILL.md`，写入 `activeSkills`，按 catalog `tools` 打开开关 |
| `read_skill_file` | 已激活任一 Skill | 只读该 Skill 下 `references/`，禁止 `..` |
| `get_overview` 等查询 | 已激活 `profiling-query` 且 catalog 声明了该名 | `PA.query.get('profiling').<name>(args)` |
| `get_servicelog_context` | 当前组已挂服务化日志（`get_context().ready`） | `PA.query.get('servicelog').get_context()`，不打开显存页，不必 `activate_skill` |
| `get_memory_context` | 已激活 `kv-calculator` | `paeEnsureKv()` 后 `PA.query.get('memory').get_context()`（含 `servicelog` 块），不算 GiB |
| `estimate_memory` | 已激活 `kv-calculator` | `PA.query.get('memory').estimate(overrides)`，可覆盖 tp / 卡数 / 长度 / 量化 |
| `get_scheduler_context` | 已激活 `vllm-scheduler` | `paeEnsureScheduler()` 后 `PA.query.get('scheduler').get_context()` |
| `simulate_scheduler` | 已激活 `vllm-scheduler` | `PA.query.get('scheduler').simulate(overrides)`，可覆盖 mnbt / mns / KV / 到达模式 |
| `skill_detect` | 已激活且 catalog 声明了它的 Skill | 返回该 Skill 的 `hint` / `handler` / `description` |

catalog 的 `tools` 与 `makeTools()` 的 `name` 必须一致：只改一边，模型要么看不见，要么 `isEnabled` 永远为 false。例外：`get_servicelog_context` 不进 catalog，由当前组是否已挂服务化日志决定是否可见。

每一轮还会附 **当前快照**（`buildSnapshot()`）：当前数据组 id / 名 / 已挂类型，以及该组 Profiling 的概览与 Top8。无当前组时 `ready: false`，查询 tool 返回「请先新建并选择数据组」。简单问题可以不调 tool。`get_overview` 与快照重复，SKILL.md 要求不要再调。快照不够时（指定 chunk、搜算子名、整体 `scope=file`、显存 GiB）再 `activate_skill` 后调对应 tool。

典型顺序：

1. 问热算子 → `activate_skill("profiling-query")` → （可选）`get_hot_ops`；已有快照则可直接答。问慢卡或瓶颈时再读 `references/triage.md`，多卡用 `compare_card_chunks`（按 chunk 的 `slowN` / `dragUs`）和 `compare_cards`（整段 `totalUs` / `commUs` / `pp`），集合通信用 `get_comm`
2. 问服务化日志参数 → 组内已挂日志则可直接 `get_servicelog_context`；问显存 GiB → `activate_skill("kv-calculator")` → `get_memory_context` 看预填 → `estimate_memory` 取 GiB
3. 问调度 / TTFT / mns → `activate_skill("vllm-scheduler")` → `get_scheduler_context` → `simulate_scheduler` 取 metrics
4. 需要 SKILL 里点名的长文档 → `read_skill_file`

单次最多 `maxTurns: 16`（激活、分卡查询和作答）。查询缺数据或估算失败时 `execute()` 返回 `{ error: "..." }`，模型应据实说明，不要补数字。

## 页间只走壳，不走后端

两页之间不传 CSV。工作台在当前数据组内挂载成功后发 `pae-query`；切组时重发（无 Profiling 则 `cleared` / 空 `pae-memory-init`，禁止沿用上一组预填）。可视化页选中范围仍可发 `pae-profiling`。壳把 Profiling 摘要转 `pae-memory-init`（`action: refresh|cleared`）给计算器预填模型与并行度；**服务化日志不进消息体**，iframe 与助手都 `PA.query.get('servicelog').get_context()`。

- Flash / Pro 映射为计算器里的同名模型
- DP / TP 来自 rank 目录索引个数
- PP / EP 只提示，不参与公式

主题用 `pae-theme` 同样经壳转发进两个 iframe。

## 前端挂了哪些路径

`frontend/app.py` 在 Gradio 之前挂静态树（`html=True` 的目录要带尾斜杠）：

| URL | 目录 |
|-----|------|
| `/` | Gradio 壳（内部把 `/` 改写成 `//` 才能命中 Gradio） |
| `/workload-analysis/` | 负载分析 |
| `/kv-calculator/` | 显存计算 |
| `/vllm-scheduler/` | 调度仿真 |
| `/host-analysis/` | Host 线程分析 |
| `/community-daily/` | 社区日报。页面读 `/api/v1/community-daily/snapshot`，该接口转发监控仓库每天 07:00 推送的 `state.json` |
| `/guide/` | 使用说明和案例 |
| `/agent/` | 助手源码与 `dist/agent.bundle.js` |
| `/query/` | 查询层：总线、挂载、Profiling / 显存读数 |
| `/shell/` | `shell.js` / `shell.css` |
| `/skills/` | `catalog.json` 与各 `SKILL.md` |
| `/api/v1/profiling-openai/` | 同源对话代理 |
| `/api/v1/web-fetch` | 同源网页抓取代理（backend 代拉 HTTPS） |
| `/api/v1/host-analysis/parse` | 保留的服务端解析接口；工作台不再调用，Host 文件在浏览器本地解析 |
| `/api/v1/stats` | 同源访问量展示页（整站 + 各功能） |
| `/api/v1/stats/summary` | 访问量 JSON（累计 / 本月 / 今日 / 分月 / 分功能） |
| `/api/v1/stats/pageview` | 同源上报打开次数（POST） |
| `/api/v1/feedback` | 同源意见收集展示页（GET）与提交（POST） |
| `/api/v1/feedback/summary` | 意见列表 JSON |
| `/api/v1/community-daily/snapshot` | 社区日报快照。前端代拉 `hucheng-star/vllm-ascend-monitor` 的 `data/state.json`，进程内缓存 10 分钟 |
| `/health` | 前端存活 |

## 静态资源怎么缓存

`frontend/static_cache.py` 按文件内容做 SHA-256（取 12 位）。HTML 入口（壳 HEAD、两页 `index.html`）保持 `Cache-Control: no-cache`，并把其中的 `.js` / `.css` 写成 `?h=<digest>`。浏览器下次打开时：HTML 会再校验；hash 没变的脚本走本地磁盘，响应头是 `public, max-age=31536000, immutable`。文件一改，HTML 里的 `h` 变掉，旧缓存自动失效。

`/skills/` 与未带正确 `h` 的资源仍是 `no-cache`，避免目录和开发中的裸 URL 被钉死。

## 目录

```
backend/                           :8000 密钥 + 转发 + 整站 PV + 意见收集
frontend/app.py                      :3000 Gradio 壳 + 静态挂载 + 对话代理
frontend/static_cache.py             JS/CSS 内容 hash 与缓存头
frontend/chat_proxy.py               同源 → backend
frontend/shell/                      三列壳与 postMessage 总线
frontend/query/core.js               全平台查询总线（壳 PA.query）
frontend/query/host.js               当前数据组内挂载 Profiling / 调度三源 / 恢复 / register
frontend/query/group.js              数据组 CRUD、唯一 active、按组调度 key
frontend/query/group_host.js         工作台组条（新建 / 重命名 / 删除 / 切换）
frontend/query/scheduler_host.js     调度三源解析与 IndexedDB（pa:g:{id}:sched:*）
frontend/query/pipeline.js           读目录写入 IndexedDB（无 UI）
frontend/query/profiling.js          profiling 源（get_hot_ops 等）
frontend/query/kv_calculator.js      memory 源（get_context / estimate）
frontend/query/vllm_scheduler.js     scheduler 源（get_context / simulate）
frontend/query/host_analysis.js      hostcpu 源（get_context）
frontend/agent/                      助手（src/ → npm run build → dist/agent.bundle.js）
frontend/workload-analysis/          可视化（embed 不导入）
frontend/kv-calculator/              显存计算界面（公式在页内 engine）
frontend/vllm-scheduler/             调度仿真（embed 只消费工作台 payload）
frontend/host-analysis/              Host 线程分析（本机选文件 → parse → trace_analyzer.py）
skills/catalog.json                  Discovery
skills/<id>/SKILL.md                 Activation
test/                                全部自动化测试
```

`frontend/agent/dist/agent.bundle.js` 不进 git，由镜像在构建时 `npm ci && npm run build` 生成。容器挂载了 `./frontend`，改 `frontend/agent/src` 后在该目录执行 `npm ci && npm run build`，挂载目录里才会换成新包。测试入口见 [../test/README.md](../test/README.md)。

## 约束

- 禁止 `skill_run`，禁止执行用户或 Skill 里的任意脚本
- 禁止把 Profiling CSV 或未聚合的算子表发到 backend
- 统计接口只计壳打开与功能页切换次数，不得携带 CSV / 算子表
- 意见反馈只收用户填写的文本与可选联系方式，不得携带 CSV / 算子表
- 助手不得读取或复述访问量 / 意见列表（无对应 tool）；运维展示页经 `:3000` 同源代理到 backend
- 不外链、不反向代理 GitHub Pages / ModelScope 来算显存
- 新能力做成某 Skill 的 tool，不要做成启动即可见的全局 tool
