# 扩展开发：Skill、工具、页面

助手如何跑、能力如何接到页面上，见 **[architecture.md](architecture.md)**。本文只写「怎么加」。

助手按 Agent Skills 三级加载：**Discovery**（目录里的名称与描述）→ **Activation**（`activate_skill` 读 `SKILL.md`）→ **Execution**（该 Skill 声明的 tools，以及 `references/`）。

约束不变：不换框架、不执行任意脚本、Profiling 数据不上传。新能力只能走白名单 `tool()`，查询仍在浏览器本地完成。

改完后对照文末检查清单。涉及助手源码时必须重新构建 bundle。

```bash
cd frontend/static/profiling-ai/agent
npm install
npm run build
```

产物：`frontend/static/profiling-ai/dist/agent.bundle.js`。Docker 前端已挂载 `./frontend` 与 `skills/`。构建后**重启前端进程**（启动时按文件内容写入 `?h=`），入口 HTML 为 `no-cache`，带 hash 的 JS/CSS 为一年 `immutable`。不要再手改 `?v=`。

---

## 1. 新增 Skill

一个 Skill 是 `skills/<id>/` 目录，并在 `skills/catalog.json` 登记。`<id>` 必须等于目录名，只使用字母、数字、点、下划线、连字符（与 `activate_skill` / `read_skill_file` 的校验一致）。

### 目录

```
skills/
  catalog.json                 # Discovery 索引；tools 名单也在这里
  <id>/
    SKILL.md                   # Activation：激活后读入上下文
    references/                # 可选；激活后用 read_skill_file 按需读
      foo.md
```

`frontend/app.py` 把 `skills/` 挂到 `/skills/`。不要再加平行的 `tools.json`；工具名单只写在 catalog 的 `tools` 里。

### catalog.json

```json
{
  "id": "my-skill",
  "name": "给人看的短名",
  "description": "做什么。用户在什么情况下该用。不要编造哪些数字。",
  "handler": "local",
  "status": "ready",
  "tools": ["my_tool_a", "my_tool_b"]
}
```

| 字段 | 作用 |
|------|------|
| `id` / `name` / `description` | 启动时写入系统提示（Discovery）。`description` 必须同时写 **做什么** 和 **何时用**。 |
| `handler` | `local`：浏览器里跑查询类 tools。`link`：内嵌/外链页面，一般只声明 `skill_detect`。 |
| `tools` | 激活后 `isEnabled` 才挂上的 tool 名。未写进这里的 tool 对模型不可见。 |
| `hint` | 仅 `link`：`skill_detect` 原样返回给模型，用来指路，不要当计算接口。 |

启动**不会**自动激活任何 Skill。不要在 `loadCatalog()` 里调用 `activateSkill`。

### SKILL.md

YAML frontmatter 的 `name` / `description` 与 catalog 对齐。正文写清：激活后调用哪些 tool、何时读 `references/`、不要编造什么。

详细步骤放到 `references/`，保持 `SKILL.md` 短。模型用：

```
read_skill_file({ id: "<id>", path: "references/foo.md" })
```

`path` 必须以 `references/` 开头，禁止 `..`。只有已激活的 Skill 能读。

### 两种现成模式

**本地查询（参考 `profiling-query`）**

1. catalog：`handler: "local"`，`tools` 列出查询 tool 名。
2. 在 `query.js` 实现数据函数（见第 2 节）。
3. 在助手 `makeTools()` 里用同名 `tool()` 包一层，并 `isEnabled: skillDeclares("该名字")`。
4. `SKILL.md` 说明快照不够时才调 tool。

**同源计算器页（参考 `kv-cache`）**

1. catalog：`handler: "local"`，`tools` 列出 `get_memory_context` / `estimate_memory`（可兼留 `skill_detect`）。
2. 计算源码钉在 `vendor/`（写明上游 commit 与 MIT）。适配在 `frontend/kv-app/`，`npm run build` 落到 `frontend/static/kv-app/`。
3. 页内暴露 `window.PA.memory`（`get_context` / `estimate`）。助手 `makeTools()` 读 `#frame-kv`（先 `paeEnsureKv`）。
4. 数字只能来自 `estimate_memory` 的 `gib`。权重未就绪或 ModelScope 失败时返回 `error`，禁止手编 GiB。
5. 不要把 Profiling CSV 发到 ModelScope；权重 header 只在用户浏览器里拉。

`skill_detect` 仍可用：返回 catalog 的 `hint` / `handler` / `description`，不访问服务器、不算数。

### 助手侧通常要改的文案

`frontend/static/profiling-ai/agent/src/main.js`：

- `SYSTEM`：平台能力列表（现在写死「两项能力」）。
- `systemWithSnap()`：按 `window.paePage()` 给当前页一句提示，例如「需要查询时先 activate_skill(...)」。

