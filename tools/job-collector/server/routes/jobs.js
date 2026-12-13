import { existsSync, readdirSync, realpathSync, statSync } from 'fs';
import path from 'path';
import { Router } from 'express';
import {
  getJobById,
  getJobs,
  inferPipelineStatus,
  jobExistsByUrl,
  localToday,
} from '../db.js';
import { resolveDataDir, isInside } from '../data-dir.js';
import {
  deleteApplication,
  getHistory,
  getRecentDeletes,
  undoChange,
  updateApplication,
} from '../history.js';
import { normalizeTrackerInput } from '../validate-application.js';

const router = Router();

const OPENABLE_EXTENSIONS = new Set(['.pdf', '.txt', '.md']);
const CONTENT_TYPES = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

// Parse and validate a numeric job id from route params
function parseJobId(rawId) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

// Normalize applyUrl: empty → null; non-empty must be http(s)
export function normalizeApplyUrl(value) {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') {
    return { error: 'applyUrl must be a string' };
  }

  const trimmed = value.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { error: 'applyUrl must use http or https' };
    }
    return parsed.href;
  } catch {
    return { error: 'applyUrl must be a valid URL' };
  }
}

function addDays(dateString, days) {
  const [year, month, day] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Accept only a real date-only string; null/empty means "not provided".
function normalizeDateOnly(value) {
  if (value === undefined || value === null) return { provided: false };
  if (typeof value !== 'string') return { error: 'followUpDate must be a date string' };
  const trimmed = value.trim();
  if (!trimmed) return { provided: true, value: null };
  if (!DATE_RE.test(trimmed)) return { error: 'followUpDate must be YYYY-MM-DD' };
  const [year, month, day] = trimmed.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return { error: 'followUpDate must be a real date' };
  }
  return { provided: true, value: trimmed };
}

function isTrackerField(key) {
  return [
    'applicationStage',
    'application_stage',
    'closeReason',
    'close_reason',
    'fit',
    'fit_note',
    'fitNote',
    'channel',
    'contact',
    'nextAction',
    'next_action',
    'followUpDate',
    'follow_up_date',
    'deadline',
    'receivedDate',
    'received_date',
    'sentDate',
    'sent_date',
    'sentDateApproximate',
    'sent_date_approximate',
    'repostOfJobId',
    'repost_of_job_id',
    'folder',
  ].includes(key);
}

// Return all jobs, optionally filtered/sorted per contracts/tracker-http.md
router.get('/', (req, res) => {
  const {
    status,
    source,
    country_code: countryCode,
    application_stage: applicationStage,
    fit,
    channel,
    missing_follow_up: missingFollowUp,
    sort,
  } = req.query;
  const filters = {};

  if (status) filters.status = status;
  if (source) filters.source = source;
  if (countryCode) filters.country_code = countryCode;
  if (applicationStage) filters.application_stage = applicationStage;
  if (fit) filters.fit = fit;
  if (channel) filters.channel = channel;
  if (missingFollowUp === '1' || missingFollowUp === 'true') filters.missing_follow_up = true;
  if (sort === 'follow_up_date' || sort === 'sent_date') filters.sort = sort;

  res.json({ jobs: getJobs(filters) });
});

// List recent deletes that can still be undone from the UI.
// Declared before `/:id` so the literal path wins over the id param.
router.get('/deleted', (req, res) => {
  const requested = Number(req.query.limit ?? 10);
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 50) : 10;
  res.json({ deleted: getRecentDeletes(limit) });
});

// Return one job with all fields
router.get('/:id', (req, res) => {
  const id = parseJobId(req.params.id);
  if (id === null) {
    return res.status(400).json({
      error: 'Invalid job id',
      code: 'VALIDATION_ERROR',
    });
  }

  const job = getJobById(id);
  if (!job) {
    return res.status(404).json({
      error: 'Job not found',
      code: 'NOT_FOUND',
    });
  }

  res.json({ job });
});

