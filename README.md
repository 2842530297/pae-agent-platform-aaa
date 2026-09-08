# 昇启AI agent平台

平台只保留两项能力：

- **AI负载分析**：浏览器本地解析昇腾 Profiling 目录（不上传 CSV）
- **显存计算**：主区内嵌 Memory Planner

前端用 Gradio 托管，页面仍是现有三列壳：左侧栏、中间主区（hash 切换）、右侧分析助手常驻。助手由 `@openai/agents` 构建（`agent.bundle.js`）。

后端只做一件事：藏住 `OPENAI_API_KEY`，把对话转发给 OpenAI 兼容网关。Skill 目录和解析都在前端。

## 启动

本机开发（需 Python 3.12）：

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt -r frontend/requirements.txt

# 终端 1 — 对话代理（密钥只放这里）
PYTHONPATH=. uvicorn backend.main:app --host 0.0.0.0 --port 8000

# 终端 2 — Gradio 壳（页面与原先相同）
PYTHONPATH=. API_BASE_URL=http://127.0.0.1:8000 python frontend/app.py
```

Docker：

```bash
docker compose up -d --build
```

- 界面：`http://<服务器IP>:3000`
- 对话代理健康检查：`http://<服务器IP>:8000/api/v1/health`

## 使用

1. 工作台点卡片，或侧栏切换 **AI负载分析** / **显存计算**
2. 负载分析：Chrome / Edge 授权读取本机 Profiling 目录，数据留在浏览器。用 `http://IP` 打开时没有目录授权 API（只在 HTTPS / localhost 提供），会改用系统文件夹选择器；生产建议 HTTPS
3. 显存计算：同源 Memory Planner。导入 Profiling（Flash / Pro）后会预填模型与 DP/TP。权重 header 仍从 ModelScope 拉取
4. 右侧助手跨页面常驻。Skill 按需激活：问热算子先 `activate_skill("profiling-query")`；问显存则 `activate_skill("kv-cache")` 再用 `estimate_memory`（不要手编 GiB）

对话需要 backend 配置：`OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`。未配置时页面仍可本地看图。模型只收到聚合查询结果，不会上传 CSV。

## Skill（静态，`/skills/`）

启动只注入名称与描述；匹配后再读 `SKILL.md`，工具随激活出现。整体逻辑见 **[docs/architecture.md](docs/architecture.md)**；新增 Skill、工具或页面见 **[docs/extending.md](docs/extending.md)**。

| Skill | 能力 |
|-------|------|
| `profiling-query` | 浏览器本地：热算子 / 模块 / chunk 对比 |
| `kv-cache` | 同源页 + `estimate_memory` 返回单卡分项 GiB |

## 文档与目录

- 架构：`docs/architecture.md`（浏览器 Agent 工作台：提问如何落到页面、能力如何插入、静态文件如何交付）
- 扩展开发：`docs/extending.md`（新增 Skill / 工具 / 页面）
- Cursor Skills：`skills/profiling-query/`、`skills/kv-cache/`、`skills/catalog.json`
- 负载分析：`frontend/static/profiling-ai/`
- 分析助手 SDK 包：`frontend/static/profiling-ai/agent/` → `npm run build` → `dist/agent.bundle.js`
- 显存页：`frontend/kv-app/` → `npm run build` → `frontend/static/kv-app/`（上游钉在 `vendor/`，commit 见 `vendor/UPSTREAM.md`）
- 平台壳：`frontend/static/shell/`（由 `frontend/app.py` 的 Gradio Blocks 挂到 `/`）
