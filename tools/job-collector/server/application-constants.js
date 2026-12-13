// Appendix A enums shared by the DB layer, validators, importer, and UI.

export const APPLICATION_STAGES = [
  'not_started',
  'draft',
  'reviewed',
  'sent',
  'screening',
  'interview',
  'offer',
  'rejected',
  'withdrawn',
  'closed',
];

export const CLOSE_REASONS = [
  'skipped',
  'duplicate',
  'scam',
  'not_a_vacancy',
  'expired',
  'no_response',
];

export const FITS = ['strong', 'good', 'maybe', 'weak', 'no'];

export const CHANNELS = [
  'email',
  'linkedin_dm',
  'form',
  'bale',
  'whatsapp',
  'telegram',
  'other',
];

export const CHANGE_ACTORS = ['ui', 'claude', 'hermes', 'import'];
export const CHANGE_ACTIONS = ['create', 'update', 'delete', 'undo'];

// Tracker fields that may be written through the shared validation path.
export const APPLICATION_FIELDS = [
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
