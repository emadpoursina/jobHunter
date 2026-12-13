import { Database } from 'bun:sqlite';
import { mkdirSync } from 'fs';
import path from 'path';
import { resolveDataDir } from './data-dir.js';
import { validateApplicationFields } from './validate-application.js';

export { APPLICATION_STAGES } from './application-constants.js';

const JSON_COLUMNS = ['required_skills', 'nice_to_have', 'responsibilities'];

// Tracker columns that may be written through validation.
const TRACKER_COLUMNS = [
  'application_stage',
  'close_reason',
  'fit',
  'fit_note',
  'channel',
  'contact',
  'next_action',
  'follow_up_date',
  'deadline',
  'received_date',
  'sent_date',
  'sent_date_approximate',
  'repost_of_job_id',
  'folder',
];

const JOB_SUMMARY_COLUMNS = [
  'id',
  'source',
  'title',
  'company',
  'location',
  'country_code',
  'match_score',
  'status',
  'application_stage',
  'close_reason',
  'fit',
  'channel',
  'follow_up_date',
  'sent_date',
  'sent_date_approximate',
  'deadline',
  'next_action',
  'repost_of_job_id',
  'folder',
  'visa_sponsorship',
  'applied_at',
  'created_at',
];

const DEFAULT_LLM_TASK = { provider: '', model: '', provider_order: '' };

const AGENT_LIST_COLUMNS = [
  'id',
  'company',
  'title',
  'application_stage',
  'fit',
  'channel',
  'follow_up_date',
  'sent_date',
  'deadline',
  'contact',
  'repost_of_job_id',
];

export const DEFAULT_LLM_TASKS = {
  parse: { ...DEFAULT_LLM_TASK },
  cv: { ...DEFAULT_LLM_TASK },
  cover_letter: { ...DEFAULT_LLM_TASK },
  profile_update: { ...DEFAULT_LLM_TASK },
};

const DEFAULT_SETTINGS = {
  llm_provider: 'openai',
  openai_api_key: '',
  openai_base_url: 'https://api.openai.com/v1',
  openai_model: '',
  openrouter_api_key: '',
  openrouter_model: '',
  openrouter_provider_order: '',
  llm_tasks: {
    parse: { ...DEFAULT_LLM_TASK },
    cv: { ...DEFAULT_LLM_TASK },
    cover_letter: { ...DEFAULT_LLM_TASK },
    profile_update: { ...DEFAULT_LLM_TASK },
  },
  collectors: {
    // English-first pivot default: point generic sources at the lead priority market
    linkedin: { enabled: true, queries: ['backend engineer', 'full-stack engineer', 'node.js engineer'], location: 'Canada', maxResults: 10 },
    indeed: { enabled: true, queries: ['backend engineer', 'full-stack engineer', 'node.js engineer'], location: 'Canada', maxResults: 10 },
    hiringcafe: { enabled: true, queries: ['backend engineer', 'full-stack engineer', 'node.js engineer'], location: 'Canada', maxResults: 10 },
    // New-market presets pre-scoped to priority countries
    uk: { enabled: true, queries: ['backend engineer', 'full-stack engineer', 'node.js engineer', 'senior full-stack', 'visa sponsorship'], location: '', maxResults: 10 },
    ireland: { enabled: true, queries: ['backend engineer', 'full-stack engineer', 'node.js engineer', 'senior full-stack', 'visa sponsorship'], location: '', maxResults: 10 },
    // DE-only board disabled by default after the English-first pivot
    germantechjobs: { enabled: false, queries: [], location: 'Germany', maxResults: 10 },
  },
};

let sqlite = null;
let databasePath = null;

/** Open the private-data SQLite file lazily, after JOBHUNTER_DATA_DIR is validated. */
function getDb() {
  if (sqlite) return sqlite;

  const dataDir = resolveDataDir();
  databasePath = path.join(dataDir, 'db', 'jobs.db');
  mkdirSync(path.dirname(databasePath), { recursive: true });

  sqlite = new Database(databasePath, { create: true });
  sqlite.run('PRAGMA journal_mode = WAL');
  sqlite.run('PRAGMA foreign_keys = ON');
  migrateOn(sqlite);

  return sqlite;
}

