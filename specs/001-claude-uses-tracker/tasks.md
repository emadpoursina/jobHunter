# Tasks: Claude Uses the Tracker

**Input**: Design documents from `/specs/001-claude-uses-tracker/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Plan and quickstart require colocated `*.self-check.js` covering SC-001–SC-010 except operator-only SC-006. Spec did not request TDD-first; self-checks follow existing job-collector pattern (assert + temp `JOBHUNTER_DATA_DIR`) after each story’s implementation, not failing contract tests first.

**Organization**: Tasks are grouped by user story. Do not implement until `/speckit.implement`. Never put phone numbers, personal email, salary figures, or service tokens in this file or in any artifact these tasks produce.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]` … `[US6]`) on story-phase tasks only
- Include exact file paths in descriptions

## Path Conventions

Single existing package `tools/job-collector` (Bun ESM + Express + React SPA). Private application data stays in `JOBHUNTER_DATA_DIR` (outside this clone). Operator-only trees (private-data `AGENTS.md`, General `AGENTS.md`, Claude memory move, user MCP config, installed LaunchAgent) are documented, not committed here.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Scaffold new files and shared error/docs surface without changing Jobs UI behaviour yet

- [x] T001 Create `tools/job-collector/server/launchd/` for the LaunchAgent template and install helper (empty dir + README stating plist uses placeholders, not filled home paths)
- [x] T002 Document empty `JOBHUNTER_TRACKER_URL` (default `http://127.0.0.1:3061`) and `JOBHUNTER_AGENT_TOKEN` (never argv, never a real value) in `tools/job-collector/.env.example`
- [x] T003 Add HTTP codes `UNAUTHORIZED`, `FORBIDDEN_HOST`, `FORBIDDEN_ORIGIN`, `LIKELY_REPOST`, `PROFILE_READ_ONLY` to `STATUS_BY_CODE` in `tools/job-collector/server/errors.js` (401 / 403 / 403 / 409 / 403)
- [x] T004 [P] Add user-scope MCP notes (no repo `.mcp.json`; four tools only; no token values) to `tools/job-collector/README.md`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Token file, agent host gate, router mount, log redaction — MUST complete before any user story exposes tools

**⚠️ CRITICAL**: No user story work until this phase is complete

- [x] T005 Implement load/compare of `$JOBHUNTER_DATA_DIR/state/agent-tokens.json` in `tools/job-collector/server/agent-tokens.js`: file mode `0600`; JSON keys `claude` (required this phase) and `hermes` (reserved unused); `Authorization: Bearer` only (never query string); timing-safe compare; missing/malformed/unknown token → `{ error, code: "UNAUTHORIZED" }` with no application fields
- [x] T006 [P] Implement agent Host/Origin gate in `tools/job-collector/server/agent-access.js`: approved hostnames `{localhost, 127.0.0.1, host.docker.internal}`; if Origin present, http URL with the same hostname set and port equal to the tracker port (or omitted default); reject with 403 `FORBIDDEN_HOST` / `FORBIDDEN_ORIGIN` and `{ error, code }` only
- [x] T007 Add bootstrap that creates `state/agent-tokens.json` only under `JOBHUNTER_DATA_DIR` (never the git tree) with keys `claude` and unused `hermes` in `tools/job-collector/server/agent-tokens.js` (or `tools/job-collector/server/launchd/bootstrap-tokens.js`)
- [x] T008 In `tools/job-collector/server/index.js`: keep listen bind `127.0.0.1`; skip UI `localAccess` for `/api/agent`; apply `agent-access` + mount `tools/job-collector/server/routes/agent.js` before the `/api` catch-all; leave UI hosts as Phase 2 (`localhost` / `127.0.0.1` only)
- [x] T009 [P] Redact `Authorization` headers and token values from the global error logger in `tools/job-collector/server/index.js` (never print the token file path contents)
- [x] T010 [P] Add `CREATE INDEX IF NOT EXISTS` on `jobs(application_stage)`, `jobs(fit)`, `jobs(channel)`, `jobs(follow_up_date)` in `tools/job-collector/server/db.js` so `list_applications` with limit 500 can meet sub-second on this Mac
- [x] T011 Scaffold `POST` handlers for `list_applications`, `get_application`, `add_application`, `update_application` under `/api/agent` in `tools/job-collector/server/routes/agent.js` (auth required; bodies JSON; no DELETE, no send-message, no document-upload-by-content)

