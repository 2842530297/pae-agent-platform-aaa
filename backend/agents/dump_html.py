from __future__ import annotations

import html
from datetime import datetime
from typing import Any


SECTION_ORDER = (
    "system",
    "ascend",
    "env",
    "mies config",
    "user config",
    "mindie env",
    "model config",
    "weight",
    "ping",
    "hccl",
    "link",
    "vnic",
    "tls",
)


def _esc(value: Any) -> str:
    return html.escape("" if value is None else str(value))


def _truncate(value: Any, max_len: int = 160) -> str:
    text = "" if value is None else str(value)
    if len(text) > max_len:
        return text[:max_len] + f"… ({len(text)} chars)"
    return text


def generate_single_dump_html(data: dict[str, Any], output_path: str, source_name: str = "") -> None:
    from compare_dumps import flatten

    meta = data.get("_meta") or {}
    hostname = meta.get("hostname") or meta.get("host") or "—"
    timestamp = meta.get("timestamp") or "—"
    python_ver = meta.get("python_version") or "—"
    duration = meta.get("duration") or meta.get("elapsed") or "—"
    sections = [k for k in data.keys() if k != "_meta"]
    flat = flatten({k: v for k, v in data.items() if k != "_meta"})
    env = data.get("env") if isinstance(data.get("env"), dict) else {}
    ascend = data.get("ascend") if isinstance(data.get("ascend"), dict) else {}

    def section_table(section: str) -> str:
        rows = []
        prefix = section
        for path, value in sorted(flat.items()):
            if path == prefix or path.startswith(prefix + ".") or path.startswith(prefix + "["):
                rows.append(
                    f"<tr><td><code>{_esc(path)}</code></td><td><code>{_esc(_truncate(value))}</code></td></tr>"
                )
        if not rows:
            return '<div class="empty-state">无数据</div>'
        return (
            "<table><thead><tr><th>路径</th><th>值</th></tr></thead>"
            f"<tbody>{''.join(rows)}</tbody></table>"
        )

    ordered = [s for s in SECTION_ORDER if s in data]
    ordered += [s for s in sections if s not in ordered]
    blocks = []
    for section in ordered:
        count = sum(
            1
            for path in flat
            if path == section or path.startswith(section + ".") or path.startswith(section + "[")
        )
        blocks.append(
            f"""
<div class="section">
  <div class="section-title"><span>{_esc(section)}</span><span class="count">{count}</span></div>
  {section_table(section)}
</div>
"""
        )

    meta_rows = "".join(
        f"<tr><td><code>{_esc(k)}</code></td><td><code>{_esc(_truncate(v))}</code></td></tr>"
        for k, v in sorted(meta.items(), key=lambda kv: str(kv[0]))
    ) or "<tr><td colspan='2'>无 _meta</td></tr>"

    html_doc = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Ascend 环境 Dump 报告</title>
<style>
:root {{
  --ok: #22c55e; --ok-bg: #f0fdf4;
  --info: #3b82f6; --info-bg: #eff6ff;
  --ink: #1e293b; --muted: #64748b;
  --border: #e2e8f0; --bg: #f8fafc; --card: #fff;
  --radius: 10px; --shadow: 0 1px 3px rgba(0,0,0,0.08);
  --mono: 'JetBrains Mono', 'Fira Code', Consolas, monospace;
}}
* {{ margin: 0; padding: 0; box-sizing: border-box; }}
body {{ font-family: -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; background: var(--bg); color: var(--ink); line-height: 1.6; font-size: 15px; }}
.container {{ max-width: 1200px; margin: 0 auto; padding: 2rem; }}
.header {{ background: linear-gradient(135deg, #0f766e 0%, #2563eb 100%); color: #fff; border-radius: var(--radius); padding: 2.5rem; margin-bottom: 1.5rem; box-shadow: var(--shadow); }}
.header h1 {{ font-size: 1.8rem; font-weight: 700; margin-bottom: 0.3rem; }}
.header .subtitle {{ opacity: 0.85; font-size: 0.95rem; margin-bottom: 1.2rem; }}
.file-card {{ background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.2); border-radius: 8px; padding: 1rem 1.2rem; }}
.file-card .f-host {{ font-size: 1.15rem; font-weight: 700; word-break: break-all; }}
.file-card .f-meta {{ font-size: 0.82rem; opacity: 0.85; margin-top: 0.35rem; }}
.stats-grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 0.8rem; margin-bottom: 1.5rem; }}
.stat-card {{ background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem; box-shadow: var(--shadow); text-align: center; }}
.stat-card .stat-num {{ font-size: 1.6rem; font-weight: 700; }}
.stat-card .stat-label {{ font-size: 0.75rem; color: var(--muted); text-transform: uppercase; margin-top: 0.2rem; }}
.section {{ background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 1.5rem; margin-bottom: 1.5rem; box-shadow: var(--shadow); }}
.section-title {{ font-size: 1.1rem; font-weight: 700; margin-bottom: 1rem; display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid var(--border); padding-bottom: 0.6rem; }}
.section-title .count {{ font-size: 0.8rem; font-weight: 600; padding: 0.15em 0.6em; border-radius: 12px; background: var(--info-bg); color: var(--info); }}
table {{ width: 100%; border-collapse: collapse; font-size: 0.85rem; }}
th {{ text-align: left; padding: 0.5rem 0.7rem; color: var(--muted); font-weight: 600; font-size: 0.78rem; border-bottom: 2px solid var(--border); }}
td {{ padding: 0.45rem 0.7rem; border-bottom: 1px solid var(--border); vertical-align: top; word-break: break-all; }}
td code {{ font-family: var(--mono); font-size: 0.82em; padding: 0.1em 0.3em; border-radius: 3px; background: var(--bg); }}
.footer {{ text-align: center; color: var(--muted); font-size: 0.82rem; padding: 2rem 0; }}
.empty-state {{ text-align: center; padding: 1.2rem; color: var(--muted); }}
</style>
</head>
<body>
<div class="container">
  <div class="header">
    <h1>Ascend 环境 Dump 报告</h1>
    <div class="subtitle">{_esc(source_name or "dump.json")} · 单机分析</div>
    <div class="file-card">
      <div class="f-host">{_esc(hostname)}</div>
      <div class="f-meta">采集时间 {_esc(timestamp)} · Python {_esc(python_ver)} · 耗时 {_esc(duration)}</div>
    </div>
  </div>
  <div class="stats-grid">
    <div class="stat-card"><div class="stat-num">{len(sections)}</div><div class="stat-label">顶层板块</div></div>
    <div class="stat-card"><div class="stat-num">{len(flat)}</div><div class="stat-label">扁平路径</div></div>
    <div class="stat-card"><div class="stat-num">{len(ascend)}</div><div class="stat-label">Ascend 组件</div></div>
    <div class="stat-card"><div class="stat-num">{len(env)}</div><div class="stat-label">环境变量</div></div>
  </div>
  <div class="section">
    <div class="section-title"><span>_meta</span></div>
    <table><thead><tr><th>字段</th><th>值</th></tr></thead><tbody>{meta_rows}</tbody></table>
  </div>
  {''.join(blocks)}
    <div class="footer">本报告由 PAE 环境 Dump 分析生成 · {datetime.now().strftime('%Y-%m-%d %H:%M')}</div>
</div>
</body>
</html>
"""
    with open(output_path, "w", encoding="utf-8") as fh:
        fh.write(html_doc)
