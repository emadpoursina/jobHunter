# Phase 2 — Profile & Applications (Mode: Operate = default — `phase2/` + job-collector, applications out; identity lives here)

When working in this folder, follow the spec at:
- `docs/agents/cv-generator.md`

**Key files:**
- `profile/master-profile.md` — READ-ONLY from the tracker; the master profile is owned by Hermes and lives in the private data home
- `offers/` — create one `.md` file per JD (use `_offer-template.md` as template)
- `documents/generated/` — AI-generated tailored CVs go here, review 100% before sending
- job-collector — live application funnel (`application_stage` on jobs in SQLite); **the tracker is the status source of truth**
- `applications/pipeline.md` — legacy; not maintained (no DB sync). Do not use it for status.

**Before writing any application, CV, or follow-up:** read the application-workflow
`AGENTS.md` in the private data folder (`JOBHUNTER_DATA_DIR`, outside this repo).
Applications, status and history live in the tracker, not in markdown here.

**Before every send:** 100% human review of generated CV. No exceptions.
