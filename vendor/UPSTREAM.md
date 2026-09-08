# 上游钉定

## infer-memory-visualizer

- 来源：https://github.com/Eco-Sphere/infer-memory-visualizer
- 提交：`20b02d9827c8e3eab754948a8c7b3a0b3b936e4f`（2026-09-03）
- 许可：MIT（见 `infer-memory-visualizer/LICENSE`）

平台不跑上游 vinext / Cloudflare 构建。计算模块（`app/*.ts`）由 `frontend/kv-app` 用 Vite 打成同源静态页 `frontend/static/kv-app/`。

更新上游：替换本目录后重跑 `cd frontend/kv-app && npm run build`。

## kv-cache-calculator

- 来源：https://github.com/Eco-Sphere/kv-cache-calculator
- 标签：`v0.0.1`
- 许可：MIT
