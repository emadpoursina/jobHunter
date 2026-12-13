# Contract: User-scope MCP (Claude)

The tracker process does not have to speak MCP on the socket. A stdio program in `tools/job-collector` (working title `server/agent-mcp.js`) implements MCP over stdin/stdout and forwards to [agent-http.md](./agent-http.md).

## Process

- Runtime: Bun, same package, **no new npm dependency**.
- Env: `JOBHUNTER_TRACKER_URL` (default `http://127.0.0.1:3061`), `JOBHUNTER_AGENT_TOKEN` (Claude’s token; never argv).
- Install: Claude **user-scope** MCP server (not a repo `.mcp.json`), so a session in General has the same four tools.
- Hermes is not registered this phase.

## Methods

| MCP | HTTP |
|-----|------|
| `initialize` / `notifications/initialized` | none |
| `tools/list` | none (static four tools + descriptions from agent-http.md) |
| `tools/call` `list_applications` | `POST /api/agent/list_applications` |
| `tools/call` `get_application` | `POST /api/agent/get_application` |
| `tools/call` `add_application` | `POST /api/agent/add_application` |
| `tools/call` `update_application` | `POST /api/agent/update_application` |

Tool input schemas match the HTTP JSON bodies. Results are the HTTP JSON as MCP tool text/json. HTTP 401/403/400/409 become tool errors with `code` and `error` (409 includes `matches`).

## Unreachable

If connect/refused/timeout: tool error, exact operator-facing sentence:

`Tracker is unreachable. Do not record application status in General, Job Hunter markdown, or memory.`

Do not retry against another store.

## Names

Only: `list_applications`, `get_application`, `add_application`, `update_application`.