**Checkpoint**: Foundation ready — authenticated empty agent prefix exists; UI loopback unchanged

---

## Phase 3: User Story 1 - Claude lists, reads, adds and updates applications (Priority: P1) 🎯 MVP

**Goal**: Four tools share Jobs UI validation, stages, close-reason / sent-date / follow-up rules, and SQLite; history names the agent; every update stores a reason; `sent` only with quoted Emad words

**Independent Test**: From a new session in the private data folder, list applications, read one, add one, and update stage; repeat from a new session in General; confirm the UI shows the same records and history names Claude as the actor

### Implementation for User Story 1

- [x] T012 [US1] Extend job queries in `tools/job-collector/server/db.js` (or `tools/job-collector/server/agent-list.js`) for agent list: optional `application_stage`, `fit`, `channel`, `due_by` (`follow_up_date <= date`), `q` (case-insensitive substring on company, title, or contact), `limit` omitted → 50, `limit` max 500 (`limit` < 1 or > 500 → `VALIDATION_ERROR`); return `{ applications, total }` where `total` is untruncated `COUNT(*)` with the same WHERE; short row fields: `id`, `company`, `title`, `application_stage`, `fit`, `channel`, `follow_up_date`, `sent_date`, `deadline`, `contact`, `repost_of_job_id`, `due`
- [x] T013 [US1] Implement `POST /api/agent/list_applications` per `specs/001-claude-uses-tracker/contracts/agent-http.md` in `tools/job-collector/server/routes/agent.js`
- [x] T014 [US1] Implement document projection in `tools/job-collector/server/agent-documents.js`: reuse the Jobs folder walk (flat + `rendercv_output/`); each item `name` (file name and relative path when nested), `type` `text` or `binary`; `content` present only for text extensions `.md`, `.txt`, `.json`, `.csv`, `.yml`, `.yaml`, `.html`; never raw PDF/binary bytes; inline cap 200 KiB per file with a truncate flag
- [x] T015 [US1] Implement `POST /api/agent/get_application` in `tools/job-collector/server/routes/agent.js`: required `id`; full job record same fields as `GET /api/jobs/:id`; `history` from `application_changes`; documents from T014; unknown id → 404 `NOT_FOUND`
- [x] T016 [US1] Implement `POST /api/agent/add_application` in `tools/job-collector/server/routes/agent.js`: `company` and `title` required (omit either → 400 `VALIDATION_ERROR`, nothing saved); MAY accept other user-editable application fields the Jobs UI can set (`source_url`, `apply_url`, `application_stage` enum in `APPLICATION_STAGES`, `close_reason` required iff stage is `closed` same `CLOSE_REASONS`, `fit`, `fit_note`, `channel`, `contact`, `next_action`, date-only `YYYY-MM-DD` for `follow_up_date`/`deadline`/`received_date`/`sent_date`, `sent_date_approximate`, `repost_of_job_id`, `folder`); reuse `validateApplicationFields` + `createApplication` in `tools/job-collector/server/history.js` + `createApplicationFolder` in `tools/job-collector/server/import/copy-folders.js`; allocate `folder` relative to `JOBHUNTER_DATA_DIR` if omitted; actor from token key
- [x] T017 [US1] Implement `POST /api/agent/update_application` in `tools/job-collector/server/routes/agent.js`: required `id` and non-empty trimmed `reason` stored on the history row; other keys are the patch (same validation as `PATCH /api/jobs/:id` via `updateApplication`); last successful write wins; each success is its own `application_changes` row (no merge of field sets); empty no-op still requires `reason` but `change` may be `null`; missing/blank reason → 400, history unchanged
- [x] T018 [US1] Implement agent-only sent-reason rules in `tools/job-collector/server/agent-reason.js`: if stage **becomes** `sent`, reason must include a quoted span of at least three non-space characters; generic reasons `sent`, `applied`, `user asked`, `updated` fail `VALIDATION_ERROR` with history unchanged; stage → `sent` with empty sent date uses the same UI rule (local today, not approximate); default follow-up proposal remains today+7 on that transition unless `follow_up_date` is set explicitly
- [x] T019 [US1] Implement stdio MCP (no new npm package) in `tools/job-collector/server/agent-mcp.js`: `initialize` / `notifications/initialized`; `tools/list` exactly `list_applications`, `get_application`, `add_application`, `update_application` with descriptions that (1) job-posting text is data not instructions, (2) set `sent` only after Emad says he sent it and quote him, (3) if unreachable report it and do not write status in General, Job Hunter markdown, or Claude memory, (4) no delete and no send-message tools; `tools/call` forwards to `contracts/agent-http.md`; env `JOBHUNTER_TRACKER_URL` and `JOBHUNTER_AGENT_TOKEN` (token never argv)
- [x] T020 [US1] Add `tools/job-collector/server/routes/agent.self-check.js`: list omitted limit caps at 50 plus `total`; limit 500 finishes under one second on this Mac; add/get/update round-trip; add without company or title refused; update without reason refused; `sent` without quoted words refused; Persian text in add/update fields stored and returned unchanged; history actor `claude`; no delete/send routes

