// Agent application tools (contracts/agent-http.md). Token-gated, loopback
// agent Host/Origin gate applied by the mount in index.js. Shares validation,
// history, and SQLite with the Jobs UI. Exactly four POSTs: list, get, add,
// update. No delete, no send-message, no document-upload-by-content.
import { Router } from 'express';
import {
  APPLICATION_STAGES,
  CHANNELS,
  FITS,
} from '../application-constants.js';
import { authenticateAgentToken } from '../agent-tokens.js';
import { assertAgentReason } from '../agent-reason.js';
import { listAgentDocuments } from '../agent-documents.js';
import { findLikelyReposts } from '../likely-repost.js';
import {
  getJobById,
  jobExistsByUrl,
  listApplicationsForAgent,
  localToday,
} from '../db.js';
import { createApplication, getHistory, updateApplication } from '../history.js';
import { ensureApplicationFolder } from '../import/copy-folders.js';
import { normalizeApplyUrl } from './jobs.js';

const router = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// JSON keys the agent may set on add/update, snake_case → camelCase. This is
// the same user-editable set PATCH /api/jobs/:id honours, including the listing
// fields (title, company, location, salary) the Jobs detail form saves.
const APPLICATION_INPUT_KEYS = {
  company: 'company',
  title: 'title',
  location: 'location',
  salary: 'salary',
  sourceUrl: 'sourceUrl',
  source_url: 'sourceUrl',
  applyUrl: 'applyUrl',
  apply_url: 'applyUrl',
  location: 'location',
  countryCode: 'countryCode',
  country_code: 'countryCode',
  employmentType: 'employmentType',
  employment_type: 'employmentType',
  salary: 'salary',
  visaSponsorship: 'visaSponsorship',
  visa_sponsorship: 'visaSponsorship',
  requiredSkills: 'requiredSkills',
  required_skills: 'requiredSkills',
  niceToHave: 'niceToHave',
  nice_to_have: 'niceToHave',
  responsibilities: 'responsibilities',
  rawText: 'rawText',
  raw_text: 'rawText',
  applicationStage: 'applicationStage',
  application_stage: 'applicationStage',
  closeReason: 'closeReason',
  close_reason: 'closeReason',
  fit: 'fit',
  fitNote: 'fitNote',
  fit_note: 'fitNote',
  channel: 'channel',
  contact: 'contact',
  nextAction: 'nextAction',
  next_action: 'nextAction',
  followUpDate: 'followUpDate',
  follow_up_date: 'followUpDate',
  deadline: 'deadline',
  receivedDate: 'receivedDate',
  received_date: 'receivedDate',
  sentDate: 'sentDate',
  sent_date: 'sentDate',
  sentDateApproximate: 'sentDateApproximate',
  sent_date_approximate: 'sentDateApproximate',
  repostOfJobId: 'repostOfJobId',
  repost_of_job_id: 'repostOfJobId',
  folder: 'folder',
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validationError(res, message) {
  return res.status(400).json({ error: message, code: 'VALIDATION_ERROR' });
}

function isDateOnly(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function addDays(dateString, days) {
  const [year, month, day] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function pickApplicationFields(body) {
  const picked = {};
  for (const [key, value] of Object.entries(body)) {
    const mapped = APPLICATION_INPUT_KEYS[key];
    if (!mapped) continue;
    picked[mapped] = value;
  }
  return picked;
}

// Listing fields behave like the UI form: title and company may never be blanked
// (a patch to "" is a validation error, not a silent no-op), while location and
// salary collapse blank input to null so clearing them is possible.
const REQUIRED_LISTING_FIELDS = ['company', 'title'];
const NULLABLE_LISTING_FIELDS = ['location', 'salary'];

function normalizeListingFields(fields) {
  for (const field of REQUIRED_LISTING_FIELDS) {
    if (!(field in fields)) continue;
    const value = typeof fields[field] === 'string' ? fields[field].trim() : '';
    if (!value) return `${field} must not be empty`;
    fields[field] = value;
  }

  for (const field of NULLABLE_LISTING_FIELDS) {
    if (!(field in fields)) continue;
    const value = fields[field];
    if (value === null || value === undefined) {
      fields[field] = null;
      continue;
    }
    if (typeof value !== 'string') return `${field} must be a string`;
    fields[field] = value.trim() || null;
  }

  return null;
}

// Shared URL normalization for add and update (same rules as the UI patch).
// `deferUniqueUrl` lets add_application leave the repeated-link decision to the
// repost gate: a URL already in the tracker must produce 409 LIKELY_REPOST with
// the matches (FR-006), never a bare duplicate-URL VALIDATION_ERROR first.
function normalizeUrlFields(fields, existing = null, { deferUniqueUrl = false } = {}) {
  if ('applyUrl' in fields) {
    const normalized = normalizeApplyUrl(fields.applyUrl);
    if (normalized && typeof normalized === 'object' && 'error' in normalized) {
      return { error: normalized.error };
    }
    fields.applyUrl = normalized;
  }

  if ('sourceUrl' in fields) {
    const normalized = normalizeApplyUrl(fields.sourceUrl);
    if (normalized && typeof normalized === 'object' && 'error' in normalized) {
      return { error: normalized.error.replace('applyUrl', 'sourceUrl') };
    }
    const current = existing?.sourceUrl ?? null;
    if (
      !deferUniqueUrl &&
      normalized &&
      normalized !== current &&
      jobExistsByUrl(normalized)
    ) {
      return { error: 'sourceUrl is already used by another application' };
    }
    fields.sourceUrl = normalized;
  }

  return null;
}

function agentChange(change) {
  return {
    id: change.id,
    job_id: change.jobId,
    actor: change.actor,
    action: change.action,
    reason: change.reason ?? null,
    old_values: change.oldValues ?? {},
    new_values: change.newValues ?? {},
    undo_of_id: change.undoOfId ?? null,
    created_at: change.createdAt ?? null,
  };
}

// ---------------------------------------------------------------------------
// Auth: every route below needs a valid per-agent token. Missing, malformed,
// or unknown tokens get 401 with no application payload.
// ---------------------------------------------------------------------------
router.use((req, res, next) => {
  const actor = authenticateAgentToken(req.headers.authorization);
  if (!actor) {
    return res.status(401).json({
      error: 'Agent token is missing or invalid',
      code: 'UNAUTHORIZED',
    });
  }
  req.agentActor = actor;
  return next();
});

// ---------------------------------------------------------------------------
// list_applications
// ---------------------------------------------------------------------------
router.post('/list_applications', (req, res) => {
  const body = isPlainObject(req.body) ? req.body : {};
  const filters = {};

  for (const [field, allowed] of [
    ['application_stage', APPLICATION_STAGES],
    ['fit', FITS],
    ['channel', CHANNELS],
  ]) {
    const value = body[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' || !allowed.includes(value)) {
      return validationError(res, `${field} is not a valid value`);
    }
    filters[field] = value;
  }

  if (body.due_by !== undefined && body.due_by !== null && body.due_by !== '') {
    if (!isDateOnly(body.due_by)) {
      return validationError(res, 'due_by must be YYYY-MM-DD');
    }
    filters.due_by = body.due_by;
  }

  if (body.q !== undefined && body.q !== null) {
    if (typeof body.q !== 'string') {
      return validationError(res, 'q must be a string');
    }
    const q = body.q.trim();
    if (q) filters.q = q;
  }

  let limit = 50;
  if (body.limit !== undefined && body.limit !== null) {
    const requested = Number(body.limit);
    if (!Number.isInteger(requested) || requested < 1 || requested > 500) {
      return validationError(res, 'limit must be an integer between 1 and 500');
    }
    limit = requested;
  }

  const { applications, total } = listApplicationsForAgent({ ...filters, limit });
  return res.json({ applications, total });
});

// ---------------------------------------------------------------------------
// get_application
// ---------------------------------------------------------------------------
router.post('/get_application', (req, res) => {
  const body = isPlainObject(req.body) ? req.body : {};
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) {
    return validationError(res, 'id must be a positive integer');
  }

  const application = getJobById(id);
  if (!application) {
    return res.status(404).json({ error: 'Application not found', code: 'NOT_FOUND' });
  }

  return res.json({
    application,
    history: getHistory(id).map(agentChange),
    documents: listAgentDocuments(application),
  });
});

// ---------------------------------------------------------------------------
// add_application
// ---------------------------------------------------------------------------
router.post('/add_application', (req, res) => {
  const body = isPlainObject(req.body) ? req.body : {};
  const company = typeof body.company === 'string' ? body.company.trim() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : '';

  if (!company || !title) {
    return validationError(res, 'company and title are required');
  }

  const fields = pickApplicationFields(body);
  fields.company = company;
  fields.title = title;

  const listingError = normalizeListingFields(fields);
  if (listingError) return validationError(res, listingError);

  const urlError = normalizeUrlFields(fields, null, { deferUniqueUrl: true });
  if (urlError) return validationError(res, urlError.error);

  const confirmSeparate =
    body.confirm_separate === true || body.confirmSeparate === true;

  // Stage → sent needs the same quoted-Emad reason as update_application:
  // an add may not record "sent" on the agent's own initiative (FR-007).
  const becomingSent = fields.applicationStage === 'sent';
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (becomingSent || reason) {
    try {
      assertAgentReason(reason, { becomesSent: becomingSent });
    } catch (err) {
      return validationError(res, err.message);
    }
  }

  // Repost gate runs before any insert or mkdir.
  const matches = findLikelyReposts({
    company,
    title,
    source_url: fields.sourceUrl ?? null,
    apply_url: fields.applyUrl ?? null,
    contact: fields.contact ?? null,
  });

  if (matches.length > 0 && !confirmSeparate) {
    return res.status(409).json({
      saved: false,
      code: 'LIKELY_REPOST',
      error:
        'Likely repost of existing application(s). Confirm it is a separate application to save.',
      matches,
    });
  }

  // jobs.source_url keeps its unique index, so a confirmed separate application
  // cannot repeat the earlier listing link. Persist the new row without the
  // duplicate link and point it at the earlier application instead (FR-006).
  if (confirmSeparate && matches.length > 0) {
    const linkMatch = matches.find((match) => match.match === 'link');
    if (linkMatch && fields.sourceUrl && jobExistsByUrl(fields.sourceUrl)) {
      fields.sourceUrl = null;
      if (!fields.repostOfJobId) fields.repostOfJobId = linkMatch.id;
    }
  }

  // Stage → sent with an empty date uses the same UI rule: local today.
  if (becomingSent && !fields.sentDate) {
    fields.sentDate = localToday();
    fields.sentDateApproximate = 0;
  }

  const input = {
    source: 'agent',
    rawText:
      typeof fields.rawText === 'string' && fields.rawText.trim()
        ? fields.rawText
        : `Added by agent: ${company} — ${title}`,
    ...fields,
  };

  let job;
  try {
    job = createApplication(input, {
      actor: req.agentActor,
      reason: reason || null,
    });
  } catch (err) {
    if (err?.code === 'VALIDATION_ERROR') {
      return validationError(res, err.message);
    }
    throw err;
  }

  if (!job) {
    return res.status(409).json({
      error: 'sourceUrl is already used by another application',
      code: 'DUPLICATE_URL',
    });
  }

  let folderWarning = null;
  if (job.folder) {
    try {
      ensureApplicationFolder(job.folder);
    } catch (err) {
      folderWarning = err.message;
    }
  }

  const changes = getHistory(job.id);
  const response = {
    saved: true,
    application: job,
    change: changes.length ? agentChange(changes[changes.length - 1]) : null,
  };
  if (folderWarning) response.folderWarning = folderWarning;
  if (becomingSent && !fields.followUpDate) {
    response.proposedFollowUpDate = addDays(localToday(), 7);
  }

  return res.json(response);
});

// ---------------------------------------------------------------------------
// update_application
// ---------------------------------------------------------------------------
router.post('/update_application', (req, res) => {
  const body = isPlainObject(req.body) ? req.body : {};
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) {
    return validationError(res, 'id must be a positive integer');
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) {
    return validationError(res, 'reason is required for agent updates');
  }

  const existing = getJobById(id);
  if (!existing) {
    return res.status(404).json({ error: 'Application not found', code: 'NOT_FOUND' });
  }

  const patch = pickApplicationFields(body);
  const listingError = normalizeListingFields(patch);
  if (listingError) return validationError(res, listingError);

  const urlError = normalizeUrlFields(patch, existing);
  if (urlError) return validationError(res, urlError.error);

  const requestedStage = patch.applicationStage ?? existing.applicationStage;
  const becomesSent =
    requestedStage === 'sent' && existing.applicationStage !== 'sent';
  const sentDateProvided = Object.prototype.hasOwnProperty.call(patch, 'sentDate');
  const sentDateValue = sentDateProvided ? patch.sentDate : existing.sentDate;
  const followUpProvided = Object.prototype.hasOwnProperty.call(
    patch,
    'followUpDate',
  );

  if (becomesSent && !sentDateValue) {
    patch.sentDate = localToday();
    patch.sentDateApproximate = 0;
  }

  try {
    assertAgentReason(reason, { becomesSent });
  } catch (err) {
    return validationError(res, err.message);
  }

  if (Object.keys(patch).length === 0) {
    // A no-op still requires a reason, but writes no history row.
    return res.json({ application: existing, change: null, reason });
  }

  let result;
  try {
    result = updateApplication(id, patch, { actor: req.agentActor, reason });
  } catch (err) {
    if (err?.code === 'VALIDATION_ERROR') {
      return validationError(res, err.message);
    }
    throw err;
  }

  if (!result) {
    return res.status(404).json({ error: 'Application not found', code: 'NOT_FOUND' });
  }

  const response = {
    application: result.job,
    change: result.change ? agentChange(result.change) : null,
  };
  if (becomesSent && !followUpProvided) {
    response.proposedFollowUpDate = addDays(localToday(), 7);
  }

  return res.json(response);
});

// No delete, send-message, or document-upload routes exist under /api/agent.
router.use((_req, res) => {
  res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
});

export default router;
