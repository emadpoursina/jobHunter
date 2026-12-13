// Readable export of applications + history under $JOBHUNTER_DATA_DIR/export/.
// The snapshot intentionally never reads the settings table, .env, or keys.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { isInside, resolveDataDir } from './data-dir.js';
import {
  countRows,
  getChangeColumns,
  getAllChanges,
  getAllJobRows,
  getJobColumns,
  insertChangeRowRaw,
  insertJobRowRaw,
  transaction,
} from './db.js';

const DEBOUNCE_MS = Number(process.env.JOBHUNTER_EXPORT_DEBOUNCE_MS) || 30000;
let timer = null;
// A scheduled write has not landed yet, so the snapshot is behind the store.
let pending = false;

export function exportDirPath(dataDir = resolveDataDir()) {
  return path.join(dataDir, 'export');
}

// Schedule a debounced export after a data change (never more than ~60s later).
export function scheduleExport() {
  pending = true;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    try {
      // An empty store next to a populated snapshot is the restore case: never
      // write the snapshot down to nothing from a debounced timer.
      if (snapshotIsRestorable()) {
        pending = false;
        console.warn(
          '[WARN] [export] Store is empty but the snapshot holds data — skipping the scheduled write so the snapshot stays restorable',
        );
        return;
      }
      writeExportNow();
    } catch (err) {
      console.error(`[WARN] [export] ${err.message}`);
    }
  }, Math.min(DEBOUNCE_MS, 60000));
  timer.unref?.();
}

export function cancelScheduledExport() {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
}

function jsonl(rows) {
  return rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');
}

function parseChangeForExport(change) {
  return {
    id: change.id,
    job_id: change.jobId,
    actor: change.actor,
    action: change.action,
    reason: change.reason,
    old_values: change.oldValues,
    new_values: change.newValues,
    undo_of_id: change.undoOfId,
    created_at: change.createdAt,
  };
}

// Newest change id currently in the store (0 when no history yet).
export function newestStoreChangeId() {
  const changes = getAllChanges();
  return changes.reduce((max, change) => Math.max(max, Number(change.id) || 0), 0);
}

// Newest change id already present in export/history.jsonl (0 when missing).
export function newestExportedChangeId(dataDir = resolveDataDir()) {
  const rows = readJsonl(path.join(exportDirPath(dataDir), 'history.jsonl'));
  return rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
}

// True when the snapshot is missing or older than the newest change row.
export function exportIsStale(dataDir = resolveDataDir()) {
  if (!existsSync(path.join(exportDirPath(dataDir), 'applications.jsonl'))) return true;
  return newestExportedChangeId(dataDir) < newestStoreChangeId();
}

// Rows currently in the readable snapshot (0 when a file is missing/unreadable).
export function snapshotRowCounts(dataDir = resolveDataDir()) {
  const dir = exportDirPath(dataDir);
  const count = (name) => {
    try {
      return readJsonl(path.join(dir, name)).length;
    } catch {
      return 0;
    }
  };
  return { applications: count('applications.jsonl'), history: count('history.jsonl') };
}

// True when neither applications nor history rows are in the store yet.
export function storeIsEmpty() {
  return countRows('jobs') === 0 && countRows('application_changes') === 0;
}

/**
 * The restore case (contracts/export-snapshot.md): a recreated, empty
 * `db/jobs.db` sitting next to a populated snapshot that is the only copy of the
 * data. Rewriting the snapshot from the empty store would destroy it, so the
 * startup/shutdown catch-up has to leave those files alone.
 */
export function snapshotIsRestorable(dataDir = resolveDataDir()) {
  if (!storeIsEmpty()) return false;
  const snapshot = snapshotRowCounts(dataDir);
  return snapshot.applications > 0 || snapshot.history > 0;
}

/**
 * Bring the snapshot up to date against the current store. Called on server
 * start and on shutdown so a stop inside the debounce window cannot leave the
 * readable export behind the live database.
 */
export function catchUpExport({ force = false, log = console } = {}) {
  const dataDir = resolveDataDir();
  if (snapshotIsRestorable(dataDir)) {
    const snapshot = snapshotRowCounts(dataDir);
    log?.warn?.(
      `[WARN] [export] Store is empty but the snapshot holds ${snapshot.applications} applications and ${snapshot.history} history rows — leaving it in place so POST /api/export/restore can still reproduce it`,
    );
    return {
      skipped: true,
      reason: 'empty-store-populated-snapshot',
      ...snapshot,
      dir: exportDirPath(dataDir),
    };
  }

  if (!force && !pending && !exportIsStale(dataDir)) {
    return { skipped: true, applications: 0, history: 0, dir: exportDirPath(dataDir) };
  }

  cancelScheduledExport();
  const written = writeExportNow();
  log?.log?.(
    `[INFO] [export] Snapshot refreshed (${written.applications} applications, ${written.history} history rows)`,
  );
  return { skipped: false, ...written };
}

// Write applications.jsonl + history.jsonl immediately.
export function writeExportNow() {
  const dataDir = resolveDataDir();
  const dir = exportDirPath(dataDir);
  mkdirSync(dir, { recursive: true });

  const applications = getAllJobRows();
  const changes = getAllChanges().map(parseChangeForExport);

  writeFileSync(path.join(dir, 'applications.jsonl'), jsonl(applications), 'utf8');
  writeFileSync(path.join(dir, 'history.jsonl'), jsonl(changes), 'utf8');
  pending = false;

  return {
    dir,
    applications: applications.length,
    history: changes.length,
  };
}

function pickKnownColumns(row, allowed) {
  const picked = {};
  for (const column of allowed) {
    if (Object.prototype.hasOwnProperty.call(row, column)) picked[column] = row[column];
  }
  return picked;
}

function readJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/**
 * Restore an export into the current (empty by default) database.
 * Folders are not copied; rows keep their `folder` value.
 */
export function restoreExport(exportDir = 'export', { requireEmpty = true } = {}) {
  const dataDir = resolveDataDir();
  const dir = path.resolve(dataDir, exportDir);
  if (!isInside(dir, path.resolve(dataDir))) {
    const err = new Error('exportDir must stay inside JOBHUNTER_DATA_DIR');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const applicationsFile = path.join(dir, 'applications.jsonl');
  const historyFile = path.join(dir, 'history.jsonl');
  if (!existsSync(applicationsFile)) {
    const err = new Error(`Export not found: ${applicationsFile}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  if (requireEmpty && (countRows('jobs') > 0 || countRows('application_changes') > 0)) {
    const err = new Error('Restore requires an empty database');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const applications = readJsonl(applicationsFile);
  const history = readJsonl(historyFile);
  const jobColumns = getJobColumns();
  const changeColumns = getChangeColumns();

  transaction(() => {
    for (const application of applications) {
      const row = pickKnownColumns(application, jobColumns);
      for (const field of ['required_skills', 'nice_to_have', 'responsibilities']) {
        if (row[field] != null && typeof row[field] !== 'string') {
          row[field] = JSON.stringify(row[field]);
        }
      }
      insertJobRowRaw(row);
    }

    for (const change of history) {
      const row = pickKnownColumns(change, changeColumns);
      for (const field of ['old_values', 'new_values']) {
        if (row[field] != null && typeof row[field] !== 'string') {
          row[field] = JSON.stringify(row[field]);
        }
      }
      insertChangeRowRaw(row);
    }
  });

  return { applications: applications.length, history: history.length };
}
