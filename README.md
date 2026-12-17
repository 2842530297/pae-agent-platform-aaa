# AI可视化负载分析平台

平台只保留四项能力：

- **AI负载分析**：浏览器本地解析昇腾 Profiling 目录（不上传 CSV）
- **显存计算**：同源本地 KV Cache 计算器（模型 config 离线内置）
- **调度仿真**：本地 vllm-ascend 请求调度 what-if（当前数据组挂载 aisbench 分布图 / 服务化日志 / 实测结果）
- **Host分析**：工作台本机精确选文件导入 Host CPU trace（ftrace / perf script / tracing JSON / 已解析 xlsx），在浏览器里解析线程调度，不上传

前端用 Gradio 托管，页面仍是现有三列壳：左侧栏、中间主区（hash 切换）、右侧分析助手常驻。助手由 `@openai/agents` 构建（`agent.bundle.js`）。

后端藏住 `OPENAI_API_KEY`，把对话转发给 OpenAI 兼容网关，并落盘整站访问量与意见反馈。Skill 目录和解析都在前端。工作台标题旁小字为累计 / 本月 / 今日访客（按浏览器会话去重，同会话刷新不加；已有计数并入当前数据里的一个月，之后按自然月留在访问量文件中）。运维可通过前端同源地址查看：`GET http://<IP>:3000/api/v1/stats`、意见列表 `GET http://<IP>:3000/api/v1/feedback`（JSON 分别为 `/api/v1/stats/summary`、`/api/v1/feedback/summary`）。分析助手没有对应 tool，人设上也不应读取这些运维数据。

MCP 服务器（供 Codex、Claude Code 等 stdio 客户端直接使用平台分析能力；远程 Streamable HTTP 接入见 [mcp/docs/remote.md](mcp/docs/remote.md)）：见 [mcp/README.md](mcp/README.md)。在工作台授权本地数据根后，网页建组并导入数据会自动登记为 MCP 本地组；“网页联动”可让本机 MCP 读取当前数据组与 Profiling 选择，并把分析结果定位回图表。

## 启动

用 Docker 起一个容器。页面在宿主机 `3000`，对话代理只监听容器内的 `127.0.0.1:8000`。项目根目录执行：

```bash
docker build -t swr.cn-south-1.myhuaweicloud.com/atomgit-ai/ascend-visualization:v1.0 -f docker/Dockerfile .
docker rm -f pae
docker run -d --name pae --restart unless-stopped \
  -p 3000:3000 \
  --env-file .env \
  -e API_BASE_URL=http://127.0.0.1:8000 \
  -e GRADIO_SERVER_NAME=0.0.0.0 \
  -e GRADIO_SERVER_PORT=3000 \
  -v /opt/atomgit:/opt/atomgit \
  -v "$PWD/frontend:/app/frontend" \
  -v "$PWD/skills:/app/skills" \
  swr.cn-south-1.myhuaweicloud.com/atomgit-ai/ascend-visualization:v1.0
```

`.env` 里配置 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`。未配置时页面可以看图。

- 界面：`http://<服务器IP>:3000`
- 页面健康检查：`http://<服务器IP>:3000/health`
- 对话代理健康检查：`http://<服务器IP>:3000/api/v1/health`
- 访问量展示：`http://<服务器IP>:3000/api/v1/stats`
- 访问量 JSON：`http://<服务器IP>:3000/api/v1/stats/summary`
- 意见收集展示：`http://<服务器IP>:3000/api/v1/feedback`
- 意见收集 JSON：`http://<服务器IP>:3000/api/v1/feedback/summary`

本机 3000 已被占用时，把 `-p 3000:3000` 改成 `-p 13000:3000`，并加上 `-e CORS_ORIGINS=http://localhost:13000,http://127.0.0.1:13000`。界面改为 `http://127.0.0.1:13000`。

`./frontend` 会挂进容器。目录里没有 `frontend/agent/dist/agent.bundle.js` 时，镜像启动时用构建好的包补上。

Docker Hub 拉基础镜像失败（`registry-1.docker.io` 返回 EOF）时，先从镜像站拉取并打成 Dockerfile 里的名字，再执行上面的 `docker build`：

```powershell
docker pull docker.m.daocloud.io/library/node:18-bookworm-slim
docker tag docker.m.daocloud.io/library/node:18-bookworm-slim node:18-bookworm-slim
docker pull docker.m.daocloud.io/library/python:3.12-slim
docker tag docker.m.daocloud.io/library/python:3.12-slim python:3.12-slim
```

构建时 BuildKit 仍会按 Dockerfile 里的 `node:18-bookworm-slim`、`python:3.12-slim` 访问 Docker Hub。这次请求若再失败，本地 tag 不会被用上，需要等 Hub 恢复后再构建。

## 使用

