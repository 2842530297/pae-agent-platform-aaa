# 测试

仓库全部自动化测试集中在本目录。应用源码仍在 `frontend/`，本目录只放 runner 与 fixture。

```
test/
  README.md
  verify_api.py                 FastAPI 代理契约 + 访问量落盘
  verify_frontend.py            Gradio 壳与静态挂载（/ /workload-analysis /kv-calculator /host-analysis /agent /query /skills）
  verify_static_cache.py        JS/CSS 内容 hash（?h=）与 immutable 缓存头
  verify_web_fetch_url.py       web_fetch URL 校验（SSRF / allowlist，无网络）
  query/
    core.js                     查询总线 register / get / list（含 profiling.js 不得覆盖总线）
    group.js                    数据组 CRUD、切组隔离、旧挂载迁移
    servicelog_map.js           服务化日志 found → KV params 映射
  workload-analysis/
    test.js                     负载分析引擎无头回归
    fixture_rank.js             真实单卡 Profiling（GLM5.1 rank0，源包 …_ascend_pt.zip）
    fixtures/dp0_pp0_tp0_dcp0_ep0_rank0_2975203_20260610033559857_ascend_pt.zip
    accept-smoke.js             Chrome CDP 浏览器冒烟
  kv-calculator/
    unit.mjs                    显存公式纯函数单测（离线 gate）
    v4_formula.mjs              V4/0731 并发口径 + 逐模块权重锁定
    checkpoint.mjs              权重分片逐模块归类/切分纯函数单测（不联网）
    golden.mjs                  与 Python 源仓库对拍（需 --src）
    fixtures/                   profiles + synthetic
  vllm-scheduler/
    parser.js                   服务化日志 / aisbench 文本解析
    engine.js                   调度仿真引擎 what-if 方向
    fixtures/4096_128/          真实样本：服务化日志、Plotly 分布图、aisbench 打屏与 CSV（源包 4096_128.zip）
  host-analysis/
    test_analyzer.py            ftrace / perf / chrome JSON 解析
    fixtures/sample.ftrace      合成调度 trace
    fixtures/cpu_trace_all.host-analysis.xlsx   真实 Host 解析表
  agent/
    unit/                        滚动摘要 / 历史持久化 / 工具回包守卫 / 按需快照 单测（纯 Node）
    browser-compare.test.mjs     旧/新 bundle 同条件对照（真实 Edge/Chrome CDP + 本地 mock 网关）
    accept.mjs                   本地浏览器验收入口（独立端口，人工复核/截图）
    lib/                         mock 网关、合成 Profiling、CDP、harness 页
    fixtures/agent.bundle.0.3.9.js  旧版基线 bundle（对照证据）
```

## 日常回归（仓库根）

```bash
node test/query/core.js
node test/query/group.js
node test/query/servicelog_map.js
node test/workload-analysis/test.js
node test/workload-analysis/fixture_rank.js
node test/kv-calculator/unit.mjs
node test/kv-calculator/v4_formula.mjs
node test/kv-calculator/checkpoint.mjs
node test/vllm-scheduler/parser.js
node test/vllm-scheduler/engine.js
node test/agent/unit/summary.test.mjs
node test/agent/unit/history.test.mjs
node test/agent/unit/guard.test.mjs
node test/agent/unit/snapshot.test.mjs
PYTHONPATH=. python3 test/host-analysis/test_analyzer.py
PYTHONPATH=. python3 test/verify_api.py
PYTHONPATH=. python3 test/verify_frontend.py
PYTHONPATH=. python3 test/verify_static_cache.py
PYTHONPATH=. python3 test/verify_web_fetch_url.py
```

或一次性：

```bash
bash test/run.sh
```

## 可选

