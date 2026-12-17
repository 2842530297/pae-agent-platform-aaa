import { ToolError } from "../errors.js";
import { loadGroup, readRootMarker } from "../groups.js";
import { loadWebStateForInjection } from "./web-link.js";

const PROFILING_TOOLS = new Set([
  "get_overview", "get_module_breakdown", "get_hot_ops", "search_ops", "compare_chunks",
  "list_cards", "get_comm", "compare_cards", "compare_card_chunks", "get_op_instances",
  "align_op", "get_host_apis", "search_host_apis", "compare_host_apis",
]);

const GROUP_BOUND_TOOLS = new Set([
  ...PROFILING_TOOLS,
  "get_memory_context", "estimate_memory",
  "get_servicelog_context", "get_scheduler_context", "simulate_scheduler",
  "get_host_context",
]);

async function verifyAutoBinding(bound, context, webGroupId) {
  if (bound.source !== "auto") return null;
  const mcp = context.mcp && typeof context.mcp === "object" ? context.mcp : null;
  if (
    !mcp
    || mcp.status !== "ready"
    || mcp.registered !== true
    || mcp.local_group !== bound.local_group
  ) {
    throw new ToolError(
      "web_group_not_ready",
      "网页工作台尚未完成本地数据源登记；请在网页查看联动状态并补授权或重试后，再查询当前组",
      { web_group_id: webGroupId, hint: "web_workbench_register" },
    );
  }
  let loaded;
  try {
    loaded = await loadGroup(bound.local_group);
  } catch (error) {
    if (error instanceof ToolError && error.code === "missing_group") {
      throw new ToolError(
        "web_group_missing",
        `网页组对应的本机数据组 ${bound.local_group} 不存在；请在网页工作台重新登记该组，或确认 PAE_MCP_DATA_ROOT 指向网页授权的数据根`,
        { web_group_id: webGroupId, local_group: bound.local_group, hint: "web_workbench_register" },
      );
    }
    throw error;
  }
  if (loaded.manifest.web_group_id && loaded.manifest.web_group_id !== webGroupId) {
    throw new ToolError(
      "web_group_mismatch",
      "本机数据组的登记信息属于另一个网页组；请在网页工作台重新登记当前组，避免同名组串数据",
      {
        web_group_id: webGroupId,
        registered_web_group_id: loaded.manifest.web_group_id,
        hint: "web_workbench_register",
      },
    );
  }
  const marker = await readRootMarker(loaded.root);
  const contextRoot = mcp.root_id || null;
  if (marker && marker.root_id && contextRoot && marker.root_id !== contextRoot) {
    throw new ToolError(
      "web_root_mismatch",
      "本机数据根与网页授权并登记的数据根不一致；请在网页重新选择授权根，或把 MCP 的 PAE_MCP_DATA_ROOT 指向网页授权根",
      { web_root_id: contextRoot, mcp_root_id: marker.root_id, hint: "web_authorize_root" },
    );
  }
  if (!marker || !marker.root_id) {
    throw new ToolError(
      "web_root_mismatch",
      "本机数据根缺少网页授权标记；请在网页工作台重新选择并授权同一个本地数据根",
      { web_root_id: contextRoot, hint: "web_authorize_root" },
    );
  }
  if (!contextRoot) {
    throw new ToolError(
      "web_root_mismatch",
      "网页还没有可用的数据根授权；请在网页工作台选择并授权本地数据根后重试",
      { mcp_root_id: marker.root_id, hint: "web_authorize_root" },
    );
  }
  return loaded;
}

export async function injectWebContext(toolName, args) {
  if (!GROUP_BOUND_TOOLS.has(toolName)) return args;
  if (args.group !== undefined) return args;
  const state = await loadWebStateForInjection();
  if (!state || !state.paired || !state.browser_connected || !state.context) return args;
  const context = state.context;
  const webGroupId = state.web_group_id || context.group_id;
  if (!webGroupId) return args;
  const bindings = Array.isArray(state.bindings) ? state.bindings : [];
  const bound = state.binding && state.binding.web_group_id === webGroupId
    ? state.binding
    : bindings.find((item) => item && item.web_group_id === webGroupId);
  if (!bound || !bound.local_group) {
    throw new ToolError(
      "web_group_unbound",
      `网页当前数据组「${context.group_name || webGroupId}」尚未绑定到本机数据组；请在网页工作台完成本地数据根授权并登记数据源（会自动绑定），或调用 bind_web_group，或显式传 group 独立分析本地数据`,
      { web_group_id: webGroupId, web_group_name: context.group_name || null, hint: "bind_web_group" },
    );
  }
  const loaded = await verifyAutoBinding(bound, context, webGroupId);
  const next = { ...args, group: loaded ? loaded.group : bound.local_group };
  if (PROFILING_TOOLS.has(toolName) && context.card && context.selection) {
    next.__webSelection = {
      card: context.card,
      selection: context.selection,
      selection_label: context.selection_label || null,
    };
  }
  return next;
}
