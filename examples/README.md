# Examples

```sh
# one-time setup (writes ~/.config/concierge/config.json, mode 0600)
concierge login --guild-id 123456789012345678 --api-key conc_... --mcp-key ...

# a second server under its own profile
concierge login --profile staging --guild-id 987...

# open urgent tickets as a table, or JSON for jq
concierge tickets list --status OPEN --limit 20 --offset 20
concierge tickets list --json | jq '.tickets[].id'

# close a ticket
concierge tickets update <ticketId> --set status=CLOSED

# find and run a tool
concierge tools list --search tag
concierge tools describe add_tag
concierge tools call add_tag --arg ticketId=<uuid> --arg tag=vip
concierge tools call list_tickets --json '{"limit": 5}'

# test webhooks locally (expose with e.g. a tunnel, then point the dashboard webhook at it)
concierge webhooks listen --port 8787 --secret "$CONCIERGE_WEBHOOK_SECRET"

# check a captured payload
concierge webhooks verify --secret "$SECRET" --signature <hex> --file body.json
```
