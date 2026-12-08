import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function configPath(env = process.env) {
  if (env.CONCIERGE_CONFIG) return env.CONCIERGE_CONFIG;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "concierge", "config.json");
}

/** @returns {{ profiles: Record<string, Record<string,string>> }} */
export function readConfig(path = configPath()) {
  if (!existsSync(path)) return { profiles: {} };
  const cfg = JSON.parse(readFileSync(path, "utf8"));
  return { ...cfg, profiles: cfg.profiles ?? {} };
}

export function saveProfile(name, values, path = configPath()) {
  const cfg = readConfig(path);
  cfg.profiles[name] = { ...cfg.profiles[name], ...Object.fromEntries(Object.entries(values).filter(([, v]) => v)) };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600); // writeFileSync's mode only applies on create
  return cfg.profiles[name];
}

/** flags > env > profile > defaults */
export function resolveSettings(flags, env = process.env, path = configPath()) {
  const profile = readConfig(path).profiles[flags.profile || env.CONCIERGE_PROFILE || "default"] ?? {};
  return {
    apiKey: flags["api-key"] || env.CONCIERGE_API_KEY || profile.apiKey,
    mcpKey: flags["mcp-key"] || env.CONCIERGE_MCP_KEY || profile.mcpKey,
    accountToken: flags["account-token"] || env.CONCIERGE_ACCOUNT_TOKEN || profile.accountToken,
    guildId: flags["guild-id"] || env.CONCIERGE_GUILD_ID || profile.guildId,
    baseUrl: flags["base-url"] || env.CONCIERGE_BASE_URL || profile.baseUrl || "https://api.conciergetickets.net",
  };
}
