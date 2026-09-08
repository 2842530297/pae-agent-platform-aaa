# tools/build_presets.py

从 kv-cache-analyse 源仓库(只读)生成静态工具的内置数据。前置:源仓库存在且 `tests/golden/` 完整;Python ≥ 3.10(本机用 `D:/anaconda3/python`)。

```bash
# 全量(presets + data + fixtures)
D:/anaconda3/python tools/build_presets.py

# 指定源仓库
D:/anaconda3/python tools/build_presets.py --src D:/work/auto_tune/kv-cache-analyse

# 只重建某一类
D:/anaconda3/python tools/build_presets.py --only presets
D:/anaconda3/python tools/build_presets.py --only data
D:/anaconda3/python tools/build_presets.py --only fixtures
```

产物:
- `js/presets.js` — 11 个 golden case 的 preset(deploy-config.md 由源仓库解析器解析,c8/prefix 正则检测复刻 evaluate_from_config)
- `js/engine/data.js` — memory_defaults + model_params_b 内嵌(含顺序敏感表整数字形键断言)+ contentHash
- `tests/fixtures/profiles/` — build_model_profile 中间层对拍 fixture(Python asdict)
- `tests/fixtures/synthetic/` — 7 个合成边界 case(含 1 个预期 ValueError 文案比对)

contentHash = sha256(11 组 golden 输入 + 2 个 references JSON)。源仓库变更后 `tests/golden.mjs` 会检测到 hash 不一致并提示重跑本脚本。

注意:合成 case 临时文件写入系统 tmpdir,源仓库零写入。
