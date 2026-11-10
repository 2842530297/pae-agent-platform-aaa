/* deploy_config.js — Deploy Config 面板:把当前表单状态反向生成 kv-cache-analyse 的
   deploy-config.md 格式(基本参数 + vllm serve 命令),可一键复制回灌工作流。
   生成依据是 buildEffInput() 的有效 input(与送进引擎计算的完全一致)。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  function innerConfig() {
    const st = KVC.app.state;
    const raw = st.customConfig !== null ? st.customConfig
      : (st.currentModel && st.currentModel.model_config);
    if (!raw) return null;
    let inner = KVC.profile.unwrapModelConfig(raw);
    for (const nest of ["text_config", "llm_config", "language_config"]) {
      if (typeof (inner || {})[nest] === "object" && inner[nest] !== null) { inner = inner[nest]; break; }
    }
    return (inner && typeof inner === "object") ? inner : null;
  }

  function isMoe(inner) {
    return Boolean(inner && (inner.n_routed_experts || inner.num_experts || inner.num_local_experts));
  }

  function buildMd(input) {
    const s = input.serving || {};
    const tp = Math.trunc(s.tp || 1);
    // 表单显式 DP 优先(引擎已校验与卡数一致);空则按 world÷TP÷PP 推导
    let dp = Math.trunc(s.dp || 0) > 0 ? Math.trunc(s.dp) : null;
    const ppPre = Math.trunc(s.pipeline_parallel_size || 1);
    if (dp === null) try {
      const world = KVC.device.resolveWorldSize(Math.trunc(input.num_npus || 0), input.device_type).world_size;
      if (world % (tp * ppPre) === 0) dp = Math.floor(world / (tp * ppPre));
    } catch (e) { /* num_npus 无效时省略 DP */ }
    const inner = innerConfig();
    const moe = isMoe(inner);

    // vllm serve 旗标(与引擎消费的字段一一对应;缺省项省略)
    const flags = [];
    flags.push(`--tensor-parallel-size ${tp}`);
    if (dp !== null && dp > 1) flags.push(`--data-parallel-size ${dp}`);
    if (moe) {
      // vLLM 无 --ep-size 参数:EP 语义由 --enable-expert-parallel 表达(专家跨 TP×DP 组并行)
      if (s.enable_expert_parallel !== false) flags.push("--enable-expert-parallel");
    }
    const ppSz = Math.trunc(s.pipeline_parallel_size || 1);
    if (ppSz > 1) {
      flags.push(`--pipeline-parallel-size ${ppSz}`);
      if (Array.isArray(s.pp_layer_partition) && s.pp_layer_partition.length) {
        flags.push(`--pp-layer-partition '${s.pp_layer_partition.join(",")}'`);
      }
    }
    if (s.max_model_len != null) flags.push(`--max-model-len ${Math.trunc(s.max_model_len)}`);
    if (s.max_num_seqs != null) flags.push(`--max-num-seqs ${Math.trunc(s.max_num_seqs)}`);
    if (s.max_num_batched_tokens != null) flags.push(`--max-num-batched-tokens ${Math.trunc(s.max_num_batched_tokens)}`);
    if (s.gpu_memory_utilization != null) flags.push(`--gpu-memory-utilization ${s.gpu_memory_utilization}`);
    if (s.block_size != null) flags.push(`--block-size ${Math.trunc(s.block_size)}`);
    if (["w8a8", "w4a8", "fp8", "fp4", "fp4+fp8"].includes(input.quantization)) {
      flags.push("--quantization ascend");
    }
    // KV 精度:fp8 才需要显式旗标;bf16 是缺省,不写。
    if (String(input.kv_cache_dtype || "").toLowerCase() === "fp8") {
      flags.push("--kv-cache-dtype fp8");
    }
    const spec = Math.trunc(s.num_speculative_tokens || 0);
    if (input.spec_method === "dspark") {
      // DSpark(0731/0813):vLLM 只认 --speculative-config;draft 层数由 checkpoint
      // config 决定(dspark_target_layer_ids),这里只给投机 token 数。
      // enforce_eager 与官方 run_dsv4flash_0731.sh 一致。
      flags.push(`--speculative-config '{"method": "dspark", "num_speculative_tokens": ${spec || 7}, "enforce_eager": true}'`);
    } else if (spec > 0) {
      flags.push(`--speculative-config '{"num_speculative_tokens": ${spec}, "method": "mtp"}'`);
    }
    const addl = {};
    if (input.enable_sparse_sfa_c8) addl.enable_sparse_sfa_c8 = true;
    if (input.enable_sparse_li_c8) addl.enable_sparse_li_c8 = true;
    // DSA CP 关 → wq_b 不再复制(ColumnParallel,÷TP)
    if (input.enable_dsa_cp === false) addl.enable_dsa_cp = false;
    if (Object.keys(addl).length) {
      // 与源仓库 json.dumps 风格一致("key": true, "key2": true)
      const addlStr = JSON.stringify(addl).replace(/":/g, '": ').replace(/,/g, ", ");
      flags.push(`--additional-config '${addlStr}'`);
    }
    if (input.enable_prefix_caching === true) flags.push("--enable-prefix-caching");
    else if (input.enable_prefix_caching === false) flags.push("--no-enable-prefix-caching");
    if (s.async_scheduling === true) flags.push("--async-scheduling");
    else if (s.async_scheduling === false) flags.push("--no-async-scheduling");

    const cmd = "vllm serve /models/" + (input.model || "MODEL") + " \\\n    " + flags.join(" \\\n    ");
    return cmd;
  }

  function render(input) {
    const host = document.getElementById("deploy-config");
    if (!host) return;
    const md = buildMd(input);
    state.lastMd = md;
    host.innerHTML = `<pre class="deploy-pre"></pre>`;
    host.firstChild.textContent = md;
  }

  // 复制按钮(面板外绑定一次)
  const state = { lastMd: "", bound: false };
  function bindCopy() {
    if (state.bound) return;
    state.bound = true;
    document.addEventListener("DOMContentLoaded", () => {
      const btn = document.getElementById("btn-copy-deploy");
      if (!btn) return;
      btn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(state.lastMd);
          btn.textContent = "已复制 ✓";
          setTimeout(() => { btn.textContent = "复制"; }, 1500);
        } catch (e) {
          // clipboard API 不可用(file:// 或无 https)时退回选区复制
          const ta = document.createElement("textarea");
          ta.value = state.lastMd;
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand("copy"); btn.textContent = "已复制 ✓"; }
          catch (e2) { btn.textContent = "复制失败"; }
          document.body.removeChild(ta);
          setTimeout(() => { btn.textContent = "复制"; }, 1500);
        }
      });
    });
  }
  bindCopy();

  KVC.deployConfig = { render };
})(globalThis);
