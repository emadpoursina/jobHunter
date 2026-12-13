// UI check for T067 (refused undo names the newer change) and T068 (a failed
// import confirm that could not restore the pre-confirm state warns).
//
// Run: cd tools/job-collector && bun run scripts/verify-undo-and-import-errors.mjs
// Needs a Chromium/Chrome install for Playwright (`channel: 'chrome'`).
// Seeds a throwaway JOBHUNTER_DATA_DIR; the only network stubbing is for the
// two failing writes, so the rest of the screen renders from the real API.
import { spawn } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SELF_CHECK_PORT) || 3211;
const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-ui-check-'));
process.env.JOBHUNTER_DATA_DIR = dataDir;

let failures = 0;
const results = [];
function check(cond, msg) {
  results.push(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const { close } = await import('../server/db.js');
const { createApplication, updateApplication } = await import('../server/history.js');

const job = createApplication({
  source: 'manual',
  title: 'Backend engineer',
  company: 'Example Co',
  applicationStage: 'draft',
  rawText: 'ui self-check',
});
updateApplication(
  job.id,
  { applicationStage: 'sent', sentDate: '2026-01-05' },
  { actor: 'ui', reason: 'applied' },
);
const second = updateApplication(
  job.id,
  { applicationStage: 'rejected' },
  { actor: 'claude', reason: 'rejection email' },
);
close();

const newerChange = {
  id: second.change.id,
  jobId: job.id,
  actor: 'claude',
  action: 'update',
  reason: 'rejection email',
  createdAt: '2026-01-06T09:30:00.000Z',
  oldValues: { application_stage: 'sent' },
  newValues: { application_stage: 'rejected' },
};
const newerChangeText = `Newer change: #${newerChange.id} update by claude at ${newerChange.createdAt}`;

let child = null;
let browser = null;
try {
  child = spawn('bun', ['run', 'server/index.js'], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, PORT: String(PORT), JOBHUNTER_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`  [server] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`  [server:err] ${d}`));

  const deadline = Date.now() + 20000;
  let up = false;
  while (Date.now() < deadline && !up) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
        headers: { Host: `127.0.0.1:${PORT}` },
      });
      up = res.ok;
    } catch {
      // not up yet
    }
    if (!up) await sleep(300);
  }
  check(up, 'server starts against the temp data dir');

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();

  // ---- T067: undo refused on the detail page ----
  await page.route('**/api/jobs/*/history/*/undo', async (route) => {
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'A later change touched the same fields. Undo that change first.',
        code: 'UNDO_CONFLICT',
        newerChange,
      }),
    });
  });

  await page.goto(`http://127.0.0.1:${PORT}/jobs/${job.id}`, { waitUntil: 'networkidle' });
  const undoButton = page.locator('.history-row button', { hasText: 'Undo' }).first();
  await undoButton.waitFor({ state: 'visible', timeout: 10000 });
  await undoButton.click();
  await page.waitForTimeout(700);

  const detailText = await page.locator('body').innerText();
  check(detailText.includes(newerChangeText), 'T067: detail page names the newer change');
  check(
    detailText.includes('application_stage: sent → rejected'),
    'T067: detail page shows the change old/new values',
  );
  check(!detailText.includes('#unknown'), 'T067: detail page no longer renders #unknown');
  check(
    (await page.locator('text=Undo refused. Newer change:').count()) > 0,
    'T067: a persistent conflict panel stays on screen',
  );

  // ---- T067: undo delete refused on the Jobs page ----
  await page.route('**/api/jobs/deleted*', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        deleted: [
          {
            jobId: job.id,
            changeId: 999,
            deletedAt: '2026-01-07T08:00:00.000Z',
            actor: 'ui',
            reason: null,
            title: 'Backend engineer',
            company: 'Example Co',
            location: null,
            applicationStage: 'rejected',
            sentDate: null,
            folder: null,
          },
        ],
      }),
    });
  });
  await page.goto(`http://127.0.0.1:${PORT}/jobs`, { waitUntil: 'networkidle' });
  const undoDelete = page.locator('button', { hasText: 'Undo delete' }).first();
  await undoDelete.waitFor({ state: 'visible', timeout: 10000 });
  await undoDelete.click();
  await page.waitForTimeout(700);

  const jobsText = await page.locator('body').innerText();
  check(/undo refused/i.test(jobsText), 'T067: Jobs page keeps a refused-undo panel');
  check(jobsText.includes(newerChangeText), 'T067: Jobs page names the newer change');
  check(!jobsText.includes('#unknown'), 'T067: Jobs page no longer renders #unknown');

  // ---- T068: failed import confirm that could not restore ----
  const previewRow = {
    sourceFolder: '90-ui-check-folder',
    targetFolder: '90-ui-check-folder',
    title: 'Backend engineer',
    company: 'Example Co',
    applicationStage: 'sent',
    closeReason: null,
    sentDate: '2026-01-05',
    sentDateApproximate: false,
    channel: null,
    deadline: null,
    fit: null,
    repostOfFolder: null,
    notes: null,
    alreadyImported: false,
    unmatchedAfterConfirm: false,
  };
  await page.route('**/api/import/preview', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        previewId: 'ui-check-preview',
        rows: [previewRow],
        counts: { total: 1, sent: 1, closed: 0, draft: 0, other: 0 },
      }),
    });
  });
  await page.route('**/api/import/preview/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"rows":[]}' });
  });
  await page.route('**/api/import/preview/*/confirm', async (route) => {
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'ENOSPC: no space left on device',
        code: 'INTERNAL_ERROR',
        rolledBack: false,
        cleanupErrors: [
          'could not delete the job rows this confirm inserted: database is locked',
          'could not remove copied folder 90-ui-check-folder: EACCES',
        ],
      }),
    });
  });

  await page.goto(`http://127.0.0.1:${PORT}/import`, { waitUntil: 'networkidle' });
  const confirm = page.locator('button', { hasText: 'Confirm import' }).first();
  await confirm.waitFor({ state: 'visible', timeout: 10000 });
  await confirm.click();
  await page.waitForTimeout(800);

  const importText = await page.locator('body').innerText();
  check((await page.locator('.alert-warn').count()) > 0, 'T068: import screen warns instead of a plain error');
  check(importText.includes('could NOT restore the pre-confirm state'), 'T068: warning states the rollback failed');
  check(
    importText.includes('could not delete the job rows this confirm inserted'),
    'T068: warning names the surviving rows',
  );
  check(importText.includes('90-ui-check-folder'), 'T068: warning names the surviving folder');
  check(importText.includes('before retrying'), 'T068: warning warns before a duplicating retry');
} finally {
  await browser?.close();
  child?.kill('SIGTERM');
  await sleep(300);
  rmSync(dataDir, { recursive: true, force: true });
}

for (const line of results) console.log(line);
if (failures === 0) {
  console.log('OK');
  process.exit(0);
}
console.error(`${failures} UI check(s) failed`);
process.exit(1);
