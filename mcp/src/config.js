function pendingFlagValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index >= 0 && argv[index + 1] && !argv[index + 1].startsWith("--")) return argv[index + 1];
  const joined = argv.find((item) => item.startsWith(`${flag}=`));
  return joined ? joined.slice(flag.length + 1) : "";
}

function argValue(name) {
  const argv = process.argv.slice(2);
  return String(pendingFlagValue(argv, `--${name}`) || "").trim();
}

export function communityConfig() {
  const url = String(process.env.PAE_MCP_COMMUNITY_URL || "").trim() || argValue("community-url");
  const snapshot = String(process.env.PAE_MCP_COMMUNITY_SNAPSHOT || "").trim() || argValue("community-snapshot");
  return { url, snapshot };
}

function validateHttpUrl(value, envName) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${envName} 不是合法的 URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${envName} 只支持 http/https`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function webLinkConfig() {
  const url = String(process.env.PAE_MCP_WEB_URL || "").trim() || argValue("web-url");
  const pairCode = String(process.env.PAE_MCP_WEB_PAIR_CODE || "").trim() || argValue("web-pair-code");
  return { url, pairCode };
}

export function validateStartupConfig() {
  const { url } = communityConfig();
  if (url) validateHttpUrl(url, "PAE_MCP_COMMUNITY_URL");
  const web = webLinkConfig();
  if (web.url) validateHttpUrl(web.url, "PAE_MCP_WEB_URL");
  else if (web.pairCode) throw new Error("配置了 PAE_MCP_WEB_PAIR_CODE 时必须同时配置 PAE_MCP_WEB_URL");
}
