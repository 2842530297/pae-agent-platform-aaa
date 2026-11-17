# 扩展开发

平台现在怎么跑，见 **[architecture.md](architecture.md)**。本文只写怎么加 Skill、工具、页面。

约束不变：不换框架、不执行任意脚本、不上传 Profiling CSV、不外链算显存。新能力做成某 Skill 的白名单 `tool()`，数字仍在浏览器里算。

## 三种需求改哪里

| 需求 | `skills/` | 页内 API + `test/` | `agent/src` + build | `shell/` | `app.py` 挂载 |
|------|-----------|-------------------|---------------------|----------|---------------|
| 只加说明（复用已有 tool 或 `skill_detect`） | catalog + `SKILL.md` | | | 可选 | |
| 已有页上加一个查询 / 估算 tool | catalog `tools` 追加 | 是 | 是 | | |
| 新页面 + 新 Skill + 新 tool | 是 | 视数据而定 | 是 | 是 | 独立静态目录时要挂 |

不要只改 `SKILL.md` 却不在 catalog 声明 tool：模型读得到说明，`isEnabled` 仍是 false。  
不要只在 `makeTools()` 里加 tool 却不写进 catalog：tool 永远不会出现。

页面 id 和 Skill id 可以不同：负载分析页是 `#workload-analysis`，查询 Skill 是 `profiling-query`。

## 构建与刷新

改 `frontend/agent/src` 后必须重新打包装进浏览器：

```bash
cd frontend/agent
npm install
npm run build
```

产物：`frontend/agent/dist/agent.bundle.js`。只改 `skills/` 或静态页 JS 时，刷新浏览器即可被 Discovery / hash 缓存看到。

Docker 前端挂了 `./frontend` 和 `./skills`：

- 静态文件、`agent.bundle.js`、Skill：刷新即可
- 改 `app.py` 的挂载或中间件：**重启前端进程**，否则新 URL 会 `{"detail":"Not Found"}`

HTML 入口会带内容 hash（`frontend/static_cache.py`）。刷新页面后浏览器才去拉新 JS，不必手改 `?v=`。新静态目录要同时写进 `create_app()` 的 `mount` **和** `StaticCache([...])`，脚本才会打上 `?h=`。

---

## 1. 新增 Skill

一个 Skill 是 `skills/<id>/` 目录，并在 `skills/catalog.json` 登记。`<id>` 必须等于目录名，只使用字母、数字、点、下划线、连字符（与 `activate_skill` / `read_skill_file` 的校验一致）。

```
skills/
  catalog.json
  <id>/
    SKILL.md
    references/          # 可选；激活后 read_skill_file
      foo.md
```

`app.py` 把 `skills/` 挂到 `/skills/`。工具名单只写在 catalog 的 `tools` 里，不要另做 `tools.json`。

启动**不会**自动激活任何 Skill。不要在 `loadCatalog()` 里调用 `activateSkill`。

### catalog.json

```json
{
  "id": "my-skill",
  "name": "给人看的短名",
  "description": "做什么。用户在什么情况下该用。不要编造哪些数字。",
  "handler": "local",
  "status": "ready",
  "tools": ["my_tool_a", "my_tool_b"],
  "hint": "#workload-analysis"
}
```

| 字段 | 作用 |
|------|------|
| `id` / `name` / `description` | Discovery：启动写入系统提示。`description` 必须同时写**做什么**和**何时用**。 |
| `handler` | `local`：浏览器里跑查询 / 估算。不要用外链页当计算器。 |
| `tools` | 激活后才对模型可见的 tool 名，必须与 `makeTools()` 里的 `name` 一致。 |
| `hint` | `skill_detect` 原样返回，用来指路（现有两项都是页 hash）。不算数。 |

### SKILL.md

YAML frontmatter 的 `name` / `description` 与 catalog 对齐。正文写清：激活后调哪些 tool、何时读 `references/`、不要编造什么。长步骤放 `references/`，保持 `SKILL.md` 短。

```
read_skill_file({ id: "<id>", path: "references/foo.md" })
```

`path` 必须以 `references/` 开头，禁止 `..`。只有已激活的 Skill 能读。

### 对照现有三项

**负载查询（`profiling-query`）**

1. catalog：`handler: "local"`，`tools` 列出查询名，`hint` 为 `#workload-analysis`
2. 函数写在 `frontend/query/profiling.js`；可视化页只 `bind` 当前选中。平台挂载走 `frontend/query/host.js`，助手只 `PA.query.get('profiling')`
3. 壳上已有总线时 `profiling.js` 不得覆盖 `PA.query`
4. `makeTools()` 同名 `tool()`，`execute` 走 `PA.query.get('profiling')`
5. `SKILL.md` 写明快照不够时才调 tool。慢卡、快慢卡、计算还是通信的顺序写在 `references/triage.md`，由本 Skill 读取，不再单独建技能

