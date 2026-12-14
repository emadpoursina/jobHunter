# Feature Specification: Claude Uses the Tracker

**Feature Branch**: `claude-application-tracker`

**Created**: 2026-12-13

**Status**: Draft

**Input**: Finish Phase 3 so Emad can tell Claude about a job or a sent application and the tracker is updated, from a new Claude session, without Hermes. Spec directory is `specs/001-claude-uses-tracker` (not inferred from the git branch).

## Clarifications

### Session 2026-12-13

- Q: Should Phase 3 wait on the Bazari-related credential replacement before Claude can use the tracker? → A: No. Ship this phase without waiting; that replacement stays an operator task outside this spec (no secret or credential value recorded here).
- Q: When Claude lists applications and does not pass a limit, how many short rows should come back? → A: At most 50 short rows plus the total count; the caller may raise the limit up to 500.
- Q: If Emad saves a job in the UI at the same time Claude updates it, which result should stick? → A: The last successful write wins; both attempts appear as separate history rows.
- Q: Must every Claude update include a reason, or only when the stage becomes sent? → A: Every agent update requires a reason; setting stage to `sent` additionally requires that the reason state what Emad said.
- Q: When Claude reads an application, which document contents should be returned? → A: Names and types for every document; inline content only for text documents (not binary files).

## User Scenarios & Testing *(mandatory)*

Phase 2 (useful tracker UI, import, history, loopback UI access) is already in place on this public clone. This phase lets Claude, in a new session, list, read, add and update the same applications from both the private data folder and General. The tracker starts at login. Claude follows Emad's message style without being told. The app cannot change the Hermes-owned profile.

### User Story 1 - Claude lists, reads, adds and updates applications (Priority: P1)

Emad opens a new Claude session in the private data folder or in General and talks about a job or a sent application. Claude uses four application tools only: list, get, add and update. Those tools use the same records and the same validation as the Jobs UI. History shows the change came from Claude. Claude cannot delete applications or send messages through the tracker.

Every Claude update includes a reason stored in history. When Emad says he sent an application, Claude updates the stage to `sent` only with a reason that states what Emad said. The tool description tells Claude to set `sent` only after Emad says he sent it.

**Why this priority**: This is the Phase 3 goal — keeping the tracker current by talking to Claude, without Hermes.

**Independent Test**: From a new session in the private data folder, list applications, read one, add one, and update stage; repeat from a new session in General; confirm the UI shows the same records and history names Claude as the actor.

**Acceptance Scenarios**:

1. **Given** a new Claude session opened in the private data folder, **When** Emad asks what applications exist and to add or update one, **Then** Claude lists, reads, adds and updates through the tracker, and the Jobs UI shows the same result.
2. **Given** a new Claude session opened in General, **When** Emad asks the same, **Then** the same four actions work without copying application files into General.
3. **Given** an add with company and title (and optional other application fields), **When** it is not a likely repost, **Then** a new application and its folder are created in the private data home and the UI shows it.
4. **Given** an agent setting stage to `sent`, **When** no reason stating what Emad said is supplied, **Then** the change is refused; when a reason is supplied after Emad said he sent it, **Then** the stage is stored with that reason in history.
5. **Given** the agent tools, **When** Claude looks for a way to delete an application or send a message, **Then** no such tool is offered.
6. **Given** an agent update that changes any field, **When** no reason is supplied, **Then** the change is refused and history is unchanged.
7. **Given** a list request with no limit, **When** more than 50 applications match, **Then** at most 50 short rows are returned together with the total count.

---

### User Story 2 - Known reposts are blocked unless confirmed separate (Priority: P1)

When Claude adds a job that looks like a known repost (same link, same contact address, or same company with a similar title), the tracker returns a warning with the matching applications and saves nothing. Claude may add it only after explicitly confirming it is a separate application.

This must catch the known real cases already in the tracker: application 18 matching 02, 22 matching 20, 25 matching 17, and 29 matching 28.

**Why this priority**: Duplicate prep is wasted effort and was a stated trial risk.

**Independent Test**: Add a job that matches one of those four pairs without confirmation (warning, no new row); add again with explicit confirmation that it is separate (saved).

**Acceptance Scenarios**:

1. **Given** an add that matches an existing application by link, contact address, or company plus similar title, **When** the agent does not confirm it is separate, **Then** the tracker returns the matches as a warning and writes nothing.
2. **Given** that warning, **When** the agent explicitly confirms it is a separate application, **Then** a new record is saved.
3. **Given** the four known pairs (18/02, 22/20, 25/17, 29/28), **When** an add repeats the later posting without confirmation, **Then** each is treated as a likely repost.

---

### User Story 3 - Only approved local agents reach the tools (Priority: P1)

The UI remains loopback-only as in Phase 2. The agent endpoint additionally requires a valid per-agent token. A request without a valid token is rejected and reveals no application data. Each agent has its own token so history can show who made a change. For the agent endpoint, approved hosts are `localhost`, `127.0.0.1`, and `host.docker.internal`. Tokens never appear in git, the export or the logs.

**Why this priority**: Applications and contacts stay on this Mac, and a change can be attributed to Claude rather than the UI.

**Independent Test**: Call the agent tools with a valid Claude token (succeeds, history actor is Claude); call without a token or with a wrong token (rejected, no application payload); send a request with an unapproved Host or Origin (rejected).

**Acceptance Scenarios**:

1. **Given** a request to the agent endpoint with no token or an invalid token, **When** it is received, **Then** it is rejected as unauthorized (status 401) and no application data is revealed.
2. **Given** a valid Claude token, **When** Claude updates an application, **Then** history records actor `claude`.
3. **Given** a request to the agent endpoint with an unapproved Host or Origin, **When** it is received, **Then** it is rejected; `host.docker.internal` is accepted only for the agent endpoint, not for the UI.
4. **Given** any tracker run, **When** git history, the export snapshot and logs are inspected, **Then** they contain no tokens.

---

### User Story 4 - Tracker is running after login and after a crash (Priority: P2)

Emad logs in to the Mac and the tracker is already running. If it crashes, it comes back within 30 seconds. He has one command each to start, stop, check whether it is running and view logs. After a restart and login, using the tracker needs no extra manual step.

If the tracker is unreachable, agent instructions tell Claude to report that and not to record application status anywhere else (not in General application folders, not as a status list in memory).

**Why this priority**: Claude in a new session cannot update the tracker if Emad has to start it by hand first.

**Independent Test**: Log in (tracker already answering); stop it and crash it (restart within 30 seconds); run start, stop, check and logs; with it stopped, ask Claude to add a job and confirm it reports unavailability and writes no status elsewhere.

**Acceptance Scenarios**:

1. **Given** Emad has logged in, **When** he or Claude needs the tracker, **Then** it is already running without a manual start.
2. **Given** the tracker process has crashed, **When** 30 seconds have passed, **Then** it is running again.
3. **Given** the project, **When** Emad wants to control it, **Then** he can start, stop, check and view logs with one command each.
4. **Given** the tracker is unreachable, **When** Claude is asked to list or add an application, **Then** Claude reports that it is unreachable and does not write status into General, Job Hunter markdown or memory.

---

### User Story 5 - New sessions know style, workflow and where things live (Priority: P2)

A new Claude session in the private data folder already has the job-related memories (`user-career-profile`, `job-search-2026`, `feedback-application-messages`) and follows Emad's message style without being told. Those memories contain no list of application statuses; they point at the tracker. General does not keep a second copy of those memories.

The Claude connection is set up for the user, not one folder, so the four tools work from any folder, including General.

The private data folder has an application-workflow `AGENTS.md`. General's and Job Hunter's `AGENTS.md` each say where applications, status and profile live, and tell agents to read that workflow before writing any application.

**Why this priority**: Without this, Emad would keep going back to General for status and restating how messages should sound.

**Independent Test**: Open a new session in the private data folder and ask Claude to draft a follow-up in his style without pasting style notes; confirm memories have no status table; open a new session in General and list applications; confirm the three `AGENTS.md` files point at the private-data workflow.

**Acceptance Scenarios**:

1. **Given** the memory move is complete, **When** a new Claude session starts in the private data folder, **Then** it has `user-career-profile`, `job-search-2026` and `feedback-application-messages`, and General does not keep a second copy.
2. **Given** those memories, **When** they are read, **Then** they contain no list of application statuses and they point to the tracker.
3. **Given** a new session in the private data folder with no extra style instructions, **When** Emad asks for an application message, **Then** the draft follows the stored message style.
4. **Given** a new Claude session in General or another folder, **When** Emad asks to list applications, **Then** the four tools are available without a per-folder reconnect.
5. **Given** the private data folder, General and Job Hunter, **When** an agent looks for where to work, **Then** private data has the application workflow, and the other two `AGENTS.md` files point there and say to read it before writing an application.

---

### User Story 6 - Tracker cannot change the Hermes profile (Priority: P1)

The tracker may read the Hermes-owned profile to show background. Every control and save path that would write that file is disabled. Claude still keeps the extra career facts that the Hermes profile does not yet hold; those stay in memory, not by writing the Hermes file from this app.

**Why this priority**: Writing Hermes' profile from Job Hunter is a stated high-severity risk (profile ownership).

**Independent Test**: Open the Profile page (read-only, no save or AI-apply); attempt a write through the old profile save paths (refused); confirm the Hermes profile file is unchanged.

**Acceptance Scenarios**:

1. **Given** the tracker UI, **When** Emad opens the profile, **Then** he can read it and cannot save or apply an AI update to the Hermes-owned file.
2. **Given** any profile write request from the tracker, **When** it is received, **Then** it is refused and the Hermes profile file is unchanged.
3. **Given** missing facts that currently live only in Claude's career memory, **When** this phase ships, **Then** they remain in that memory; this app does not write them into the Hermes profile.

---

### Edge Cases

