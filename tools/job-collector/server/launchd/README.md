# LaunchAgent (always-on tracker)

The tracker runs as a **user** LaunchAgent, not a system daemon. `RunAtLoad`
starts it at login and `KeepAlive` + `ThrottleInterval` 10 restarts it after a
crash (well inside the 30-second requirement).

## Files

| File | Purpose |
|------|---------|
| `jobhunter-tracker.plist.template` | Template with `__PLACEHOLDER__` values. Never commit a filled copy. |
| `install.sh` | Substitutes the placeholders and installs the user LaunchAgent. |

## Install

`JOBHUNTER_DATA_DIR` must be an absolute path outside this clone (same rule as
the server). The script writes the installed plist to
`~/Library/LaunchAgents/com.jobhunter.tracker.plist` and logs only under
`$JOBHUNTER_DATA_DIR/logs/`.

```bash
cd tools/job-collector
JOBHUNTER_DATA_DIR=/absolute/private/data sh server/launchd/install.sh
```

From the repo root the Makefile wraps this:

```bash
make tracker-start    # installs the plist if missing, then starts
make tracker-status   # launchd state + health check
make tracker-stop     # bootout (port 3061 free)
make tracker-logs     # tail the data-dir logs
```

`make jc-start` / `make jc-stop` stay foreground/dev only; they are not the
login path.

## Constraints

- The plist intentionally contains placeholders, not an operator home layout.
- No token values in the plist, install output, or logs.
- The server still binds `127.0.0.1`; the LaunchAgent does not widen access.