**显存计算（`kv-calculator`）**

1. catalog：`tools` 含 `get_memory_context` / `estimate_memory`（可兼留 `skill_detect`），`hint` 为 `#kv-calculator`。`get_servicelog_context` 不进 catalog：当前组挂上服务化日志后即 `isEnabled`
2. 页在 `frontend/kv-calculator/`，公式与模型 config 离线内置
3. `frontend/query/kv_calculator.js` 暴露 `PA.memory`（`get_context` / `estimate` / `apply`）并 `register('memory')`。服务化日志由 [`scheduler_host.js`](../frontend/query/scheduler_host.js) `register('servicelog')`；表单 `refreshPrefill` 与 `apply({from:'servicelog'})` 都 `PA.query.get('servicelog').get_context()`。助手 `get_servicelog_context` **不**打开显存 iframe。主题与 Profiling 预填在显存页 `app.js`
4. GiB 只能来自 `estimate_memory` 的 `gib` / `pool` / `concurrency`。失败返回 `error`，禁止手编。日志参数 / KV 锚点只能来自 `get_servicelog_context` 或 `get_memory_context.servicelog`
5. 不要把 Profiling CSV 发到计算器；Profiling 预填走壳上的 `pae-query` / `pae-profiling` → `pae-memory-init`（不含日志字段）

**调度仿真（`vllm-scheduler`）**

1. catalog：`tools` 含 `get_scheduler_context` / `simulate_scheduler`，`hint` 为 `#vllm-scheduler`
2. 页在 `frontend/vllm-scheduler/`，引擎 `VPE.simulate` 离线内置
3. `frontend/query/vllm_scheduler.js` 暴露 `PA.scheduler` 并 `register('scheduler')`
4. TTFT / TPOT 只能来自 `simulate_scheduler` 的 `metrics`。失败返回 `error`，禁止手编
5. 三源在工作台挂载（日志 / aisbench HTML / 实测文本）；embed 页只消费 `pae-query`，单独打开仍可导入。不要把 ingest 写进调度页 `app.js`

**Host分析（`host-analysis`）**

1. catalog：`tools` 含 `get_host_context`，`hint` 为 `#host-analysis`
2. 页在 `frontend/host-analysis/`；解析脚本 `tools/trace_analyzer.py`
3. 工作台本机精确选单个 trace/xlsx 文件（不同于 Profiling 选目录），在浏览器里解析，不上传。这是 Host trace，不是 Profiling CSV
4. `frontend/query/host_analysis.js` 暴露 `PA.hostcpu` 并 `register('hostcpu')`
5. 时长只能来自 `get_host_context`。未上传时 `ready=false`，禁止手编

**网页抓取（`web-fetch`）**

1. catalog：`tools` 含 `fetch_url`、`read_fetch`，无页面 `hint`
2. 浏览器 `fetch_url` 只调同源 `POST /api/v1/web-fetch`（`chat_proxy` → backend）；成功后写入 session fetch 暂存
3. 实现：`backend/web_fetch.py`（HTTPS、SSRF、可选 `WEB_FETCH_ALLOW_HOSTS`、体积/超时、HTML 抽文本）
4. 每轮 instructions 注入「最近抓取」（受 `CONTEXT_BUDGET` 的 fetch 份额限制）；更长正文用 `read_fetch` 分页
5. 网页正文只能来自暂存 / `fetch_url` preview / `read_fetch`；失败返回 `error`，禁止编造

### 助手文案

`frontend/agent/src/main.js`：

- `SYSTEM`：能力列表与各 Skill 用法
- `systemWithSnap()`：按 `window.paePage()` 给当前页一句（该激活哪个 Skill、不要编造什么）

只加 Skill、不改行为：改 catalog + `SKILL.md`，刷新即可。改了 `main.js` 必须 `npm run build`。

---

## 2. 新增工具

工具分两层。模型只能调助手里注册过的 `tool()`；真正算数的函数在对应 iframe 里，经壳上的查询总线读取。

```
模型 tool_call
  → frontend/agent/src/main.js   白名单 tool()
       → PA.query.get('profiling').*     负载分析源，本地 CSV 聚合
       → PA.query.get('memory').*        显存源，页内 KVC.evaluate
       → PA.query.get('servicelog').*    服务化日志 found→params，工作台注册
       → 或 skill_detect / read_skill_file
```

禁止：`eval`、动态 `import` 用户文本、`skill_run`、把 CSV / 未聚合算子表 POST 到 `/api`。后端只转发对话。不要新增全局 `query` tool。

