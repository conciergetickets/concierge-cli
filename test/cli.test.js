import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { parse, parsePairs, run } from "../src/cli.js";
import { readConfig, resolveSettings, saveProfile, configPath } from "../src/config.js";
import { sign } from "../src/webhooks.js";

const tmpCfg = () => join(mkdtempSync(join(tmpdir(), "concierge-")), "sub", "config.json");
function io(extra = {}) {
  let out = "", err = "";
  return {
    stdout: { write: (s) => (out += s) }, stderr: { write: (s) => (err += s) },
    env: {}, configPath: tmpCfg(), get out() { return out; }, get err() { return err; }, ...extra,
  };
}
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("--json is an output flag unless followed by an object", () => {
  assert.equal(parse(["tickets", "list", "--json"]).values.json, true);
  const p = parse(["tools", "call", "x", "--json", '{"a":1}']);
  assert.equal(p.values.json, undefined);
  assert.equal(p.values.input, '{"a":1}');
  assert.deepEqual(parse(["tools", "call", "x", "--arg", "a=1", "--arg", "b=hi"]).values.arg, ["a=1", "b=hi"]);
});

test("parsePairs coerces JSON values and rejects junk", () => {
  assert.deepEqual(parsePairs(["n=5", "b=true", "s=hello", "e=a=b", "arr=[1,2]"]), { n: 5, b: true, s: "hello", e: "a=b", arr: [1, 2] });
  assert.throws(() => parsePairs(["nokey"]));
});

test("unknown flag and unknown command exit 2", async () => {
  const a = io();
  assert.equal(await run(["tickets", "list", "--nope"], a), 2);
  const b = io();
  assert.equal(await run(["frobnicate"], b), 2);
  assert.match(b.err, /Unknown command/);
});

test("login writes 0600 config, merges profiles", async () => {
  const a = io();
  assert.equal(await run(["login", "--api-key", "conc_1", "--mcp-key", "m1", "--guild-id", "g1"], a), 0);
  assert.equal(statSync(a.configPath).mode & 0o777, 0o600);
  assert.equal(statSync(join(a.configPath, "..")).mode & 0o777, 0o700);
  await run(["login", "--profile", "work", "--guild-id", "g2"], { ...a, prompt: async () => "" });
  const cfg = readConfig(a.configPath);
  assert.deepEqual(cfg.profiles.default, { apiKey: "conc_1", mcpKey: "m1", guildId: "g1" });
  assert.deepEqual(cfg.profiles.work, { guildId: "g2" });
});

test("settings precedence: flags > env > profile", () => {
  const p = tmpCfg();
  saveProfile("default", { apiKey: "file", guildId: "gf" }, p);
  assert.deepEqual(resolveSettings({}, {}, p), { apiKey: "file", mcpKey: undefined, accountToken: undefined, guildId: "gf", baseUrl: "https://api.conciergetickets.net" });
  assert.equal(resolveSettings({}, { CONCIERGE_API_KEY: "env" }, p).apiKey, "env");
  assert.equal(resolveSettings({ "api-key": "flag" }, { CONCIERGE_API_KEY: "env" }, p).apiKey, "flag");
  assert.equal(configPath({ XDG_CONFIG_HOME: "/x" }), "/x/concierge/config.json");
});

test("tickets list renders a table; --json prints raw", async () => {
  const calls = [];
  const fetch = async (url, init) => (calls.push({ url: String(url), init }), json({ tickets: [{ id: "t1", number: 7, status: "OPEN", username: "jane" }], total: 5 }));
  const env = { CONCIERGE_API_KEY: "conc_k", CONCIERGE_GUILD_ID: "g1", CONCIERGE_BASE_URL: "http://x.test" };
  const a = io({ fetch, env });
  assert.equal(await run(["tickets", "list", "--status", "OPEN", "--user", "u1", "--limit", "1", "--offset", "2"], a), 0);
  assert.equal(calls[0].url, "http://x.test/api/v1/ext/g1/tickets?status=OPEN&userId=u1&limit=1&offset=2");
  assert.match(a.out, /Showing 3-3 of 5 \(next: --offset 3\)/);
  assert.equal(calls[0].init.headers.Authorization, "Bearer conc_k");
  assert.match(a.out, /^ID\s+NUMBER\s+STATUS/);
  assert.match(a.out, /t1\s+7\s+OPEN/);
  const b = io({ fetch, env });
  await run(["tickets", "list", "--json"], b);
  assert.equal(JSON.parse(b.out).tickets[0].id, "t1");
});

