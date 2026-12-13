# Research: Claude Uses the Tracker

All Technical Context items that would have been NEEDS CLARIFICATION are resolved here. No private PRD, phase plan, phone, personal email, salary, or token values.

## Agent transport (how Claude calls the four tools)

**Decision:** Keep one Express app on `127.0.0.1:3061`. Add `/api/agent/*` JSON routes for the four tools. Add a small Bun **stdio MCP** process in this package that calls those routes. Register that MCP server at **user scope** (not a per-folder `.mcp.json`) so tools work from the private data folder, General, and this clone.

**Rationale:** The spec names four tools and a token-gated agent endpoint. Phase 2 already has Express + loopback. Claude Code/Desktop speak MCP; a stdio wrapper is the smallest way to make tools appear in a new session without a new service. User-scope MCP matches FR-019.

**Alternatives considered:**
- Streamable HTTP MCP on the tracker only — extra protocol surface; Docker/Hermes is Phase 6.
- `@modelcontextprotocol/sdk` — new dependency; MCP initialize/tools/call is small enough to implement with Bun stdio.
- Per-folder MCP config — would fail General sessions (FR-019).
- Teaching Claude to `curl` via AGENTS.md only — not a tool; new sessions would miss it.

## Token storage and history actors

**Decision:** Store agent tokens only under the private data home, file `state/agent-tokens.json` (mode `0600`), mapping actor id → secret (`claude` required this phase; `hermes` slot reserved, unused). Agent requests send `Authorization: Bearer <token>`. Timing-safe compare. History `actor` is the matching key (`claude` / `hermes`). Invalid or missing token → **401** with `{ error, code: "UNAUTHORIZED" }` and no application fields.

**Rationale:** CHANGE_ACTORS already includes `claude` and `hermes`. Export already skips settings/.env. Data dir is outside the public repo (FR-023).

**Alternatives considered:**
- Tokens in process env only — harder to keep two actors and easy to leak via `ps`.
- Tokens in the public `.env.example` as real values — forbidden (FR-013).
- Shared token for all agents — history could not name Claude (FR-011).

## Host / Origin split

**Decision:** Keep `localAccess` for UI + `/api/*` except agent: approved hosts `localhost` and `127.0.0.1` only. Agent routes use a sibling gate that also allows Host/Origin hostname `host.docker.internal`. Server **bind stays `127.0.0.1`**. Do not open LAN binds.

**Rationale:** FR-012. Binding all interfaces would weaken Phase 2. Header allowance unblocks Phase 6 without a second host-policy change. Docker reachability of a 127.0.0.1 bind is out of this phase.

**Alternatives considered:**
- Single gate with docker host for all routes — would violate UI loopback (edge case + FR-012).
- Bind `0.0.0.0` — not required; larger blast radius.

## Reuse vs new modules

**Decision:** Reuse `validateApplicationFields`, `createApplication` / `updateApplication`, folder create, document listing, and SQLite. New modules only for: agent auth, agent host gate, likely-repost check, agent reason rules, agent list filters (search/limit/count), stdio MCP, LaunchAgent install helpers.

**Rationale:** Constitution IV and FR-002 (same validation and DB as the Jobs UI).

**Alternatives considered:** Separate agent service or second database — duplicates rules and races.

## Likely-repost matching

**Decision:** A candidate is a likely repost of an existing row if any of:
1. Same listing/apply link after URL normalize (trim, strip trailing slash, lowercase host).
2. Same contact after trim + lowercase (empty contact does not match).
3. Same company (trim, case-insensitive) **and** similar title.

**Similar title:** lowercase; strip punctuation; collapse spaces; drop noise tokens `{senior, sr, staff, lead, junior, intern, mfd}` and empty tokens; then match if normalized strings are equal, one contains the other (length ≥ 12), or token Jaccard ≥ 0.55.

Gate the algorithm with fixtures that encode the four known pairs (18/02, 22/20, 25/17, 29/28) using **company + title + link only** (no personal contact values in the public repo). A private-data self-check may load live ids when `JOBHUNTER_DATA_DIR` is set.

Without `confirm_separate: true`, return `LIKELY_REPOST` and write nothing. With it, save even if it matches. Similar title at a **different** company is not a repost unless link or contact also matches.

**Rationale:** Spec leaves scoring to planning as long as those four pairs hit. Jaccard + containment is deterministic and testable.

**Alternatives considered:**
- LLM similarity — non-deterministic, needs network, overkill.
- Title-only global match — false positives across companies (explicit edge case).

## Agent update reasons

