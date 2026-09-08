# 平台架构

两项能力都在**浏览器里算完**：中间页出数，右侧助手只调用白名单 tool 复述结果。后端只转发对话，不解析 Profiling，也不跑显存公式。

```
侧栏 hash              中间主区（懒加载 iframe）              右侧助手
#home                  工作台
#workload-analysis     #frame-workload  PA.query             /agent/dist/agent.bundle.js
#kv-calculator         #frame-kv        PA.memory            Discovery → activate_skill → tool
        │  postMessage 总线（壳转发，不含 CSV）
        │
        └─ 对话 → 同源代理 → backend（持有 API Key）→ 网关
```

约束：禁止 `skill_run`；算子耗时只引用查询 tool / 快照；GiB 只引用 `estimate_memory` 的返回值。

## 提问怎么落到页面上

启动只做 Discovery（`/skills/catalog.json` 的名称与描述）。业务 tool 默认关闭。

用户发送后，助手 `activate_skill(id)` 读 `SKILL.md`，再按 catalog 打开 tools。工具分两层：模型只能调 `makeTools()` 里的 `tool()`；真正算数的函数挂在对应 iframe 的 `window.PA` 上。

| 能力 | Skill | 页面 | 模型 tool | 数字从哪来 |
|------|-------|------|-----------|------------|
| 负载分析 | `profiling-query` | `/workload-analysis/` → `PA.query` | `get_hot_ops` 等 | 本地 CSV 聚合 |
| 显存计算 | `kv-calculator` | `/kv-calculator/` → `PA.memory` | `get_memory_context`、`estimate_memory` | 页内 `KVC.evaluate`（离线 config） |

问显存时不必先打开中间页：`paeEnsureKv()` 会把空白 `#frame-kv` 载入再取 API。

页间只走壳：Profiling 发出 `pae-profiling`（model / dp / tp），壳缓存后转发 `pae-memory-init`。Flash / Pro 映射为计算器里的同名模型；DP/TP 来自 rank 目录索引个数。PP/EP 只提示。

## 显存页如何插入

与负载分析同一合同，不再外链、不再反向代理 GitHub Pages。

1. 静态应用放在 `frontend/static/kv-calculator/`（本地计算器：零依赖、模型 config 已内置）
2. `app.py` `mount("/kv-calculator")`；壳 iframe `src=/kv-calculator/?embed=1&theme=`
3. `js/pae-bridge.js` 暴露 `PA.memory`；`estimate` 与屏幕同一套 `evaluateFromConfig`
4. catalog `handler: local`，tools 名与 `makeTools()` 一致

首页不下载计算器：iframe 初始 `about:blank`。

## 目录（按这条链路）

```
backend/                         密钥 + 转发
frontend/app.py                    挂静态树、Gradio 壳
frontend/static/shell/             三列壳与总线
frontend/static/agent/             平台助手源码与产物（md.js + dist/agent.bundle.js）
frontend/static/workload-analysis/ 负载分析（PA.query）
frontend/static/kv-calculator/     本地 KV 计算器（PA.memory，运行时无 Node）
skills/                            Discovery 与 SKILL.md
test/                              全部自动化测试（workload / kv / API）
```

Gradio 会剥掉壳 HTML 里的 `<script>`，导航必须写在 `shell.js`。改 `frontend/static/agent/src` 后要 `npm run build`。