```bash
# 浏览器冒烟（需本机 Chrome / Chromium；可用 CHROME= 指定）
node test/workload-analysis/accept-smoke.js

# 助手 bundle 浏览器对照（需本机 Edge/Chrome；mock 网关，不连真实模型）
node test/agent/browser-compare.test.mjs --new     # 新版断言（应全过）
node test/agent/browser-compare.test.mjs --old     # 旧版基线（复现缺陷，预期失败）
node test/agent/browser-compare.test.mjs --both    # 两者对照并输出指标

# 在仓库根目录重建 0.3.9 对照包（需 Bash 和 tar）
pae_baseline_dir=$(mktemp -d)
git archive 6b63694 frontend/agent | tar -xf - -C "$pae_baseline_dir"
npm ci --prefix "$pae_baseline_dir/frontend/agent"
npm run build --prefix "$pae_baseline_dir/frontend/agent"
mkdir -p test/agent/fixtures
cp "$pae_baseline_dir/frontend/agent/dist/agent.bundle.js" test/agent/fixtures/agent.bundle.0.3.9.js

# 本地浏览器验收入口（独立端口；打开 http://127.0.0.1:8791/?bundle=new）
node test/agent/accept.mjs

# 真模型验收（最后一步；合成数据 + 少量请求，密钥只在既有代理服务端）
# 请求经 harness 同源网关转发到 http://localhost:3001/api/v1/profiling-openai（复用 X-PAE-Session，服务端已配密钥）
node test/agent/real-accept.test.mjs                          # 默认 3001
PAE_REAL_PROXY=http://localhost:3001 node test/agent/real-accept.test.mjs
node test/agent/real-accept.test.mjs --screenshot             # 额外保存浏览器截图 out/real-acceptance.png
# 验证：真模型流式工具调用；动态合成算子值（含单位）来自工具；语义摘要默认开启、
# 长会话阈值触发（不每轮调用），响应与后续请求包含生成摘要前设置的唯一约束。
# 结果 test/agent/out/real-acceptance.json（含公开用量：请求数/字符/成败）。
# 注意：不读取/打印密钥、不改服务配置、不接真实会话/真实 Profiling；web-fetch 与社区查询保持禁用。

# 显存 golden（需要 kv-cache-analyse 源仓库）
node test/kv-calculator/golden.mjs --src /path/to/kv-cache-analyse
```

`frontend/kv-calculator` 的 `npm test` 会转发到 `test/kv-calculator/unit.mjs`。`frontend/agent` 的构建入口是 `npm ci && npm run build`（产出 `dist/agent.bundle.js`）。

**助手测试与真实模型的关系**：`browser-compare.test.mjs` 与 `accept.mjs` 全部走本地 mock Chat Completions 网关（`test/agent/lib/mock-gateway.mjs`），mock 的回复只依据「网关实际收到的上下文」推导，不硬编码被测事实；不连真实模型、不触网（`web-fetch`/社区日报接口在 mock 中固定不可用）。本地解析（合成 Profiling 数据）与正式业务逻辑一致地走 `PA.query` 白名单工具。

**对照场景（S1–S12）**：S1 按需读取（显存页 0 读）· S2 长会话早期事实+数值单位经摘要保留 · S3 重载持久化 · S4 切组隔离 · S5 同组换数据防旧值 · S6 单次工具回包上限 · S7 重复查询去重 · S8 摘要损坏降级 · S9 流式期间切组丢结果（含 mock 延迟开关「慢一点」）· S10 真实 `profiling.js` 生产实现 + 合成最小数据（`/prod` harness）· S11 窄查询（具体算子名）不读重型组件 · S12 可选语义摘要（经 mock 网关、单独限额、失败降级；`?semantic=1`）。

**mock 与真实模型结果分开**：`browser-compare.test.mjs` 输出 `out/metrics-old.json` / `metrics-new.json` / `compare-summary.json`（纯 mock）；`real-accept.test.mjs` 输出 `out/real-acceptance.json`（真实 deepseek-v4-pro，经 3001 代理）。