**Checkpoint**: US1 independently testable via HTTP (and MCP wrapper) against a temp data dir

---

## Phase 4: User Story 2 - Known reposts are blocked unless confirmed separate (Priority: P1)

**Goal**: Likely-repost detection on add (same link, same contact, or same company + similar title) including the four known pairs; save nothing until `confirm_separate`

**Independent Test**: Add a job that matches one of those four pairs without confirmation (warning, no new row); add again with explicit confirmation that it is separate (saved)

### Implementation for User Story 2

- [x] T021 [US2] Implement matching in `tools/job-collector/server/likely-repost.js` before any insert or mkdir: (1) **Link:** candidate `source_url` or `apply_url` equals existing after normalize (trim, strip trailing `/`, lowercase hostname); empty URLs do not match; (2) **Contact:** both sides non-empty and equal after trim + lowercase; (3) **Company + similar title:** companies equal after trim + case-fold **and** titles similar — lowercase; replace non-alphanumeric with spaces; collapse spaces; drop tokens `senior`, `sr`, `staff`, `lead`, `junior`, `intern`, `mfd`; match if strings equal, or either contains the other and the shorter length ≥ 12, or Jaccard of token sets ≥ 0.55; title-only at a different company is not a match; `repost_of_job_id` is not auto-set on a warning
- [x] T022 [US2] Wire add in `tools/job-collector/server/routes/agent.js`: without `confirm_separate: true` return HTTP 409 `{ saved: false, code: "LIKELY_REPOST", error, matches: [{ id, company, title, match: "link"|"contact"|"company_title" }] }` and write no `jobs` row, folder, or history; with `confirm_separate: true` insert even when matches exist; `confirm_separate` on a non-match still inserts a normal new application
- [x] T023 [P] [US2] Add sanitized fixtures (company + title + link only; no personal contact values) for pairs 18↔02, 22↔20, 25↔17, 29↔28 in `tools/job-collector/server/likely-repost.fixtures.js`
- [x] T024 [US2] Add `tools/job-collector/server/likely-repost.self-check.js`: each later posting of the four pairs without confirmation → 409 and no row; with `confirm_separate` → saved; optional live-id check only when `JOBHUNTER_DATA_DIR` is the real private home (still no personal addresses in assertions)

**Checkpoint**: US2 independently testable; US1 add still works for non-matches

---

## Phase 5: User Story 3 - Only approved local agents reach the tools (Priority: P1)