### 查询总线（新能力取数都走这里）

文件：`frontend/query/core.js`（壳 HEAD 加载，挂 `window.PA.query`）。

| 方法 | 作用 |
|------|------|
| `register(id, api)` | 能力页把自己的查询对象挂上来 |
| `get(id)` / `has(id)` / `list()` | 助手与其它页按 id 取数 |
| `unregister(id)` | 卸载 |

`id` 不能是 `register` / `get` / `has` / `list` / `unregister`。注册后也可 `PA.query.profiling` 这种属性访问。

新页面在暴露 API 之后：

```js
try {
  var bus = window.parent && window.parent !== window && window.parent.PA && window.parent.PA.query;
  if (bus && typeof bus.register === 'function') bus.register('my-source', api);
} catch (e) {}
```

助手：

```js
PA.query.get('my-source')
```

不要再为每个 iframe 写一套 `queryApi()` 探 `contentWindow`。文件类数据接到工作台 `PA.host`（`frontend/query/`），不要在能力页再做一份选文件夹。总线不算数。

`app.py` 的 HEAD 顺序：`/query/core.js`、`/query/host.js`（同步）→ `shell.js` / `md.js` / `agent.bundle.js`（defer）。

### Profiling 查询函数

文件：`frontend/query/profiling.js`（源 id：`profiling`）。平台挂载：`frontend/query/host.js` + `pipeline.js`。可视化页只 `PA.profiling.bind`。

1. 纯函数，入参小，返回可 JSON 序列化的聚合结果（控制体积，参考现有 `clip` / 上限）
2. 挂到导出对象，并在 `withState(st)` 里同样暴露，便于单测
3. 需要当前导入数据时走 `stateOf` / `needRec`，缺数据返回 `{ error: "..." }`
4. 在 `test/workload-analysis/test.js` 加断言：`node test/workload-analysis/test.js`

无总线时本窗 `PA.query` 仍是这份 API（`file://` / 单测）；壳上只 `register('profiling')`。不要把读数实现写进能力页。

显存公式改在 `frontend/kv-calculator/js/engine/`，改完跑 `node test/kv-calculator/unit.mjs`。总线测试：`node test/query/core.js`。

### 模型可见的 tool

文件：`frontend/agent/src/main.js` 的 `makeTools()`。

```js
tool({
  name: 'my_tool_a',
  description: '一句话：做什么、何时调。',
  parameters: z.object({ /* ... */ }),
  execute: async (args) => { /* 返回 JSON 字符串 */ },
  isEnabled: () => skillDeclares('my_tool_a'),
})
```

然后：catalog 对应 Skill 的 `tools` 追加同名；`SKILL.md` / `references/` 写清参数（例如整体查询传 `scope=file`）；`npm run build`。

`isEnabled` 每轮重评。同一句用户问题里先 `activate_skill`，返回值已带 `SKILL.md` 正文，后续 turn 即可调新 tool。

### 常驻元工具（不要随意增删）

| 名字 | 何时可见 | 作用 |
|------|----------|------|
| `list_skills` | 始终 | 只返回 id / name / description |
| `activate_skill` | 始终 | 读 `SKILL.md`，按 catalog 启用 tools |
| `read_skill_file` | 任一 Skill 已激活 | 只读 `references/` |
| `skill_detect` | catalog 声明了它的 Skill 已激活 | 返回 `hint`，不计算 |

新能力做成某 Skill 的 tool，不要做成启动即可见的全局 tool。

### 只给已有 Skill 加一个 tool

1. 查询源 API 写在 `frontend/query/` 并 `PA.query.register('<id>', api)` + 对应测试
2. `makeTools()` + `skillDeclares`
3. catalog `tools` 追加名字
4. 更新 `SKILL.md` / `references/`
5. `npm run build`

---

## 3. 新增页面

三列壳：左导航、中间 hash 主区、右侧助手。页面 id 即 hash（`#my-page`），并等于 `window.paePage()`。

Gradio 从 `frontend/shell/index.html` 抽出 `<body>` 再**去掉其中的 `<script>`**。结构写在 `index.html`，行为写在 `shell.js`。不要把导航或懒加载塞进 `index.html` 的 script。`app.py` 的 `HEAD` 加载 `core.js`、`host.js`、`shell.js`、`md.js`、`agent.bundle.js`（带内容 hash）。

`shell.js` 只认 `PAGES` 里的 id；未知 hash 回到 `home`。新页这几处必须一致：`PAGES` 键、`data-page`、`id="nav-<id>"`、`id="view-<id>"`、侧栏 `href="#<id>"`。

### 必改文件

**`frontend/shell/index.html`**

