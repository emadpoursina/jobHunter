// Self-check for frontend/src/changeSummary.js
// Run: cd tools/job-collector && bun run frontend/src/changeSummary.self-check.js
import { changeFields, describeChange, formatChangeValue } from './changeSummary.js';

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

const newer = {
  id: 42,
  jobId: 7,
  actor: 'claude',
  action: 'update',
  reason: 'stage change',
  createdAt: '2026-01-02T03:04:05.000Z',
  oldValues: { application_stage: 'sent', next_action: null },
  newValues: { application_stage: 'rejected', next_action: 'ask recruiter' },
};

const text = describeChange(newer);
assert(text.includes('#42'), 'names the change id');
assert(text.includes('update'), 'names the action');
assert(text.includes('claude'), 'names the actor');
assert(text.includes('2026-01-02T03:04:05.000Z'), 'names the change time');
assert(
  text.includes('application_stage: sent → rejected'),
  'shows the old and new value of a changed field',
);
assert(text.includes('next_action: null → ask recruiter'), 'shows null as an explicit value');
assert(!text.includes('unknown'), 'a real change never renders #unknown');

const { fields, hidden } = changeFields(
  {
    oldValues: { a: 1, b: 2, c: 3, d: 4, e: 5 },
    newValues: { a: 9, b: 8, c: 7, d: 6, e: 5 },
  },
  { limit: 2 },
);
assert(fields.length === 2, 'caps the listed fields');
assert(hidden === 3, 'reports how many fields were not listed');
assert(
  describeChange({
    id: 5,
    action: 'update',
    actor: 'ui',
    createdAt: 'now',
    oldValues: { a: 1, b: 2, c: 3, d: 4, e: 5 },
    newValues: { a: 9, b: 8, c: 7, d: 6, e: 5 },
  }).includes('+1 more'),
  'summarises the fields it does not list',
);

const createChange = {
  id: 9,
  action: 'create',
  actor: 'import',
  createdAt: '2026-02-03T00:00:00.000Z',
  oldValues: {},
  newValues: { title: 'Backend engineer', company: 'Acme' },
};
assert(
  describeChange(createChange).includes('title: null → Backend engineer'),
  'a create change shows the empty old value',
);

assert(describeChange(null) === 'an unknown change', 'a missing change says so, not #unknown');
assert(describeChange({}) === 'an unknown change', 'a change without an id says so');

const long = 'x'.repeat(200);
assert(formatChangeValue(long).length === 80, 'truncates long values');
assert(formatChangeValue(undefined) === 'unset', 'renders undefined as unset');
assert(formatChangeValue('') === 'empty', 'renders an empty string as empty');
assert(formatChangeValue([1, 2]) === '[1,2]', 'renders arrays as JSON');

if (failures === 0) {
  console.log('OK');
  process.exit(0);
} else {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