只加 Skill、不改行为时，改 catalog + `SKILL.md` 即可，刷新页面就能被 Discovery 看到。改了 `main.js` 必须重新 `npm run build`。

---

## 2. 新增工具

工具分两层。模型只能调用助手里注册过的 `tool()`；查询实现放在页面本地 JS。

```
模型 tool_call
  → agent/src/main.js  白名单 tool()（可 isEnabled）
       → PA.query.*       浏览器本地，不上传
       → PA.memory.*      同源显存页（#frame-kv）
       → 或 skill_detect / 读 references
```

禁止：`eval`、动态 `import` 用户文本、`skill_run`、把 CSV/原始 Profiling 发到后端或 ModelScope。后端只转发对话。

### 2.1 查询函数（Profiling 一类）

文件：`frontend/static/profiling-ai/js/query.js`。

1. 实现纯函数，入参小、返回可 JSON 序列化的聚合结果（控制体积，参考现有 `clip` / 上限）。
2. 挂到导出对象，并在 `withState(st)` 里同样暴露，便于 `test.js` 单测。
3. 需要当前导入数据时走现有 `stateOf` / `needRec`，缺数据返回 `{ error: "..." }`。
4. 在 `frontend/static/profiling-ai/test.js` 加断言（`node frontend/static/profiling-ai/test.js`）。

助手通过 iframe 同源读取：

```js
document.getElementById('frame-profiling').contentWindow.PA.query
```

新查询页若不用这个 iframe，要在助手里增加对应的 `queryApi()`（或等价读取），不要把数据 POST 到 `/api`。

### 2.2 助手 tool（模型可见）

文件：`frontend/static/profiling-ai/agent/src/main.js` 的 `makeTools()`。

```js
tool({
  name: 'my_tool_a',                 // 必须与 catalog.tools 完全一致
  description: '一句话：做什么、何时调。',
  parameters: z.object({ /* ... */ }),
  execute: async (args) => { /* 返回 JSON 字符串 */ },
  isEnabled: () => skillDeclares('my_tool_a'),
})
```

然后：

1. 把 `my_tool_a` 写进所属 Skill 的 `catalog.json` → `tools`。
2. 在该 Skill 的 `SKILL.md` / `references/` 写清参数（例如整体查询传 `scope=file`）。
3. `cd frontend/static/profiling-ai/agent && npm run build`。

`isEnabled` 每轮会重评：同一句用户问题里先 `activate_skill`，后续 turn 就能调新 tool。`activate_skill` 的返回值已包含 `SKILL.md` 正文，不必等下一句用户输入。

### 2.3 常驻元工具（不要随意增删）

| 名字 | 何时可见 | 作用 |
|------|----------|------|
| `list_skills` | 始终 | 只返回 id / name / description |
| `activate_skill` | 始终 | 读 `SKILL.md`，按 catalog 启用 tools |
| `read_skill_file` | 任一 Skill 已激活 | 只读 `references/` |
| `skill_detect` | catalog 声明了它的 Skill 已激活 | 返回 `hint`，不计算 |

新能力优先做成「某 Skill 的 tool」，不要做成永远可见的全局 tool。

### 2.4 只给已有 Skill 加一个 tool

最短路径：

1. `query.js`（若需要数据）→ `test.js`
2. `makeTools()` + `isEnabled`
3. `catalog.json` 的 `tools` 数组追加名字
4. 更新 `SKILL.md` / `references/`
5. 构建 `agent.bundle.js`

---

## 3. 新增页面

三列壳：左导航、中间 hash 主区、右侧助手。页面 id 即 hash（`#my-page`），并等于 `window.paePage()` 的返回值。

Gradio 从 `frontend/static/shell/index.html` 抽出 `<body>` 再**去掉其中的 `<script>`**。页面结构写在 `index.html`，行为写在 `shell.js`。不要把新逻辑塞进 `index.html` 的 script——Gradio 托管时不会执行。`app.py` 的 `HEAD` 已加载 `shell.js`、`md.js`、`agent.bundle.js`。

### 必改

**`frontend/static/shell/index.html`**

1. 侧栏：`<a class="nav-btn" id="nav-<id>" href="#<id>">标题</a>`
2. 工作台卡片：`.home-grid` 里加一张 `href="#<id>"` 的 `home-card`
3. 主区：`<section id="view-<id>" class="view" data-page="<id>" hidden>…</section>`
4. 按需改工作台文案（不要再写死「只保留两项能力」除非仍然如此）

**`frontend/static/shell/shell.js`**

1. `PAGES` 增加 `<id>: { title: '标题' }`
2. `markNav` 里的 id 数组加上新页
3. `go()` 里按需懒加载（参考 `ensureProfiling` / `ensureKv`）
4. 若页面在 iframe 里、助手需要「数据已就绪」：向父页 `postMessage({ type: 'pae-profiling', ready, label })`（事件名沿用现有约定）