// Partially update a job's mutable fields through shared validation + history
router.patch('/:id', (req, res) => {
  const id = parseJobId(req.params.id);
  if (id === null) {
    return res.status(400).json({
      error: 'Invalid job id',
      code: 'VALIDATION_ERROR',
    });
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      error: 'Request body must be a JSON object',
      code: 'VALIDATION_ERROR',
    });
  }

  const existing = getJobById(id);
  if (!existing) {
    return res.status(404).json({
      error: 'Job not found',
      code: 'NOT_FOUND',
    });
  }

  const updates = { ...body };
  const reason = typeof body.reason === 'string' ? body.reason : null;
  delete updates.reason;

  if (updates.status === 'neutral') {
    updates.status = inferPipelineStatus(existing);
  }

  if ('applyUrl' in updates) {
    const normalized = normalizeApplyUrl(updates.applyUrl);
    if (normalized && typeof normalized === 'object' && 'error' in normalized) {
      return res.status(400).json({
        error: normalized.error,
        code: 'VALIDATION_ERROR',
      });
    }
    updates.applyUrl = normalized;
  }

  // The listing/source link is user-editable so imported slugs can be corrected.
  if ('sourceUrl' in updates) {
    const normalized = normalizeApplyUrl(updates.sourceUrl);
    if (normalized && typeof normalized === 'object' && 'error' in normalized) {
      return res.status(400).json({
        error: normalized.error.replace('applyUrl', 'sourceUrl'),
        code: 'VALIDATION_ERROR',
      });
    }
    if (normalized && normalized !== existing.sourceUrl && jobExistsByUrl(normalized)) {
      return res.status(400).json({
        error: 'sourceUrl is already used by another application',
        code: 'VALIDATION_ERROR',
      });
    }
    updates.sourceUrl = normalized;
  }

  const tracker = normalizeTrackerInput(updates);
  const requestedStage = tracker.application_stage ?? existing.applicationStage;
  const sentDateProvided =
    Object.prototype.hasOwnProperty.call(tracker, 'sent_date');
  const sentDateValue = sentDateProvided ? tracker.sent_date : existing.sentDate;
  const followUpProvided = Object.prototype.hasOwnProperty.call(tracker, 'follow_up_date');
  const followUpValue = followUpProvided ? tracker.follow_up_date : existing.followUpDate;

  // Stage → sent with an empty date stores today's local date (date-only).
  // Only on an actual transition: saving an already-`sent` application to edit
  // the follow-up, a note, or to clear a date must not fabricate a sent date
  // (an unknown sent date has to be able to stay empty, FR-009 / FR-014).
  const stageTransitionToSent =
    requestedStage === 'sent' && existing.applicationStage !== 'sent';
  if (stageTransitionToSent && !sentDateValue) {
    updates.sentDate = localToday();
    updates.sentDateApproximate = 0;
  }

  try {
    const result = updateApplication(id, updates, { actor: 'ui', reason });
    if (!result) {
      return res.status(404).json({
        error: 'Job not found',
        code: 'NOT_FOUND',
      });
    }

    const response = { job: result.job, change: result.change };
    // Propose a follow-up only when this save is the stage→sent transition.
    if (stageTransitionToSent && !followUpValue) {
      response.proposedFollowUpDate = addDays(localToday(), 7);
    }
    res.json(response);
  } catch (err) {
    if (err?.code === 'VALIDATION_ERROR') {
      return res.status(400).json({
        error: err.message,
        code: 'VALIDATION_ERROR',
      });
    }
    throw err;
  }
});