1. 侧栏：`<a class="nav-btn" id="nav-<id>" href="#<id>">标题</a>`
2. 工作台卡片：`.home-grid` 里加 `href="#<id>"` 的 `home-card`
3. 主区：`<section id="view-<id>" class="view" data-page="<id>" hidden>…</section>`
4. 工作台文案与能力列表一致

**`frontend/shell/shell.js`**

1. `PAGES` 增加 `<id>: { title: '标题' }`
2. `markNav` 的 id 数组加上新页
3. `go()` 里按需懒加载（参考 `ensureWorkload` / `ensureKv`）；iframe 初始 `about:blank`
4. 助手若要「数据已就绪」：页面向父页 `postMessage`（负载分析现用 `type: 'pae-profiling'`，事件名沿用，不要另起后端通道）

**助手**

- `systemWithSnap()` 为该页加一句
- 必要时改 `SYSTEM` 里的能力列表，然后 `npm run build`

**根 README**

- 能力列表与使用步骤补一行

### 独立静态页（参考负载分析 / 显存计算）

1. 文件放到 `frontend/<app>/`，入口 `index.html`
2. `create_app()`：`app.mount("/<app>", StaticFiles(..., html=True), name="<app>")`，并加入 `StaticCache`
3. 壳 iframe：`src = '/<app>/?embed=1'`（需要主题则 `postMessage` `pae-theme`）
4. `html=True` 的目录 URL 要带尾斜杠
5. 若用 `showDirectoryPicker`：只在 HTTPS / localhost 可用；`http://IP` 需像负载分析一样回退 `<input webkitdirectory>`
6. 助手要读的数据：挂到 `PA.query.register('<id>', api)`；文件目录优先工作台 `PA.host`，不要在各页再做选文件夹

显存页额外约定：本地公式、离线 config；`PA.memory.estimate` 与屏幕同一套 `evaluateFromConfig`；预填只走壳，不传 CSV。

模型算子路径页的方框、连线和数据规则见 [../frontend/vllm-model-visualize/README.md](../frontend/vllm-model-visualize/README.md)。

改 URL 时给旧路径加 307（见 `app.py` 的 `_LEGACY_PREFIX`），避免缓存里的旧 iframe src 再 404。

### 壳内直接写 HTML

说明页、无独立前端的表单：写在对应 `section.view` 即可，不必 iframe、不必 `mount`。

---

## 4. 测试

仓库测试在 `test/`，见 [../test/README.md](../test/README.md)。

| 改动 | 至少跑 |
|------|--------|
| 查询总线 | `node test/query/core.js` |
| Profiling 读数 / 导入解析 | `node test/workload-analysis/test.js` |
| 显存公式 | `node test/kv-calculator/unit.mjs` |
| 模型算子路径 | `node test/vllm-model-visualize/test.js` |
| 新静态挂载 / 新 hash | `PYTHONPATH=. python3 test/verify_frontend.py` 与 `test/verify_static_cache.py` |

新页要在 `verify_frontend.py` 里断言 URL 返回 200，且不是 `{"detail":"Not Found"}`。

---

## 5. 检查清单

**Skill**

- [ ] `skills/<id>/SKILL.md` 存在，frontmatter 与 catalog 的 description 一致且含「何时用」
- [ ] 已加入 `skills/catalog.json`，`id` 等于目录名
- [ ] `tools` 与 `makeTools()` 的 `name` 一致
- [ ] 未在启动时强制 `activateSkill`
- [ ] 长文档在 `references/`，不把大段材料塞进系统提示

**工具**

- [ ] 白名单 `tool()`，返回聚合 JSON，不上传原始文件
- [ ] `isEnabled` 绑定 `skillDeclares('<name>')`（元工具除外）
- [ ] 已 `npm run build`；刷新页面让 hash 缓存拉新 `agent.bundle.js`
- [ ] 查询类已覆盖缺数据 / 主路径；显存公式已跑 `unit.mjs`

**页面**

- [ ] `PAGES`、侧栏、`#view-<id>`、工作台卡片、hash 一致
- [ ] `markNav` 已包含新 id
- [ ] 新静态目录已 `mount`，并加入 `StaticCache`
- [ ] 改了 `app.py` 后已重启前端进程
- [ ] 文件目录挂载写在 `frontend/query/`，未把导入管线塞进能力页
- [ ] 助手 `systemWithSnap` 认识该页
- [ ] 根 README 已更新

**不要做**

- 新增 `skill_run` 或执行用户 / Skill 内脚本
- 把 Profiling CSV 或未聚合算子表发到 backend
- 依赖壳 `index.html` `<body>` 里的 `<script>`（Gradio 会剥掉）
- 手编显存 GiB（只能引用 `estimate_memory`）
- 反向代理 GitHub Pages / ModelScope 当显存页
