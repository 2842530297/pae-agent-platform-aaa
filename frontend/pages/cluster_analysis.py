from __future__ import annotations

import gradio as gr

from frontend.pages.helpers import CARD_HINT, CLUSTER_HINT, UPLOAD_NOTE
from frontend.pages import wizard
from frontend.theme import CLUSTER_ANALYSIS_HERO

FILE_TYPES = [".zip", ".gz", ".tgz"]
AGENT = "cluster-analysis"


def _detect_single(kind: str):
    def _fn(session_id, zip_file, progress=gr.Progress()):
        yield from wizard.detect_single(AGENT, session_id, zip_file, progress, extra={"kind": kind})

    return _fn


def _run_single(kind: str):
    def _fn(session_id, resolved_path, force, progress=gr.Progress()):
        yield from wizard.run_single(AGENT, session_id, resolved_path, force, progress, extra={"kind": kind})

    return _fn


def _detect_compare(kind: str):
    def _fn(session_id, zip_a, zip_b, progress=gr.Progress()):
        yield from wizard.detect_compare(AGENT, session_id, zip_a, zip_b, progress, extra={"kind": kind})

    return _fn


def _run_compare(kind: str):
    def _fn(session_id, path_a, path_b, force, progress=gr.Progress()):
        yield from wizard.run_compare(AGENT, session_id, path_a, path_b, force, progress, extra={"kind": kind})

    return _fn


def _single_tab(session, kind: str, hint: str, force_label: str):
    zip_file = gr.File(label="上传数据包", file_types=FILE_TYPES, elem_classes=["pae-file"])
    gr.HTML(UPLOAD_NOTE)
    with gr.Accordion("压缩包里应该有什么", open=False, elem_classes=["pae-fold"]):
        gr.HTML(hint)
    detect_btn = gr.Button("识别数据", variant="primary", interactive=False, elem_classes=["action-btn"])
    detect_view = gr.HTML()
    resolved = gr.Textbox(visible=False)
    with gr.Accordion("高级选项", open=False, elem_classes=["pae-fold"]):
        force = gr.Checkbox(label=force_label)
    run_btn = gr.Button("生成报告", variant="primary", interactive=False, elem_classes=["action-btn"])
    result_view = gr.HTML(elem_classes=["pae-result"])
    zip_file.change(
        wizard.on_single_file,
        inputs=[zip_file],
        outputs=[detect_btn, run_btn, detect_view, result_view, resolved],
    )
    detect_btn.click(
        _detect_single(kind),
        inputs=[session, zip_file],
        outputs=[detect_view, resolved, detect_btn, run_btn],
        show_progress="full",
    )
    run_btn.click(
        _run_single(kind),
        inputs=[session, resolved, force],
        outputs=[result_view, detect_btn, run_btn],
        show_progress="full",
    )


def _compare_tab(session, kind: str, left_title: str, right_title: str, hint: str):
    with gr.Row():
        with gr.Column():
            gr.HTML(f"<div class='pae-hint' style='padding:10px 14px;'><strong>{left_title}</strong></div>")
            zip_a = gr.File(label="基准数据包", file_types=FILE_TYPES, elem_classes=["pae-file"])
        with gr.Column():
            gr.HTML(f"<div class='pae-hint' style='padding:10px 14px;'><strong>{right_title}</strong></div>")
            zip_b = gr.File(label="对比数据包", file_types=FILE_TYPES, elem_classes=["pae-file"])
    gr.HTML(UPLOAD_NOTE)
    with gr.Accordion("压缩包里应该有什么", open=False, elem_classes=["pae-fold"]):
        gr.HTML(hint)
    detect_c = gr.Button("识别两侧数据", variant="primary", interactive=False, elem_classes=["action-btn"])
    detect_c_view = gr.HTML()
    resolved_a = gr.Textbox(visible=False)
    resolved_b = gr.Textbox(visible=False)
    with gr.Accordion("高级选项", open=False, elem_classes=["pae-fold"]):
        force_c = gr.Checkbox(label="强制重新提取")
    run_c = gr.Button("生成比对报告", variant="primary", interactive=False, elem_classes=["action-btn"])
    result_c = gr.HTML(elem_classes=["pae-result"])
    zip_a.change(
        wizard.on_compare_files,
        inputs=[zip_a, zip_b],
        outputs=[detect_c, run_c, detect_c_view, result_c, resolved_a, resolved_b],
    )
    zip_b.change(
        wizard.on_compare_files,
        inputs=[zip_a, zip_b],
        outputs=[detect_c, run_c, detect_c_view, result_c, resolved_a, resolved_b],
    )
    detect_c.click(
        _detect_compare(kind),
        inputs=[session, zip_a, zip_b],
        outputs=[detect_c_view, resolved_a, resolved_b, detect_c, run_c],
        show_progress="full",
    )
    run_c.click(
        _run_compare(kind),
        inputs=[session, resolved_a, resolved_b, force_c],
        outputs=[result_c, detect_c, run_c],
        show_progress="full",
    )


def build_cluster_analysis(session):
    with gr.Column(visible=False, elem_classes=["pae-page"]) as page:
        gr.HTML(CLUSTER_ANALYSIS_HERO)
        with gr.Tabs():
            with gr.Tab("单集群"):
                _single_tab(session, "cluster", CLUSTER_HINT, "强制重新提取（忽略分析结果缓存）")
            with gr.Tab("双集群比对"):
                _compare_tab(session, "cluster", "基准集群（正常）", "对比集群（异常） · 差值 = 对比 − 基准", CLUSTER_HINT)
            with gr.Tab("单卡"):
                _single_tab(session, "rank", CARD_HINT, "强制重新提取")
            with gr.Tab("双卡比对"):
                _compare_tab(session, "rank", "基准 Rank（正常）", "对比 Rank · 差值 = 对比 − 基准", CARD_HINT)
    return page
