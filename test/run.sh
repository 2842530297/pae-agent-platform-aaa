#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

PYTHON="${ROOT}/.venv/bin/python"
if [[ -n "${PAE_PYTHON:-}" && -x "${PAE_PYTHON}" ]]; then PYTHON="${PAE_PYTHON}"; fi
if [[ ! -x "$PYTHON" && -x "${ROOT}/.venv/Scripts/python.exe" ]]; then PYTHON="${ROOT}/.venv/Scripts/python.exe"; fi
if [[ ! -x "$PYTHON" ]]; then PYTHON=python3; fi

node test/query/core.js
node test/query/group.js
node test/query/local_root.js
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
PYTHONPATH="$ROOT" "$PYTHON" test/host-analysis/test_analyzer.py
PYTHONPATH="$ROOT" "$PYTHON" test/host-analysis/test_table_io.py
PYTHONPATH="$ROOT" "$PYTHON" test/verify_api.py
PYTHONPATH="$ROOT" "$PYTHON" test/community_prs.py
PYTHONPATH="$ROOT" "$PYTHON" test/verify_frontend.py
PYTHONPATH="$ROOT" "$PYTHON" test/verify_static_cache.py
PYTHONPATH="$ROOT" "$PYTHON" test/verify_web_fetch_url.py
PYTHONPATH="$ROOT" "$PYTHON" test/test_web_link.py

# 浏览器对照（需本机 Edge/Chrome；旧 bundle 会复现基线问题，故只断言新版）
if [[ "${PAE_BROWSER_TEST:-0}" == "1" ]]; then
  node test/agent/browser-compare.test.mjs --new
  node test/agent/web-link.e2e.mjs
  node test/agent/local-root.e2e.mjs
fi