// Validate the data dir and open/migrate the DB before routes start.
export function initDatabase() {
  getDb();
  return databasePath;
}

export function getDatabasePath() {
  return databasePath;
}

// Convert snake_case object keys to camelCase for API responses
export function toCamel(obj) {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(toCamel);
  if (typeof obj !== 'object') return obj;

  return Object.fromEntries(
    Object.entries(obj).map(([key, value]) => [snakeToCamel(key), value]),
  );
}

// Create tables, trigger, and default settings on startup
export function migrate() {
  migrateOn(getDb());
}

function migrateOn(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      source          TEXT    NOT NULL,
      source_url      TEXT,
      raw_text        TEXT    NOT NULL,
      title           TEXT,
      company         TEXT,
      location        TEXT,
      employment_type TEXT,
      salary          TEXT,
      visa_sponsorship TEXT,
      required_skills   TEXT,
      nice_to_have      TEXT,
      responsibilities  TEXT,
      match_score     INTEGER,
      offer_md_path   TEXT,
      cv_md_path      TEXT,
      status          TEXT    NOT NULL DEFAULT 'raw',
      country_code    TEXT,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS runs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      source      TEXT    NOT NULL,
      config      TEXT    NOT NULL,
      status      TEXT    NOT NULL DEFAULT 'running',
      jobs_found  INTEGER NOT NULL DEFAULT 0,
      jobs_new    INTEGER NOT NULL DEFAULT 0,
      error       TEXT,
      started_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS jobs_updated_at
    AFTER UPDATE ON jobs
    BEGIN
      UPDATE jobs SET updated_at = datetime('now') WHERE id = NEW.id;
    END;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_source_url_unique
    ON jobs(source_url)
    WHERE source_url IS NOT NULL AND source_url != '';
  `);

  addColumnIfMissingOn(database, 'jobs', 'applied_at', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'applied_url', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'apply_url', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'cover_letter_md_path', 'TEXT');
  addColumnIfMissingOn(
    database,
    'jobs',
    'application_stage',
    "TEXT NOT NULL DEFAULT 'not_started'",
  );

  // Appendix A tracker columns (nullable for existing collector rows).
  addColumnIfMissingOn(database, 'jobs', 'close_reason', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'fit', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'fit_note', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'channel', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'contact', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'next_action', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'follow_up_date', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'deadline', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'received_date', 'TEXT');
  addColumnIfMissingOn(database, 'jobs', 'sent_date', 'TEXT');
  addColumnIfMissingOn(
    database,
    'jobs',
    'sent_date_approximate',
    'INTEGER NOT NULL DEFAULT 0',
  );
  addColumnIfMissingOn(database, 'jobs', 'repost_of_job_id', 'INTEGER');
  addColumnIfMissingOn(database, 'jobs', 'folder', 'TEXT');

  database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_folder_unique
    ON jobs(folder)
    WHERE folder IS NOT NULL AND folder != '';

    CREATE TABLE IF NOT EXISTS application_changes (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id      INTEGER NOT NULL,
      actor       TEXT NOT NULL,
      action      TEXT NOT NULL,
      reason      TEXT,
      old_values  TEXT NOT NULL DEFAULT '{}',
      new_values  TEXT NOT NULL DEFAULT '{}',
      undo_of_id  INTEGER,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_application_changes_job
    ON application_changes(job_id, id);

    -- Agent list filters (limit up to 500) stay sub-second on this Mac.
    CREATE INDEX IF NOT EXISTS idx_jobs_application_stage ON jobs(application_stage);
    CREATE INDEX IF NOT EXISTS idx_jobs_fit ON jobs(fit);
    CREATE INDEX IF NOT EXISTS idx_jobs_channel ON jobs(channel);
    CREATE INDEX IF NOT EXISTS idx_jobs_follow_up_date ON jobs(follow_up_date);
  `);

  migrateApplicationStagesOn(database);
  seedDefaultSettings();
}

