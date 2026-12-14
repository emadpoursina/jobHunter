# Data Model: Claude Uses the Tracker

Phase 2 application, history, and folder records are unchanged except where noted. Agent-facing shapes are views over the same SQLite `jobs` / `application_changes` tables.

## Application

Existing Phase 2 job row (Appendix A). Agent add/update may set the same user-editable fields the Jobs UI uses.

| Field | Notes |
|-------|--------|
| `id` | Integer PK |
| `company`, `title` | Required on agent add |
| `source_url`, `apply_url` | Optional; used in repost link match |
| `application_stage` | Enum in `APPLICATION_STAGES` |
| `close_reason` | Required iff stage is `closed`; same `CLOSE_REASONS` |
| `fit`, `fit_note`, `channel`, `contact`, `next_action` | Optional |
| `follow_up_date`, `deadline`, `received_date`, `sent_date` | Date-only `YYYY-MM-DD` |
| `sent_date_approximate` | Boolean/int as today |
| `repost_of_job_id` | Optional FK; not auto-set on likely-repost warning |
| `folder` | Relative to `JOBHUNTER_DATA_DIR`; allocated on create if omitted |

**Agent list (short row):** `id`, `company`, `title`, `application_stage`, `fit`, `channel`, `follow_up_date`, `sent_date`, `deadline`, `contact`, `repost_of_job_id`, `due`.

**Validation:** `validateApplicationFields` plus existing URL rules. Agent add without company or title → refuse, nothing saved. Stage → `sent` with empty sent date: same UI rule (local today, not approximate). Default follow-up proposal remains today+7 on that transition; agent may set `follow_up_date` explicitly.

## History (`application_changes`)

Unchanged schema. `actor` already allows `ui`, `claude`, `hermes`, `import`.

| Rule | Agent | UI |
|------|-------|-----|
| `reason` on update | Required, stored | Optional |
| `reason` when stage becomes `sent` | Must include quoted Emad words | Unchanged |
| Concurrent saves | Each success = one row; last commit wins | Same |

No delete or undo tools for agents. UI delete/undo remain.

## Document (derived, not a table)

Files under the application folder (flat + `rendercv_output/`), same walk as `GET /api/jobs/:id/documents`.

| Field | Rule |
|-------|------|
| `name` | File name (and relative path when nested) |
| `type` | `text` or `binary` |
| `content` | Present only for `text`; omitted for binary; never raw PDF bytes |

Text extensions: `.md`, `.txt`, `.json`, `.csv`, `.yml`, `.yaml`, `.html`. Inline cap 200 KiB per file.

## Likely repost (ephemeral)

Not stored unless the agent confirms a separate application (then a normal new `jobs` row).

| Field | Meaning |
|-------|---------|
| `id` | Matching existing application |
| `company`, `title` | For the agent to show Emad |
| `match` | `link` \| `contact` \| `company_title` |

Known pairs that **must** match without confirmation: 18↔02, 22↔20, 25↔17, 29↔28.

## Agent token

Not in SQLite. File `$JOBHUNTER_DATA_DIR/state/agent-tokens.json`:

```json
{ "claude": "<secret>", "hermes": "<secret-unused>" }
```

| Rule | |
|------|--|
| Location | Private data home only |
| Permissions | `0600` |
| Git / export / logs | Absent |
| Request | `Authorization: Bearer` |
| Actor | Key whose secret matches |

Generate `hermes` so the slot exists; do not document or use it from Claude this phase.

## Always-on status

Not in SQLite. LaunchAgent state + health `GET /api/health` (existing, still behind UI host rules).

## Claude job memories (out of DB)

`user-career-profile`, `job-search-2026`, `feedback-application-messages` live in the private-data Claude project. They must not contain an application status table; they point at the tracker. General must not keep duplicates. Tracker code does not write these files.

## Hermes-owned profile

File under the private data home (`PROFILE_PATH`). Tracker **reads** for the Profile page. Tracker **must not write**. Missing career facts stay in Claude memory.

## State transitions (application_stage)

Same as Phase 2 / `APPLICATION_STAGES`. Agent-specific guards:

- Any field change → require `reason`.
- Transition to `sent` → reason must quote what Emad said; tool text forbids setting `sent` otherwise.
- Job-post body in fields is stored as data; it does not change tool policy.

## Relationships

```text
Application 1—* History
Application 1—* Document (filesystem)
Application *—* Application (repost match, not always stored)
AgentToken → History.actor
```
