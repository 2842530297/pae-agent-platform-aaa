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
  const server = new Server(
    { name: "pae-mcp", version: "1.0.0" },
    { capabilities: { tools: { listChanged: false } } },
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