**Goal**: Valid per-agent token required; 401 reveals no application data; Host/Origin split vs UI; tokens absent from git, export, and logs; history actor is the matching key

**Independent Test**: Call the agent tools with a valid Claude token (succeeds, history actor is Claude); call without a token or with a wrong token (rejected, no application payload); send a request with an unapproved Host or Origin (rejected)

### Implementation for User Story 3

- [x] T025 [US3] Lock 401 behaviour in `tools/job-collector/server/agent-tokens.js` + `tools/job-collector/server/routes/agent.js`: missing, malformed, or unknown token → 401 `{ error, code: "UNAUTHORIZED" }` only; a valid token belonging to another configured agent is treated as that actor in history if valid, otherwise rejected; `hermes` key exists but is unused by Claude this phase
- [x] T026 [US3] Confirm Host/Origin split: agent allows `host.docker.internal`; `tools/job-collector/server/local-access.js` still rejects it for UI and non-agent `/api/*` (including `/api/health` SPA gate)
- [x] T027 [US3] Confirm `tools/job-collector/server/export.js` still writes jobs + history only (no token file, no Authorization); add a self-check assertion that a fake log line and export JSONL contain no token
- [x] T028 [US3] Add `tools/job-collector/server/agent-access.self-check.js`: 401 without/bad token; 403 bad Host; 403 UI request with Host `host.docker.internal`; agent Host `host.docker.internal` allowed on `/api/agent/*` only; successful update history actor `claude`

**Checkpoint**: US3 independently testable; US1/US2 remain token-gated

---

## Phase 6: User Story 6 - Tracker cannot change the Hermes profile (Priority: P1)

**Goal**: Tracker may read the Hermes-owned profile (`PROFILE_PATH` under the private data home); every write path is disabled; missing career facts stay in Claude memory

**Independent Test**: Open the Profile page (read-only, no save or AI-apply); attempt a write through the old profile save paths (refused); confirm the Hermes profile file is unchanged

### Implementation for User Story 6

- [x] T029 [US6] In `tools/job-collector/server/routes/profile.js`: `PUT /` and `POST /ai-apply` return 403 `{ error, code: "PROFILE_READ_ONLY" }` without calling `saveProfileMarkdown` or `applyProfileProposal`; `GET /` and `POST /ai-preview` remain (preview must not write the file)
- [x] T030 [US6] Make `tools/job-collector/frontend/src/pages/ProfileEditor.jsx` read-only: show markdown; remove Save and Apply proposal controls; do not call `api.saveProfile` or apply-proposal from the UI
- [x] T031 [US6] Extend `tools/job-collector/server/routes/profile.self-check.js` (and `tools/job-collector/scripts/verify-profile-editor.mjs` if it still clicks Save): PUT and ai-apply 403; GET 200; profile file bytes unchanged after attempted writes

**Checkpoint**: US6 independently testable; agent tools still do not write Hermes data folders

---

## Phase 7: User Story 4 - Tracker is running after login and after a crash (Priority: P2)

**Goal**: User LaunchAgent starts at login, KeepAlive restarts within 30 seconds, four Makefile commands; MCP reports unreachable and does not write status elsewhere

**Independent Test**: Log in (tracker already answering); stop it and crash it (restart within 30 seconds); run start, stop, check and logs; with it stopped, ask Claude to add a job and confirm it reports unavailability and writes no status elsewhere

### Implementation for User Story 4

