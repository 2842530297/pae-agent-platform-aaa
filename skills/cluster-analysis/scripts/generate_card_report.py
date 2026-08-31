#!/usr/bin/env python3
"""
generate_card_report.py
基于单卡提取 JSON 生成 HTML 报告（单卡 / 双卡比对）。
"""
import argparse
import json
import os
from datetime import datetime

US_TO_MS = 1000.0


def safe_div(a, b):
    if abs(b) < 1e-9:
        return 0
    return round(a / b, 4)


def us_to_ms(us_val):
    if us_val is None:
        return 0
    return round(float(us_val) / US_TO_MS, 2)


def fmt_signed(val):
    if val >= 0:
        return f"+{val}"
    return str(val)


def _step_val(step, *keys):
    for k in keys:
        if k in step and step[k] is not None:
            try:
                return float(step[k] or 0)
            except (TypeError, ValueError):
                return 0
    return 0


def _avg_metric(ss, *keys):
    if not ss:
        return 0
    vals = [_step_val(s, *keys) for s in ss.values()]
    return sum(vals) / len(vals) if vals else 0


def _sorted_steps(ss):
    return sorted(ss.keys(), key=lambda x: int(x) if str(x).isdigit() else 0)


def generate_single_card_report(data, template_path, output_path):
    with open(template_path, "r", encoding="utf-8") as f:
        html = f.read()

    ss = data.get("step_summary", {}) or {}
    steps = _sorted_steps(ss)
    pi = data.get("profiler_info", {}) or {}
    kernels = data.get("kernel_top20", []) or []
    ops = data.get("operator_top20", []) or []
    apis = data.get("api_top20", []) or []
    comms = data.get("comm_ops", []) or []
    types = data.get("kernel_type_stats", []) or []

    avg_stage = _avg_metric(ss, "stage", "avg_stage")
    avg_compute = _avg_metric(ss, "computing", "avg_compute", "compute")
    avg_comm = _avg_metric(ss, "communication", "avg_comm", "comm")
    avg_free = _avg_metric(ss, "free", "avg_free")
    avg_overlap = _avg_metric(ss, "overlapped", "avg_overlap", "overlap")

    op_rows = ""
    for i, op in enumerate(ops[:20], 1):
        op_rows += (
            f'<tr><td class="p-3 text-slate-400">{i}</td>'
            f'<td class="p-3 text-white font-mono text-xs">{op.get("name", "?")}</td>'
            f'<td class="text-right p-3">{round(float(op.get("host_dur", 0) or 0), 2)}</td>'
            f'<td class="text-right p-3">{round(float(op.get("device_dur", 0) or 0), 2)}</td>'
            f'<td class="text-right p-3">{round(float(op.get("device_self_dur", 0) or 0), 2)}</td>'
            f'<td class="p-3 text-slate-400 text-xs">{op.get("input_shapes", "")}</td></tr>'
        )
    if not op_rows:
        op_rows = '<tr><td colspan="6" class="p-4 text-center text-slate-500">无算子数据</td></tr>'

    type_pie = [
        {"name": str(t.get("op_type", "N/A"))[:24], "value": round(float(t.get("total_dur", 0) or 0), 2)}
        for t in types[:12]
    ]

    r = {
        "{{RANK_ID}}": str(pi.get("rank_id", "?")),
        "{{RANK_DIR}}": str(data.get("rank_dir", data.get("data_dir", "?"))),
        "{{GENERATE_TIME}}": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "{{CANN_VERSION}}": str(pi.get("cann_version", "?")),
        "{{TORCH_VERSION}}": str(pi.get("torch_npu_version", pi.get("torch_version", "?"))),
        "{{STEP_COUNT}}": str(len(steps)),
        "{{KERNEL_TOTAL}}": str(data.get("kernel_total_count", len(kernels))),
        "{{OPERATOR_TOTAL}}": str(data.get("operator_total_count", len(ops))),
        "{{AVG_STAGE_MS}}": str(us_to_ms(avg_stage)),
        "{{STEP_LABELS}}": json.dumps(steps),
        "{{COMPUTE_BAR}}": json.dumps([us_to_ms(_step_val(ss[s], "computing", "avg_compute")) for s in steps]),
        "{{COMM_BAR}}": json.dumps([us_to_ms(_step_val(ss[s], "communication", "avg_comm")) for s in steps]),
        "{{FREE_BAR}}": json.dumps([us_to_ms(_step_val(ss[s], "free", "avg_free")) for s in steps]),
        "{{STAGE_LINE}}": json.dumps([us_to_ms(_step_val(ss[s], "stage", "avg_stage")) for s in steps]),
        "{{PIE_COMPUTE}}": str(us_to_ms(avg_compute)),
        "{{PIE_COMM}}": str(us_to_ms(avg_comm)),
        "{{PIE_FREE}}": str(us_to_ms(avg_free)),
        "{{PIE_OVERLAP}}": str(us_to_ms(avg_overlap)),
        "{{KERNEL_LABELS}}": json.dumps([str(k.get("name", "?"))[:28] for k in kernels[:20]]),
        "{{KERNEL_DURATIONS}}": json.dumps([round(float(k.get("duration", 0) or 0), 2) for k in kernels[:20]]),
        "{{TYPE_PIE_DATA}}": json.dumps(type_pie),
        "{{OPERATOR_ROWS}}": op_rows,
        "{{API_HAS_DATA}}": "true" if apis else "false",
        "{{API_LABELS}}": json.dumps([str(a.get("name", "?"))[:28] for a in apis[:20]]),
        "{{API_DURATIONS}}": json.dumps([round(float(a.get("total_time", 0) or 0), 2) for a in apis[:20]]),
        "{{COMM_HAS_DATA}}": "true" if comms else "false",
        "{{COMM_LABELS}}": json.dumps([str(c.get("name", "?"))[:28] for c in comms[:20]]),
        "{{COMM_DURATIONS}}": json.dumps([round(float(c.get("total_dur", 0) or 0), 2) for c in comms[:20]]),
    }

    for key, val in r.items():
        html = html.replace(key, val)
    with open(output_path, "w", encoding="utf-8") as f:
        f.write(html)


