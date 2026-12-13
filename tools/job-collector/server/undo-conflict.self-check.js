// Self-check for the 409 undo refusal body (T067).
// Run: cd tools/job-collector && bun run server/undo-conflict.self-check.js
//
// An undo refused because a newer change exists must hand back that change, and
// the client error the UI sees must carry its id, action, actor, time and
// old/new values instead of "#unknown".
import { spawn } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { apiError } from '../frontend/src/api.js';
import { describeChange } from '../frontend/src/changeSummary.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.SELF_CHECK_PORT) || 3131;

const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-undo-conflict-'));
process.env.JOBHUNTER_DATA_DIR = dataDir;

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(method, apiPath, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${apiPath}`, {
    method,
    headers: {
      Host: `127.0.0.1:${PORT}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitForHealth(deadlineMs = 15000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
        headers: { Host: `127.0.0.1:${PORT}` },
      });
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  return false;
}

// Seed two edits on one application, then undo the older one over HTTP.
const { close } = await import('./db.js');
const { createApplication, updateApplication } = await import('./history.js');

let job = null;
let first = null;
let second = null;
try {
  job = createApplication({
    source: 'manual',
    title: 'Backend engineer',
    company: 'Example Co',
    applicationStage: 'draft',
    rawText: 'undo conflict self-check',
  });
  assert(Boolean(job?.id), 'T067: seeded application exists');

  first = updateApplication(
    job.id,
    { applicationStage: 'sent', sentDate: '2026-01-05' },
    { actor: 'ui', reason: 'applied' },
  );
  second = updateApplication(
    job.id,
    { applicationStage: 'rejected' },
    { actor: 'claude', reason: 'rejection email' },
  );
} finally {
  close();
}

let child = null;
try {
  assert(Boolean(first?.change?.id), 'T067: the older change is recorded');
  assert(Boolean(second?.change?.id), 'T067: the newer change is recorded');

  child = spawn('bun', ['run', 'server/index.js'], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, PORT: String(PORT), JOBHUNTER_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (data) => process.stdout.write(`  [server] ${data}`));
  child.stderr.on('data', (data) => process.stderr.write(`  [server:err] ${data}`));
  const up = await waitForHealth();
  assert(up, 'T067: server starts against the temp data dir');

  const history = await fetchJson('GET', `/api/jobs/${job.id}/history`);
  assert(history.status === 200, 'T067: history responds 200');
  const changes = history.data.changes ?? [];
  assert(changes.length >= 2, `T067: history lists both changes (${changes.length})`);

  const refused = await fetchJson(
    'POST',
    `/api/jobs/${job.id}/history/${first.change.id}/undo`,
    {},
  );
  assert(refused.status === 409, `T067: undo of the older change is refused (${refused.status})`);
  assert(refused.data.code === 'UNDO_CONFLICT', 'T067: the refusal carries UNDO_CONFLICT');

  const newer = refused.data.newerChange;
  assert(Boolean(newer), 'T067: the 409 body carries the newer change');
  assert(newer?.id === second.change.id, `T067: the newer change is the blocking one (#${newer?.id})`);
  assert(newer?.action === 'update', 'T067: the newer change carries its action');
  assert(newer?.actor === 'claude', 'T067: the newer change carries its actor');
  assert(Boolean(newer?.createdAt), 'T067: the newer change carries its time');
  assert(
    newer?.oldValues?.application_stage === 'sent' &&
      newer?.newValues?.application_stage === 'rejected',
    'T067: the newer change carries its old and new values',
  );

  // Exactly what the JobDetail/Jobs conflict handlers render through apiError.
  const clientErr = apiError(refused.data, 'Conflict');
  assert(clientErr.code === 'UNDO_CONFLICT', 'T067: the client error keeps UNDO_CONFLICT');
  assert(clientErr.newerChange?.id === newer.id, 'T067: the client error keeps newerChange');

  const text = describeChange(clientErr.newerChange);
  assert(text.includes(`#${newer.id}`), `T067: the rendered text names the change (${text})`);
  assert(text.includes('update'), 'T067: the rendered text names the action');
  assert(text.includes('claude'), 'T067: the rendered text names the actor');
  assert(text.includes(newer.createdAt), 'T067: the rendered text names the time');
  assert(
    text.includes('application_stage: sent → rejected'),
    'T067: the rendered text shows the old and new values',
  );
  assert(!text.includes('unknown'), 'T067: the rendered text never says #unknown');

  // The refused undo must not have changed the application.
  const after = await fetchJson('GET', `/api/jobs/${job.id}`);
  assert(
    after.data.job?.applicationStage === 'rejected',
    'T067: the refused undo left the application untouched',
  );
} finally {
  child?.kill('SIGTERM');
  await sleep(300);
  close();
  rmSync(dataDir, { recursive: true, force: true });
}

if (failures === 0) {
  console.log('OK');
  process.exit(0);
} else {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
