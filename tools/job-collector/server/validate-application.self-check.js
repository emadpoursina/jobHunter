// Self-check for shared Appendix A validation.
// Run: cd tools/job-collector && bun run server/validate-application.self-check.js
import { validateApplicationFields } from './validate-application.js';

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

function rejects(fn, msg) {
  try {
    fn();
    assert(false, msg);
  } catch (err) {
    assert(err.code === 'VALIDATION_ERROR', msg);
  }
}

console.log('[self-check] validate-application.js');

rejects(
  () => validateApplicationFields({ application_stage: 'bogus' }, { existing: null }),
  'invalid stage rejected',
);

rejects(
  () => validateApplicationFields({ application_stage: 'closed' }, { existing: null }),
  'closed without close_reason rejected',
);

const closed = validateApplicationFields(
  { application_stage: 'closed', close_reason: 'no_response' },
  { existing: null },
);
assert(closed.close_reason === 'no_response', 'closed with reason accepted');

rejects(
  () => validateApplicationFields({ fit: 'great' }, { existing: { id: 1 } }),
  'invalid fit rejected',
);

rejects(
  () => validateApplicationFields({ channel: 'carrier_pigeon' }, { existing: { id: 1 } }),
  'invalid channel rejected',
);

rejects(
  () => validateApplicationFields({ follow_up_date: '2026-02-31' }, { existing: { id: 1 } }),
  'impossible date rejected',
);

rejects(
  () => validateApplicationFields({ sent_date: '12/13/2026' }, { existing: { id: 1 } }),
  'non-ISO date rejected',
);

const fitOnly = validateApplicationFields(
  { fit: 'strong' },
  { existing: { id: 1, applicationStage: 'sent' } },
);
assert(
  !('application_stage' in fitOnly),
  'fit change does not write stage',
);

const stageOnly = validateApplicationFields(
  { application_stage: 'interview' },
  { existing: { id: 1, applicationStage: 'sent', fit: 'strong' } },
);
assert(!('fit' in stageOnly), 'stage change does not write fit');

assert(
  validateApplicationFields({ follow_up_date: '' }, { existing: { id: 1 } }).follow_up_date === null,
  'empty date normalizes to null',
);
assert(
  validateApplicationFields({ sent_date_approximate: true }, { existing: { id: 1 } })
    .sent_date_approximate === 1,
  'approximate flag normalizes to 1/0',
);

rejects(
  () => validateApplicationFields({ folder: '../escape' }, { existing: null }),
  'folder with .. rejected',
);
rejects(
  () => validateApplicationFields({ folder: '/absolute/path' }, { existing: null }),
  'absolute folder rejected',
);
assert(
  validateApplicationFields({ folder: 'applications/12-mes3-ai-engineer' }, { existing: null })
    .folder === 'applications/12-mes3-ai-engineer',
  'relative folder accepted',
);

rejects(
  () =>
    validateApplicationFields(
      { folder: 'applications/already-linked' },
      { existing: { id: 2 }, folderExists: () => true },
    ),
  'folder already linked to another application rejected',
);
assert(
  validateApplicationFields(
    { folder: 'applications/mine' },
    { existing: { id: 2 }, folderExists: () => false },
  ).folder === 'applications/mine',
  'free folder accepted on update',
);

rejects(
  () =>
    validateApplicationFields(
      { repost_of_job_id: 99 },
      { existing: null, jobExists: (id) => id !== 99 },
    ),
  'missing repost target rejected',
);
assert(
  validateApplicationFields(
    { repost_of_job_id: 7 },
    { existing: { id: 1 }, jobExists: (id) => id === 7 },
  ).repost_of_job_id === 7,
  'existing repost target accepted',
);

const leavingClosed = validateApplicationFields(
  { application_stage: 'sent' },
  { existing: { id: 1, applicationStage: 'closed', closeReason: 'no_response' } },
);
assert(
  leavingClosed.application_stage === 'sent' && !('close_reason' in leavingClosed),
  'leaving closed keeps stored close_reason untouched',
);

if (failures === 0) {
  console.log('OK');
  process.exit(0);
} else {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