test("csat summary shows average, count and distribution", async () => {
  const env = { CONCIERGE_API_KEY: "k", CONCIERGE_GUILD_ID: "g", CONCIERGE_BASE_URL: "http://x.test" };
  let url;
  const a = io({ env, fetch: async (u) => ((url = String(u)), json({ average: 4.5, count: 4, distribution: { "5": 2, "4": 2 } })) });
  assert.equal(await run(["csat"], a), 0);
  assert.equal(url, "http://x.test/api/v1/ext/g/csat");
  assert.match(a.out, /Average rating: 4.50 \(4 responses\)/);
  assert.match(a.out, /5  #+\s+2/);
});

test("tickets update sends --set pairs; API errors exit 1", async () => {
  let body;
  const env = { CONCIERGE_API_KEY: "k", CONCIERGE_GUILD_ID: "g", CONCIERGE_BASE_URL: "http://x.test" };
  const a = io({ env, fetch: async (_, init) => ((body = JSON.parse(init.body)), json({ id: "t1" })) });
  assert.equal(await run(["tickets", "update", "t1", "--set", "priority=HIGH"], a), 0);
  assert.deepEqual(body, { priority: "HIGH" });
  const b = io({ env, fetch: async () => json({ error: "Ticket not found" }, 404) });
  assert.equal(await run(["tickets", "get", "nope"], b), 1);
  assert.match(b.err, /Ticket not found \(HTTP 404\)/);
});

test("tools call does the MCP handshake and parses SSE", async () => {
  const methods = [];
  const fetch = async (_, init) => {
    const m = JSON.parse(init.body);
    methods.push(m.method);
    if (m.method === "initialize") return json({ jsonrpc: "2.0", id: m.id, result: {} }, 200, { "mcp-session-id": "S" });
    if (!m.id) return new Response(null, { status: 202 });
    assert.equal(init.headers["mcp-session-id"], "S");
    const data = JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(m.params.arguments) }] } });
    return new Response(`event: message\ndata: ${data}\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  const a = io({ fetch, env: { CONCIERGE_MCP_KEY: "m", CONCIERGE_GUILD_ID: "g", CONCIERGE_BASE_URL: "http://x.test" } });
  assert.equal(await run(["tools", "call", "add_tag", "--json", '{"ticketId":"t"}', "--arg", "tag=vip", "--json"], a), 0);
  assert.deepEqual(JSON.parse(a.out), { ticketId: "t", tag: "vip" });
  assert.deepEqual(methods, ["initialize", "notifications/initialized", "tools/call"]);
});

test("webhooks verify from file and stdin", async () => {
  const body = JSON.stringify({ event: "test", timestamp: new Date().toISOString(), data: {} });
  const f = join(mkdtempSync(join(tmpdir(), "wh-")), "b.json");
  writeFileSync(f, body);
  const a = io();
  assert.equal(await run(["webhooks", "verify", "--secret", "s", "--signature", sign(body, "s"), "--file", f], a), 0);
  assert.match(a.out, /valid: test/);
  const b = io({ stdin: Readable.from([Buffer.from(body)]) });
  assert.equal(await run(["webhooks", "verify", "--secret", "s", "--signature", sign(body, "wrong")], b), 1);
  assert.match(b.err, /signature mismatch/);
});

test("webhooks listen accepts signed and rejects unsigned requests", async () => {
  let server;
  const ready = new Promise((r) => (server = r));
  const a = io({ onListening: (s) => server(s) });
  const done = run(["webhooks", "listen", "--secret", "s", "--port", "0"], a);
  const s = await ready;
  const url = `http://127.0.0.1:${s.address().port}/`;
  const body = JSON.stringify({ event: "ticket_created", timestamp: new Date().toISOString(), data: { id: "t9" } });
  assert.equal((await fetch(url, { method: "POST", body, headers: { "x-concierge-signature": sign(body, "s") } })).status, 200);
  assert.equal((await fetch(url, { method: "POST", body })).status, 400);
  s.close();
  assert.equal(await done, 0);
  assert.match(a.out, /ticket_created/);
  assert.match(a.out, /"id": "t9"/);
  assert.match(a.err, /rejected POST/);
});

test("account + api use the cpat_ token on dashboard routes", async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url: String(url), init }); return init.method === "DELETE" ? new Response(null, { status: 204 }) : json({ id: "k1", name: "ci", token: "cpat_new" }); };
  const env = { CONCIERGE_ACCOUNT_TOKEN: "cpat_x" };
  const a = io({ env, fetch });
  assert.equal(await run(["account", "me"], a), 0);
  assert.equal(await run(["account", "tokens", "create", "ci"], a), 0);
  assert.match(a.out, /cpat_new/);
  assert.equal(await run(["account", "tokens", "revoke", "k1"], a), 0);
  assert.equal(await run(["api", "patch", "/guilds/9/panels/p1", "--json", '{"x":1}'], a), 0);
  assert.deepEqual(calls.map((c) => `${c.init.method} ${c.url}`), [
    "GET http://api.conciergetickets.net/api/v1/auth/me".replace("http:", "https:"), "POST https://api.conciergetickets.net/api/v1/auth/tokens",
    "DELETE https://api.conciergetickets.net/api/v1/auth/tokens/k1", "PATCH https://api.conciergetickets.net/api/v1/guilds/9/panels/p1"]);
  assert.equal(calls[0].init.headers.Authorization, "Bearer cpat_x");
  assert.equal(calls[3].init.body, '{"x":1}');
  const b = io({ fetch });
  assert.equal(await run(["account", "me"], b), 1);
  assert.match(b.err, /No account token/);
});

test("login accepts --account-token without guild id", async () => {
  const a = io();
  assert.equal(await run(["login", "--account-token", "cpat_1"], { ...a, prompt: async () => "" }), 0);
  assert.deepEqual(readConfig(a.configPath).profiles.default, { accountToken: "cpat_1" });
});
