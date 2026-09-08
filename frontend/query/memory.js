/* memory.js — 显存查询源（get_context / estimate）。
 * 查询层文件。计算仍走页内 KVC.evaluate；本文件只暴露给 PA.query.register('memory')。
 * 页内 KVC.evaluate 算数；主题与 Profiling 预填在 kv-calculator/js/app.js。
 */
(function (global) {
  "use strict";

  function mergeOverrides(input, args) {
    if (!args || typeof args !== "object") return input;
    var serving = Object.assign({}, input.serving || {});
    if (args.tp) serving.tp = Math.trunc(args.tp);
    if (args.max_model_len) serving.max_model_len = Math.trunc(args.max_model_len);
    if (args.max_num_seqs) serving.max_num_seqs = Math.trunc(args.max_num_seqs);
    if (args.max_num_batched_tokens) serving.max_num_batched_tokens = Math.trunc(args.max_num_batched_tokens);
    if (args.gpu_memory_utilization) serving.gpu_memory_utilization = Number(args.gpu_memory_utilization);
    if (args.num_speculative_tokens != null) serving.num_speculative_tokens = Math.trunc(args.num_speculative_tokens);
    if (args.tp || args.max_model_len || args.max_num_seqs || args.max_num_batched_tokens
        || args.gpu_memory_utilization || args.num_speculative_tokens != null) {
      input.serving = serving;
    }
    if (args.num_npus) input.num_npus = Math.trunc(args.num_npus);
    if (args.input_len) input.input_len = Math.trunc(args.input_len);
    if (args.output_len != null) input.output_len = Math.trunc(args.output_len);
    if (args.quantization) input.quantization = String(args.quantization);
    if (args.device_type) input.device_type = String(args.device_type);
    return input;
  }

  function slim(result, input, error) {
    if (error) return { error: String(error), phase: "evaluate" };
    if (!result) return { error: "尚未完成计算", phase: "empty" };
    var c = result.combinations && result.combinations[0];
    if (!c) return { error: "计算结果为空", phase: "empty" };
    var serving = (input && input.serving) || {};
    return {
      ok: true,
      assumptions: {
        model: input && input.model,
        quantization: input && input.quantization,
        device_type: input && input.device_type,
        num_npus: input && input.num_npus,
        tp: serving.tp,
        input_len: input && input.input_len,
        output_len: input && input.output_len,
        max_model_len: serving.max_model_len || result.max_model_len,
        gpu_memory_utilization: serving.gpu_memory_utilization,
      },
      combo: { dp: c.dp, tp: c.tp, ep: c.ep, label: c.label },
      gib: {
        npu_hbm: result.npu_hbm_gb,
        os_reserved: c.os_reserved_gb,
        free_hbm: c.free_hbm_gb,
        vllm_budget: c.vllm_budget_gb,
        weight_per_rank: c.weight_per_npu_gb,
        peak_activation: c.peak_activation_gb,
        non_torch: c.non_torch_gb,
        budget_per_rank: c.budget_per_npu_gb,
        available_kv: c.available_kv_gb,
      },
      pool: {
        tokens: c.kv_pool_tokens,
        num_blocks: c.num_blocks,
        block_size: c.block_size,
        kv_bytes_per_token: result.kv_bytes_per_token,
      },
      concurrency: {
        vllm: c.max_concurrency_vllm,
        typical: c.max_concurrency_typical,
        memory: c.max_concurrency_memory,
        max_num_seqs: result.max_num_seqs,
      },
    };
  }

  function expose() {
    var app = global.KVC && global.KVC.app;
    var evaluate = global.KVC && global.KVC.evaluate;
    if (!app || !evaluate) return false;
    global.PA = global.PA || {};
    var api = {
      get_context: function () {
        var st = app.state || {};
        var input = null;
        try { input = app.buildEffInput(); } catch (e) { input = null; }
        var serving = (input && input.serving) || {};
        return {
          model: (st.currentModel && st.currentModel.name) || (input && input.model) || null,
          quantization: input && input.quantization,
          device_type: input && input.device_type,
          num_npus: input && input.num_npus,
          tp: serving.tp,
          input_len: input && input.input_len,
          output_len: input && input.output_len,
          error: st.error || null,
          hasResult: !!st.result,
          profiling: st.profiling || null,
        };
      },
      estimate: function (args) {
        var st = app.state || {};
        var input;
        try { input = JSON.parse(JSON.stringify(app.buildEffInput())); }
        catch (e) { return { error: "表单未就绪", phase: "form" }; }
        input = mergeOverrides(input, args);
        try {
          var result = evaluate.evaluateFromConfig(input, {});
          return slim(result, input, null);
        } catch (e) {
          return slim(null, input, st.error || (e && e.message) || e);
        }
      },
    };
    global.PA.memory = api;
    var bus = global.PA.query;
    if (bus && typeof bus.register === "function") bus.register("memory", api);
    try {
      var pbus = typeof window !== "undefined" && window.parent && window.parent !== window
        && window.parent.PA && window.parent.PA.query;
      if (pbus && typeof pbus.register === "function") pbus.register("memory", api);
    } catch (e) { /* 独立打开或宿主尚未加载 */ }
    return true;
  }

  function start() {
    expose();
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { expose: expose, mergeOverrides: mergeOverrides, slim: slim };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
