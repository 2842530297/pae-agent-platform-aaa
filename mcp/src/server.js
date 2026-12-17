import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { errorResult, safeErrorMessage, ToolError } from "./errors.js";
import { validateArgs } from "./validate.js";
import { TOOLS } from "./tools/definitions.js";
import { HANDLERS } from "./tools/handlers.js";
import { validateStartupConfig } from "./config.js";
import { injectWebContext } from "./lib/web-context.js";

const toolByName = new Map(TOOLS.map((tool) => [tool.name, tool]));

function logError(context, error) {
  const code = error instanceof ToolError ? error.code : "internal_error";
  process.stderr.write(`pae-mcp error context=${context} code=${code} message=${safeErrorMessage(error)}\n`);
}

export async function callTool(name, rawArgs) {
  const tool = toolByName.get(name);
  if (!tool) {
    const error = new ToolError("unknown_tool", `未知工具：${name}`);
    return { isError: true, ...errorResult(error) };
  }
  try {
    const args = await injectWebContext(name, validateArgs(tool.inputSchema, rawArgs));
    const handler = HANDLERS[name];
    if (!handler) throw new ToolError("not_implemented", `工具 ${name} 尚未实现`);
    const result = await handler(args);
    return { isError: false, result };
  } catch (error) {
    logError(name, error);
    const mapped = errorResult(error);
    if (!(error instanceof ToolError)) {
      mapped.result.error.message = safeErrorMessage(error);
    }
    return { isError: true, ...mapped };
  }
}

function toCallResult(outcome) {
  const payload = outcome.result;
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(outcome.isError ? { isError: true } : {}),
  };
}

export function createServer() {
  const instructions =
    "PAE 平台 MCP。涉及「当前 / 指代」网页内容时，先调用 get_web_context 获取配对状态与当前页面，再按需 activate_skill(id) / read_skill_file 后调用对应领域工具。"
    + "问「数据组里有什么 / 挂了哪些文件」时调用 get_workbench_mounts（即使数据根未登记，只要网页持有挂载信息就能返回清单与本地登记状态）。"
    + "试算与正式应用分离：simulate_scheduler / estimate_memory 只做本地 what-if、不改网页表单；"
    + "要让网页写入准确值并重新仿真，用 apply_scheduler_params / apply_memory_params，回执含实际应用值、done、preempts 与带单位 s 的 TTFT/TPOT 均值及 p50/p90/p99 尾延迟。"
    + "显存估算（estimate_memory）的 concurrency 区：effective 是受 KV 容量与 max_num_seqs 共同约束的有效并发，memory 是按 KV 容量可达的并发，"
    + "max_num_seqs 是配置的服务端批宽上限；concurrency.vllm / max_model_len_vllm 只是 vLLM 参考口径，不是有效上限。"
    + "未配对时先提示配对；只有显式传入 group 或计算参数时才脱离当前网页独立分析，避免静默默认本地数据。";
  const server = new Server(
    { name: "pae-mcp", version: "1.0.0" },
    { capabilities: { tools: { listChanged: false } }, instructions },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params || {};
    const outcome = await callTool(name, args);
    return toCallResult(outcome);
  });
  return server;
}

export async function runServer() {
  validateStartupConfig();
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`pae-mcp 已启动 stdio 服务 tools=${TOOLS.length}\n`);
  return server;
}
