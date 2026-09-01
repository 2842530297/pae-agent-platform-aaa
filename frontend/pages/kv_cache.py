from __future__ import annotations

import gradio as gr

from frontend.theme import KVCACHE_HERO

KVCACHE_URL = "https://eco-sphere.github.io/infer-memory-visualizer/"

KVCACHE_BODY = f"""
<div class="pae-hint">
  <strong>推理显存建模 · MoE Memory Planner</strong>
  <p>按模型族、并行策略和 KV Cache 配置估算单卡显存，含权重、KV / Index Cache、激活、HCCL 与运行时预留。</p>
  <p>计算在外部工具中完成，点击下方链接打开。</p>
</div>
<p class="pae-ext-actions">
  <a class="pae-ext-link" href="{KVCACHE_URL}" target="_blank" rel="noopener noreferrer">打开显存计算 →</a>
  <span class="pae-msg-muted">{KVCACHE_URL}</span>
</p>
"""


def build_kv_cache():
    with gr.Column(visible=False, elem_classes=["pae-page"]) as page:
        gr.HTML(KVCACHE_HERO)
        gr.HTML(KVCACHE_BODY)
    return page