// Mark a job as applied (sets sent + date-only sent_date and records history)
router.post('/:id/applied', (req, res) => {
  const id = parseJobId(req.params.id);
  if (id === null) {
    return res.status(400).json({
      error: 'Invalid job id',
      code: 'VALIDATION_ERROR',
    });
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      error: 'Request body must be a JSON object',
      code: 'VALIDATION_ERROR',
    });
  }

  const existing = getJobById(id);
  if (!existing) {
    return res.status(404).json({
      error: 'Job not found',
      code: 'NOT_FOUND',
    });
  }

  const appliedUrl =
    typeof body.appliedUrl === 'string' ? body.appliedUrl : null;

  // An explicit follow-up date is stored; omitting it returns a today+7 proposal
  // so every quick stage→sent path can surface an editable follow-up.
  const followUpInput = normalizeDateOnly(
    body.followUpDate ?? body.follow_up_date,
  );
  if (followUpInput.error) {
    return res.status(400).json({
      error: followUpInput.error,
      code: 'VALIDATION_ERROR',
    });
  }

  const updates = {
    applicationStage: 'sent',
    sentDate: existing.sentDate || localToday(),
  };
  if (appliedUrl) updates.appliedUrl = appliedUrl;
  if (followUpInput.provided) updates.followUpDate = followUpInput.value;

  try {
    const result = updateApplication(id, updates, { actor: 'ui' });
    const response = { job: result.job, change: result.change };
    const followUpValue = followUpInput.provided
      ? followUpInput.value
      : result.job?.followUpDate ?? existing.followUpDate ?? null;
    if (!followUpValue) {
      response.proposedFollowUpDate = addDays(result.job?.sentDate || localToday(), 7);
    }
    res.json(response);
  } catch (err) {
    if (err?.code === 'VALIDATION_ERROR') {
      return res.status(400).json({
        error: err.message,
        code: 'VALIDATION_ERROR',
      });
    }
    throw err;
  }
});

// Hard-delete a job record and write a delete history row (undoable)
router.delete('/:id', (req, res) => {
  const id = parseJobId(req.params.id);
  if (id === null) {
    return res.status(400).json({
      error: 'Invalid job id',
      code: 'VALIDATION_ERROR',
    });
  }

  const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
  const result = deleteApplication(id, { actor: 'ui', reason });
  if (!result) {
    return res.status(404).json({
      error: 'Job not found',
      code: 'NOT_FOUND',
    });
  }

  res.json({ deleted: true, undo: result.change });
});

// Return history rows for one job (oldest first)
router.get('/:id/history', (req, res) => {
  const id = parseJobId(req.params.id);
  if (id === null) {
    return res.status(400).json({
      error: 'Invalid job id',
      code: 'VALIDATION_ERROR',
    });
  }

  if (!getJobById(id)) {
    return res.status(404).json({
      error: 'Job not found',
      code: 'NOT_FOUND',
    });
  }

  res.json({ changes: getHistory(id) });
});

// Undo one history row, refusing when a later change touched the same fields
router.post('/:id/history/:changeId/undo', (req, res) => {
  const id = parseJobId(req.params.id);
  const changeId = parseJobId(req.params.changeId);
  if (id === null || changeId === null) {
    return res.status(400).json({
      error: 'Invalid job or change id',
      code: 'VALIDATION_ERROR',
    });
  }

  if (!getJobById(id) && !getHistory(id).some((change) => change.id === changeId)) {
    return res.status(404).json({
      error: 'Job not found',
      code: 'NOT_FOUND',
    });
  }

  try {
    const result = undoChange(id, changeId);
    if (result.conflict) {
      return res.status(409).json({
        error: 'A later change touched the same fields. Undo that change first.',
        code: 'UNDO_CONFLICT',
        newerChange: result.conflict,
      });
    }
    res.json({ job: result.job, undo: result.undo });
  } catch (err) {
    const status =
      err.code === 'NOT_FOUND' ? 404 : err.code === 'VALIDATION_ERROR' ? 400 : 500;
    res.status(status).json({
      error: err.message,
      code: err.code ?? 'INTERNAL_ERROR',
    });
  }
});

