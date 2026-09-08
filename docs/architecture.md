# 平台架构

平台是一个**浏览器内的 Agent 工作台**：中间页负责算，右侧助手负责问，后端只转发对话。扩展步骤见 [extending.md](extending.md)。

三条不变的约束把整条链路钉死：

1. **密钥与模型在服务端，数据和计算在浏览器。** Profiling CSV 不上传；显存公式在同源页里跑；模型只看到聚合 JSON。
2. **能力必须同时出现在三处才算接上：** 页面上的 `window.PA.*`、catalog 里声明的 tool 名、助手 `makeTools()` 里的白名单。缺一处，模型要么调不到，要么调了也拿不到数。
3. **禁止 `skill_run` 和手编数字。** 算子耗时来自查询 tool / 快照；GiB 只来自 `estimate_memory.gib`。

---

## 1. 整体怎么转

```
                         浏览器 :3000
  ┌──────────┬─────────────────────────┬──────────────────┐
  │ 侧栏 hash │  中间主区（能力页）      │  右侧助手常驻     │
  │ 工作台    │  #frame-profiling       │  agent.bundle.js │
  │ 负载分析  │    PA.query             │  读 catalog      │
  │ 显存计算  │  #frame-kv              │  调白名单 tool   │
  │          │    PA.memory            │  流式写回答      │
  └──────────┴──────────┬──────────────┴────────┬─────────┘
                        │ postMessage 总线       │
                        │（壳 shell.js 转发）     │
                        │                       │ chat/completions
                        │                       ▼
                        │              frontend 同源代理
                        │                       ▼
                        │              backend :8000  （持有 API Key）
                        │                       ▼
                        │              OpenAI 兼容网关
                        │
                        │ 权重 header（用户浏览器直连 ModelScope）
                        └──────────────────────────────────────────
```

两件事分开：

| | 谁做 | 不做什么 |
|--|------|----------|
| **壳 + 页面** | 导航、懒加载 iframe、本地解析 / 估算、页间同步 | 不调大模型、不碰密钥 |
| **助手** | 选 Skill、调 tool、用 tool 结果写中文回答 | 不自己解析 CSV、不口算 GiB |
| **backend** | 把 `/chat/completions` 转到网关 | 不读 Profiling、不跑公式、不执行 Skill |

中间页默认空白 iframe。打开「负载分析 / 显存计算」，或助手为了调 tool 调用 `paeEnsureKv()`，才把对应静态应用载入。助手本身始终在右侧，hash 切换不会卸掉对话。

仓库目录是这条运行时的投影，不是另一套分类：

| 运行时角色 | 落在仓库哪里 |
|------------|----------------|
| 对话转发 | `backend/` + `frontend/chat_proxy.py` |
| 三列壳、缓存头、静态挂载 | `frontend/app.py` + `frontend/static/shell/` |
| 助手（模型可见的 tool） | `frontend/static/profiling-ai/agent/` → `dist/agent.bundle.js` |
| Skill 目录（Discovery / 说明书） | `skills/catalog.json` + `skills/<id>/` |
| 负载分析页（`PA.query`） | `frontend/static/profiling-ai/` |
| 显存页源码 / 产物（`PA.memory`） | `frontend/kv-app/` → `frontend/static/kv-app/` |
| 显存公式的上游钉定 | `vendor/`（构建期打进 kv-app，运行时不启动上游工程） |

`vendor/` 存在，是因为显存公式来自 MIT 上游，平台要**可审计地钉 commit**，再用自己的壳和 `PA.memory` 接助手。它不是第三个前端，也不应该被 Gradio 直接挂出去。

---

## 2. 一次提问怎么走完

以「当前 chunk 最耗时的算子？」或「Flash 单卡显存大概多少？」为例，路径相同，只是落到不同页的 `PA.*`。

### 2.1 启动时只做 Discovery

