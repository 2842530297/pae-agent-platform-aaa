/* kv_calculator.js — KV 计算器查询桥(get_context / estimate / apply)。
 * 查询层文件。计算仍走页内 KVC.evaluate;本文件只暴露给 PA.query.register('memory')。
 * get_context/estimate 只读;apply 读取数据(显式参数 + Profiling 上下文)并
 * 传输给页内计算器预填表单、触发 kvcache 分析(页面可见),同时同步返回结果。
 */
(function (global) {
  "use strict";

  function mergeOverrides(input, args) {
    if (!args || typeof args !== "object") return input;
    var serving = Object.assign({}, input.serving || {});
    if (args.tp) serving.tp = Math.trunc(args.tp);
    if (args.dp) serving.dp = Math.trunc(args.dp);
    if (args.max_model_len) serving.max_model_len = Math.trunc(args.max_model_len);
    if (args.max_num_seqs) serving.max_num_seqs = Math.trunc(args.max_num_seqs);
    if (args.max_num_batched_tokens) serving.max_num_batched_tokens = Math.trunc(args.max_num_batched_tokens);
    if (args.gpu_memory_utilization) serving.gpu_memory_utilization = Number(args.gpu_memory_utilization);
    if (args.num_speculative_tokens != null) serving.num_speculative_tokens = Math.trunc(args.num_speculative_tokens);
    if (args.pp || args.pipeline_parallel_size) serving.pipeline_parallel_size = Math.trunc(args.pp || args.pipeline_parallel_size);
    if (args.pp_layer_partition) serving.pp_layer_partition = args.pp_layer_partition;
    // EP 覆盖与表单同口径:0=无专家并行(按 TP 切分);正数原样(引擎校验整除 DP×TP)
    if (args.ep != null && args.ep !== "" && isFinite(Number(args.ep))) {
      var epA = Math.trunc(Number(args.ep));
      if (epA === 0) {
        serving.enable_expert_parallel = false;
        serving.ep = Math.trunc(serving.tp || 1);
      } else if (epA > 0) {
        serving.enable_expert_parallel = true;
        serving.ep = epA;
      }
    }
    if (args.tp || args.dp || args.pp || args.pipeline_parallel_size || args.ep != null
        || args.max_model_len || args.max_num_seqs || args.max_num_batched_tokens
        || args.gpu_memory_utilization || args.num_speculative_tokens != null) {
      input.serving = serving;
    }
    if (args.num_npus) input.num_npus = Math.trunc(args.num_npus);
    if (args.input_len) input.input_len = Math.trunc(args.input_len);
    if (args.output_len != null) input.output_len = Math.trunc(args.output_len);
    if (args.quantization) input.quantization = String(args.quantization);
    if (args.device_type) input.device_type = String(args.device_type);
    // chat 模板：仅当同时给出「原始」input_len 时启用（引擎会 +83/+4）。
    // 表单的 input_len 已折算过模板增量，单独传 chat_template 会重复加，故忽略。
    if (args.chat_template && args.input_len != null) {
      input.chat_template = String(args.chat_template);
    }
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
      caliber: "estimate",
      assumptions: {
        model: input && input.model,
        quantization: input && input.quantization,
        device_type: input && input.device_type,
        num_npus: input && input.num_npus,
        tp: serving.tp,
        input_len: input && input.input_len,
        input_len_effective: c.input_len,
        chat_template: (input && input.chat_template) || "none",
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
        tokens: c.kv_cache_size,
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

  function readServicelog(app) {
    if (app && typeof app.readServicelog === "function") {
      try { return app.readServicelog() || { ready: false, params: null }; }
      catch (e) { return { ready: false, params: null }; }
    }
    return { ready: false, params: null };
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
          servicelog: readServicelog(app) || { ready: false, params: null },
        };
      },
      estimate: function (args) {
        var st = app.state || {};
        var input;
        try { input = JSON.parse(JSON.stringify(app.buildEffInput())); }
        catch (e) { return { error: "表单未就绪", phase: "form" }; }
        input = mergeOverrides(input, args);
        try {
          var result = evaluate.evaluateFromConfig(JSON.parse(JSON.stringify(input)), {});
          return slim(result, input, null);
        } catch (e) {
          return slim(null, input, st.error || (e && e.message) || e);
        }
      },
      /* 读取相关数据并传输给计算器:kvcache 分析在页面上真实执行(表单预填 + 重算),
       * 同时同步计算一份结果返回。数据来源:
       *   - args 显式字段(modelId/model、dp、tp、pp、ep、num_npus、quantization、device_type、
       *     input_len、output_len、chat_template、max_model_len、max_num_seqs、max_num_batched_tokens、
       *     gpu_memory_utilization、num_speculative_tokens)
       *     chat_template 只在同时给原始 input_len 时生效(none / chat-thinking=+83 / chat-no-thinking=+4)
       *   - args.from === 'profiling'(或未给模型且存在 Profiling 上下文)时,
       *     叠加最近一次壳转发的 Profiling 摘要(已存入 app.state.profiling)
       *   - args.from === 'servicelog' 时叠加 PA.query.get('servicelog').get_context()
       * 日志口径基线:from='servicelog' 且 args 覆盖口径键时,先纯日志预填建立基线
       * 再合并重填(keepBaseline)——被覆盖键立即判为偏离,估算按覆盖后参数执行 */
      apply: function (args) {
        var st = app.state || {};
        args = (args && typeof args === "object") ? args : {};
        var data = {};
        var prof = st.profiling || null;
        var useProfiling = args.from === "profiling" || args.source === "profiling"
          || (!args.model && !args.modelId && prof);
        if (useProfiling && prof) {
          data.modelId = prof.modelId;
          data.dp = prof.dp;
          data.tp = prof.tp;
          data.pp = prof.pp;
          data.ep = prof.ep;
          data.pp_layer_partition = prof.pp_layer_partition;
          data.source = prof.source || "profiling";
        }
        if (args.from === "servicelog" || args.source === "servicelog") {
          var logCtx = readServicelog(app);
          if (logCtx && logCtx.ready && logCtx.params) {
            Object.keys(logCtx.params).forEach(function (k) { data[k] = logCtx.params[k]; });
            if (logCtx.name) data.name = logCtx.name;
            if (logCtx.slot) data.slot = logCtx.slot;
            data.source = (useProfiling && prof) ? "servicelog+profiling" : "servicelog";
          }
        }
        Object.keys(args).forEach(function (k) { data[k] = args[k]; });
        var modelHit = true;
        try { modelHit = app.applyData(data); }
        catch (e) { return { error: "预填失败:" + ((e && e.message) || e), phase: "prefill" }; }
        if (data.modelId && !modelHit) {
          return { error: "模型不在内置库:" + data.modelId + "(可在页面粘贴 config.json 后重试)", phase: "model" };
        }
        var input;
        try { input = JSON.parse(JSON.stringify(app.buildEffInput())); }
        catch (e) { return { error: "表单未就绪", phase: "form" }; }
        input = mergeOverrides(input, args);
        try {
          var result = evaluate.evaluateFromConfig(input, {});
          return slim(result, input, null);
        } catch (e) {
          return slim(null, input, (e && e.message) || e);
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
  }})(typeof globalThis !== "undefined" ? globalThis : window);