/**
 * One-time (idempotent) remap: legacy decision statuses → application_stage,
 * then restore collector/CV pipeline status from CV path / title.
 * Safe to re-run: only rows still on status=applied|rejected are rewritten.
 */
export function migrateApplicationStages() {
  migrateApplicationStagesOn(getDb());
}

function migrateApplicationStagesOn(database) {
  const pipelineStatusSql = `
    CASE
      WHEN cv_md_path IS NOT NULL AND cv_md_path != '' THEN 'cv_generated'
      WHEN title IS NOT NULL AND title != '' THEN 'parsed'
      ELSE 'raw'
    END`;

  database.run(`
    UPDATE jobs
    SET application_stage = 'sent',
        status = ${pipelineStatusSql}
    WHERE status = 'applied'
  `);

  database.run(`
    UPDATE jobs
    SET application_stage = 'rejected',
        status = ${pipelineStatusSql}
    WHERE status = 'rejected'
  `);
}

// Add a column to a table if it does not already exist (SQLite has no ADD COLUMN IF NOT EXISTS)
function addColumnIfMissingOn(database, table, column, type) {
  const cols = database.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    database.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

// Local calendar date as YYYY-MM-DD (due checks are human-local, not UTC).
export function localToday(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Return jobs matching the Jobs list filters
// (status, source, country, application_stage, fit, channel, missing follow-up, sort)
export function getJobs(filters = {}) {
  const conditions = [];
  const params = [];

  if (filters.status) {
    conditions.push('status = ?');
    params.push(filters.status);
  }
  if (filters.source) {
    conditions.push('source = ?');
    params.push(filters.source);
  }
  if (filters.country_code ?? filters.countryCode) {
    conditions.push('country_code = ?');
    params.push(filters.country_code ?? filters.countryCode);
  }
  if (filters.application_stage ?? filters.applicationStage) {
    conditions.push('application_stage = ?');
    params.push(filters.application_stage ?? filters.applicationStage);
  }
  if (filters.fit) {
    conditions.push('fit = ?');
    params.push(filters.fit);
  }
  if (filters.channel) {
    conditions.push('channel = ?');
    params.push(filters.channel);
  }
  if (filters.missing_follow_up ?? filters.missingFollowUp) {
    conditions.push("(follow_up_date IS NULL OR follow_up_date = '')");
  }

  const sort = filters.sort ?? 'created';
  let orderBy = 'created_at DESC';
  if (sort === 'follow_up_date') {
    orderBy =
      "CASE WHEN follow_up_date IS NULL OR follow_up_date = '' THEN 1 ELSE 0 END, follow_up_date ASC, id ASC";
  } else if (sort === 'sent_date') {
    orderBy =
      "CASE WHEN sent_date IS NULL OR sent_date = '' THEN 1 ELSE 0 END, sent_date ASC, id ASC";
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = getDb()
    .prepare(
      `SELECT ${JOB_SUMMARY_COLUMNS.join(', ')} FROM jobs ${where} ORDER BY ${orderBy}`,
    )
    .all(...params);

  const today = localToday();
  return rows.map((row) => {
    const job = toCamel(row);
    const stage = job.applicationStage;
    const closedLike = stage === 'closed' || stage === 'rejected' || stage === 'withdrawn';
    job.due = Boolean(job.followUpDate) && job.followUpDate <= today && !closedLike;
    return job;
  });
}

// Return one job with all fields, or null when missing

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Agent list shape (contracts/agent-http.md): optional filters, a hard row
 * cap, and an untruncated total count for the same WHERE clause. Limit
 * validation lives in the route; the default here is 50.
 */
export function listApplicationsForAgent(filters = {}) {
  const conditions = [];
  const params = [];

  if (filters.application_stage) {
    conditions.push('application_stage = ?');
    params.push(filters.application_stage);
  }
  if (filters.fit) {
    conditions.push('fit = ?');
    params.push(filters.fit);
  }
  if (filters.channel) {
    conditions.push('channel = ?');
    params.push(filters.channel);
  }
  if (filters.due_by) {
    conditions.push("follow_up_date IS NOT NULL AND follow_up_date != '' AND follow_up_date <= ?");
    params.push(filters.due_by);
  }
  if (filters.q) {
    const like = `%${escapeLike(filters.q)}%`;
    conditions.push(
      "(company LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR contact LIKE ? ESCAPE '\\')",
    );
    params.push(like, like, like);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = filters.limit ?? 50;

  const total = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM jobs ${where}`)
    .get(...params).n;

  const rows = getDb()
    .prepare(
      `SELECT ${AGENT_LIST_COLUMNS.join(', ')} FROM jobs ${where}
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(...params, limit);

  const today = localToday();
  const applications = rows.map((row) => {
    // Contract shape is snake_case for the short list rows.
    const application = { ...row };
    const stage = row.application_stage;
    const closedLike = stage === 'closed' || stage === 'rejected' || stage === 'withdrawn';
    application.due =
      Boolean(row.follow_up_date) && row.follow_up_date <= today && !closedLike;
    return application;
  });

  return { applications, total };
}

// Minimal rows used by likely-repost matching (no raw text, no salary/notes).
export function getRepostCandidates() {
  return getDb()
    .prepare(
      `SELECT id, company, title, source_url, apply_url, contact FROM jobs ORDER BY id ASC`,
    )
    .all();
}

// Return one job with all fields, or null when missing
export function getJobById(id) {
  const row = getDb().prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  return row ? parseJobRow(row) : null;
}

// Insert a job row and return the new id, or null when the source URL is a duplicate
export function insertJob(jobData) {
  const sourceUrl = jobData.sourceUrl ?? jobData.source_url ?? null;

  if (sourceUrl && jobExistsByUrl(sourceUrl)) {
    console.warn(`[WARN] [db] Skipping duplicate job for URL: ${sourceUrl}`);
    return null;
  }

  const row = normalizeJobInput(jobData);
  const trackerInput = pickTrackerColumns(row);
  const validated = validateApplicationFields(trackerInput, {
    existing: null,
    jobExists: (id) => Boolean(getJobById(id)),
    folderExists: folderLinkedToOther,
  });
  Object.assign(row, validated);
  if (!Object.prototype.hasOwnProperty.call(row, 'application_stage')) {
    row.application_stage = 'not_started';
  }

  const columns = Object.keys(row);
  const placeholders = columns.map(() => '?').join(', ');
  const stmt = getDb().prepare(
    `INSERT INTO jobs (${columns.join(', ')}) VALUES (${placeholders})`,
  );

  try {
    const result = stmt.run(...columns.map((col) => row[col]));
    return Number(result.lastInsertRowid);
  } catch (err) {
    if (String(err.message).includes('UNIQUE constraint failed')) {
      console.warn(`[WARN] [db] Skipping duplicate job (race): ${sourceUrl}`);
      return null;
    }
    throw err;
  }
}

// Delete a job by id; returns true when a row was removed
export function deleteJob(id) {
  const result = getDb().prepare('DELETE FROM jobs WHERE id = ?').run(id);
  return result.changes > 0;
}

// Partially update a job by id.
// Throws Error with code VALIDATION_ERROR when tracker fields are invalid.
export function updateJob(id, fields) {
  const existing = getJobById(id);
  if (!existing) return null;

  const normalized = { ...fields };

  // Backward-compat: long-lived status=applied|rejected → funnel stage + pipeline status
  if (normalized.status === 'applied') {
    normalized.applicationStage = 'sent';
    normalized.status = inferPipelineStatus(existing);
  } else if (normalized.status === 'rejected') {
    normalized.applicationStage = 'rejected';
    normalized.status = inferPipelineStatus(existing);
  }

  const row = normalizeJobInput(normalized);
  const trackerInput = pickTrackerColumns(row);
  const validated = validateApplicationFields(trackerInput, {
    existing,
    jobExists: (candidate) => Boolean(getJobById(candidate)),
    folderExists: folderLinkedToOther,
  });
  Object.assign(row, validated);

  const columns = Object.keys(row);

  if (columns.length === 0) return existing;

  const assignments = columns.map((col) => `${col} = ?`).join(', ');
  getDb()
    .prepare(`UPDATE jobs SET ${assignments} WHERE id = ?`)
    .run(...columns.map((col) => row[col]), id);

  // Keep applied_at as a legacy convenience; sent_date is the tracker field.
  // Stamp only on a real transition into `sent`, so re-saving an already-sent
  // application does not fabricate an applied timestamp.
  const becameSent =
    row.application_stage === 'sent' &&
    existing.applicationStage !== 'sent';
  if (becameSent) {
    stampAppliedAt(id);
  }

  return getJobById(id);
}

// Mark a job as applied: application_stage=sent, stamp applied_at (first wins)
export function markApplied(id, { appliedUrl = null } = {}) {
  const row = getDb()
    .prepare('SELECT applied_at, apply_url, cv_md_path, title FROM jobs WHERE id = ?')
    .get(id);
  if (!row) return null;

  const pipelineStatus = inferPipelineStatusRow(row);

  if (row.applied_at) {
    // Keep funnel stage in sync even when the timestamp was already recorded
    getDb()
      .prepare(
        `UPDATE jobs
         SET application_stage = 'sent',
             status = CASE
               WHEN status IN ('applied', 'rejected') THEN ?
               ELSE status
             END
         WHERE id = ?`,
      )
      .run(pipelineStatus, id);
    return getJobById(id);
  }

  const url = appliedUrl || row.apply_url || null;
  getDb()
    .prepare(
      `UPDATE jobs
       SET application_stage = 'sent',
           status = CASE
             WHEN status IN ('applied', 'rejected') THEN ?
             ELSE status
           END,
           applied_at = datetime('now'),
           applied_url = ?
       WHERE id = ?`,
    )
    .run(pipelineStatus, url, id);

  // If status was already a pipeline value, leave it; if still applied/rejected, fixed above.
  // Fresh mark-applied on a normal pipeline job: only set stage + stamps (status unchanged).
  return getJobById(id);
}

// Infer collector/CV pipeline status from job fields (camel or snake)
export function inferPipelineStatus(job) {
  if (job.cvMdPath ?? job.cv_md_path) return 'cv_generated';
  if (job.title) return 'parsed';
  return 'raw';
}

function inferPipelineStatusRow(row) {
  return inferPipelineStatus(row);
}

// Stamp applied_at / applied_url once when a job becomes applied
function stampAppliedAt(id) {
  getDb()
    .prepare(
      `UPDATE jobs
       SET applied_at = datetime('now'),
           applied_url = COALESCE(applied_url, apply_url)
       WHERE id = ?
         AND (applied_at IS NULL OR applied_at = '')`,
    )
    .run(id);
}

// Check whether a job with the same source URL already exists
export function jobExistsByUrl(sourceUrl) {
  if (!sourceUrl) return false;

  const row = getDb()
    .prepare('SELECT 1 AS found FROM jobs WHERE source_url = ? LIMIT 1')
    .get(sourceUrl);

  return Boolean(row);
}

// True when another application already uses this folder (T049).
function folderLinkedToOther(folder, excludeId = null) {
  if (!folder) return false;
  const row = getDb()
    .prepare('SELECT id FROM jobs WHERE folder = ? LIMIT 1')
    .get(folder);
  if (!row) return false;
  return excludeId === null || Number(row.id) !== Number(excludeId);
}

// Insert a collection run and return the new id
export function insertRun(runData) {
  const source = runData.source;
  const config = JSON.stringify(runData.config ?? {});
  const status = runData.status ?? 'running';
  const jobsFound = runData.jobs_found ?? runData.jobsFound ?? 0;
  const jobsNew = runData.jobs_new ?? runData.jobsNew ?? 0;
  const error = runData.error ?? null;
  const finishedAt = runData.finished_at ?? runData.finishedAt ?? null;

  const result = getDb()
    .prepare(
      `INSERT INTO runs (source, config, status, jobs_found, jobs_new, error, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(source, config, status, jobsFound, jobsNew, error, finishedAt);

  return Number(result.lastInsertRowid);
}

// Partially update a collection run by id
export function updateRun(id, fields) {
  const row = normalizeRunInput(fields);
  const columns = Object.keys(row);

  if (columns.length === 0) {
    return getRunById(id);
  }

  const assignments = columns.map((col) => `${col} = ?`).join(', ');
  getDb()
    .prepare(`UPDATE runs SET ${assignments} WHERE id = ?`)
    .run(...columns.map((col) => row[col]), id);

  return getRunById(id);
}

// Return one collection run by id, or null when missing
export function getRunById(id) {
  const row = getDb().prepare('SELECT * FROM runs WHERE id = ?').get(id);
  return row ? parseRunRow(row) : null;
}

// Return the most recent collection runs
export function getRecentRuns(limit = 20) {
  const rows = getDb()
    .prepare('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?')
    .all(limit);

  return rows.map(parseRunRow);
}

// Mark runs left in 'running' after a crash/restart so the UI unsticks
export function failOrphanedRuns() {
  const result = getDb()
    .prepare(
      `UPDATE runs
       SET status = 'error',
           error = 'Interrupted by server restart',
           finished_at = datetime('now')
       WHERE status = 'running'`,
    )
    .run();

  if (result.changes > 0) {
    console.warn(
      `[WARN] [db] Marked ${result.changes} orphaned run(s) as error`,
    );
  }

  return result.changes;
}

// Read one setting value, parsed from JSON
export function getSetting(key) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return null;

  try {
    return JSON.parse(row.value);
  } catch {
    return row.value;
  }
}

// Persist one setting value as JSON
export function setSetting(key, value) {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, JSON.stringify(value));
}

// Return all settings as a plain object
export function getAllSettings() {
  const rows = getDb().prepare('SELECT key, value FROM settings').all();
  const settings = {};

  for (const row of rows) {
    try {
      settings[row.key] = JSON.parse(row.value);
    } catch {
      settings[row.key] = row.value;
    }
  }

  return settings;
}

// Close the SQLite connection (no-op when it was never opened)
export function close() {
  if (sqlite) {
    sqlite.close();
    sqlite = null;
    databasePath = null;
  }
}

// ---------------------------------------------------------------------------
// History primitives (used by server/history.js and the export writer)
// ---------------------------------------------------------------------------

function parseChangeRow(row) {
  if (!row) return null;
  const change = toCamel(row);
  for (const field of ['oldValues', 'newValues']) {
    if (typeof change[field] === 'string') {
      try {
        change[field] = JSON.parse(change[field]);
      } catch {
        change[field] = {};
      }
    }
  }
  return change;
}
export function insertChangeRow(change) {
  const result = getDb()
    .prepare(
      `INSERT INTO application_changes
         (job_id, actor, action, reason, old_values, new_values, undo_of_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      change.job_id,
      change.actor,
      change.action,
      change.reason ?? null,
      JSON.stringify(change.old_values ?? {}),
      JSON.stringify(change.new_values ?? {}),
      change.undo_of_id ?? null,
      change.created_at ?? new Date().toISOString(),
    );
  return Number(result.lastInsertRowid);
}

export function getChangeById(id, jobId = null) {
  const row = jobId === null
    ? getDb().prepare('SELECT * FROM application_changes WHERE id = ?').get(id)
    : getDb()
        .prepare('SELECT * FROM application_changes WHERE id = ? AND job_id = ?')
        .get(id, jobId);
  return parseChangeRow(row);
}

export function getChangesForJob(jobId) {
  const rows = getDb()
    .prepare('SELECT * FROM application_changes WHERE job_id = ? ORDER BY id ASC')
    .all(jobId);
  return rows.map(parseChangeRow);
}

// Delete rows that were never undone and whose job row is still gone.
export function getUndoableDeleteChanges(limit = 10) {
  const rows = getDb()
    .prepare(
      `SELECT c.* FROM application_changes c
        WHERE c.action = 'delete'
          AND NOT EXISTS (
            SELECT 1 FROM application_changes u WHERE u.undo_of_id = c.id
          )
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = c.job_id)
        ORDER BY c.id DESC
        LIMIT ?`,
    )
    .all(limit);
  return rows.map(parseChangeRow);
}

export function getLaterChanges(jobId, afterId) {
  const rows = getDb()
    .prepare(
      'SELECT * FROM application_changes WHERE job_id = ? AND id > ? ORDER BY id ASC',
    )
    .all(jobId, afterId);
  return rows.map(parseChangeRow);
}

export function getAllChanges() {
  const rows = getDb()
    .prepare('SELECT * FROM application_changes ORDER BY id ASC')
    .all();
  return rows.map(parseChangeRow);
}

export function getAllJobRows() {
  return getDb().prepare('SELECT * FROM jobs ORDER BY id ASC').all();
}

// Run a function in one SQLite transaction.
export function transaction(fn) {
  return getDb().transaction(fn)();
}

// Insert a row verbatim (snake_case keys), preserving id/timestamps when present.
export function insertJobRowRaw(row) {
  const columns = Object.keys(row);
  const placeholders = columns.map(() => '?').join(', ');
  const result = getDb()
    .prepare(`INSERT INTO jobs (${columns.join(', ')}) VALUES (${placeholders})`)
    .run(...columns.map((col) => row[col]));
  return Number(result.lastInsertRowid);
}

// All columns of the jobs table, for restoring snapshots safely.
export function getJobColumns() {
  return getDb()
    .prepare('PRAGMA table_info(jobs)')
    .all()
    .map((col) => col.name);
}

export function getChangeColumns() {
  return getDb()
    .prepare('PRAGMA table_info(application_changes)')
    .all()
    .map((col) => col.name);
}

// Insert a change row verbatim (restore path), preserving id when present.
export function insertChangeRowRaw(row) {
  const columns = Object.keys(row);
  const placeholders = columns.map(() => '?').join(', ');
  const result = getDb()
    .prepare(
      `INSERT INTO application_changes (${columns.join(', ')}) VALUES (${placeholders})`,
    )
    .run(...columns.map((col) => row[col]));
  return Number(result.lastInsertRowid);
}

export function countRows(table) {
  if (table !== 'jobs' && table !== 'application_changes') {
    throw new Error(`Unsupported table: ${table}`);
  }
  return getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

/**
 * Undo one import confirm inside a single transaction: drop the job rows the
 * confirm inserted together with their `create` history rows (T066).
 *
 * Called when the insert transaction already committed but the success
 * bookkeeping failed, so a retry cannot duplicate the applications and the 500
 * reports a state that is actually restored. Throws ROLLBACK_FAILED (and keeps
 * the rows) when the delete did not take, so the route can report cleanup
 * failures instead of claiming `rolledBack`.
 */
export function deleteImportedRows(jobIds) {
  const ids = [...new Set((jobIds ?? []).map((id) => Number(id)))].filter(
    (id) => Number.isInteger(id) && id > 0,
  );
  if (ids.length === 0) return { jobs: 0, changes: 0 };

  const placeholders = ids.map(() => '?').join(', ');
  return transaction(() => {
    const changes = getDb()
      .prepare(
        `DELETE FROM application_changes
          WHERE action = 'create' AND job_id IN (${placeholders})`,
      )
      .run(...ids).changes;
    const jobs = getDb()
      .prepare(`DELETE FROM jobs WHERE id IN (${placeholders})`)
      .run(...ids).changes;

    const leftover = getDb()
      .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE id IN (${placeholders})`)
      .get(...ids).n;
    if (leftover > 0) {
      const err = new Error(
        `Import rollback left ${leftover} job row(s) in place`,
      );
      err.code = 'ROLLBACK_FAILED';
      throw err;
    }

    return { jobs, changes };
  });
}

// Allocate a unique folder relative to JOBHUNTER_DATA_DIR for UI-created rows.
export function allocateFolder(id, company, title) {
  const slug = [company, title]
    .filter(Boolean)
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'application';
  let candidate = `applications/${id}-${slug}`;
  let suffix = 2;
  while (
    getDb().prepare('SELECT 1 AS found FROM jobs WHERE folder = ?').get(candidate)
  ) {
    candidate = `applications/${id}-${slug}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export const db = {
  getJobs,
  getJobById,
  insertJob,
  updateJob,
  deleteJob,
  jobExistsByUrl,
  markApplied,
  insertRun,
  updateRun,
  getRunById,
  getRecentRuns,
  failOrphanedRuns,
  getSetting,
  setSetting,
  getAllSettings,
  close,
};

function snakeToCamel(str) {
  return str.replace(/_([a-z])/g, (_, char) => char.toUpperCase());
}

function camelToSnake(str) {
  return str.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
}

// Keep only the Appendix A tracker subset for validation.
function pickTrackerColumns(row) {
  const picked = {};
  for (const col of TRACKER_COLUMNS) {
    if (Object.prototype.hasOwnProperty.call(row, col)) picked[col] = row[col];
  }
  return picked;
}

function seedDefaultSettings() {
  if (getSetting('llm_provider') !== null) {
    const provider = getSetting('llm_provider');
    if (provider === 'ollama' || provider === 'anthropic') {
      setSetting('llm_provider', 'openai');
    }
    for (const key of ['ollama_base_url', 'ollama_model', 'anthropic_api_key']) {
      getDb().prepare('DELETE FROM settings WHERE key = ?').run(key);
    }
    const tasks = getSetting('llm_tasks');
    if (tasks && typeof tasks === 'object') {
      let changed = false;
      const next = {};
      for (const [task, cfg] of Object.entries(tasks)) {
        if (cfg && typeof cfg === 'object' && (cfg.provider === 'ollama' || cfg.provider === 'anthropic')) {
          next[task] = { ...cfg, provider: '' };
          changed = true;
        } else {
          next[task] = cfg;
        }
      }
      if (changed) setSetting('llm_tasks', next);
    }
    return;
  }

  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    setSetting(key, value);
  }
}

function parseJobRow(row) {
  const job = toCamel(row);

  for (const field of ['requiredSkills', 'niceToHave', 'responsibilities']) {
    if (typeof job[field] === 'string') {
      try {
        job[field] = JSON.parse(job[field]);
      } catch {
        // Keep the raw string when JSON parsing fails.
      }
    }
  }

  return job;
}

function parseRunRow(row) {
  const run = toCamel(row);

  if (typeof run.config === 'string') {
    try {
      run.config = JSON.parse(run.config);
    } catch {
      // Keep the raw string when JSON parsing fails.
    }
  }

  return run;
}

function normalizeJobInput(jobData) {
  const row = {};

  for (const [key, value] of Object.entries(jobData)) {
    if (value === undefined) continue;

    const column = camelToSnake(key);
    row[column] = JSON_COLUMNS.includes(column) && value !== null
      ? JSON.stringify(value)
      : value;
  }

  return row;
}

function normalizeRunInput(fields) {
  const row = {};

  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;

    const column = camelToSnake(key);
    row[column] = column === 'config' && typeof value !== 'string'
      ? JSON.stringify(value)
      : value;
  }

  return row;
}
