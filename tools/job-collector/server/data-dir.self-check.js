// Self-check for server/data-dir.js fail-closed behavior.
// Run: cd tools/job-collector && bun run server/data-dir.self-check.js
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { CODE_REPO_ROOT, PACKAGE_ROOT, resolveDataDir } from './data-dir.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LEGACY_DB = path.join(PACKAGE_ROOT, 'data', 'jobs.db');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

function rejects(env, msg) {
  try {
    resolveDataDir(env);
    assert(false, msg);
  } catch (err) {
    assert(
      ['DATA_DIR_MISSING', 'DATA_DIR_INSIDE_REPO', 'DATA_DIR_INVALID'].includes(err.code),
      msg,
    );
  }
}

console.log('[self-check] data-dir.js');

rejects({}, 'missing JOBHUNTER_DATA_DIR fails closed');
rejects(
  { JOBHUNTER_DATA_DIR: path.join(CODE_REPO_ROOT, 'tools', 'job-collector', 'data') },
  'in-repo data dir fails closed',
);
rejects(
  { JOBHUNTER_DATA_DIR: 'relative/path' },
  'relative data dir fails closed',
);

const temp = mkdtempSync(path.join(tmpdir(), 'jobhunter-data-check-'));
try {
  const resolved = resolveDataDir({ JOBHUNTER_DATA_DIR: temp });
  assert(resolved === temp, 'valid external data dir resolves');
  assert(!existsSync(LEGACY_DB), 'no SQLite created under tools/job-collector/data/');
} finally {
  rmSync(temp, { recursive: true, force: true });
}

if (failures === 0) {
  console.log('OK');
  process.exit(0);
} else {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
