// Import preview / confirm / cancel plus the local export-restore endpoint.
import { randomUUID } from 'crypto';
import { existsSync, rmSync } from 'fs';
import path from 'path';
import { Router } from 'express';
import { resolveDataDir } from '../data-dir.js';
import { deleteImportedRows, getJobs, transaction } from '../db.js';
import { restoreExport } from '../export.js';
import { createApplication } from '../history.js';
import { validateApplicationFields } from '../validate-application.js';
import {
  buildPreviewRows,
  countStages,
  importAlreadyConfirmed,
  importConfirmedMarkerPath,
  loadMapping,
  markImportConfirmed,
} from '../import/mapping.js';
import {
  copyApplicationFolder,
  createApplicationFolder,
  folderCopied,
} from '../import/copy-folders.js';

const router = Router();
const sessions = new Map();
let hasConfirmedOnce = false;

const EDITABLE_ROW_FIELDS = [
  'targetFolder',
  'title',
  'company',
  'applicationStage',
  'closeReason',
  'sentDate',
  'sentDateApproximate',
  'channel',
  'deadline',
  'fit',
  'repostOfFolder',
  'notes',
];

function countRows(rows) {
  return { total: rows.length, ...countStages(rows) };
}

function safeFolderName(name) {
  const value = String(name ?? '').trim();
  if (
    !value ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    value === '.'
  ) {
    const err = new Error(`Invalid target folder: ${value}`);
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return value;
}

function normalizeRow(row) {
  const next = {};
  for (const field of EDITABLE_ROW_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(row, field)) next[field] = row[field];
  }
  return next;
}

// POST /import/preview — no writes, returns proposed rows and counts.
router.post('/import/preview', (req, res) => {
  const applicationsDir = req.body?.applicationsDir ?? null;

  const rows = buildPreviewRows({
    sourceDir: applicationsDir,
    // Undefined lets the importer derive the persisted first-confirm signal.
    hasConfirmedOnce: hasConfirmedOnce || undefined,
  });

  const previewId = randomUUID();
  sessions.set(previewId, {
    createdAt: Date.now(),
    sourceDir: applicationsDir,
    rows,
  });

  res.json({ previewId, rows, counts: countStages(rows) });
});

// PATCH /import/preview/:previewId — replace editable fields for sent rows.
router.patch('/import/preview/:previewId', (req, res) => {
  const session = sessions.get(req.params.previewId);
  if (!session) {
    return res.status(409).json({
      error: 'Preview is stale or expired',
      code: 'PREVIEW_STALE',
    });
  }

  const patches = req.body?.rows;
  if (!Array.isArray(patches)) {
    return res.status(400).json({
      error: 'Request body must include a rows array',
      code: 'VALIDATION_ERROR',
    });
  }

  const byKey = new Map();
  for (const row of session.rows) {
    byKey.set(row.sourceFolder ?? `target:${row.targetFolder}`, row);
  }

  try {
    for (const patch of patches) {
      const key = patch.sourceFolder ?? `target:${patch.targetFolder}`;
      const row = byKey.get(key) ?? byKey.get(patch.targetFolder);
      if (!row) continue;

      const changes = normalizeRow(patch);
      if ('targetFolder' in changes) {
        changes.targetFolder = safeFolderName(changes.targetFolder);
      }
      // Validate the stage together with the row's close reason (T047): a
      // closed row is only valid when it carries a close_reason.
      if ('applicationStage' in changes || 'closeReason' in changes) {
        const merged = { ...row, ...changes };
        validateApplicationFields(
          {
            application_stage: merged.applicationStage,
            close_reason: merged.closeReason,
          },
          { existing: null },
        );
      }
      Object.assign(row, changes);
    }
  } catch (err) {
    return res.status(err.code === 'VALIDATION_ERROR' ? 400 : 500).json({
      error: err.message,
      code: err.code ?? 'INTERNAL_ERROR',
    });
  }

  res.json({ rows: session.rows, counts: countStages(session.rows) });
});

// POST /import/preview/:previewId/cancel — discard without any writes.
router.post('/import/preview/:previewId/cancel', (req, res) => {
  const existed = sessions.delete(req.params.previewId);
  res.json({ cancelled: existed });
});

