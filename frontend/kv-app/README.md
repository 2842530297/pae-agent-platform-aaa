# 显存计算页（平台适配）

把钉定的 [infer-memory-visualizer](https://github.com/Eco-Sphere/infer-memory-visualizer) 计算模块打成同源静态页。

```bash
cd frontend/kv-app
npm install
npm run build
```

产物：`frontend/static/kv-app/`（由 `frontend/app.py` 挂到 `/kv-app/`）。

```bash
npm test   # occupancy 公式回归
```

- 嵌入：`/kv-app/?embed=1&theme=light|dark`
- 联动：父页 `postMessage({ type: 'pae-memory-init', modelId, dp, tp, … })`
- 助手：`window.PA.memory.get_context()` / `estimate(overrides?)`
- 权重 header 仍从用户浏览器请求 ModelScope，不上传 Profiling