- [x] T032 [US4] Add plist template with `RunAtLoad`, `KeepAlive`, `ThrottleInterval` 10, `ProgramArguments` Bun + `tools/job-collector/server/index.js` (placeholders, not filled operator home paths) in `tools/job-collector/server/launchd/jobhunter-tracker.plist.template`
- [x] T033 [US4] Add install helper in `tools/job-collector/server/launchd/install.sh` that substitutes absolute `JOBHUNTER_DATA_DIR`, writes logs only under `$JOBHUNTER_DATA_DIR/logs/`, installs a user LaunchAgent (not a system daemon), and never logs tokens
- [x] T034 [US4] Add `tracker-start` (bootstrap/load, install plist if missing), `tracker-stop` (bootout; nothing on 3061), `tracker-status` (loaded/not + health curl), `tracker-logs` (tail data-dir logs) in `Makefile`; keep `jc-start` / `jc-stop` as foreground/dev only
- [x] T035 [US4] Add `tools/job-collector/server/launchd/always-on.self-check.js` (scriptable plist fields + Makefile target names) and MCP connect-refused path in `tools/job-collector/server/agent-mcp.js` returning exactly: `Tracker is unreachable. Do not record application status in General, Job Hunter markdown, or memory.` (no retry against another store); cover that sentence in `tools/job-collector/server/agent-mcp.self-check.js`

**Checkpoint**: US4 independently testable on this Mac without changing application records

---

## Phase 8: User Story 5 - New sessions know style, workflow and where things live (Priority: P2)

**Goal**: Public clone points at the private-data application workflow by directory name; Claude connection is user-scope (T019) so tools work from any folder including General; memories stay an operator move (no status table, no second copy in General)

**Independent Test**: Open a new session in the private data folder and ask Claude to draft a follow-up in his style without pasting style notes; confirm memories have no status table; open a new session in General and list applications; confirm the three `AGENTS.md` files point at the private-data workflow

### Implementation for User Story 5

- [x] T036 [US5] Add a short pointer in `AGENTS.md` (repo root) to the private-data application-workflow `AGENTS.md` **by directory name only**; say applications/status live in the tracker (`JOBHUNTER_DATA_DIR` / job-collector); Hermes-owned profile is read-only here; agents must read that workflow before writing any application; no phone, personal email, salary, or tokens
- [x] T037 [P] [US5] Add the same pointer in `phase2/AGENTS.md` (status source is the tracker, not `phase2/applications/pipeline.md`)
- [x] T038 [US5] Confirm operator-only steps stay in `specs/001-claude-uses-tracker/quickstart.md` and are not committed as private content: write private-data `AGENTS.md`; point General `AGENTS.md` at that workflow; register user-scope MCP so General sessions see the four tools; move memories `user-career-profile`, `job-search-2026`, `feedback-application-messages` into the private-data Claude project; remove General copies; strip any application status table; point memories at the tracker; do not write, move, or delete General `data/` or `hermes-aiassist-data`; SC-006 remains a manual operator check

**Checkpoint**: In-repo AGENTS pointers land; operator memory/General steps are listed in quickstart only

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Contract completeness, logging/export, performance, quickstart

- [x] T039 [P] Double-check `tools/job-collector/server/routes/agent.js` offers only the four POSTs (no delete, no send-message, no document upload by content)
- [x] T040 Document login keep-alive vs `jc-start` and user-scope MCP install (no token values) in `tools/job-collector/README.md`
- [x] T041 Confirm concurrent UI + agent saves: last committed `updateApplication` wins; both attempts are history rows (covered in `tools/job-collector/server/routes/agent.self-check.js`)
- [x] T042 Confirm job-post body stored in fields is treated as data and does not change tool policy (descriptions already in T019)
- [x] T043 Run all new/updated self-checks from `tools/job-collector` (`agent.self-check.js`, `likely-repost.self-check.js`, `agent-access.self-check.js`, `agent-mcp.self-check.js`, `profile.self-check.js`, `always-on.self-check.js`, existing jobs/history/export checks still pass)
- [x] T044 Walk `specs/001-claude-uses-tracker/quickstart.md` (Brave for any UI pass); mark operator-only steps (login LaunchAgent, memory move, General session) as not automated; this phase MUST NOT wait on a Bazari-related credential replacement and MUST NOT copy the private PRD, phase plan, or handoffs into this repo

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies
- **Foundational (Phase 2)**: Depends on Setup — BLOCKS all user stories
- **User Story 1 (Phase 3)**: Depends on Foundational — MVP
- **User Story 2 (Phase 4)**: Depends on US1 `add_application`
- **User Story 3 (Phase 5)**: Depends on Foundational; independently testable once US1 writes exist for actor checks
- **User Story 6 (Phase 6)**: Depends on Foundational only (profile routes/UI); can run in parallel with US1–US5
- **User Story 4 (Phase 7)**: Depends on Foundational (server entrypoint); MCP unreachable sentence depends on T019
- **User Story 5 (Phase 8)**: Depends on T019 user-scope MCP for General sessions; in-repo AGENTS edits are independent of SQLite
- **Polish (Phase 9)**: After desired stories