1. 工作台先**新建数据组**，再在组内挂载本机 Profiling 目录以及调度三源（服务化日志 / aisbench 请求分布图 / 实测结果）。同一时间只有一组生效；组内多源视为相关联。或侧栏切换 **AI负载分析** / **显存计算** / **调度仿真** / **Host分析**。操作顺序和案例见侧栏 **使用说明和案例**
2. 负载分析页（嵌在平台里）只看已挂载数据；单独打开 `index.html` 时仍可在页内导入。用 `http://IP` 打开时没有目录授权 API（只在 HTTPS / localhost 提供），会改用系统文件夹选择器；生产建议 HTTPS
3. 显存计算：同源本地计算器。当前数据组挂载 Profiling（Flash / Pro）后会预填模型与 DP/TP。切到无 Profiling 的组时不会沿用上一组预填。不访问外网
4. 调度仿真：三源在当前数据组内挂载（分布图是仿真负载，日志填服务化基准，实测锚定 TTFT/TPOT/ISL/OSL，不必一次挂齐）。平台内调度页不导入；单独打开 `index.html` 时仍可在页内导入前三源。调节 `max-num-batched-tokens` / `max-num-seqs` 看 TTFT、TPOT。仿真留在浏览器
5. 右侧助手跨页面常驻。Skill 按需激活：问热算子先 `activate_skill("profiling-query")`；问显存则 `activate_skill("kv-calculator")` 再用 `estimate_memory`（不要手编 GiB）；问调度则 `activate_skill("vllm-scheduler")` 再用 `simulate_scheduler`；问 Host 线程 / ftrace 则 `activate_skill("host-analysis")` 再用 `get_host_context`
6. Host分析：在工作台数据组添加「Host CPU 文件」，精确选择 `cpu_trace_all` / ftrace / xlsx 等单个文件（不同于 Profiling 选目录）。时长数字只能来自解析结果

对话需要 backend 配置：`OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`。未配置时页面仍可本地看图。模型只收到聚合查询结果，不会上传 CSV。

## 网页 ↔ 本机 MCP 联动（可选）

- 页面左下角“MCP 联动”按钮显示当前标签页的配对码；把配对码填进 MCP 的 `PAE_MCP_WEB_PAIR_CODE`（同时配置 `PAE_MCP_WEB_URL=http://127.0.0.1:3000`）或调用 `pair_web_session`。中继复用现有前端同源路由 `/api/v1/web-link/*`，不新增端口、不依赖模型 API Key。
- 推荐先在工作台首页“MCP 本地数据根”区域点击“选择本地数据根”，由用户授权一个本地目录，再新建数据组并用弹窗添加本机 Profiling/服务日志/请求分布图/实测结果/Host 文件。工作台会把原始文件复制到该根内按稳定网页组 ID 命名的目录，并生成 `pae-group.json` 清单；启动 MCP 时用 `PAE_MCP_DATA_ROOT` 指向同一个根。浏览器需要支持 File System Access API（Chromium/Edge）并在安全上下文（HTTPS 或 localhost）下使用；授权失效时页面会提示重新授权。移除挂载只更新本地登记，不会删除用户原始文件。
- 登记完成后，网页通过联动中继上报 `mcp` 状态；MCP 在网页组已登记、根 ID 一致时会按稳定 ID 自动绑定网页当前组和本地组，不依赖同名。`bind_web_group` 仍可用于手工绑定或手工搭建的本地组。之后分析工具省略参数时使用网页当前组/卡/chunk，显式参数优先。可让 Agent 把图表定位到某个 chunk、层或算子（`locate_web`），网页会在原图表中应用并回执；未登记、旧版本请求、未绑定组、断线、根不一致和越界目标会明确报错。刷新会恢复会话与自动绑定；新标签页仍是新会话，需要重新配对，但已登记的数据组会自动绑定。
- 只同步当前选择、定位指令与必要摘要，原始 Profiling / 日志 / trace 仍留在本机；多个标签页各自拥有独立会话与绑定。完整步骤、参数和限制见 [mcp/README.md 的网页联动章节](mcp/README.md#网页联动可选)。

## Skill（静态，`/skills/`）

启动只注入名称与描述；匹配后再读 `SKILL.md`，工具随激活出现。整体逻辑见 **[docs/architecture.md](docs/architecture.md)**；新增 Skill、工具或页面见 **[docs/extending.md](docs/extending.md)**。

| Skill | 能力 |
|-------|------|
| `profiling-query` | 浏览器本地：热算子 / 模块 / chunk 对比 |
| `kv-calculator` | 同源页 + `estimate_memory` 返回每 rank 预算链 GiB |
| `vllm-scheduler` | 同源页 + `simulate_scheduler` 返回 TTFT / TPOT / E2EL |
| `host-analysis` | Host 分析页 + `get_host_context` 返回已解析的线程 Top N 与打断指标 |
| `usage-guide` | 使用说明和案例里的场景；不返回测量数字 |

## 文档与目录

- 架构：`docs/architecture.md`（三项能力都在浏览器本地算，助手只调白名单 tool）
- 扩展开发：`docs/extending.md`（新增 Skill / 工具 / 页面）
- Cursor Skills：`skills/profiling-query/`、`skills/kv-calculator/`、`skills/vllm-scheduler/`、`skills/catalog.json`
- 负载分析：`frontend/workload-analysis/`
- Host分析：`frontend/host-analysis/`（浏览器本地解析 `js/analyzer.js`；`tools/trace_analyzer.py` 仍供命令行）
- 分析助手：`frontend/agent/` → `npm run build` → `dist/agent.bundle.js`
- 显存页：`frontend/kv-calculator/`（挂到 `/kv-calculator/`）
- 调度仿真：`frontend/vllm-scheduler/`（挂到 `/vllm-scheduler/`）
- 查询层：`frontend/query/`（总线、挂载、`profiling.js` / `kv_calculator.js` / `vllm_scheduler.js` 读数）
- 平台壳：`frontend/shell/`（由 `frontend/app.py` 的 Gradio Blocks 挂到 `/`）
- 测试：`test/`（`bash test/run.sh` 或见 `test/README.md`）
