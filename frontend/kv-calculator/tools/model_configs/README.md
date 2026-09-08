# model_configs/

从 ModelScope 拉取的官方 config.json(2026-09-08,`modelscope.cn/api/v1/models/<id>/repo?FilePath=config.json`),由 build_presets.py 并入模型库。共 39 个,覆盖 43 个内置模型中的 39 个(其余 4 个用 kv-cache-analyse golden 的 config:DSV4-Flash、GLM-5.2、Qwen3.5-27B、Qwen3.5-397B-A17B)。

| 家族 | 文件(ModelScope org/仓库) |
|---|---|
| DeepSeek | DeepSeek-V4-Pro、V4-Flash、V3.2、V3(deepseek-ai/)、R1(同 V3 架构) |
| GLM | GLM-5.1、GLM-5(ZhipuAI/) |
| Kimi | Kimi-K2(取自 K2-Thinking)、K2.5、K2.6(moonshotai/) |
| MiniMax | MiniMax-M2、M2.1、M2.5、M2.7(MiniMax/) |
| Qwen3.8 | Qwen3.8-2.4T-A95B |
| Qwen3.6 | Qwen3.6-27B、35B-A3B |
| Qwen3.5 | 122B-A10B、35B-A3B、9B、4B、2B、0.8B |
| Qwen3 | 235B-A22B、32B、30B-A3B、14B、8B、4B、1.7B、0.6B |
| Qwen2.5 | 72B、Coder-32B、32B、14B、7B |
| Llama | Llama-3.1-8B(LLM-Research/Meta-Llama-3.1-8B-Instruct)、3.1-70B(同)、3.3-70B(unsloth/Llama-3.3-70B-Instruct) |
| Cohere | Command-R-V01(CohereForAI/c4ai-command-r-v01) |

刷新任一 config:

```bash
curl -s "https://modelscope.cn/api/v1/models/<org>/<model>/repo?FilePath=config.json" -o <Name>.json
```

## 未收录(kvcache.ai 有但引擎口径不兼容,加入会产生误导数字)

- **Kimi-K3 / GLM-5.3-flash**:KimiLinear KDA hybrid(`linear_attn_config.full_attn_layers` 约定 + KDA conv/recurrent 状态)——引擎无 KDA 线性态建模
- **MiniMax-M3**:MSA 稀疏注意力——引擎无 MSA 建模
- **Gemma-4 / Cohere Command-A 系 / MiMo v2.5**:mixed full/sliding GQA——引擎无 SWA 混合层建模(会高估 KV)
- **Inkling / Dots3**:SConv/DSA-SWA 混合——同上
- **Cohere Command-R-Plus**:ModelScope 无公开 config
- **Qwen3.5-122B 裸名**:实际存在的是 122B-A10B(已收录)