**助手**

- `systemWithSnap()` 为该页加一句：该激活哪个 Skill、不要编造什么
- 必要时改 `SYSTEM` 里的能力列表

**根 README**

- 「平台能力」列表与使用步骤补一行

### 页面形态

**A. 本仓库静态应用（参考 AI负载分析）**

1. 静态文件放到 `frontend/static/<app>/`（入口 `index.html`）
2. `frontend/app.py` 的 `create_app()`：`app.mount("/<app>", StaticFiles(...), html=True)`
3. 壳里 iframe：`src = '/<app>/?embed=1'`（需要主题则学 profiling 的 `postMessage`）
   若页面要用 `showDirectoryPicker`：只在 HTTPS / localhost 可用；`http://IP` 部署需像负载分析一样回退 `<input webkitdirectory>`。
4. 若助手要查页内数据：约定 `iframe.contentWindow` 上的 API，在 `agent/src/main.js` 读取，并 `npm run build`

**B. 同源计算器（参考显存计算）**

1. 计算源码钉在 `vendor/`（写明上游 commit 与 MIT）。平台适配在 `frontend/kv-app/`，`npm run build` 落到 `frontend/static/kv-app/`
2. `app.py` 用 `StaticFiles` 挂 `/kv-app/`（不要再反向代理 GitHub Pages）
3. 壳 iframe：`/kv-app/?embed=1&theme=`；Profiling 经 `pae-profiling` → 壳缓存 → `pae-memory-init`
4. 页内暴露 `window.PA.memory`（`get_context` / `estimate`）。助手 tools 只报 tool 结果，禁止手编 GiB。不要把 Profiling CSV 发到 ModelScope

**B2. 外链内嵌（仅当没有本地页时）**

1. iframe 指向外部 URL
2. `handler: "link"` + `hint` + `skill_detect`
3. 不要让模型在对话里「计算」页面结果

**C. 壳内直接写 HTML**

适合说明页、无独立前端的表单。内容放在对应 `section.view` 即可，不必 iframe。

### hash 与导航

`shell.js` 只认 `PAGES` 里的 id；未知 hash 回到 `home`。点击 `a[href^="#"]` 时同样按 `PAGES` 过滤。新页 id 三处保持一致：`PAGES` 键、`data-page`、`nav-<id>`。

---

## 4. 三种需求分别改哪里

| 需求 | catalog / SKILL.md | query.js + test.js | agent `makeTools` + build | shell index.html + shell.js | app.py 静态挂载 |
|------|--------------------|--------------------|---------------------------|-----------------------------|-----------------|
| 只加说明型 Skill（复用 `skill_detect` 或已有 tool） | 是 | | | 可选 | |
| 已有页面上加一个查询 tool | 是（`tools` 追加） | 是 | 是 | | |
| 新页面 + 新 Skill + 新 tool | 是 | 视数据而定 | 是 | 是 | 若有独立静态目录 |

不要只改 `SKILL.md` 却不在 catalog 声明 tool——模型读得到说明，但 `isEnabled` 仍为 false。  
不要只在 `makeTools()` 里加 tool 却不写进 catalog——tool 会永远不出现。

---

## 5. 检查清单

**Skill**

- [ ] `skills/<id>/SKILL.md` 存在，frontmatter 与 catalog 的 description 一致且含「何时用」
- [ ] 已加入 `skills/catalog.json`，`id` 等于目录名
- [ ] `tools` 数组与 `makeTools()` 里的 `name` 一致
- [ ] 未在启动时强制 `activateSkill`
- [ ] 长文档在 `references/`，不把大段材料塞进系统提示

**工具**

- [ ] 实现是白名单 `tool()`，返回聚合 JSON，不上传原始文件
- [ ] `isEnabled` 绑定 `skillDeclares('<name>')`（元工具除外）
- [ ] 已 `npm run build`，浏览器强刷加载新 `agent.bundle.js`
- [ ] 查询类已在 `test.js` 覆盖缺数据 / 主路径
- [ ] 显存公式改动后跑 `cd frontend/kv-app && npm test`

**页面**

- [ ] `PAGES`、侧栏、`#view-<id>`、工作台卡片、hash 一致
- [ ] `markNav` 数组已包含新 id
- [ ] 新静态目录已在 `app.py` `mount`
- [ ] 助手 `systemWithSnap` 认识该页
- [ ] 根 README 能力列表已更新

**不要做**

- 新增 `skill_run` 或任何执行用户/Skill 内脚本的路径
- 把 Profiling CSV 或未聚合的算子表发到 backend 或 ModelScope
- 依赖 `index.html` `<body>` 里的 `<script>`（Gradio 会剥掉）
- 手编显存 GiB（只能引用 `estimate_memory` 的 `gib`）
