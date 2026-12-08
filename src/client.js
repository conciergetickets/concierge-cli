// Minimal Concierge REST + Tools (MCP) client. Kept in sync by hand with @conciergetickets/sdk.
import { readFileSync } from "node:fs";

export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Client {
  constructor({ apiKey, mcpKey, accountToken, guildId, baseUrl, fetch = globalThis.fetch, maxRetries = 2, timeoutMs = 30000 }) {
    Object.assign(this, { apiKey, mcpKey, accountToken, guildId, baseUrl: baseUrl.replace(/\/+$/, ""), fetch, maxRetries, timeoutMs });
    this.nextId = 1;
  }

  async request(path, { method = "GET", query, body, headers = {} } = {}) {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const h = { "User-Agent": `concierge-cli/${VERSION}`, ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await this.fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) });
      } catch (e) {
        if (attempt >= this.maxRetries) throw new ApiError(`Request failed: ${e.message}`, 0);
        await sleep(500 * 2 ** attempt);
        continue;
      }
      if (res.ok) return res;
      const ra = Number(res.headers.get("retry-after"));
      if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
        await sleep(Number.isFinite(ra) && res.headers.get("retry-after") ? ra * 1000 : 500 * 2 ** attempt);
        continue;
      }
      const data = await readBody(res);
      throw new ApiError(data?.error || (typeof data === "string" && data) || `HTTP ${res.status}`, res.status, data?.code);
    }
  }

  #needGuild() {
    if (!this.guildId) throw new ApiError("No guild ID. Run `concierge login` or pass --guild-id.", 0);
  }

  /** Dashboard route (path relative to /api/v1) authenticated with the account token (cpat_). */
  async dashboard(method, path, { query, body } = {}) {
    if (!this.accountToken) throw new ApiError("No account token. Run `concierge login --account-token cpat_...` or set CONCIERGE_ACCOUNT_TOKEN.", 0);
    const res = await this.request(`/api/v1${path.startsWith("/") ? path : `/${path}`}`, { method, query, body, headers: { Authorization: `Bearer ${this.accountToken}` } });
    return readBody(res);
  }

  async rest(path, opts = {}) {
    this.#needGuild();
    if (!this.apiKey) throw new ApiError("No API key. Run `concierge login` or set CONCIERGE_API_KEY.", 0);
    const res = await this.request(`/api/v1/ext/${encodeURIComponent(this.guildId)}${path}`, { ...opts, headers: { Authorization: `Bearer ${this.apiKey}` } });
    return readBody(res);
  }

  async mcp(method, params, retried = false) {
    if (!this.sessionId) {
      await this.#send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "concierge-cli", version: VERSION } });
      await this.#send("notifications/initialized", undefined, true);
    }
    try {
      return await this.#send(method, params);
    } catch (e) {
      if (!retried && (e.status === 404 || e.status === 400) && /session/i.test(e.message)) {
        this.sessionId = undefined;
        return this.mcp(method, params, true);
      }
      throw e;
    }
  }

  async #send(method, params, notification = false) {
    this.#needGuild();
    if (!this.mcpKey) throw new ApiError("No MCP key. Run `concierge login` or set CONCIERGE_MCP_KEY.", 0);
    const headers = { Authorization: `Bearer ${this.mcpKey}`, Accept: "application/json, text/event-stream" };
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    const body = notification ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", id: this.nextId++, method, params };
    const res = await this.request(`/api/v1/guilds/${encodeURIComponent(this.guildId)}/mcp`, { method: "POST", headers, body });
    this.sessionId = res.headers.get("mcp-session-id") ?? this.sessionId;
    if (notification) return undefined;
    const text = await res.text();
    let msg;
    if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      for (const line of text.split(/\r?\n/)) if (line.startsWith("data:")) try { msg = JSON.parse(line.slice(5)); } catch {}
    } else msg = text ? JSON.parse(text) : undefined;
    if (msg?.error) throw new ApiError(msg.error.message, res.status, msg.error.code);
    return msg?.result;
  }

  async listTools() {
    return (await this.mcp("tools/list", {})).tools;
  }

  async callTool(name, args = {}) {
    const result = await this.mcp("tools/call", { name, arguments: args });
    const text = (result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    if (result?.isError) throw new ApiError(text || `Tool ${name} failed`, 0, "TOOL_ERROR");
    try { return JSON.parse(text); } catch { return text || result; }
  }
}

async function readBody(res) {
  const text = await res.text();
  try { return text ? JSON.parse(text) : undefined; } catch { return text; }
}
