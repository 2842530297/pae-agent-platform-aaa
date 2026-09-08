# 显存计算页（kv-calculator）

纯静态应用，公式与模型 config 已离线内置。由 `frontend/app.py` 挂到 `/kv-calculator/`。

- 嵌入：`/kv-calculator/?embed=1&theme=light|dark`
- 助手：`window.PA.memory.get_context()` / `estimate(overrides?)`
- 联动：父页 `postMessage({ type: 'pae-memory-init', modelId, dp, tp, … })`
- 回归：`node test/kv-calculator/unit.mjs`（仓库根，不访问网络）

来源：仓库根目录提供的 `kv-cache-size-calculator`（vLLM-Ascend 结构推导口径）。运行时不拉 ModelScope、不反向代理外链页。
