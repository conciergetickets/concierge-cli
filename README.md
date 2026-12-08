# @conciergetickets/cli

Command line for [Concierge](https://conciergetickets.net): manage tickets, the knowledge base and analytics, run any of the 208 Tools API operations, and test webhooks locally. No runtime dependencies, Node 18.3+.

## Install

```sh
npm install -g @conciergetickets/cli
concierge --help
```

## Auth

```sh
concierge login                       # prompts for REST API key, MCP key, guild ID
concierge login --profile work --guild-id 123 --api-key conc_... --mcp-key ...
concierge --profile work tickets list
```

- REST API key (`conc_...`): Dashboard → Settings → API Keys. Used by tickets, kb, analytics, csat, customers.
- MCP key: Dashboard → panel → MCP / AI agents. Used by `tools`.

Keys are stored in `~/.config/concierge/config.json` (or `$XDG_CONFIG_HOME/concierge/config.json`, or `$CONCIERGE_CONFIG`) with mode 0600. Precedence: flags (`--api-key`, `--mcp-key`, `--guild-id`, `--base-url`) > env (`CONCIERGE_API_KEY`, `CONCIERGE_MCP_KEY`, `CONCIERGE_GUILD_ID`, `CONCIERGE_BASE_URL`, `CONCIERGE_PROFILE`) > profile.

## Account token (full account access)

An account token (`cpat_...`) acts as you on every dashboard route across all servers you manage. It is only used by `account` and `api`; the other commands keep using the REST/MCP keys.

```sh
concierge login --account-token cpat_...
concierge account me
concierge account guilds
concierge account tokens create ci        # prints the token once
concierge account tokens list
concierge account tokens revoke <id>
concierge api GET /guilds/123/panels      # any /api/v1 dashboard route
concierge api PATCH /guilds/123/panels/p1 --json '{"name":"Support"}'
```

## Commands

| Command | Notes |
| --- | --- |
| `tickets list` | `--status --agent --user --limit --offset`; shows `x-y of total` and the next offset |
| `tickets search <query>` | `--limit` |
| `tickets get <id>` | |
| `tickets update <id>` | `--set key=value` (repeatable) or `--json '{...}'` |
| `kb list` / `kb create --title --content [--tags a,b]` / `kb delete <id>` | |
| `analytics [summary\|peak-hours\|export]` | `--days`, `--format csv\|json` for export |
| `csat [summary\|responses]` | summary: average, count, rating distribution; responses: `--limit`, `--min-rating` |
| `customers get <discordUserId>` | |
| `tools list [--search text]` | |
| `tools describe <name>` | argument names, types, required |
| `tools call <name>` | `--arg k=v` (values parsed as JSON when possible) and/or `--json '{...}'` |
| `webhooks verify` | `--secret --signature [--file]` (stdin otherwise), `--tolerance` seconds |
| `webhooks listen` | `--secret [--port 8787] [--tolerance 300]`: verifies and pretty-prints each event, 400 on bad signature |

Output is a table by default; add `--json` to any command for raw JSON. (`--json` followed by a `{...}` value is input, not the output flag.)

See [examples/](examples/README.md).

## Errors and retries

API errors print `error: <message> (HTTP <status>)` to stderr and exit 1; usage errors exit 2. 429, 5xx and network failures are retried twice with backoff, honouring `Retry-After`. Expired MCP sessions are re-created automatically.

## Webhook signatures

Concierge signs the raw body with HMAC-SHA256 (`X-Concierge-Signature`, hex). There is no timestamp in the signature, so the CLI also rejects bodies whose `timestamp` is more than `--tolerance` seconds (default 300, `0` disables) from now.

## Development

```sh
npm test   # node:test, mocked HTTP, temp config dirs
```

## License

MIT