def _pct_delta(a, b):
    if abs(a) < 1e-9:
        return 0.0 if abs(b) < 1e-9 else 100.0
    return round((b - a) / a * 100.0, 1)


def _delta_color(pct):
    if pct > 5:
        return "text-red-400"
    if pct < -5:
        return "text-emerald-400"
    return "text-slate-300"


def generate_compare_card_report(data_a, data_b, template_path, output_path):
    with open(template_path, "r", encoding="utf-8") as f:
        html = f.read()

    sa = data_a.get("step_summary", {}) or {}
    sb = data_b.get("step_summary", {}) or {}
    steps = sorted(set(list(sa.keys()) + list(sb.keys())), key=lambda x: int(x) if str(x).isdigit() else 0)
    pia = data_a.get("profiler_info", {}) or {}
    pib = data_b.get("profiler_info", {}) or {}

    a_stage = _avg_metric(sa, "stage", "avg_stage")
    b_stage = _avg_metric(sb, "stage", "avg_stage")
    a_comp = _avg_metric(sa, "computing", "avg_compute")
    b_comp = _avg_metric(sb, "computing", "avg_compute")
    a_comm = _avg_metric(sa, "communication", "avg_comm")
    b_comm = _avg_metric(sb, "communication", "avg_comm")
    a_free = _avg_metric(sa, "free", "avg_free")
    b_free = _avg_metric(sb, "free", "avg_free")

    stage_pct = _pct_delta(a_stage, b_stage)
    comp_pct = _pct_delta(a_comp, b_comp)
    comm_pct = _pct_delta(a_comm, b_comm)
    d_comp_ms = us_to_ms(b_comp - a_comp)
    d_comm_ms = us_to_ms(b_comm - a_comm)

    if stage_pct > 20:
        status = "严重劣化"
    elif stage_pct > 5:
        status = "中度劣化"
    elif stage_pct < -5:
        status = "性能改善"
    else:
        status = "基本持平"

    diagnosis = []
    if abs(d_comm_ms) >= abs(d_comp_ms) and abs(d_comm_ms) >= abs(us_to_ms(b_free - a_free)) and abs(stage_pct) > 5:
        diagnosis.append("通信耗时变化是 Stage 差异的主要来源。")
    elif abs(d_comp_ms) >= abs(d_comm_ms) and abs(stage_pct) > 5:
        diagnosis.append("计算耗时变化是 Stage 差异的主要来源。")
    else:
        diagnosis.append("计算/通信/空闲变化相对均衡，或差异较小。")
    if abs(comm_pct) > 15:
        diagnosis.append(f"通信变化 {fmt_signed(comm_pct)}%，建议核对集合通信与带宽。")
    diagnosis_html = "<br/>".join(f"<p class='mb-1'>{t}</p>" for t in diagnosis)

    ops_a = {op.get("name", "?"): op for op in data_a.get("operator_top20", [])}
    ops_b = {op.get("name", "?"): op for op in data_b.get("operator_top20", [])}
    op_diffs = []
    for name in set(list(ops_a.keys()) + list(ops_b.keys())):
        da = float(ops_a.get(name, {}).get("device_dur", 0) or 0)
        db = float(ops_b.get(name, {}).get("device_dur", 0) or 0)
        op_diffs.append((name, da, db, db - da, _pct_delta(da, db)))
    op_diffs.sort(key=lambda x: abs(x[3]), reverse=True)
    op_rows = ""
    for name, da, db, diff, pct in op_diffs[:20]:
        cls = "delta-up" if diff > 0 else "delta-down" if diff < 0 else "delta-neutral"
        op_rows += (
            f'<tr><td class="p-3 font-mono text-xs text-white">{name}</td>'
            f'<td class="text-right p-3">{round(da, 1)}</td>'
            f'<td class="text-right p-3">{round(db, 1)}</td>'
            f'<td class="text-right p-3 {cls}">{fmt_signed(round(diff, 1))}</td>'
            f'<td class="text-right p-3 {cls}">{fmt_signed(pct)}%</td></tr>'
        )
    if not op_rows:
        op_rows = '<tr><td colspan="5" class="p-4 text-center text-slate-500">无算子对比数据</td></tr>'

    types_a = {t["op_type"]: t for t in data_a.get("kernel_type_stats", [])}
    types_b = {t["op_type"]: t for t in data_b.get("kernel_type_stats", [])}
    k_diffs = []
    for t in set(list(types_a.keys()) + list(types_b.keys())):
        va = float(types_a.get(t, {}).get("total_dur", 0) or 0)
        vb = float(types_b.get(t, {}).get("total_dur", 0) or 0)
        k_diffs.append((str(t)[:28], vb - va))
    k_diffs.sort(key=lambda x: abs(x[1]), reverse=True)
    k_diffs = k_diffs[:10]

    apis_a = {a.get("name", "?"): a for a in data_a.get("api_top20", [])}
    apis_b = {a.get("name", "?"): a for a in data_b.get("api_top20", [])}
    a_diffs = []
    for name in set(list(apis_a.keys()) + list(apis_b.keys())):
        va = float(apis_a.get(name, {}).get("total_time", 0) or 0)
        vb = float(apis_b.get(name, {}).get("total_time", 0) or 0)
        a_diffs.append((str(name)[:28], vb - va))
    a_diffs.sort(key=lambda x: abs(x[1]), reverse=True)
    a_diffs = a_diffs[:10]

    deg_items = ""
    actions = ""
    if stage_pct > 5:
        deg_items += (
            f'<div class="bg-red-900/20 p-3 rounded">P0 Stage +{stage_pct}% '
            f'({us_to_ms(a_stage)} → {us_to_ms(b_stage)} ms)</div>'
        )
        actions += "<li>优先核对对比 Rank 的通信等待与慢算子 Top 列表。</li>"
    if comm_pct > 10:
        deg_items += f'<div class="bg-orange-900/20 p-3 rounded">P1 通信 +{comm_pct}%</div>'
        actions += "<li>检查 HCCL 算子、带宽类型与通信域配置。</li>"
    if comp_pct > 10:
        deg_items += f'<div class="bg-orange-900/20 p-3 rounded">P1 计算 +{comp_pct}%</div>'
        actions += "<li>对比 Kernel 类型耗时差异，关注融合与精度。</li>"
    if not deg_items:
        deg_items = '<div class="bg-emerald-900/20 p-3 rounded">两侧差异不大，未发现显著劣化。</div>'
    if not actions:
        actions = "<li>保持当前配置，必要时再采集更长 Step 窗口。</li>"

    ka = data_a.get("kernel_total_count", len(data_a.get("kernel_top20", []) or []))
    kb = data_b.get("kernel_total_count", len(data_b.get("kernel_top20", []) or []))
    oa = data_a.get("operator_total_count", len(data_a.get("operator_top20", []) or []))
    ob = data_b.get("operator_total_count", len(data_b.get("operator_top20", []) or []))

    r = {
        "{{RANK_A}}": str(pia.get("rank_id", "A")),
        "{{RANK_B}}": str(pib.get("rank_id", "B")),
        "{{PATH_A}}": str(data_a.get("rank_dir", "?")),
        "{{PATH_B}}": str(data_b.get("rank_dir", "?")),
        "{{GENERATE_TIME}}": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "{{STATUS_TEXT}}": status,
        "{{STAGE_DELTA_COLOR}}": _delta_color(stage_pct),
        "{{STAGE_DELTA_SIGN}}": "+" if stage_pct >= 0 else "",
        "{{STAGE_DELTA_PCT}}": str(abs(stage_pct)),
        "{{STAGE_A_MS}}": str(us_to_ms(a_stage)),
        "{{STAGE_B_MS}}": str(us_to_ms(b_stage)),
        "{{COMPUTE_DELTA_COLOR}}": _delta_color(comp_pct),
        "{{COMPUTE_DELTA_SIGN}}": "+" if comp_pct >= 0 else "",
        "{{COMPUTE_DELTA_PCT}}": str(abs(comp_pct)),
        "{{DELTA_COMPUTE_MS}}": str(round(d_comp_ms, 2)),
        "{{COMM_DELTA_COLOR}}": _delta_color(comm_pct),
        "{{COMM_DELTA_SIGN}}": "+" if comm_pct >= 0 else "",
        "{{COMM_DELTA_PCT}}": str(abs(comm_pct)),
        "{{DELTA_COMM_MS}}": str(round(d_comm_ms, 2)),
        "{{KERNEL_A}}": str(ka),
        "{{KERNEL_B}}": str(kb),
        "{{DELTA_KERNEL}}": str(kb - ka),
        "{{STEP_A}}": str(len(sa)),
        "{{STEP_B}}": str(len(sb)),
        "{{OP_A}}": str(oa),
        "{{OP_B}}": str(ob),
        "{{DIAGNOSIS_TEXT}}": diagnosis_html,
        "{{STEP_LABELS}}": json.dumps(steps),
        "{{A_COMPUTE}}": json.dumps([us_to_ms(_step_val(sa.get(s, {}), "computing", "avg_compute")) for s in steps]),
        "{{B_COMPUTE}}": json.dumps([us_to_ms(_step_val(sb.get(s, {}), "computing", "avg_compute")) for s in steps]),
        "{{A_COMM}}": json.dumps([us_to_ms(_step_val(sa.get(s, {}), "communication", "avg_comm")) for s in steps]),
        "{{B_COMM}}": json.dumps([us_to_ms(_step_val(sb.get(s, {}), "communication", "avg_comm")) for s in steps]),
        "{{A_FREE}}": json.dumps([us_to_ms(_step_val(sa.get(s, {}), "free", "avg_free")) for s in steps]),
        "{{B_FREE}}": json.dumps([us_to_ms(_step_val(sb.get(s, {}), "free", "avg_free")) for s in steps]),
        "{{A_PIE_COMP}}": str(us_to_ms(a_comp)),
        "{{A_PIE_COMM}}": str(us_to_ms(a_comm)),
        "{{A_PIE_FREE}}": str(us_to_ms(a_free)),
        "{{B_PIE_COMP}}": str(us_to_ms(b_comp)),
        "{{B_PIE_COMM}}": str(us_to_ms(b_comm)),
        "{{B_PIE_FREE}}": str(us_to_ms(b_free)),
        "{{KERNEL_DIFF_HAS}}": "true" if k_diffs else "false",
        "{{KERNEL_DIFF_LABELS}}": json.dumps([x[0] for x in k_diffs]),
        "{{KERNEL_DIFF_VALUES}}": json.dumps([round(x[1], 2) for x in k_diffs]),
        "{{API_DIFF_HAS}}": "true" if a_diffs else "false",
        "{{API_DIFF_LABELS}}": json.dumps([x[0] for x in a_diffs]),
        "{{API_DIFF_VALUES}}": json.dumps([round(x[1], 2) for x in a_diffs]),
        "{{OP_DIFF_ROWS}}": op_rows,
        "{{DEGRADATION_ITEMS}}": deg_items,
        "{{ACTION_ITEMS}}": actions,
    }

    for key, val in r.items():
        html = html.replace(key, val)
    with open(output_path, "w", encoding="utf-8") as f:
        f.write(html)


def main():
    parser = argparse.ArgumentParser(description="单卡 HTML 报告生成器")
    parser.add_argument("--mode", required=True, choices=["single", "compare"])
    parser.add_argument("--data", help="单卡 JSON")
    parser.add_argument("--data-a", help="比对: Rank A JSON")
    parser.add_argument("--data-b", help="比对: Rank B JSON")
    parser.add_argument("--template-dir", default=None)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    script_dir = os.path.dirname(os.path.abspath(__file__))
    tpl_dir = args.template_dir or os.path.join(script_dir, "..", "templates")

    if args.mode == "single":
        with open(args.data, "r", encoding="utf-8") as f:
            data = json.load(f)
        generate_single_card_report(data, os.path.join(tpl_dir, "single_card_report.html"), args.output)
    else:
        with open(args.data_a, "r", encoding="utf-8") as f:
            data_a = json.load(f)
        with open(args.data_b, "r", encoding="utf-8") as f:
            data_b = json.load(f)
        generate_compare_card_report(
            data_a, data_b, os.path.join(tpl_dir, "single_card_compare_report.html"), args.output
        )
    print(f"报告已生成: {args.output}")


if __name__ == "__main__":
    main()