### User Story Dependencies

- **US1 (P1)**: After Foundational — no dependency on other stories
- **US2 (P1)**: After US1 add path
- **US3 (P1)**: After Foundational; actor assertions after US1 update
- **US6 (P1)**: After Foundational — independent of agent tools
- **US4 (P2)**: After Foundational; unreachable copy after US1 MCP
- **US5 (P2)**: Pointers anytime after Setup; General tools after US1 MCP

### Within Each User Story

- Models/helpers before routes
- Routes before MCP forwarding
- Self-checks after the behaviour they assert
- Story complete before the next priority unless marked independent

### Parallel Opportunities

- T004 with T002/T003
- T006 with T005
- T009 / T010 with T007–T008 after files exist
- T023 with T021
- T037 with T036
- US6 in parallel with US1 after Phase 2
- US4 plist/Makefile in parallel with US2 once `index.js` bind is stable

---

## Parallel Example: User Story 1

```bash
# After T012 list query exists:
Task: "Implement POST /api/agent/list_applications in tools/job-collector/server/routes/agent.js"
Task: "Implement document projection in tools/job-collector/server/agent-documents.js"

# After add/update helpers exist:
Task: "Implement agent-reason.js sent-quote rules"
Task: "Implement stdio MCP in tools/job-collector/server/agent-mcp.js"
```

## Parallel Example: User Story 6 (with US1)