function jobFolderPath(job) {
  if (!job?.folder) return null;
  const dataDir = resolveDataDir();
  const base = path.resolve(dataDir, job.folder);
  if (!isInside(base, dataDir)) {
    const err = new Error('Job folder escapes JOBHUNTER_DATA_DIR');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return base;
}

function listFiles(dir, prefix = '') {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => {
      if (name.startsWith('.')) return false;
      try {
        return statSync(path.join(dir, name)).isFile();
      } catch {
        return false;
      }
    })
    .sort()
    .map((name) => {
      const extension = path.extname(name).toLowerCase();
      return {
        name,
        relPath: prefix ? `${prefix}/${name}` : name,
        extension,
        // Only these can be served by /documents/file; the UI must not link the rest.
        openable: OPENABLE_EXTENSIONS.has(extension),
      };
    });
}

// List documents in the application folder (flat + one-level rendercv_output)
router.get('/:id/documents', (req, res) => {
  const id = parseJobId(req.params.id);
  if (id === null) {
    return res.status(400).json({
      error: 'Invalid job id',
      code: 'VALIDATION_ERROR',
    });
  }

  const job = getJobById(id);
  if (!job) {
    return res.status(404).json({
      error: 'Job not found',
      code: 'NOT_FOUND',
    });
  }

  let base;
  try {
    base = jobFolderPath(job);
  } catch (err) {
    return res.status(400).json({ error: err.message, code: err.code });
  }

  if (!base) return res.json({ files: [] });

  const files = [
    ...listFiles(base),
    ...listFiles(path.join(base, 'rendercv_output'), 'rendercv_output'),
  ];
  res.json({ files, openableExtensions: [...OPENABLE_EXTENSIONS] });
});

// Open one PDF/text/markdown file inside the job folder
router.get('/:id/documents/file', (req, res) => {
  const id = parseJobId(req.params.id);
  if (id === null) {
    return res.status(400).json({
      error: 'Invalid job id',
      code: 'VALIDATION_ERROR',
    });
  }

  const job = getJobById(id);
  if (!job) {
    return res.status(404).json({
      error: 'Job not found',
      code: 'NOT_FOUND',
    });
  }

  const rel = String(req.query.path ?? '');
  if (!rel || rel.includes('\0') || path.isAbsolute(rel)) {
    return res.status(400).json({
      error: 'path must be a relative file path',
      code: 'VALIDATION_ERROR',
    });
  }

  let base;
  try {
    base = jobFolderPath(job);
  } catch (err) {
    return res.status(400).json({ error: err.message, code: err.code });
  }
  if (!base || !existsSync(base)) {
    return res.status(404).json({
      error: 'File not found',
      code: 'NOT_FOUND',
    });
  }

  const target = path.resolve(base, rel);
  if (!isInside(target, base) || rel.split('/').includes('..')) {
    return res.status(400).json({
      error: 'path escapes the application folder',
      code: 'VALIDATION_ERROR',
    });
  }

  if (!existsSync(target)) {
    return res.status(404).json({
      error: 'File not found',
      code: 'NOT_FOUND',
    });
  }

  let realBase;
  let realTarget;
  try {
    realBase = realpathSync(base);
    realTarget = realpathSync(target);
  } catch {
    return res.status(404).json({
      error: 'File not found',
      code: 'NOT_FOUND',
    });
  }

  if (!isInside(realTarget, realBase)) {
    return res.status(400).json({
      error: 'path escapes the application folder',
      code: 'VALIDATION_ERROR',
    });
  }

  const extension = path.extname(realTarget).toLowerCase();
  if (!OPENABLE_EXTENSIONS.has(extension)) {
    return res.status(400).json({
      error: 'Only PDF, text, and markdown files can be opened',
      code: 'VALIDATION_ERROR',
    });
  }

  res.type(CONTENT_TYPES[extension]);
  res.sendFile(realTarget);
});

export default router;
