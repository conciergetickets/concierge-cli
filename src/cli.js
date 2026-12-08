import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { Client, VERSION } from "./client.js";
import { configPath, resolveSettings, saveProfile } from "./config.js";
import { render } from "./output.js";
import { verify } from "./webhooks.js";

export const HELP = `concierge ${VERSION} - command line for Concierge (https://conciergetickets.net)

Usage: concierge <command> [options]

  login                         Save API key, MCP key, account token and guild ID (--profile NAME)
  tickets list                  [--status S] [--agent ID] [--user ID] [--limit N] [--offset N]
  tickets search <query>        [--limit N]
  tickets get <id>
  tickets update <id>           --set key=value ... | --json '{...}'
  kb list | kb create --title T --content C [--tags a,b] | kb delete <id>
  analytics [summary|peak-hours|export]  [--days N] [--format csv|json]
  csat [summary|responses]      [--limit N] [--min-rating N]
  customers get <discordUserId>
  tools list [--search TEXT]
  tools describe <name>
  tools call <name>             --arg k=v ... | --json '{...}'
  account me | guilds           Account token (cpat_) info
  account tokens list | create <name> | revoke <id>
  api <METHOD> <path>           Raw dashboard call with the account token; path relative to /api/v1
                                (e.g. /guilds/123/panels)  [--json '{...}'] [--arg k=v query]
  webhooks verify               --secret S --signature SIG [--file F] (reads stdin otherwise)
  webhooks listen               --secret S [--port 8787] [--tolerance 300]

Global: --json (raw JSON output)  --profile NAME  --api-key  --mcp-key  --account-token  --guild-id  --base-url
Env: CONCIERGE_API_KEY CONCIERGE_MCP_KEY CONCIERGE_ACCOUNT_TOKEN CONCIERGE_GUILD_ID CONCIERGE_BASE_URL CONCIERGE_PROFILE
Config: ${configPath()}`;

