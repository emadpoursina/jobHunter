# Contract: Always-on tracker

## Behaviour

| Event | Result |
|-------|--------|
| User logs in | LaunchAgent `RunAtLoad` has started the tracker; `GET /api/health` is `{ "ok": true }` without a manual start |
| Process crash | `KeepAlive` + `ThrottleInterval` 10 → answering again within 30 seconds |
| Crash loop | Keep restarting; `tracker-status` reports not healthy; logs readable |

## Commands (repo root)

| Command | Action |
|---------|--------|
| `make tracker-start` | bootstrap/load the user LaunchAgent (install plist if missing) |
| `make tracker-stop` | bootout/unload; process not listening on 3061 |
| `make tracker-status` | print loaded/not + health curl outcome |
| `make tracker-logs` | tail `$JOBHUNTER_DATA_DIR/logs/` (stdout/stderr) |

Foreground `make jc-start` / `jc-stop` remain for development and must not be the login path.

## Plist constraints

- User LaunchAgent (not a system daemon).
- `ProgramArguments`: Bun + `tools/job-collector/server/index.js` (absolute paths).
- Environment includes `JOBHUNTER_DATA_DIR` (absolute, outside this clone).
- Logs only under the data dir. Do not write tokens to logs.
- Plist may live in the repo as a **template** with placeholders; installed copy under `~/Library/LaunchAgents/` is local.

Do not commit filled paths that reveal the operator’s home layout if that is considered private; prefer env substitution at install time.
