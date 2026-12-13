// Application change records and undo.
//
// History rows store snake_case field maps so they can be replayed against the
// jobs table. Undo restores every key from the original row's old_values.
import {
  countRows,
  deleteJob,
  getChangeById,
  getChangesForJob,
  getJobById,
  getLaterChanges,
  getUndoableDeleteChanges,
  insertChangeRow,
  insertJob,
  insertJobRowRaw,
  transaction,
  updateJob,
} from './db.js';
import { scheduleExport } from './export.js';

const TRACKER_SNAPSHOT_FIELDS = [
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

const SNAPSHOT_EXCLUDED = new Set(['updated_at', 'created_at']);
const JSON_FIELDS = new Set(['required_skills', 'nice_to_have', 'responsibilities']);

function snakeKey(key) {
  return key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
}

// Convert an API job object into a snake_case snapshot of durable fields.
export function jobSnapshot(job, { includeId = false } = {}) {
  const snapshot = {};
  for (const [key, value] of Object.entries(job ?? {})) {
    if (key === 'due') continue;
    const snake = snakeKey(key);
    if (SNAPSHOT_EXCLUDED.has(snake)) continue;
    if (!includeId && snake === 'id') continue;
    snapshot[snake] = value;
  }
  if (includeId && job?.id != null) snapshot.id = job.id;
  return snapshot;
}

function valuesEqual(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

// Record a change row. Returns the created change (camelCase).
export function recordChange({
  jobId,
  actor = 'ui',
  action,
  reason = null,
  oldValues = {},
  newValues = {},
  undoOfId = null,
}) {
  const id = insertChangeRow({
    job_id: jobId,
    actor,
    action,
    reason,
    old_values: oldValues,
    new_values: newValues,
    undo_of_id: undoOfId,
    created_at: new Date().toISOString(),
  });
  scheduleExport();
  return getChangeById(id, jobId);
}

function hasTrackerStage(job) {
  return Boolean(job?.applicationStage ?? job?.application_stage);
}

/**
 * Create one application row plus its `create` history record.
 * Allocates a unique folder when none is supplied.
 */
export function createApplication(
  jobData,
  { actor = 'ui', reason = null, defaultReceivedDate = actor !== 'import' } = {},
) {
  return transaction(() => {
    const now = new Date();
    const input = { ...jobData };
    if (defaultReceivedDate && !input.receivedDate && !input.received_date) {
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      input.receivedDate = `${y}-${m}-${d}`;
    }

    const id = insertJob(input);
    if (id === null) return null;

    let job = getJobById(id);
    if (!job.folder) {
      const folder = `applications/${id}-${slugFor(job)}`;
      job = updateJob(id, { folder });
    }

    const newValues = jobSnapshot(job);
    recordChange({
      jobId: id,
      actor,
      action: 'create',
      reason,
      oldValues: {},
      newValues,
    });

    return job;
  });
}

function slugFor(job) {
  return (
    [job.company, job.title]
      .filter(Boolean)
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'application'
  );
}

/**
 * Update an application and record only the fields that actually changed.
 * `updates` may be camelCase or snake_case.
 */
export function updateApplication(id, updates, { actor = 'ui', reason = null } = {}) {
  return transaction(() => {
    const existing = getJobById(id);
    if (!existing) return null;

    const updated = updateJob(id, updates);
    if (!updated) return null;

    const before = jobSnapshot(existing);
    const after = jobSnapshot(updated);
    const oldValues = {};
    const newValues = {};

    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (valuesEqual(before[key], after[key])) continue;
      oldValues[key] = before[key] ?? null;
      newValues[key] = after[key] ?? null;
    }

    if (Object.keys(newValues).length === 0) {
      return { job: updated, change: null };
    }

    const change = recordChange({
      jobId: id,
      actor,
      action: 'update',
      reason,
      oldValues,
      newValues,
    });

    return { job: updated, change };
  });
}

// Delete an application and record the full previous row for undo.
export function deleteApplication(id, { actor = 'ui', reason = null } = {}) {
  return transaction(() => {
    const existing = getJobById(id);
    if (!existing) return null;

    const oldValues = jobSnapshot(existing, { includeId: true });
    deleteJob(id);
    const change = recordChange({
      jobId: id,
      actor,
      action: 'delete',
      reason,
      oldValues,
      newValues: {},
    });

    return { job: existing, change };
  });
}

export function getHistory(jobId) {
  return getChangesForJob(jobId);
}

/**
 * Recent deletes whose job row is still gone and whose delete was not undone.
 * The delete snapshot is the only remaining copy of the application, so it is
 * what the Jobs page lists as "recently deleted" with an Undo affordance.
 */
export function getRecentDeletes(limit = 10) {
  return getUndoableDeleteChanges(limit).map((change) => {
    const snapshot = change.oldValues ?? {};
    return {
      jobId: change.jobId,
      changeId: change.id,
      deletedAt: change.createdAt,
      actor: change.actor,
      reason: change.reason,
      title: snapshot.title ?? null,
      company: snapshot.company ?? null,
      location: snapshot.location ?? null,
      applicationStage: snapshot.application_stage ?? null,
      sentDate: snapshot.sent_date ?? null,
      folder: snapshot.folder ?? null,
    };
  });
}

function findConflict(change) {
  const keys = new Set(Object.keys(change.oldValues ?? {}));
  const later = getLaterChanges(change.jobId, change.id);

  for (const next of later) {
    if (next.action === 'delete' || next.action === 'undo') return next;
    const touched = Object.keys(next.newValues ?? {});
    if (touched.some((key) => keys.has(key))) return next;
  }

  return null;
}

/**
 * Undo one change. Restores every key in its old_values in one transaction.
 * Returns `{ job, undo }` or `{ conflict: newerChange }`.
 */
export function undoChange(jobId, changeId) {
  return transaction(() => {
    const change = getChangeById(changeId, jobId);
    if (!change) {
      const err = new Error('Change not found');
      err.code = 'NOT_FOUND';
      throw err;
    }

    if (change.action === 'create') {
      const later = getLaterChanges(jobId, change.id);
      if (later.length > 0) return { conflict: later[0] };

      const existing = getJobById(jobId);
      if (!existing) {
        const err = new Error('Application not found');
        err.code = 'NOT_FOUND';
        throw err;
      }

      const oldValues = jobSnapshot(existing, { includeId: true });
      deleteJob(jobId);
      const undo = recordChange({
        jobId,
        actor: 'ui',
        action: 'undo',
        reason: 'Undo create',
        oldValues,
        newValues: {},
        undoOfId: change.id,
      });
      return { job: null, undo };
    }

    const conflict = findConflict(change);
    if (conflict) return { conflict };

    if (change.action === 'delete') {
      const row = { ...change.oldValues };
      for (const field of JSON_FIELDS) {
        if (Array.isArray(row[field])) row[field] = JSON.stringify(row[field]);
      }
      insertJobRowRaw(row);
      const restored = getJobById(row.id);
      const undo = recordChange({
        jobId: row.id,
        actor: 'ui',
        action: 'undo',
        reason: 'Undo delete',
        oldValues: {},
        newValues: jobSnapshot(restored),
        undoOfId: change.id,
      });
      return { job: restored, undo };
    }

    const existing = getJobById(jobId);
    if (!existing) {
      const err = new Error('Application not found');
      err.code = 'NOT_FOUND';
      throw err;
    }

    const restoreFields = { ...change.oldValues };
    delete restoreFields.id;
    delete restoreFields.created_at;
    delete restoreFields.updated_at;

    const before = jobSnapshot(existing);
    const restored = updateJob(jobId, restoreFields);
    const after = jobSnapshot(restored);

    const oldValues = {};
    const newValues = {};
    const keys = new Set(Object.keys(change.oldValues ?? {}));
    for (const key of keys) {
      if (key === 'id' || key === 'created_at' || key === 'updated_at') continue;
      oldValues[key] = before[key] ?? null;
      newValues[key] = after[key] ?? null;
    }

    const undo = recordChange({
      jobId,
      actor: 'ui',
      action: 'undo',
      reason: `Undo change ${change.id}`,
      oldValues,
      newValues,
      undoOfId: change.id,
    });

    return { job: restored, undo };
  });
}

// Cheap readiness helper used by self-checks.
export function applicationCount() {
  return countRows('jobs');
}

export { hasTrackerStage, TRACKER_SNAPSHOT_FIELDS };