function existingFolderToJobId() {
  const map = new Map();
  for (const job of getJobs()) {
    if (job.folder) map.set(path.basename(job.folder), job.id);
  }
  return map;
}

// POST /import/preview/:previewId/confirm — copy folders and insert rows.
router.post('/import/preview/:previewId/confirm', (req, res) => {
  const session = sessions.get(req.params.previewId);
  if (!session) {
    return res.status(409).json({
      error: 'Preview is stale or expired',
      code: 'PREVIEW_STALE',
    });
  }

  const sourceDir =
    session.sourceDir ??
    process.env.JOBHUNTER_GENERAL_APPLICATIONS_DIR ??
    null;

  const mapping = loadMapping();
  const mappedFolders = new Set(mapping.folders.map((entry) => entry.folder));

  const result = {
    created: 0,
    skipped: 0,
    foldersCopied: 0,
    unmatched: 0,
  };

  const copiedTargets = [];
  const insertedJobIds = [];
  const cleanupErrors = [];
  const folderToJobId = existingFolderToJobId();
  const pending = [...session.rows];
  // Remember whether a marker already exists so a failed confirm only removes
  // the marker it wrote itself.
  const markerExistedBefore = importAlreadyConfirmed();

  try {
    // Copy folders first (do not overwrite existing private data).
    for (const row of pending) {
      const name = safeFolderName(row.targetFolder);
      if (row.alreadyImported || row.unmatchedAfterConfirm || folderCopied(name)) continue;

      if (row.sourceFolder) {
        copyApplicationFolder(sourceDir, name);
      } else {
        createApplicationFolder(name);
      }
      copiedTargets.push(name);
      result.foldersCopied += 1;
    }

    // The whole insert phase runs in one SQLite transaction (T065): if any
    // row fails validation or hits a constraint, every job row and every
    // `create` history row written so far is rolled back. Folders stay a
    // separate compensation step below because they live outside SQLite.
    transaction(() => {
      // Two-pass insert so `repost of` can resolve to a freshly created id.
      let progress = true;
      while (pending.length > 0 && progress) {
        progress = false;

        for (let index = 0; index < pending.length; index += 1) {
          const row = pending[index];
          if (row.alreadyImported || row.unmatchedAfterConfirm) continue;

          const repostTarget = row.repostOfFolder ?? null;
          if (repostTarget && !folderToJobId.has(repostTarget)) continue;

          const tracker = validateApplicationFields(
            {
              application_stage: row.applicationStage,
              close_reason: row.closeReason,
              fit: row.fit,
              channel: row.channel,
              sent_date: row.sentDate,
              sent_date_approximate: row.sentDateApproximate,
              deadline: row.deadline,
              folder: `applications/${row.targetFolder}`,
              repost_of_job_id: repostTarget ? folderToJobId.get(repostTarget) : null,
            },
            { existing: null },
          );

          const job = createApplication(
            {
              source: 'import',
              sourceUrl: null,
              rawText: `Imported application ${row.targetFolder}`,
              title: row.title ?? null,
              company: row.company ?? null,
              applicationStage: tracker.application_stage,
              closeReason: tracker.close_reason ?? null,
              fit: tracker.fit ?? null,
              channel: tracker.channel ?? null,
              sentDate: tracker.sent_date ?? null,
              sentDateApproximate: tracker.sent_date_approximate ?? 0,
              deadline: tracker.deadline ?? null,
              folder: tracker.folder,
              repostOfJobId: tracker.repost_of_job_id ?? null,
            },
            { actor: 'import' },
          );

          if (job) {
            result.created += 1;
            insertedJobIds.push(job.id);
            folderToJobId.set(row.targetFolder, job.id);
          }
          pending.splice(index, 1);
          index -= 1;
          progress = true;
        }
      }

      for (const row of pending) {
        if (row.alreadyImported) {
          result.skipped += 1;
          if (row.sourceFolder && !mappedFolders.has(row.sourceFolder)) result.unmatched += 1;
        } else if (row.unmatchedAfterConfirm) {
          result.unmatched += 1;
        } else {
          // Unresolvable repost chain: create without the link.
          const tracker = validateApplicationFields(
            {
              application_stage: row.applicationStage,
              close_reason: row.closeReason,
              fit: row.fit,
              channel: row.channel,
              sent_date: row.sentDate,
              sent_date_approximate: row.sentDateApproximate,
              deadline: row.deadline,
              folder: `applications/${row.targetFolder}`,
            },
            { existing: null },
          );
          const job = createApplication(
            {
              source: 'import',
              rawText: `Imported application ${row.targetFolder}`,
              title: row.title ?? null,
              company: row.company ?? null,
              applicationStage: tracker.application_stage,
              closeReason: tracker.close_reason ?? null,
              fit: tracker.fit ?? null,
              channel: tracker.channel ?? null,
              sentDate: tracker.sent_date ?? null,
              sentDateApproximate: tracker.sent_date_approximate ?? 0,
              deadline: tracker.deadline ?? null,
              folder: tracker.folder,
            },
            { actor: 'import' },
          );
          if (job) {
            result.created += 1;
            insertedJobIds.push(job.id);
            folderToJobId.set(row.targetFolder, job.id);
          }
        }
      }
    });

    // Success bookkeeping, ordered so a failed marker write cannot drop the
    // session for rows it did not confirm (T066): the marker lands on disk
    // first, then the in-memory session goes away.
    markImportConfirmed();
    sessions.delete(req.params.previewId);
    hasConfirmedOnce = true;

    res.json({ ...result, counts: countRows(session.rows) });
  } catch (err) {
    // A failure after the insert transaction committed (marker write, session
    // bookkeeping) must hand back every row this confirm inserted, with its
    // `create` history row, in one transaction. Otherwise the 500 would claim
    // `rolledBack` while the jobs stay behind and a retry duplicates them.
    let rowsRestored = true;
    if (insertedJobIds.length > 0) {
      try {
        deleteImportedRows(insertedJobIds);
      } catch (dbErr) {
        rowsRestored = false;
        const message = `could not delete the job rows this confirm inserted: ${dbErr.message}`;
        console.error(`[import] confirm cleanup: ${message}`);
        cleanupErrors.push(message);
      }
    }

    let applicationsDirPath = null;
    try {
      applicationsDirPath = path.join(resolveDataDir(), 'applications');
    } catch (dirErr) {
      cleanupErrors.push(`could not resolve the data dir: ${dirErr.message}`);
    }

    // Compensate the folder copies the same way (folders live outside SQLite).
    for (const name of copiedTargets) {
      if (!applicationsDirPath) break;
      try {
        rmSync(path.join(applicationsDirPath, name), { recursive: true, force: true });
      } catch (cleanupErr) {
        const message = `could not remove copied folder ${name}: ${cleanupErr.message}`;
        console.error(`[import] confirm cleanup: ${message}`);
        cleanupErrors.push(message);
      }
    }

    // Drop a partially written first-confirm marker, unless one was already
    // there from an earlier successful confirm.
    if (!markerExistedBefore) {
      try {
        const marker = importConfirmedMarkerPath();
        if (existsSync(marker)) rmSync(marker, { force: true });
      } catch (markerErr) {
        const message = `could not remove the confirm marker: ${markerErr.message}`;
        console.error(`[import] confirm cleanup: ${message}`);
        cleanupErrors.push(message);
      }
    }

    const restored = rowsRestored && cleanupErrors.length === 0;
    const status = err.code === 'VALIDATION_ERROR' ? 400 : 500;
    res.status(status).json({
      error: err.message,
      code: err.code ?? 'INTERNAL_ERROR',
      rolledBack: restored,
      ...(restored ? {} : { cleanupErrors }),
    });
  }
});

// POST /export/restore — restore JSONL export into an empty DB (local/dev).
router.post('/export/restore', (req, res) => {
  const exportDir = req.body?.exportDir ?? 'export';
  try {
    const result = restoreExport(exportDir);
    res.json(result);
  } catch (err) {
    const status =
      err.code === 'VALIDATION_ERROR' ? 400 : err.code === 'NOT_FOUND' ? 404 : 500;
    res.status(status).json({
      error: err.message,
      code: err.code ?? 'INTERNAL_ERROR',
    });
  }
});

export default router;

// Exposed for self-checks that want to reset the first-confirm flag.
export function resetImportSessionState() {
  sessions.clear();
  hasConfirmedOnce = false;
}

// Exposed for the wire contract (UI helper) and self-checks.
export function importConfirmedOnce() {
  return hasConfirmedOnce || importAlreadyConfirmed();
}
