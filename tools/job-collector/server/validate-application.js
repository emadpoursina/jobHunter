// Shared Appendix A validation for UI patch, create, delete, and import confirm.
import {
  APPLICATION_FIELDS,
  APPLICATION_STAGES,
  CHANNELS,
  CLOSE_REASONS,
  FITS,
} from './application-constants.js';

const DATE_FIELDS = ['follow_up_date', 'deadline', 'received_date', 'sent_date'];
const NULLABLE_TEXT_FIELDS = ['fit_note', 'contact', 'next_action', 'folder'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validationError(message) {
  const err = new Error(message);
  err.code = 'VALIDATION_ERROR';
  return err;
}

function isRealDate(value) {
  if (!DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function normalizeNullableText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function normalizeFolder(value) {
  const text = normalizeNullableText(value);
  if (text === null) {
    throw validationError('folder is required');
  }
  if (text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text)) {
    throw validationError('folder must be relative to JOBHUNTER_DATA_DIR');
  }
  const normalized = text.replaceAll('\\', '/');
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..')) {
    throw validationError('folder must not contain ..');
  }
  if (segments.some((segment) => segment === '')) {
    throw validationError('folder must not contain empty path segments');
  }
  return normalized;
}

/**
 * Validate the tracker subset of a job payload.
 *
 * @param {object} input snake_case fields (camelCase must be normalized by caller)
 * @param {object} options
 * @param {object|null} options.existing current row for partial updates
 * @param {(id: number) => boolean} [options.jobExists] checker for repost links
 * @param {(folder: string, excludeId: number|null) => boolean} [options.folderExists]
 *   checker for folder uniqueness (true when another application already uses it)
 * @returns {object} normalized fields that were present in `input`
 */
export function validateApplicationFields(input = {}, options = {}) {
  const { existing = null, jobExists = null, folderExists = null } = options;
  const values = {};

  for (const field of APPLICATION_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
    values[field] = input[field];
  }

  if ('application_stage' in values) {
    const stage = String(values.application_stage ?? '');
    if (!APPLICATION_STAGES.includes(stage)) {
      throw validationError(
        `Invalid application_stage "${values.application_stage}". Allowed: ${APPLICATION_STAGES.join(', ')}`,
      );
    }
    values.application_stage = stage;
  }

  const effectiveStage =
    values.application_stage ?? existing?.applicationStage ?? existing?.application_stage ?? 'not_started';
  const effectiveCloseReason =
    'close_reason' in values
      ? normalizeNullableText(values.close_reason)
      : normalizeNullableText(existing?.closeReason ?? existing?.close_reason);

  if ('close_reason' in values) {
    values.close_reason = effectiveCloseReason;
  }

  if (effectiveStage === 'closed') {
    if (!effectiveCloseReason || !CLOSE_REASONS.includes(effectiveCloseReason)) {
      throw validationError(
        `close_reason is required when stage is closed. Allowed: ${CLOSE_REASONS.join(', ')}`,
      );
    }
  } else if (effectiveCloseReason && !CLOSE_REASONS.includes(effectiveCloseReason)) {
    throw validationError(`Invalid close_reason. Allowed: ${CLOSE_REASONS.join(', ')}`);
  }

  if ('fit' in values) {
    values.fit = normalizeNullableText(values.fit);
    if (values.fit !== null && !FITS.includes(values.fit)) {
      throw validationError(`Invalid fit. Allowed: ${FITS.join(', ')}`);
    }
  }

  if ('channel' in values) {
    values.channel = normalizeNullableText(values.channel);
    if (values.channel !== null && !CHANNELS.includes(values.channel)) {
      throw validationError(`Invalid channel. Allowed: ${CHANNELS.join(', ')}`);
    }
  }

  for (const field of DATE_FIELDS) {
    if (!(field in values)) continue;
    const normalized = normalizeNullableText(values[field]);
    if (normalized !== null && !isRealDate(normalized)) {
      throw validationError(`${field} must be YYYY-MM-DD or empty`);
    }
    values[field] = normalized;
  }

  if ('sent_date_approximate' in values) {
    const raw = values.sent_date_approximate;
    if (raw === true || raw === 1 || raw === '1') values.sent_date_approximate = 1;
    else if (raw === false || raw === 0 || raw === '0' || raw === null || raw === '') {
      values.sent_date_approximate = 0;
    } else {
      throw validationError('sent_date_approximate must be 0 or 1');
    }
  }

  for (const field of NULLABLE_TEXT_FIELDS) {
    if (field in values && field !== 'folder') {
      values[field] = normalizeNullableText(values[field]);
    }
  }

  if ('folder' in values) {
    values.folder = normalizeFolder(values.folder);
    const excludeId = existing?.id ?? null;
    if (
      typeof folderExists === 'function' &&
      folderExists(values.folder, excludeId)
    ) {
      throw validationError(
        `folder "${values.folder}" is already linked to another application`,
      );
    }
  } else if (!existing) {
    // Create path: callers allocate a folder before insert, so it is optional here.
  }

  if ('repost_of_job_id' in values) {
    const raw = values.repost_of_job_id;
    if (raw === null || raw === '' || raw === undefined) {
      values.repost_of_job_id = null;
    } else {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0) {
        throw validationError('repost_of_job_id must be a valid job id or empty');
      }
      const selfId = existing?.id ?? null;
      if (selfId !== null && id === selfId) {
        throw validationError('An application cannot be a repost of itself');
      }
      if (typeof jobExists === 'function' && !jobExists(id)) {
        throw validationError(`repost_of_job_id ${id} does not exist`);
      }
      values.repost_of_job_id = id;
    }
  }

  return values;
}

// Normalize a camelCase tracker patch to snake_case keys.
export function normalizeTrackerInput(input = {}) {
  const normalized = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'applicationStage') normalized.application_stage = value;
    else if (key === 'closeReason') normalized.close_reason = value;
    else if (key === 'fitNote') normalized.fit_note = value;
    else if (key === 'nextAction') normalized.next_action = value;
    else if (key === 'followUpDate') normalized.follow_up_date = value;
    else if (key === 'receivedDate') normalized.received_date = value;
    else if (key === 'sentDate') normalized.sent_date = value;
    else if (key === 'sentDateApproximate') normalized.sent_date_approximate = value;
    else if (key === 'repostOfJobId') normalized.repost_of_job_id = value;
    else normalized[key] = value;
  }
  return normalized;
}