页面加载后 `agent.bundle.js` 挂到 `#chatMount`，并 `GET /skills/catalog.json`。系统提示里只有每条 Skill 的 **id / 名称 / 描述**，以及当前 hash（`paePage()`）。

此时模型能调用的只有元工具：`list_skills`、`activate_skill`。没有任何业务 tool。这样上下文短，也不会在用户问负载时误调显存接口。

### 2.2 用户发送后：一轮 Agent

每次发送都会 `makeAgent()` 新建一轮（最多 6 turn）：

1. 拼系统提示：固定人设 + 当前页一句提示 + Discovery 目录 + 已激活的 `SKILL.md` + Profiling 快照（有数据才有）。
2. 经同源代理把对话发给 backend；密钥加在 backend 出向网关的头上。
3. 模型若匹配到某项能力，先 `activate_skill("profiling-query")` 或 `activate_skill("kv-cache")`。
4. 助手 `GET /skills/<id>/SKILL.md`，把正文放进**这一轮**的 tool 结果，并记入 `activeSkills`。该 Skill 在 catalog 里列出的 tool 名，`isEnabled` 变为 true。
5. 后续 turn 模型调用业务 tool → 浏览器执行 → JSON 回给模型 → 流式写出回答。

`isEnabled` 每轮重评：同一句用户话里可以先激活再调用，不必等用户再敲一行。

```
用户文本
  → LLM（只看见目录描述 + 当前页 + 快照）
  → activate_skill(id)     读 SKILL.md，打开该 Skill 的 tools
  → 业务 tool()            必须名字 ∈ catalog.tools ∩ makeTools()
       ├─ 查询类  →  #frame-profiling  的 PA.query.*
       └─ 显存类  →  paeEnsureKv() 后  #frame-kv 的 PA.memory.*
  → LLM 用 JSON 写回答（中文 Markdown）
```

两层不能混：模型永远调不到 iframe 里的函数；iframe 也不直接打网关。中间的 `tool()` 是唯一闸门。

### 2.3 页间总线：数据从负载分析流到显存

壳 `shell.js` 是父窗口。子页只发同源 `postMessage`，不传 CSV。

```
导入 Profiling
  → profiling-ai 发出 pae-profiling（model / dp / tp / pp / ep / ready）
  → shell 写入 profilingCtx，并 agent.setReady(true)
  → 若 kv iframe 已在，转发 pae-memory-init
  → kv-app 预填同名 raw 权重和 DP/TP（PP/EP 只提示；EP 公式仍是 TP×DP）
```

反向也成立：用户人在工作台，问显存时，`estimate_memory` 会先 `paeEnsureKv()` 把空白 iframe 载入，再读 `PA.memory`。所以「页面」是能力的载体，不是助手的前置条件。

当前两条能力按同一合同接线：

| 能力 | Skill | 页面 API | 模型 tool |
|------|-------|----------|-----------|
| 负载分析 | `profiling-query` | `PA.query`（`query.js`） | `get_hot_ops` 等 |
| 显存计算 | `kv-cache` | `PA.memory`（`App.tsx`） | `get_memory_context`、`estimate_memory` |

`read_skill_file` 只能读已激活 Skill 的 `references/`。`skill_detect` 只返回 catalog 的 `hint`（如 `#kv-cache`），不算数。

---

## 3. 新能力如何插入（KV 是这条合同的实例）

插入一条能力，就是把上一节的闭环再走一遍。显存页不是外链计算器，而是按合同嵌进来的同源模块。

```
构建期                          运行期
vendor（钉 commit / MIT）
  → kv-app 适配（occupancy + PA.memory + 收 pae-memory-init）
  → static/kv-app（纯静态）
                                   app.py 挂 /kv-app/
                                   壳：PAGES + #frame-kv 懒加载
                                   skills/kv-cache + catalog.tools
                                   makeTools() 里同名 tool，执行前 paeEnsureKv()
```

合同上的检查点：

