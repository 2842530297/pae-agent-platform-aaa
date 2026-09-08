# Profiling 分析助手（@openai/agents）

浏览器 IIFE 包，由 Vite 打出 `../dist/agent.bundle.js`，供平台壳右侧助手加载。

## 构建

```bash
cd frontend/static/profiling-ai/agent
npm install
npm run build
```

产物：`frontend/static/profiling-ai/dist/agent.bundle.js`

未构建时壳会回退到 `../js/agent.js`（零依赖 Completions 循环）。

## 运行时

- OpenAI 兼容网关：`/api/v1/profiling-openai`（密钥只在 backend）
- Profiling 查询：`window.PA.query` 或 `#frame-profiling` 内同源 `PA.query`
- Skill 目录：`/skills/catalog.json`