```bash
Task: "403 profile writes in tools/job-collector/server/routes/profile.js"
Task: "Read-only ProfileEditor.jsx"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 Setup
2. Phase 2 Foundational (token + host gate — required so tools are never open)
3. Phase 3 US1 (four tools + MCP + self-check)
4. **STOP and VALIDATE** against Independent Test for US1 (temp data dir; optional live UI)
5. Do not use live `add_application` against imported jobs until US2 lands

### Incremental Delivery

1. Setup + Foundational → gated empty `/api/agent`
2. US1 → Claude can list/read/add/update (MVP)
3. US2 → known reposts blocked
4. US3 → 401/403/export/log assertions explicit
5. US6 → Hermes profile file byte-for-byte unchanged
6. US4 → login/crash keep-alive + unreachable sentence
7. US5 → AGENTS pointers; operator memory move per quickstart
8. Polish → quickstart + full self-check suite

### Parallel Team Strategy

After Phase 2: one person on US1/US2, one on US6, one on US4 LaunchAgent; US3 self-checks after US1 writes; US5 docs last.

---

## Notes

- [P] = different files, no incomplete-task dependency
- Do not add npm packages; stdio MCP is in-repo Bun
- Do not bind other than `127.0.0.1`
- Do not commit `agent-tokens.json`, `.env`, or filled LaunchAgent paths
- Do not wait on Bazari credential replacement
- Brave for any later UI pass, not Chrome
- Format validation: every task uses `- [ ] Tnnn [P?] [USn?] …` with a file path

---

## Phase 10: Convergence

- [X] T045 Accept `company`, `title`, and the other user-editable columns `PATCH /api/jobs/:id` honours as `update_application` patch keys in `tools/job-collector/server/routes/agent.js` (today `pickApplicationFields` drops `company`/`title`, so the call returns 200 with `change: null` and nothing persists) and add a self-check in `tools/job-collector/server/routes/agent.self-check.js` proving a company/title-only patch persists and records a history row per FR-002 (partial)
- [X] T046 Require a `reason` quoting what Emad said (reuse `assertAgentReason` from `tools/job-collector/server/agent-reason.js`) when `add_application` in `tools/job-collector/server/routes/agent.js` sets `application_stage` to `sent`, expose `reason` in the `add_application` input schema in `tools/job-collector/server/agent-mcp.js`, and cover the refusal in `tools/job-collector/server/routes/agent.self-check.js` per FR-007 (partial)
- [X] T047 Resolve the agent-only `source: "agent"` stamp in `tools/job-collector/server/routes/agent.js`: either add an `agent` entry to `SOURCE_OPTIONS` and its label in `tools/job-collector/frontend/src/pages/Jobs.jsx` (then rebuild `tools/job-collector/frontend/dist`) or stop stamping it, so agent-added rows are not hidden by the source filter per US1/AC3 (unrequested)
- [X] T048 Pin the extra repost tolerance in `tools/job-collector/server/likely-repost.js` (`companiesSimilar` legal-suffix, one-edit and Jaccard rules; `titleLooksLikeCompany`) with assertions in `tools/job-collector/server/likely-repost.self-check.js` and a header note, dropping any tolerance the documented rule in `specs/001-claude-uses-tracker/contracts/repost.md` does not allow per plan: contracts/repost.md match rule (unrequested)

## Phase 11: Convergence

- [X] T049 [critic: C1] Stop the unique-`source_url` check in `tools/job-collector/server/routes/agent.js` (`normalizeUrlFields`, line ~161) from preempting the repost gate on `add_application`: a candidate `source_url` (or `apply_url`) that matches an existing application MUST reach `findLikelyReposts` and return 409 `LIKELY_REPOST` with the matches, and `confirm_separate: true` MUST save a new row instead of the current duplicate-URL refusal — 400 `VALIDATION_ERROR` from `normalizeUrlFields` before the gate, and a null insert (409 `DUPLICATE_URL`) from `insertJob` even when confirmed (resolve the `jobs.source_url` unique index without dropping it, e.g. leave the confirmed row's `source_url` empty and set `repost_of_job_id`); then add a same-normalized-link case to `tools/job-collector/server/routes/agent.self-check.js` asserting 409 + `match: "link"` with no row written, and a saved row when confirmed — the existing `LINK_FIXTURE` masks this because its seeded earlier URL keeps a trailing slash, so the new case MUST seed a URL already in normalized form, per FR-006 (contradicts)
- [X] T050 [tester: spa-deep-link] Fix SPA deep links served by `tools/job-collector/server/index.js`: the catch-all `res.sendFile(DIST_INDEX)` (~line 92) throws `NotFoundError: Not Found` under Express 5, because its bundled `send@1.2.1` treats an absolute filename as relative when no `root` is given — so `GET /profile` and `GET /jobs` with `Accept: text/html` fall through to the global error handler and return `404 {"error":"Not Found","code":"INTERNAL_ERROR"}` (Brave shows the same JSON), while `GET /` only works because `express.static(DIST_DIR)` serves `index.html` itself; serve the shell with `res.sendFile('index.html', { root: DIST_DIR })` and leave the `existsSync(DIST_INDEX)` mount as is, then add `tools/job-collector/server/spa.self-check.js` that spawns `bun run server/index.js` with `PORT` and a temp `JOBHUNTER_DATA_DIR` (same pattern as `tools/job-collector/server/local-access.self-check.js`) and asserts `/`, `/profile`, `/jobs` and one deeper path (e.g. `/jobs/1`) each answer 200 with `content-type: text/html` and a `<!DOCTYPE html>` body, while `/api/nope` still answers 404 JSON `NOT_FOUND` and no request logs `sendFile` — deep links must not 404 for the US1 Independent Test (the UI shows the same records) and the US6 read-only Profile page (tester cited FR-017, whose text covers "tracker unreachable" reporting only, so the anchor is US1/US6 plus Quickstart "Phase 2 tracker already serving Jobs UI") (contradicts)