1. **有一个可嵌入的同源页**（`/kv-cache` ↔ `/kv-app/?embed=1`）。iframe 初始 `about:blank`，避免首页下载显存包。
2. **页内暴露稳定 API**（`PA.memory.get_context` / `estimate`）。`estimate` 与屏幕同一套 `computeOccupancy`；未选权重或 ModelScope 失败返回 `error`，不返回假的 `0.00 GiB`。
3. **Skill 说明书与 tool 名单一致**（`catalog.json` 的 `tools` 必须等于 `makeTools()` 的 `name`）。
4. **需要跨页状态时走壳总线**，不让两个 iframe 直连，也不把 CSV 带去 ModelScope。

Profiling 走同一合同，只是没有 `vendor/`：静态应用本来就在 `static/profiling-ai/`，`PA.query` 替代 `PA.memory`。

KV 多出来的一层是 **vendor = 构建依赖**：

- `infer-memory-visualizer`：模型索引、ModelScope header、权重分片、KV 模型表（Vite alias `@imv`）。
- `kv-cache-calculator`：KV 容量公式（ESM，避免打成空模块）。
- 平台自己的 `occupancy.ts`：与上游 `page.tsx` 对齐的单卡合计，方便单独 `npm test`。

运行时 Node 不在线。改公式：更新 `vendor/` 并写 `UPSTREAM.md` → `cd frontend/kv-app && npm run build` → 重启前端（见下节哈希）。不要把 vendor 里的 Next 应用挂到 `:3000`。

Flash / Pro 预填、DP/TP 从 rank 索引计数、EP=TP×DP 等，都是这条合同在 kv-app 内的产品规则，不改变「助手只信 tool 返回值」。

---

## 4. 静态文件如何支撑这条链路

助手、Skill、两个能力页全部是静态资源。缓存策略服务的是架构，而不是单独的性能优化：

- **入口必须总能换新。** `/`、各应用 `index.html`、以及 Profiling 那种文件名无 hash 的 `js/*.js` 使用 `no-cache`（每次向服务器确认）。否则改了 `shell.js` 或 `query.js`，用户会一直跑旧 Agent。
- **内容变了文件名就变的，可以一年不校验。** Vite 打出的 `/kv-app/assets/*-<hash>.{js,css}` → `immutable`。
- **文件名不变、内容常改的壳脚本，用启动时内容哈希。** `shell.js` / `shell.css` / `md.js` / `agent.bundle.js` 在进程启动时 `sha256[:8]`，写入 Gradio `HEAD` 的 `?h=`；查询串与当前哈希一致才 `immutable`。所以改 bundle 后要**重启 frontend**，不能再手写 `?v=`。

懒加载是同一逻辑的另一面：首页只付 Gradio + `agent.bundle.js`；kv-app 和 ModelScope header 都是用到才拉。

实现集中在 `frontend/app.py` 的 `cache_control_for`。对话 API 不走这套头。

---

## 5. 目录对照（按链路，不按字母）

```
backend/                     密钥 + 转发 /chat/completions
frontend/
  app.py                     挂静态树、HEAD 的 ?h=、Cache-Control
  chat_proxy.py              浏览器 → backend
  static/shell/              三列壳（结构在 html，行为在 shell.js）
  static/profiling-ai/       负载分析 + 助手源码/产物
  kv-app/                    显存适配源码（开发时 npm run build）
  static/kv-app/             显存运行时（无 Node）
skills/                      Discovery 索引与 SKILL.md
vendor/                      上游公式钉定（只进 kv-app 构建）
docs/                        architecture.md / extending.md
docker-compose.yml           :3000 壳 + :8000 网关
```

Gradio 会剥掉壳 `index.html` `<body>` 里的 `<script>`，因此导航、懒加载、总线必须写在 `shell.js`，由 `HEAD` 注入。

`node_modules/`、`.tmp-occ/`、`.openai/`、`.vscode/` 不进仓库。`data/`、`outputs/` 不进助手上下文。
