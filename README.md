# 昇启AI agent平台

昇启AI agent平台。Python 全栈、前后端分离：

- **前端**：Gradio 工作台（`:3000`），只调 HTTP，不含分析逻辑
- **后端**：FastAPI（`:8000`）+ 自研 Tool Agent 协议 + SQLite 本地缓存
- **分析**：每个 Cursor Skill 对应一个 Agent 和一页前端（`skills/` 下的脚本）

## 启动

本机开发（需 Python 3.12）：

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt -r frontend/requirements.txt

# 终端 1
PYTHONPATH=. uvicorn backend.main:app --host 0.0.0.0 --port 8000

# 终端 2
PYTHONPATH=. API_BASE_URL=http://127.0.0.1:8000 PUBLIC_API_URL=http://127.0.0.1:8000 GRADIO_SERVER_PORT=3000 python frontend/app.py
```

Docker：

```bash
docker compose up -d --build
```

- 界面：`http://<服务器IP>:3000`
- API：`http://<服务器IP>:8000/api/v1/health`

报告会嵌在工作台页面里（只露出开头一段，iframe 同源加载，可能要等一两秒）。下载走同一条 `/pae-files` 代理，预览之后仍可保存 HTML。不必再为预览/下载单独配 `PUBLIC_API_URL`。

可选：把本机 profiling 目录挂进 backend 仅用于开发调试。线上请走页面上传，分析完自动删源数据。

## 使用

1. 工作台按 Skill 选择：**集群性能分析**、**性能比对**、**环境 Dump**、**IBMC分析**、**显存计算**。侧栏 **AI负载分析** 是独立页面（浏览器本地读 Profiling 目录，不上传）
2. 其它工具把分析需要的子目录打成 zip / tar.gz 后上传（不要打包整个训练任务）
3. 集群性能分析内分四节：单集群、双集群、单卡、双卡；先点 **识别数据**，确认后再 **生成报告**
4. 双份比对时：左侧基准（正常），右侧对比（异常）
5. 性能比对上传 msprof-analyze 的 `performance_comparison_result_*.xlsx` 压缩包即可（xlsx 本身已是比对结果）
6. 原始上传会在出报告后删除；本会话仍可回看 HTML 报告。工作台「清除我的数据」会删掉本会话全部上传、任务记录和报告

默认上传上限 2GB，解压上限 8GB。未分析完的临时目录、以及过期报告默认 2 小时后清理。可用 `MAX_UPLOAD_BYTES`、`MAX_UNPACKED_BYTES`、`STAGING_TTL_SECONDS`、`JOB_TTL_SECONDS` 调整。

AI负载分析右侧对话需要 OpenAI 兼容网关（只配在 backend）：`OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`。未配置时页面仍可本地看图，对话栏提示不可用。模型只收到聚合查询结果，不会上传 CSV。

## 数据隔离

- 每个浏览器标签页有独立会话（`X-PAE-Session`），任务列表和报告只对本会话可见；刷新同一标签页会保持同一会话，关闭标签页再开则换新会话
- 上传解压到 `data/uploads/<session>/`，报告生成后立刻删除原始包，不保存提取 JSON
- 报告文件需带一次性口令 `?k=` 才能打开；别人即使猜到任务 ID 也打不开
- 关闭页面不会立刻删报告（便于同会话回看）；点「清除我的数据」或超过 `JOB_TTL_SECONDS` 会从磁盘抹掉

## 接入新 Agent

1. 把 Skill 放到 `skills/<name>/`（脚本在 `scripts/` 或 `references/`）
2. 在 `backend/agents/` 实现 `BaseAgent`（`detect` / `extract` / `render`），`id` / `page_id` 与 skill 目录名一致
3. 在 `backend/registry.py` 注册
4. 前端加一页（向导可复用 `frontend/pages/wizard.py`），侧栏与工作台入口用同一 `page_id`

当前 Skill：

| Skill | Agent id | 能力 |
|-------|----------|------|
| `cluster-analysis` | `cluster-analysis` | 单集群 / 双集群 / 单卡 / 双卡 |
| `compare-analyzer` | `compare-analyzer` | msprof-analyze 比对 xlsx |
| `ascend-dump-analyzer` | `ascend-dump-analyzer` | 环境 dump JSON 分析与比对 |
| `ibmc_analyzer` | `ibmc_analyzer` | iBMC 一键收集日志：单机诊断 / 双机对比 |
| `kv-cache` | `kv-cache` | 外链推理显存建模 / 显存估算 |

统一执行入口：`POST /api/v1/agents/{id}/run`。

## 数据

- SQLite：`data/pae.db`（按会话隔离的任务记录）
- 报告：`outputs/jobs/<job_id>/`（带口令访问，TTL / 手动清除后删除）
- 上传暂存：`data/uploads/<session>/`（出报告后删除）
- Cursor Skills：`skills/cluster-analysis/`、`skills/compare-analyzer/`、`skills/ascend-dump-analyzer/`、`skills/ibmc_analyzer/`
- AI负载分析：前端静态页 `frontend/static/profiling-ai/`（`/profiling-ai/`，非 Skill）。右侧分析助手走 OpenAI 兼容接口，需配置 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`OPENAI_MODEL`；查询在浏览器本地完成，不上传 CSV。
