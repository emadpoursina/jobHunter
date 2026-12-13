// Describe a failed import confirm in terms of what survived.
//
// `POST /api/import/preview/:previewId/confirm` is meant to be all-or-nothing.
// When the error body carries `rolledBack: false`, the pre-confirm state could
// not be restored (a marker removal, an inserted-row deletion or a folder
// removal failed), and the 500 also carries `cleanupErrors` naming the
// leftovers. Retrying blindly would duplicate those applications.

export const IMPORT_CONFIRM_LEFTOVER_HINT =
  'Check the applications, history rows and folders listed above before retrying, ' +
  'otherwise the retry duplicates what survived.';

// Split a raw error body into the alert type and the message to render
export function describeConfirmFailure(err) {
  const message = err?.message || 'Import confirm failed.';
  const cleanupErrors = Array.isArray(err?.cleanupErrors)
    ? err.cleanupErrors.filter((entry) => typeof entry === 'string' && entry.trim() !== '')
    : [];

  if (err?.rolledBack !== false) {
    return { type: 'err', message, cleanupErrors };
  }

  const leftovers =
    cleanupErrors.length > 0 ? cleanupErrors.join('; ') : 'no cleanup detail was reported';
  return {
    type: 'warn',
    message:
      `${message} The confirm could NOT restore the pre-confirm state. ` +
      `Left behind: ${leftovers}. ${IMPORT_CONFIRM_LEFTOVER_HINT}`,
    cleanupErrors,
  };
}