const OPTIONS = {
  json: { type: "boolean" }, input: { type: "string" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
  profile: { type: "string" }, "api-key": { type: "string" }, "mcp-key": { type: "string" }, "account-token": { type: "string" }, "guild-id": { type: "string" }, "base-url": { type: "string" },
  status: { type: "string" }, agent: { type: "string" }, user: { type: "string" }, offset: { type: "string" }, priority: { type: "string" }, limit: { type: "string" }, days: { type: "string" },
  format: { type: "string" }, "min-rating": { type: "string" }, title: { type: "string" }, content: { type: "string" }, tags: { type: "string" },
  set: { type: "string", multiple: true }, arg: { type: "string", multiple: true }, search: { type: "string" },
  secret: { type: "string" }, signature: { type: "string" }, file: { type: "string" }, port: { type: "string" }, tolerance: { type: "string" },
};

export class UsageError extends Error {}

/** `--json` is the output flag, except `--json '{...}'` which supplies an input object. */
export function parse(argv) {
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json" && /^\s*[[{]/.test(argv[i + 1] ?? "")) args.push("--input", argv[++i]);
    else args.push(argv[i]);
  }
  try {
    return parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
}

/** Parse k=v pairs; values are JSON when they parse (numbers, booleans, arrays), else strings. */
export function parsePairs(pairs = []) {
  const out = {};
  for (const p of pairs) {
    const i = p.indexOf("=");
    if (i < 1) throw new UsageError(`Expected key=value, got "${p}"`);
    const v = p.slice(i + 1);
    try { out[p.slice(0, i)] = JSON.parse(v); } catch { out[p.slice(0, i)] = v; }
  }
  return out;
}

function inputObject(values, pairsKey) {
  let obj = {};
  if (values.input) {
    try { obj = JSON.parse(values.input); } catch { throw new UsageError("--json value is not valid JSON"); }
  }
  return { ...obj, ...parsePairs(values[pairsKey]) };
}

const num = (v) => (v === undefined ? undefined : Number(v));
const need = (v, what) => { if (!v) throw new UsageError(`Missing ${what}`); return v; };
const readStdin = async (stdin) => { const c = []; for await (const x of stdin) c.push(x); return Buffer.concat(c); };

export async function run(argv, io = {}) {
  const { stdout = process.stdout, stderr = process.stderr, env = process.env, stdin = process.stdin, fetch = globalThis.fetch } = io;
  const out = (s) => stdout.write(s + "\n");
  let values, positionals;
  try {
    ({ values, positionals } = parse(argv));
  } catch (e) {
    stderr.write(`error: ${e.message}\n`);
    return 2;
  }
  const [cmd, sub, ...rest] = positionals;
  if (values.version) return out(VERSION), 0;
  if (!cmd || values.help || cmd === "help") return out(HELP), 0;

  const cfgFile = io.configPath ?? configPath(env);
  const settings = resolveSettings(values, env, cfgFile);
  const client = new Client({ ...settings, fetch });
  const print = (data, columns) => out(values.json ? JSON.stringify(data, null, 2) : render(data, columns));

  try {
    if (cmd === "api") {
      let body;
      if (values.input) try { body = JSON.parse(values.input); } catch { throw new UsageError("--json value is not valid JSON"); }
      const data = await client.dashboard(need(sub, "METHOD").toUpperCase(), need(rest[0], "path"), { body, query: parsePairs(values.arg) });
      return data === undefined ? 0 : (typeof data === "string" ? out(data) : out(JSON.stringify(data, null, 2)), 0);
    }
    switch (`${cmd} ${sub ?? ""}`.trim()) {
      case "login": {
        const ask = io.prompt ?? (async (q) => { const rl = createInterface({ input: stdin, output: stderr }); try { return (await rl.question(q)).trim(); } finally { rl.close(); } });
        const v = {
          apiKey: values["api-key"] ?? (await ask("REST API key (conc_..., blank to skip): ")),
          mcpKey: values["mcp-key"] ?? (await ask("MCP key (blank to skip): ")),
          // Only prompt when fully interactive, so existing scripted `login --api-key ...` calls don't block.
          accountToken: values["account-token"] ?? (values["api-key"] || values["mcp-key"] || values["guild-id"] ? undefined : await ask("Account token (cpat_..., blank to skip): ")),
          guildId: values["guild-id"] ?? (values["account-token"] ? undefined : await ask("Discord server (guild) ID (blank to skip with an account token): ")),
          baseUrl: values["base-url"],
        };
        const name = values.profile || "default";
        const saved = saveProfile(name, v, cfgFile);
        if (!saved.guildId && !saved.accountToken) throw new UsageError("A guild ID (or an account token) is required");
        out(`Saved profile "${name}" to ${cfgFile}`);
        return 0;
      }
      case "tickets list": {
        const page = await client.rest("/tickets", { query: { status: values.status, agentId: values.agent, userId: values.user, limit: num(values.limit), offset: num(values.offset) } });
        if (values.json) return print(page), 0;
        out(render(page.tickets, TICKET_COLS));
        const from = num(values.offset) ?? 0;
        if (page.tickets.length) out(`\nShowing ${from + 1}-${from + page.tickets.length} of ${page.total}${from + page.tickets.length < page.total ? ` (next: --offset ${from + page.tickets.length})` : ""}`);
        return 0;
      }
      case "tickets search":
        return print(await client.rest("/tickets/search", { query: { q: need(rest.join(" "), "search query"), limit: num(values.limit) } }), TICKET_COLS), 0;
      case "tickets get":
        return print(await client.rest(`/tickets/${encodeURIComponent(need(rest[0], "ticket id"))}`)), 0;
      case "tickets update": {
        const body = inputObject(values, "set");
        if (!Object.keys(body).length) throw new UsageError("Nothing to update: pass --set key=value or --json '{...}'");
        return print(await client.rest(`/tickets/${encodeURIComponent(need(rest[0], "ticket id"))}`, { method: "PATCH", body })), 0;
      }
      case "kb list":
        return print(await client.rest("/kb"), ["id", "title", "status", "updatedAt"]), 0;
      case "kb create": {
        const body = { ...inputObject(values, "set") };
        if (values.title) body.title = values.title;
        if (values.content) body.content = values.content;
        if (values.tags) body.tags = values.tags.split(",").map((t) => t.trim()).filter(Boolean);
        need(body.title, "--title");
        need(body.content, "--content");
        return print(await client.rest("/kb", { method: "POST", body })), 0;
      }
      case "kb delete":
        await client.rest(`/kb/${encodeURIComponent(need(rest[0], "article id"))}`, { method: "DELETE" });
        return values.json ? print({ deleted: rest[0] }) : out(`Deleted ${rest[0]}`), 0;
      case "analytics":
      case "analytics summary":
        return print(await client.rest("/analytics", { query: { days: num(values.days) } })), 0;
      case "analytics peak-hours":
        return print(await client.rest("/analytics/peak-hours", { query: { days: num(values.days) } })), 0;
      case "analytics export": {
        const data = await client.rest("/analytics/export", { query: { days: num(values.days), format: values.format } });
        return typeof data === "string" ? out(data) : print(data), 0;
      }
      case "csat":
      case "csat summary":
      {
        const c = await client.rest("/csat");
        if (values.json) return print(c), 0;
        out(`Average rating: ${c.count ? Number(c.average).toFixed(2) : "n/a"} (${c.count} responses)`);
        const max = Math.max(1, ...Object.values(c.distribution ?? {}));
        for (const r of Object.keys(c.distribution ?? {}).sort((a, b) => b - a)) out(`  ${r}  ${"#".repeat(Math.round((c.distribution[r] / max) * 30)).padEnd(30)} ${c.distribution[r]}`);
        return 0;
      }
      case "csat responses":
        return print(await client.rest("/csat/responses", { query: { limit: num(values.limit), minRating: num(values["min-rating"]) } })), 0;
      case "customers get":
        return print(await client.rest(`/customers/${encodeURIComponent(need(rest[0], "Discord user id"))}`)), 0;
      case "tools list": {
        let tools = await client.listTools();
        if (values.search) {
          const s = values.search.toLowerCase();
          tools = tools.filter((t) => t.name.toLowerCase().includes(s) || (t.description ?? "").toLowerCase().includes(s));
        }
        return print(values.json ? tools : tools.map((t) => ({ name: t.name, description: t.description })), ["name", "description"]), 0;
      }
      case "tools describe": {
        const name = need(rest[0], "tool name");
        const tool = (await client.listTools()).find((t) => t.name === name);
        if (!tool) throw new UsageError(`Unknown tool "${name}". Try: concierge tools list --search ${name}`);
        if (values.json) return print(tool), 0;
        out(`${tool.name}\n  ${tool.description ?? ""}\n\nArguments:`);
        const req = new Set(tool.inputSchema?.required ?? []);
        const props = Object.entries(tool.inputSchema?.properties ?? {});
        if (!props.length) out("  (none)");
        for (const [k, s] of props) out(`  ${k}${req.has(k) ? " (required)" : ""}: ${s.enum ? s.enum.join("|") : s.type ?? "any"}${s.description ? ` - ${s.description}` : ""}`);
        return 0;
      }
      case "tools call":
        return print(await client.callTool(need(rest[0], "tool name"), inputObject(values, "arg"))), 0;
      case "account me":
        return print(await client.dashboard("GET", "/auth/me")), 0;
      case "account guilds":
        return print(await client.dashboard("GET", "/auth/guilds"), ["id", "name"]), 0;
      case "account tokens": {
        const [action, arg] = rest;
        if (action === "list") return print(await client.dashboard("GET", "/auth/tokens"), ["id", "name", "prefix", "createdAt", "lastUsedAt"]), 0;
        if (action === "create") {
          const t = await client.dashboard("POST", "/auth/tokens", { body: { name: need(arg, "token name") } });
          return values.json ? print(t) : out(`Created ${t.name} (${t.id}). Token (shown once):\n${t.token}`), 0;
        }
        if (action === "revoke") {
          await client.dashboard("DELETE", `/auth/tokens/${encodeURIComponent(need(arg, "token id"))}`);
          return values.json ? print({ revoked: arg }) : out(`Revoked ${arg}`), 0;
        }
        throw new UsageError("Usage: concierge account tokens list | create <name> | revoke <id>");
      }
      case "webhooks verify": {
        const raw = values.file ? readFileSync(values.file) : await readStdin(stdin);
        const event = verify(raw, need(values.signature, "--signature"), need(values.secret ?? env.CONCIERGE_WEBHOOK_SECRET, "--secret"), { toleranceSec: num(values.tolerance) ?? 300 });
        return values.json ? print(event) : out(`valid: ${event.event} at ${event.timestamp}`), 0;
      }
      case "webhooks listen":
        return await listen({ secret: need(values.secret ?? env.CONCIERGE_WEBHOOK_SECRET, "--secret"), port: num(values.port) ?? 8787, tolerance: num(values.tolerance) ?? 300, json: values.json, out, stderr, onListening: io.onListening });
      default:
        throw new UsageError(`Unknown command "${positionals.join(" ")}". Run concierge --help`);
    }
  } catch (e) {
    stderr.write(`error: ${e.message}${e.status ? ` (HTTP ${e.status})` : ""}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}

const TICKET_COLS = ["id", "number", "status", "priority", "username", "agentId", "createdAt"];

/** Local receiver: verifies each POST and pretty-prints it. Resolves when the server closes. */
function listen({ secret, port, tolerance, json, out, stderr, onListening }) {
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks);
      try {
        const event = verify(raw, req.headers["x-concierge-signature"], secret, { toleranceSec: tolerance });
        res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
        out(json ? JSON.stringify(event) : `\n[${new Date().toISOString()}] ${event.event} (sent ${event.timestamp})\n${JSON.stringify(event.data, null, 2)}`);
      } catch (e) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: e.message }));
        stderr.write(`rejected ${req.method} ${req.url}: ${e.message}\n`);
      }
    });
    server.on("error", reject);
    server.on("close", () => resolve(0));
    server.listen(port, () => {
      stderr.write(`Listening for Concierge webhooks on http://localhost:${server.address().port} (Ctrl+C to stop)\n`);
      onListening?.(server);
    });
  });
}
