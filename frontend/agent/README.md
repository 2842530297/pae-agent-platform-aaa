# 平台分析助手（@openai/agents）

平台级浏览器 IIFE 包，由 Vite 打出 `dist/agent.bundle.js`，挂在三列壳右侧，不从属于负载分析页。

## 构建

`dist/agent.bundle.js` 不进 git。依赖以 `package-lock.json` 为准，安装用 `npm ci`。

镜像在构建时执行 `npm ci && npm run build`。容器会把 `./frontend` 挂进来；挂载目录里没有这份包时，启动脚本用 `/opt/pae/agent.bundle.js` 补上。本机改了 `src/` 之后，在挂载生效的环境里执行：

```bash
cd frontend/agent
npm ci
npm run build
```

产物：`frontend/agent/dist/agent.bundle.js`。对话 Markdown 渲染为同目录 `md.js`。

## 运行时

- OpenAI 兼容网关：`/api/v1/profiling-openai`（密钥只在 backend）
- Profiling 查询：`frontend/query/profiling.js`，助手 `PA.query.get('profiling')`
- 显存估算：`frontend/query/kv_calculator.js`，助手 `PA.query.get('memory')`
- 调度仿真：`frontend/query/vllm_scheduler.js`，助手 `PA.query.get('scheduler')`
- Skill 目录：`/skills/catalog.json`

Skill 按 Agent Skills 三级加载（不换框架、不跑任意脚本、Profiling 不上传）：

1. **Discovery**：启动只把 catalog 的 `id` / `name` / `description` 写入系统提示。常驻工具仅 `list_skills` / `activate_skill`。不自动激活任何 Skill。
2. **Activation**：任务匹配后 `activate_skill(id)` 读取 `SKILL.md`（同一轮工具结果里带回正文，下一轮写入系统提示）。
3. **Execution**：该 Skill 在 catalog 里声明的 tools 用 `isEnabled` 挂上；`read_skill_file` 只读已激活 Skill 的 `references/`。`skill_detect` 仅在激活声明了它的 Skill（如 `kv-calculator`）后出现。

解析只在浏览器本地完成（白名单 `tool()` → `PA.query.get('profiling'|'memory'|'scheduler')`）。无 `skill_run`。

## 上下文治理（`src/` 下新模块）

- `context.js`：预算与工具回包上限常量（单次 6000 字符、单轮累计 24000 字符、去重窗口 2 次提问）。
- `snapshot.js`：按需快照——轻量元数据始终有；重型明细（模块/热算子/相位/chunk）只在负载分析页或提问命中 Profiling 关键词时构建，并按「组 + 数据集指纹」缓存（同组换数据自动失效）。
- `history.js` + `summary.js`：对话历史按 `X-PAE-Session` + 数据组隔离，持久化在浏览器 `localStorage`（`pae:agent:v1:*`）；历史超预算时较早轮次压缩为滚动摘要（事实来自工具回包/快照结构化字段，近期完整轮次按原文保留）；同组换数据集清旧数字并标注；存储损坏/配额异常降级不崩溃。
- `guard.js`：工具回包执行前检查（去重/累计预算/保留词拒绝）+ 执行后裁剪（保留量纲、卡、chunk 与续查标记）。
- `metrics.js`：浏览器侧指标采集（`window.__paeAgentMetrics`），供 `test/agent` 对照测试读取。

模型层用 `@openai/agents` 0.23.2 + `OpenAIChatCompletionsModel`，继续走 Chat Completions 同源网关（SDK 自带的 Responses 压缩依赖 `/responses`，与本网关不兼容，滚动摘要由浏览器侧自研）。

测试：`test/agent/unit/*`（纯 Node 单测）与 `test/agent/browser-compare.test.mjs`（真实 Edge/Chrome + 本地 mock 网关，旧/新 bundle 同条件对照）；`node test/agent/accept.mjs` 提供独立端口人工验收入口。

架构见 [docs/architecture.md](../../docs/architecture.md)。新增 Skill、工具或页面见 [docs/extending.md](../../docs/extending.md)。