**Decision:** Every agent `update_application` requires a non-empty trimmed `reason` stored on the history row. UI updates stay optional-reason (Phase 2). If stage **becomes** `sent`, the reason must include a quoted span of at least three non-space characters (Emad’s words). Generic reasons (`sent`, `applied`, `user asked`, `updated`) fail with `VALIDATION_ERROR`. Tool description: set `sent` only after Emad says he sent it.

**Rationale:** FR-007 plus the clarification that every agent update needs a reason.

**Alternatives considered:** Extra `emad_said` field — spec stores one reason. NLP classification — untestable.

## List default 50 / max 500 / sub-second

**Decision:** Extend job queries with optional `q` (company/title/contact `LIKE`), `due_by` (`follow_up_date <= date`), `limit` (default 50, max 500), and a `COUNT(*)` with the same WHERE. Return `{ applications, total }`. Add indexes on `application_stage`, `fit`, `channel`, `follow_up_date` if the 500-row timing check needs them. Current volume is the imported set plus new adds.

**Rationale:** UI `getJobs` has no search/limit/count. Agent list is a new read shape, not a UI break.

## Get + documents

**Decision:** `get_application` returns full job row, history, and documents from the existing folder walk. Each document: `name`, `type` (`text` | `binary`), and `content` only for text. Text extensions: `.md`, `.txt`, `.json`, `.csv`, `.yml`, `.yaml`, `.html`. PDF and other binaries: names/types only, never bytes. Cap inline text at 200 KiB per file (truncate with a flag) so a list of markdown files cannot blow the MCP payload.

**Rationale:** FR-004. Size cap is an implementation ceiling, not a spec change.

## Concurrent UI + agent writes

**Decision:** No merge, no lock beyond SQLite’s existing writer. Each successful `updateApplication` is already one history row; last committed row is the stored application (FR-025). Empty no-op updates still require a reason on the agent path but create no extra history row (same as UI).

## Always-on (login + crash)

**Decision:** User LaunchAgent (`KeepAlive`, `RunAtLoad`, `ThrottleInterval` 10) running `bun server/index.js` with `JOBHUNTER_DATA_DIR` in the plist environment. Logs under `$JOBHUNTER_DATA_DIR/logs/` (not git). Makefile targets: `tracker-start`, `tracker-stop`, `tracker-status`, `tracker-logs`. Keep `jc-start`/`jc-stop` for foreground/dev.

**Rationale:** Spec requires behaviour, not a named mechanism; other tools here already use user-level keep-alive. ThrottleInterval 10 keeps restart inside 30 seconds (SC-005).

**Alternatives considered:** cron `@reboot` only — no crash restart. Docker restart policies — UI is native Bun on loopback.

## Profile ownership

**Decision:** Disable every tracker write to the Hermes-owned profile: `PUT /api/profile` and `POST /api/profile/ai-apply` return **403** `PROFILE_READ_ONLY`. GET remains. UI Profile page: read-only markdown, no Save, no Apply. `saveProfileMarkdown` / `applyProfileProposal` stay in tree but unreached from HTTP/UI. Career facts that are only in Claude memory stay there (FR-021, FR-022).

**Alternatives considered:** Delete write functions — larger diff, breaks self-checks more than a refused route.

## Memories and AGENTS.md (three trees)

**Decision:** This public clone only: short pointer in root `AGENTS.md` (and `phase2/AGENTS.md` if needed) to the private-data workflow path **by directory name, not by pasting private content**. Operator-only (documented in quickstart, not committed here): write `AGENTS.md` in the private data home; point General’s `AGENTS.md` at that workflow; move the three named memories into the private-data Claude project and delete the General copies. Do not write General `data/` or `hermes-aiassist-data`.

**Rationale:** FR-018–FR-020, FR-022, FR-023. Memory storage is a Claude product concern, not SQLite.

## Unreachable tracker

**Decision:** MCP wrapper: connection errors become a tool error string that says the tracker is unreachable and not to record status in General, Job Hunter markdown, or memory. Same text in tool descriptions and private-data `AGENTS.md`. No fallback file writers.

## Logging / export / git

**Decision:** Never print Authorization, token files, or token values. Export stays jobs + history only. `.gitignore` already ignores `.env`; tokens live only under the data dir. Agent add/update may store contact the UI already stores; artifacts in this spec directory must not include real contact values.

## Out of scope (confirmed)

Hermes MCP from Docker, document-upload tool, Today page, trial clock, General `applications/` removal, Bazari credential replacement, re-enrolling Spec Kit.
