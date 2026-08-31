from __future__ import annotations

import gradio as gr

from frontend.pages.helpers import COMPARE_HINT, UPLOAD_NOTE
from frontend.pages import wizard
from frontend.theme import COMPARE_HERO

FILE_TYPES = [".zip", ".gz", ".tgz"]


AGENT = "compare-analyzer"


def _detect_single(session_id, zip_file, progress=gr.Progress()):
    yield from wizard.detect_single(AGENT, session_id, zip_file, progress)


def _run_single(session_id, resolved_path, force, progress=gr.Progress()):
    yield from wizard.run_single(AGENT, session_id, resolved_path, force, progress)


def build_compare(session):
    with gr.Column(visible=False, elem_classes=["pae-page"]) as page:
        gr.HTML(COMPARE_HERO)
        zip_file = gr.File(label="上传数据包", file_types=FILE_TYPES, elem_classes=["pae-file"])
        gr.HTML(UPLOAD_NOTE)
        with gr.Accordion("压缩包里应该有什么", open=False, elem_classes=["pae-fold"]):
            gr.HTML(COMPARE_HINT)
        detect_btn = gr.Button("识别数据", variant="primary", interactive=False, elem_classes=["action-btn"])
        detect_view = gr.HTML()
        resolved = gr.Textbox(visible=False)
        with gr.Accordion("高级选项", open=False, elem_classes=["pae-fold"]):
            force = gr.Checkbox(label="强制重新提取")
        run_btn = gr.Button("生成报告", variant="primary", interactive=False, elem_classes=["action-btn"])
        result_view = gr.HTML(elem_classes=["pae-result"])
        zip_file.change(
            wizard.on_single_file,
            inputs=[zip_file],
            outputs=[detect_btn, run_btn, detect_view, result_view, resolved],
        )
        detect_btn.click(
            _detect_single,
            inputs=[session, zip_file],
            outputs=[detect_view, resolved, detect_btn, run_btn],
            show_progress="full",
        )
        run_btn.click(
            _run_single,
            inputs=[session, resolved, force],
            outputs=[result_view, detect_btn, run_btn],
            show_progress="full",
        )
    return page
