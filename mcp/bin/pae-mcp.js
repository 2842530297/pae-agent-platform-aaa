#!/usr/bin/env node
import { runServer } from "../src/server.js";

runServer().catch((error) => {
  const message = error && error.message ? error.message : String(error);
  process.stderr.write(`pae-mcp 启动失败：${message}\n`);
  process.exit(1);
});
