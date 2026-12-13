# Implementation Plan: Claude Uses the Tracker

**Branch**: `claude-application-tracker` | **Date**: 2026-12-13 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-claude-uses-tracker/spec.md`

**Note**: This template is filled in by the `/speckit.plan` command; its definition describes the execution workflow.

## Summary

Phase 3 lets Claude, in a new session (private data folder or General), list/read/add/update the same applications as the Jobs UI without Hermes. Approach: extend `tools/job-collector` with token-gated `/api/agent` routes that reuse Phase 2 validation, history, and SQLite; a user-scope stdio MCP wrapper; likely-repost detection; read-only Hermes profile; and a user LaunchAgent so the tracker is up after login and after a crash. Application files stay in `JOBHUNTER_DATA_DIR`. This public clone gets code plus a short `AGENTS.md` pointer; do not commit the private PRD, phase plan, or tokens.

## Technical Context

**Language/Version**: JavaScript (ESM) on Bun 1.x — same as job-collector.

**Primary Dependencies**: Existing Express 5, Bun SQLite, React 18 SPA. No new npm packages. Stdio MCP implemented in-repo. macOS `launchd` for keep-alive.

**Storage**: Existing SQLite `jobs` + `application_changes` under `JOBHUNTER_DATA_DIR`. Tokens in `$JOBHUNTER_DATA_DIR/state/agent-tokens.json` (not git). Application folders on that same disk.

**Testing**: Existing `*.self-check.js` pattern (assert + temp data dir). New self-checks for agent auth, list caps, reasons, repost fixtures, profile 403, MCP unreachable, launchd helpers where scriptable. Brave for any later UI pass.

**Target Platform**: This Mac, loopback tracker (`127.0.0.1:3061`), Claude user-scope MCP, user LaunchAgent.

**Project Type**: Local web app (Bun API + built SPA) plus stdio MCP client adapter.

**Performance Goals**: `list_applications` with `limit` 500 completes in under one second on this Mac (SC-009).

**Constraints**: Loopback UI; agent Host may add `host.docker.internal` only. Tokens never in git, export, logs, specs, or reports. No phone, personal email, or salary in artifacts. No writes to Hermes-owned profile or General `data/` / `hermes-aiassist-data`. Bind remains `127.0.0.1`. Do not wait on Bazari credential replacement.

**Scale/Scope**: Four agent tools; imported applications plus new adds; three `AGENTS.md` trees (only this clone is in git); one LaunchAgent; profile page read-only.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Pre-research | Post-design |
|-----------|--------------|-------------|
| I. One identity, human send | Pass — no send-message tool; tracker does not auto-send applications | Pass — contracts offer only list/get/add/update |
| II. Phased workflow, one mode per session | Tension — tools work from any folder | Pass with mitigation — public `AGENTS.md` points at private-data workflow; phase folders unchanged; status source is the tracker (Operate), not a second markdown funnel |
| III. Privacy by default | Pass — no PII/tokens in spec artifacts; data dir outside repo | Pass — token file in data dir; export unchanged; fixtures without personal addresses |
| IV. Smallest local change | Pass if we extend job-collector only | Pass — no second service, no MCP SDK, reuse `validateApplicationFields` / history / folder walk |
| V. Evidence over claims | N/A | N/A |
| No private PRD/phase plan in this repo | Pass | Pass — operator AGENTS/memory steps in quickstart only |
| Do not rewrite git history / no unsolicited push | Pass | Pass |

**Gate:** PASS. Principle II is documented, not a spec override of constitution: session folder may vary; artifacts and status still live in the existing Operate tracker.

## Project Structure

### Documentation (this feature)

```text
specs/001-claude-uses-tracker/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── agent-http.md
│   ├── agent-mcp.md
│   ├── repost.md
│   └── always-on.md
└── tasks.md             # next stage — not created here
```

### Source Code (repository root)

```text
tools/job-collector/
├── server/
│   ├── index.js                 # mount agent router before catch-all; keep bind 127.0.0.1
│   ├── local-access.js          # UI hosts unchanged
│   ├── agent-access.js          # NEW: token + agent hosts
│   ├── agent-tokens.js          # NEW: load/compare secrets from data dir
│   ├── likely-repost.js         # NEW
│   ├── agent-mcp.js             # NEW: stdio MCP
│   ├── history.js               # reuse create/update
│   ├── validate-application.js  # reuse
│   ├── routes/jobs.js           # UI only
│   ├── routes/profile.js        # refuse writes
│   ├── routes/agent.js          # NEW: four POSTs
│   └── launchd/                 # NEW: plist template + install helper
├── frontend/src/pages/ProfileEditor.jsx  # read-only chrome
└── Makefile (repo root)         # tracker-start|stop|status|logs

AGENTS.md                        # short pointer to private-data workflow
```

**Out of this git tree (operator):** private-data `AGENTS.md`, General `AGENTS.md`, Claude user MCP config, LaunchAgent install, memory move.

**Structure Decision:** Single existing package `tools/job-collector`. No Option 2/3 split. MCP is a sibling entrypoint, not a second app.

## Complexity Tracking

> **Fill ONLY if Constitution Check has violations that must be justified**

None. Principle II tension is mitigated without a constitution exception.

## Phase 0 & 1 outputs

- Research: [research.md](./research.md)
- Data model: [data-model.md](./data-model.md)
- Contracts: [contracts/](./contracts/)
- Validation: [quickstart.md](./quickstart.md)

## Implementation sketch (for tasks stage)

1. Agent host/token middleware + four routes sharing jobs validation/history.
2. `likely-repost` + folder create on successful add.
3. Reason + quoted-`sent` rules on agent update only.
4. List filters/limit/count + document projection on get.
5. Profile HTTP 403 + UI hide Save/Apply.
6. Stdio MCP + user-scope install notes in README/quickstart.
7. LaunchAgent template + Makefile four commands.
8. Public `AGENTS.md` pointer; logging redaction; self-checks covering SC-001–SC-010 except operator-only memory/style (SC-006) which is a manual check.

Do not implement in this planning stage. Do not write `tasks.md` here.
