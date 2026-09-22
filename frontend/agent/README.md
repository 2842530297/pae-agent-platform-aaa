# 平台分析助手（@openai/agents）

平台级浏览器 IIFE 包，由 Vite 打出 `dist/agent.bundle.js`，挂在三列壳右侧，不从属于负载分析页。

## 构建

`dist/agent.bundle.js` 不进 git。依赖以 `package-lock.json` 为准，安装用 `npm ci`。

前端镜像在构建时执行 `npm ci && npm run build`。`docker-compose` 会把 `./frontend` 挂进容器；挂载目录里没有这份包时，镜像 `ENTRYPOINT` 用 `/opt/pae/agent.bundle.js` 补上。本机改了 `src/` 之后，在挂载生效的环境里执行：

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

架构见 [docs/architecture.md](../../docs/architecture.md)。新增 Skill、工具或页面见 [docs/extending.md](../../docs/extending.md)。