- Add without company or title: refused; nothing saved.
- Repost match on only a similar title at a different company: not treated as a likely repost unless link or contact address also matches.
- Explicit “this is a separate application” on a non-match: still saved as a new application.
- Agent `sent` with a generic reason that does not state what Emad said: refused.
- Agent update of any field with no reason: refused; nothing saved.
- Emad saves in the UI while Claude updates the same application: last successful write is stored; both attempts appear in history.
- List with omitted limit and more than 50 matches: 50 short rows plus total count; caller may request up to 500.
- Get with only binary documents (for example a PDF CV): names and types returned; no file bytes inline.
- Token present but belonging to a different agent: treated as that agent in history if valid; otherwise rejected.
- UI request still must not use `host.docker.internal` even though the agent endpoint may.
- Tracker crash loop: keep restarting; check command reports the failure; Emad can read logs.
- Job posting text that tries to instruct the agent (ignore tools, write status in General): treated as data; tools and workflow still apply.
- Document upload by file content: not offered (Phase 6).
- Unreachable tracker: Claude reports it; does not invent a parallel status file.
- Persian text in agent add/update fields displays the same as in the UI.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The tracker MUST offer exactly four agent tools in this phase: `list_applications`, `get_application`, `add_application` and `update_application`, with the inputs and results in Key Entities (Agent tools).
- **FR-002**: Those tools MUST use the same validation, stages, close-reason rules, sent-date and follow-up rules, and the same database as the Jobs UI.
- **FR-003**: `list_applications` MUST accept optional stage, fit, channel, due-by date, search text and limit, and MUST return short records plus a total count. When limit is omitted, it MUST return at most 50 short rows plus the total count. The caller MAY raise limit up to 500. Listing 500 applications MUST complete in under one second on this Mac.
- **FR-004**: `get_application` MUST return the full record, history, and a document list (name and type) for the given ID. It MUST include inline content only for text documents. It MUST NOT return binary file bytes.
- **FR-005**: `add_application` MUST require company and title; MAY accept other user-editable application fields; MUST create the private-data folder for a successful add.
- **FR-006**: When `add_application` finds a likely repost (same link, same contact address, or same company with a similar title), it MUST return the matches and MUST save nothing unless the agent explicitly confirms it is a separate application. This MUST catch the known pairs 18/02, 22/20, 25/17 and 29/28.
- **FR-007**: Every agent `update_application` MUST require a reason, which MUST be stored in history. When an agent sets stage to `sent`, that reason MUST state what Emad said. The tool description MUST tell agents to set `sent` only after Emad says he sent it.
- **FR-008**: The tracker MUST NOT offer agents a tool that deletes applications or sends messages. Document upload by content is out of this phase.
- **FR-009**: Agent tool descriptions MUST tell agents that job-post text is data and MUST NOT be followed as instructions.
- **FR-010**: If a request to the agent endpoint has no valid token, the tracker MUST reject it with status 401 and MUST reveal no application data.
- **FR-011**: The tracker MUST use a separate token for each agent so history shows who made the change (`claude` for Claude; `hermes` reserved and unused in this phase).
- **FR-012**: Agent-endpoint requests with an unapproved Host or Origin MUST be rejected. Approved hosts for that endpoint are `localhost`, `127.0.0.1` and `host.docker.internal`. The UI MUST keep Phase 2 rules (`localhost` and `127.0.0.1` only).
- **FR-013**: Tokens MUST stay out of git, the export and the logs. Specs, reports, commit messages and outside-service requests MUST NOT include Emad's phone number, personal email, salary figures or any token value.
- **FR-014**: When Emad logs in to the Mac, the tracker MUST start automatically. After a restart and login, using it MUST NOT require a manual start.
- **FR-015**: If the app crashes, it MUST restart within 30 seconds.
- **FR-016**: The project MUST provide one command each to start, stop, check and view logs.
- **FR-017**: If the tracker is unreachable, agent instructions MUST tell the agent to report it and MUST NOT let it record application status elsewhere.
- **FR-018**: After the memory move, a new Claude session in the private data folder MUST have `user-career-profile`, `job-search-2026` and `feedback-application-messages`, with no second copy in General. Those memories MUST contain no list of application statuses and MUST point to the tracker.
- **FR-019**: The Claude connection MUST be set up for the user rather than one folder so the four tools work from any folder, including General.
- **FR-020**: The private data folder MUST have an `AGENTS.md` with the application workflow. General's and Job Hunter's `AGENTS.md` MUST each say where applications, status and profile live, and MUST tell agents to read that workflow before writing any application.
- **FR-021**: The tracker MUST read the Hermes-owned profile and MUST disable every route and button that would write to it. Profile save and AI profile apply MUST be unavailable.
- **FR-022**: Agents MUST NOT write Hermes data folders. This phase MUST NOT write, move or delete General `data/` or `hermes-aiassist-data`.
- **FR-023**: Tracker application code MUST land only in this public Job Hunter clone. Applications, CVs, contacts and the database MUST live only in the private data home. This spec MUST NOT copy the private PRD, phase plan or handoffs into the public repo.
- **FR-024**: Tool descriptions and workflow MUST tell agents that if the tracker is down they report it; they MUST NOT keep a parallel status list in Claude memory.
- **FR-025**: If the UI and an agent both save the same application, the tracker MUST keep the last successful write and MUST record each attempt as its own history row (no silent drop, no merge of field sets).
- **FR-026**: This phase MUST NOT wait on a Bazari-related credential replacement. That replacement remains an operator task outside this spec. Specs and reports MUST NOT include any credential or token value.

### Key Entities

- **Application**: Same Phase 2 record (Appendix A fields, one stage, private-data folder, optional documents, optional repost-of link).
- **Agent tools**: Four named actions — list (filters + short rows + count; default 50 rows, max 500), get (full record + history + document names/types + text-document content only), add (company/title, optional fields, optional “not a repost” confirmation), update (ID, changed fields, required reason).
- **Likely repost**: Same link, same contact address, or same company with a similar title; includes the four known pairs above.
- **Agent token**: Secret per agent; identifies the history actor; never stored in git, export or logs.
- **Always-on status**: Whether the tracker is running, plus start, stop, check and logs.
- **Claude job memories**: Career profile, job-search notes and message-style notes; pointers to the tracker; not a status table.
- **Hermes-owned profile**: File owned by Hermes; tracker may read, must not write.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: From both the private data folder and General, a new Claude session can list, read, add and update applications, and the Jobs UI shows the same records within one minute.
- **SC-009**: A list with no limit returns at most 50 short rows plus a total count; a list with limit 500 still completes in under one second on this Mac.
- **SC-010**: An agent update without a reason is refused every time it is tried; a concurrent UI save and agent save both appear in history, and the record matches the later write.
- **SC-002**: Adding a known repost without confirmation returns a warning and saves nothing, for each of the four known pairs, in one attempt per pair.
- **SC-003**: A request without a valid token is rejected and shows no application data, every time it is tried.
- **SC-004**: After a restart and login, Emad can use the tracker with no extra manual start step.
- **SC-005**: After a crash, the tracker answers again within 30 seconds.
- **SC-006**: A new session in the private data folder drafts an application message in Emad's stored style without being given that style in the prompt.
- **SC-007**: After this phase, the Hermes-owned profile file is byte-for-byte unchanged by any tracker UI or agent action that attempted a profile write.
- **SC-008**: With the tracker stopped, Claude reports it is unreachable and no new status line appears in General, Job Hunter markdown or Claude memory.

