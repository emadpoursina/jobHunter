// Self-check for frontend/src/importConfirmError.js
// Run: cd tools/job-collector && bun run frontend/src/importConfirmError.self-check.js
import { describeConfirmFailure } from './importConfirmError.js';

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

// A clean rollback is a plain failure: nothing survived, no warning needed
const restored = describeConfirmFailure({
  message: 'cannot write state/import-confirmed.json',
  rolledBack: true,
});
assert(restored.type === 'err', 'a restored failure stays a plain error');
assert(restored.message === 'cannot write state/import-confirmed.json', 'keeps the server message');
assert(!restored.message.includes('Left behind'), 'a restored failure mentions no leftovers');

// A failed restore must warn and name every leftover entry
const residual = describeConfirmFailure({
  message: 'disk full',
  rolledBack: false,
  cleanupErrors: [
    'could not delete the job rows this confirm inserted: database is locked',
    'could not remove copied folder 40-acme-backend: EACCES',
  ],
});
assert(residual.type === 'warn', 'an unrestored failure warns instead of a plain alert');
assert(residual.message.includes('disk full'), 'keeps the server message');
assert(residual.message.includes('could NOT restore'), 'states that the rollback failed');
assert(
  residual.message.includes('could not delete the job rows this confirm inserted'),
  'names the surviving job/history rows',
);
assert(residual.message.includes('40-acme-backend'), 'names the surviving folder');
assert(residual.message.includes('before retrying'), 'warns before a duplicating retry');
assert(residual.cleanupErrors.length === 2, 'hands the cleanup entries back unchanged');

// rolledBack: false without cleanup detail still warns rather than looking generic
const bare = describeConfirmFailure({ message: 'boom', rolledBack: false });
assert(bare.type === 'warn', 'an unexplained failed restore still warns');
assert(bare.message.includes('no cleanup detail was reported'), 'says the detail is missing');

// No rolledBack field at all (older error, network failure) stays a plain error
const plain = describeConfirmFailure({ message: 'Failed to fetch' });
assert(plain.type === 'err', 'an error without rolledBack stays a plain error');
assert(plain.cleanupErrors.length === 0, 'an error without cleanupErrors reports none');

const empty = describeConfirmFailure(new Error('network down'));
assert(empty.message === 'network down', 'accepts a plain Error');
assert(empty.type === 'err', 'a plain Error is not treated as a residual state');

if (failures === 0) {
  console.log('OK');
  process.exit(0);
} else {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
