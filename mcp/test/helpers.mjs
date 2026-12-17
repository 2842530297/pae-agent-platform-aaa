import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MCP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BIN = path.join(MCP_ROOT, "bin", "pae-mcp.js");

export async function connectServer({ env = {} } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN],
    env: {
      ...process.env,
      PAE_MCP_DATA_ROOT: "",
      PAE_MCP_GROUP: "",
      PAE_MCP_WEB_URL: "",
      PAE_MCP_WEB_PAIR_CODE: "",
      ...env,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "pae-mcp-test", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport };
}

export async function callTool(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  return { result, text, data: result.structuredContent };
}

export function assertNoAbsolutePath(value, label) {
  const text = JSON.stringify(value);
  if (/[A-Za-z]:\\\\|\/Users\/|\/home\/|C:\\\\/.test(text)) {
    throw new Error(`${label} 回包泄漏了绝对路径: ${text.slice(0, 200)}`);
  }
}