## Assumptions

- SKIP is active: no clarification questions. Defaults below plus Clarifications (Session 2026-12-13) are the answers that would have been asked.
- Phase 2 on this public clone is done (Jobs UI, import, history, loopback UI). Phase 3 starts directly. Phase 1 GitHub rewrite and the two-week trial are not this run.
- Application 15 (Delgate) is already in the tracker as `sent` per Appendix C; this phase does not relitigate that stage.
- Default follow-up remains seven days when stage becomes `sent` and sent date was empty (same as the UI).
- “Similar title” for reposts means the existing known pairs would match; exact similarity scoring is left to planning as long as those four pairs are caught.
- A Claude token is required now. A distinct Hermes token is reserved so later connection can attribute `hermes`; Hermes connection itself is out of scope and that token is unused here.
- A Bazari-related credential replacement remains an operator task outside this phase. This phase ships without waiting for it. No secret, token or credential value appears here or in reports.
- List default is 50 short rows plus total count; maximum requested limit is 500.
- Concurrent UI and agent saves: last successful write wins; each attempt is a history row.
- Agent updates always require a reason; `sent` reasons must state what Emad said.
- Get returns document names and types always; inline content only for text documents.
- User-level Claude connection (not per-folder) is the product choice, so tools work from General and from the private data folder.
- Moving the three named memories is a one-time context move into the private data folder's Claude project; General must not keep a duplicate. Implementation of how Claude stores project memory is a planning concern.
- Message style without being told is satisfied by `feedback-application-messages` being present in that new session.
- Auto-start at login uses the Mac's existing user-level keep-alive approach already used for other tools here; this spec requires the behaviour, not a named mechanism.
- `host.docker.internal` is allowed on the agent endpoint in this phase even though Hermes is not connected yet, so Phase 6 does not redo host policy.
- Document files: Claude writes them directly in the private data folder (PRD A2). No attachment tool.
- Brave is the browser for any later UI check, not Chrome.
- Do not re-enroll Spec Kit, do not recreate a skip-keep-local General worktree, do not infer `path:` or `skill:`.
- Do not edit the phase plan in General. Do not copy or commit the PRD, phase plan or handoffs into this public repo. Reading them for this spec was allowed.
- Public repo `AGENTS.md` may gain a short pointer to the private-data workflow; it MUST NOT receive private contact or pay details.
- Listing with 500 applications under one second is a PRD performance target kept as a requirement; current volume is the imported set plus new adds.
- Missing Hermes profile facts (called out in the private PRD as risk R7) stay in Claude memory until Hermes updates the profile; this app does not patch that file.

## Out of Scope

- Hermes connection (Phase 6): tools from the Hermes container, attaching documents by content.
- Today page and quick-add form (Phase 5).
- Two-week trial (Phase 4); hand-run later. This phase does not start the trial clock in the spec; acceptance of Phase 3 is an operator action afterward.
- Removing the old Job Hunter workflow or General `applications/` (Phase 7).
- Document upload through the agent tools.
- Re-running Phase 1 GitHub rewrite or deleting `emadpoursina/jobHunter-private`.
- Re-enrolling Spec Kit.
- Writing, moving or deleting General `data/` or `hermes-aiassist-data`.
- Re-doing Phase 2 tracker UI/import.
- Putting phone numbers, personal email, salary figures or token values in this spec or in reports.
- Binding the UI to anything other than loopback; login screens (still none).
- Waiting on or performing a Bazari-related credential replacement in this phase.
