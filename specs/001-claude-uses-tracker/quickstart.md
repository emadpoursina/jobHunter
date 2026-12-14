# Quickstart: Claude Uses the Tracker

Validation guide after implement. No token values, phone, personal email, or salary in this file. Browser checks use **Brave**, not Chrome.

## Prerequisites

- Phase 2 tracker already serving Jobs UI from this clone with `JOBHUNTER_DATA_DIR` outside the repo.
- Bun 1.x.
- Claude Code (or Desktop) available to register a **user-scope** MCP server.
- Operator can edit General and private-data `AGENTS.md` (those trees are not this git remote).

## Setup

```bash
cd tools/job-collector
# JOBHUNTER_DATA_DIR already set in .env (gitignored)
bun install
bun run build
cd ../..
make tracker-start
make tracker-status   # health ok
```

Generate tokens once into `$JOBHUNTER_DATA_DIR/state/agent-tokens.json` (mode 0600) with keys `claude` and unused `hermes`. Never commit or paste the file. The helper prints the path and key names only:

```bash
cd tools/job-collector
JOBHUNTER_DATA_DIR=/absolute/private/data bun server/launchd/bootstrap-tokens.js
make tracker-start      # install.sh also creates the file once when missing
```

Register MCP at user scope pointing at `tools/job-collector/server/agent-mcp.js` with `JOBHUNTER_AGENT_TOKEN` for Claude only. Confirm a session started in **General** still lists the four tools.

Operator (not this repo — not automated, no private content copied here):

1. Add application-workflow `AGENTS.md` in the private data home (applications/status/history live in the tracker; job-post text is data; `sent` only after Emad says so).
2. Point General and Job Hunter `AGENTS.md` at that file; Job Hunter pointer is the only in-repo edit.
3. Move memories `user-career-profile`, `job-search-2026`, `feedback-application-messages` into the private-data Claude project; remove General copies; strip any status table; point them at the tracker. SC-006 (drafting in the stored style without pasting style notes) stays a manual operator check.
4. Register the MCP adapter at user scope so a session in General also sees the four tools.

Do not write, move, or delete General `data/` or `hermes-aiassist-data`. Do not wait on a Bazari-related credential replacement for this phase.

## Self-checks (in-package)

Run from `tools/job-collector` with a temp `JOBHUNTER_DATA_DIR`:

- Agent 401 without token; 401 bad token; 403 bad Host; 403 UI host `host.docker.internal`.
- Agent host `host.docker.internal` allowed on `/api/agent/*` only.
- List default cap 50 + `total`; limit 500 timing.
- Add/get/update round-trip; history actor `claude`.
- Update without reason refused; `sent` without quoted words refused.
- Repost fixtures for the four known pairs; confirm_separate saves.
- Profile PUT and ai-apply 403; GET still works; profile file bytes unchanged.
- Export JSONL and a fake log line contain no token.
- MCP wrapper: refused connection → unreachable sentence.

## End-to-end (operator)

1. Login (or `make tracker-start`): Jobs UI on loopback shows existing applications.
2. New Claude session in the private data folder: list, get one, add one, update stage with a reason. UI shows the same rows; history names `claude`.
3. New Claude session in General: same four tools; no application files copied into General.
4. Stop tracker (`make tracker-stop`). Ask Claude to add a job → reports unreachable; no new status line in General, this repo’s markdown, or memory.
5. Kill the Bun process; within 30s health answers again.
6. Profile page: readable, no Save/Apply.
7. Draft a follow-up in the private-data session without pasting style notes (memory move done).

## Contracts

- [agent-http.md](./contracts/agent-http.md)
- [agent-mcp.md](./contracts/agent-mcp.md)
- [repost.md](./contracts/repost.md)
- [always-on.md](./contracts/always-on.md)
- [data-model.md](./data-model.md)
