from __future__ import annotations

import gradio as gr

from frontend.pages.helpers import DUMP_HINT, UPLOAD_NOTE
from frontend.pages import wizard
from frontend.theme import DUMP_HERO

FILE_TYPES = [".zip", ".gz", ".tgz"]


AGENT = "ascend-dump-analyzer"


def _detect_single(session_id, zip_file, progress=gr.Progress()):
    yield from wizard.detect_single(AGENT, session_id, zip_file, progress)


def _run_single(session_id, resolved_path, force, progress=gr.Progress()):
    yield from wizard.run_single(AGENT, session_id, resolved_path, force, progress)


def _detect_compare(session_id, zip_a, zip_b, progress=gr.Progress()):
    yield from wizard.detect_compare(AGENT, session_id, zip_a, zip_b, progress)


def _run_compare(session_id, path_a, path_b, force, progress=gr.Progress()):
    yield from wizard.run_compare(AGENT, session_id, path_a, path_b, force, progress)


def build_dump(session):
    with gr.Column(visible=False, elem_classes=["pae-page"]) as page:
        gr.HTML(DUMP_HERO)
        with gr.Tabs():
            with gr.Tab("单机 Dump"):
                zip_file = gr.File(label="上传数据包", file_types=FILE_TYPES, elem_classes=["pae-file"])
                gr.HTML(UPLOAD_NOTE)
                with gr.Accordion("压缩包里应该有什么", open=False, elem_classes=["pae-fold"]):
                    gr.HTML(DUMP_HINT)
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
            with gr.Tab("双环境比对"):
                with gr.Row():
                    with gr.Column():
                        gr.HTML("<div class='pae-hint' style='padding:10px 14px;'><strong>基准环境</strong></div>")
                        zip_a = gr.File(label="基准数据包", file_types=FILE_TYPES, elem_classes=["pae-file"])
                    with gr.Column():
                        gr.HTML("<div class='pae-hint' style='padding:10px 14px;'><strong>对比环境</strong></div>")
                        zip_b = gr.File(label="对比数据包", file_types=FILE_TYPES, elem_classes=["pae-file"])
                gr.HTML(UPLOAD_NOTE)
                with gr.Accordion("压缩包里应该有什么", open=False, elem_classes=["pae-fold"]):
                    gr.HTML(DUMP_HINT)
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
                    _detect_compare,
                    inputs=[session, zip_a, zip_b],
                    outputs=[detect_c_view, resolved_a, resolved_b, detect_c, run_c],
                    show_progress="full",
                )
                run_c.click(
                    _run_compare,
                    inputs=[session, resolved_a, resolved_b, force_c],
                    outputs=[result_c, detect_c, run_c],
                    show_progress="full",
                )
    return page
