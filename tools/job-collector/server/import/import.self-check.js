// Self-check for import preview / cancel / confirm / re-run.
// Run: cd tools/job-collector && \
//   JOBHUNTER_GENERAL_APPLICATIONS_DIR=/path/to/applications \
//   bun run server/import/import.self-check.js
// Writes only to a temporary JOBHUNTER_DATA_DIR.
import { Database } from 'bun:sqlite';
import { spawn } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
// The client helpers are pure modules: this case feeds the real 500 body
// through exactly the code the Import preview screen uses (T068).
import { apiError } from '../../frontend/src/api.js';
import { describeConfirmFailure } from '../../frontend/src/importConfirmError.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(__dirname, '../..');
const PORT = Number(process.env.SELF_CHECK_PORT) || 3096;
const applicationsDir = process.env.JOBHUNTER_GENERAL_APPLICATIONS_DIR;

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJsonOn(port, method, apiPath, body) {
  const res = await fetch(`http://127.0.0.1:${port}${apiPath}`, {
    method,
    headers: {
      Host: `127.0.0.1:${port}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function fetchJson(method, apiPath, body) {
  return fetchJsonOn(PORT, method, apiPath, body);
}

async function waitForHealthOn(port) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers: { Host: `127.0.0.1:${port}` },
      });
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  return false;
}

function waitForHealth() {
  return waitForHealthOn(PORT);
}

// Spawn a throwaway server against a temporary data dir on its own port.
async function startServerOn(dataDir, port, label) {
  const child = spawn('bun', ['run', 'server/index.js'], {
    cwd: PACKAGE_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      JOBHUNTER_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (data) => process.stdout.write(`  [${label}] ${data}`));
  child.stderr.on('data', (data) => process.stderr.write(`  [${label}:err] ${data}`));
  const up = await waitForHealthOn(port);
  return { child, up };
}

function markerPath(dataDir) {
  return path.join(dataDir, 'state', 'import-confirmed.json');
}

function listApplicationFolders(dataDir) {
  const dir = path.join(dataDir, 'applications');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.'))
    .filter((name) => statSync(path.join(dir, name)).isDirectory())
    .sort();
}

// Read job/history counts straight from the temp SQLite file.
function dbCounts(dataDir) {
  const file = path.join(dataDir, 'db', 'jobs.db');
  if (!existsSync(file)) return { jobs: 0, changes: 0 };
  const db = new Database(file, { readonly: true });
  try {
    return {
      jobs: db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,
      changes: db.prepare('SELECT COUNT(*) AS n FROM application_changes').get().n,
    };
  } finally {
    db.close();
  }
}

/**
 * T064: only `state/import-confirmed.json` may signal a first confirm.
 * A folder already sitting in `applications/` (data-repo checkout, UI-created
 * application, half-cleaned confirm) must not make General folders look
 * unmatched before the first confirm.
 */
async function runMarkerSignalCase() {
  console.log('[self-check] T064: first-confirm marker is the only signal');
  const port = PORT + 11;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-t064-data-'));
  const sourceDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-t064-src-'));
  mkdirSync(path.join(sourceDir, '50-extra-general-folder'));
  // A folder under applications/ that no confirm produced.
  mkdirSync(path.join(dataDir, 'applications', '99-ui-created-application'), {
    recursive: true,
  });

  const { child, up } = await startServerOn(dataDir, port, 't064');
  try {
    assert(up, 'T064 server starts against the temp data dir');
    assert(!existsSync(markerPath(dataDir)), 'T064: no marker before the first confirm');

    const preview = await fetchJsonOn(port, 'POST', '/api/import/preview', {
      applicationsDir: sourceDir,
    });
    assert(preview.status === 200, 'T064: preview responds 200');
    const extraRow = preview.data.rows?.find(
      (row) => row.sourceFolder === '50-extra-general-folder',
    );
    assert(Boolean(extraRow), 'T064: extra General folder is previewed');
    assert(
      extraRow?.unmatchedAfterConfirm === false,
      'T064: pre-first-confirm General folder is not marked unmatched after confirm',
    );
    assert(
      extraRow?.alreadyImported === false,
      'T064: pre-first-confirm General folder is not marked already imported',
    );

    const confirmed = await fetchJsonOn(
      port,
      'POST',
      `/api/import/preview/${preview.data.previewId}/confirm`,
      {},
    );
    assert(confirmed.status === 200, 'T064: confirm responds 200');
    assert(
      existsSync(path.join(dataDir, 'applications', '50-extra-general-folder')),
      'T064: confirm copies the pre-first-confirm General folder',
    );
    const jobs = await fetchJsonOn(port, 'GET', '/api/jobs');
    assert(
      (jobs.data.jobs ?? []).some((job) =>
        String(job.folder ?? '').endsWith('50-extra-general-folder'),
      ),
      'T064: confirm inserts the pre-first-confirm General folder',
    );
    assert(
      existsSync(markerPath(dataDir)),
      'T064: marker is written only after confirm succeeded',
    );
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
}

/**
 * T065: confirm is all-or-nothing. A mid-confirm failure must leave no job
 * rows, no `create` history rows, no copied folders and no confirm marker.
 */
async function runAtomicConfirmCase() {
  console.log('[self-check] T065: failed confirm leaves no partial data');
  const port = PORT + 12;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-t065-data-'));
  const sourceDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-t065-src-'));
  mkdirSync(path.join(sourceDir, '60-atomic-general-folder'));

  const { child, up } = await startServerOn(dataDir, port, 't065');
  try {
    assert(up, 'T065 server starts against the temp data dir');

    const preview = await fetchJsonOn(port, 'POST', '/api/import/preview', {
      applicationsDir: sourceDir,
    });
    assert(preview.status === 200, 'T065: preview responds 200');
    const rows = preview.data.rows ?? [];
    const clashRow = rows.find((row) => row.sourceFolder === null);
    assert(Boolean(clashRow), 'T065: preview has a no-folder row to clash with');

    // Pre-confirm snapshot: nothing inserted, nothing copied.
    const before = {
      counts: dbCounts(dataDir),
      folders: listApplicationFolders(dataDir),
    };
    assert(before.counts.jobs === 0, 'T065: tracker starts empty');
    assert(before.counts.changes === 0, 'T065: history starts empty');

    // Force a mid-confirm failure: two rows share a target folder, so the
    // second insert trips the folder-uniqueness check after the first stored.
    const patched = await fetchJsonOn(
      port,
      'PATCH',
      `/api/import/preview/${preview.data.previewId}`,
      { rows: [{ sourceFolder: '60-atomic-general-folder', targetFolder: clashRow.targetFolder }] },
    );
    assert(patched.status === 200, 'T065: preview patch accepts the deliberate folder clash');

    const failed = await fetchJsonOn(
      port,
      'POST',
      `/api/import/preview/${preview.data.previewId}/confirm`,
      {},
    );
    assert(
      failed.status === 400 || failed.status === 500,
      `T065: clashing confirm fails (${failed.status})`,
    );
    assert(failed.data.rolledBack === true, 'T065: failure reports the rollback');
    assert(!existsSync(markerPath(dataDir)), 'T065: failed confirm writes no marker');

    const after = {
      counts: dbCounts(dataDir),
      folders: listApplicationFolders(dataDir),
    };
    assert(
      after.counts.jobs === before.counts.jobs,
      `T065: job rows roll back (${after.counts.jobs} vs ${before.counts.jobs})`,
    );
    assert(
      after.counts.changes === before.counts.changes,
      `T065: history rows roll back (${after.counts.changes} vs ${before.counts.changes})`,
    );
    assert(
      JSON.stringify(after.folders) === JSON.stringify(before.folders),
      `T065: copied folders are removed (${JSON.stringify(after.folders)})`,
    );

    // Retry with a clean preview: the same confirm then succeeds (FR-013).
    const retryPreview = await fetchJsonOn(port, 'POST', '/api/import/preview', {
      applicationsDir: sourceDir,
    });
    const retryRows = retryPreview.data.rows ?? [];
    assert(retryRows.length === rows.length, 'T065: retry preview has the same rows');
    assert(
      retryRows.find((row) => row.sourceFolder === '60-atomic-general-folder')
        ?.unmatchedAfterConfirm === false,
      'T065: failed confirm did not mark the marker, so folders stay importable',
    );

    const retried = await fetchJsonOn(
      port,
      'POST',
      `/api/import/preview/${retryPreview.data.previewId}/confirm`,
      {},
    );
    assert(retried.status === 200, 'T065: retried confirm responds 200');
    assert(
      retried.data.created === retryRows.length,
      `T065: retried confirm creates every row (${retried.data.created}/${retryRows.length})`,
    );
    assert(existsSync(markerPath(dataDir)), 'T065: retried confirm writes the marker');
    const retriedCounts = dbCounts(dataDir);
    assert(
      retriedCounts.jobs === before.counts.jobs + retryRows.length,
      `T065: retried confirm stores every row (${retriedCounts.jobs})`,
    );
    assert(
      retriedCounts.changes === before.counts.changes + retryRows.length,
      `T065: retried confirm records one create change per row (${retriedCounts.changes})`,
    );
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
}

/**
 * T066: a confirm that fails while writing the first-confirm marker must give
 * back everything it already committed — job rows, their `create` history rows,
 * the copied folders and the marker — so the 500 reports a state that is
 * actually restored and a retry cannot duplicate the applications (FR-013).
 */
async function runMarkerFailureCase() {
  console.log('[self-check] T066: marker failure restores the pre-confirm state');
  const port = PORT + 13;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-t066-data-'));
  const sourceDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-t066-src-'));
  mkdirSync(path.join(sourceDir, '70-marker-general-folder'));
  mkdirSync(path.join(sourceDir, '71-marker-general-folder'));

  const { child, up } = await startServerOn(dataDir, port, 't066');
  // `state` exists as a regular file, so the marker write cannot create its
  // parent directory and throws after the insert transaction has committed.
  const stateBlocker = path.join(dataDir, 'state');

  try {
    assert(up, 'T066 server starts against the temp data dir');

    const before = {
      counts: dbCounts(dataDir),
      folders: listApplicationFolders(dataDir),
    };
    assert(before.counts.jobs === 0, 'T066: tracker starts empty');
    assert(before.counts.changes === 0, 'T066: history starts empty');

    writeFileSync(stateBlocker, 'not a directory\n');

    const preview = await fetchJsonOn(port, 'POST', '/api/import/preview', {
      applicationsDir: sourceDir,
    });
    assert(preview.status === 200, 'T066: preview responds 200');
    const rows = preview.data.rows ?? [];
    assert(rows.length > 0, `T066: preview has rows to confirm (${rows.length})`);

    const failed = await fetchJsonOn(
      port,
      'POST',
      `/api/import/preview/${preview.data.previewId}/confirm`,
      {},
    );
    assert(failed.status === 500, `T066: marker failure answers 500 (${failed.status})`);
    assert(
      failed.data.rolledBack === true,
      'T066: the 500 claims a rollback only because everything was restored',
    );
    assert(
      failed.data.cleanupErrors === undefined,
      'T066: rollback reports no cleanup failures',
    );

    const after = {
      counts: dbCounts(dataDir),
      folders: listApplicationFolders(dataDir),
    };
    assert(
      after.counts.jobs === before.counts.jobs,
      `T066: job rows return to the pre-confirm count (${after.counts.jobs} vs ${before.counts.jobs})`,
    );
    assert(
      after.counts.changes === before.counts.changes,
      `T066: history rows return to the pre-confirm count (${after.counts.changes} vs ${before.counts.changes})`,
    );
    assert(
      JSON.stringify(after.folders) === JSON.stringify(before.folders),
      `T066: applications/ returns to the pre-confirm listing (${JSON.stringify(after.folders)})`,
    );
    assert(
      !existsSync(markerPath(dataDir)),
      'T066: no state/import-confirmed.json after the failed confirm',
    );

    // Unblock the marker path: a fresh preview must then confirm cleanly.
    rmSync(stateBlocker, { force: true });

    const retryPreview = await fetchJsonOn(port, 'POST', '/api/import/preview', {
      applicationsDir: sourceDir,
    });
    assert(retryPreview.status === 200, 'T066: retry preview responds 200');
    const retryRows = retryPreview.data.rows ?? [];
    assert(
      retryRows.length === rows.length,
      `T066: retry preview has the same rows (${retryRows.length} vs ${rows.length})`,
    );
    assert(
      retryRows.every((row) => row.alreadyImported === false),
      'T066: the failed confirm left no folder behind to look already imported',
    );

    const retried = await fetchJsonOn(
      port,
      'POST',
      `/api/import/preview/${retryPreview.data.previewId}/confirm`,
      {},
    );
    assert(retried.status === 200, `T066: retried confirm responds 200 (${retried.status})`);
    assert(
      retried.data.created === retryRows.length,
      `T066: retried confirm creates every row (${retried.data.created}/${retryRows.length})`,
    );
    assert(existsSync(markerPath(dataDir)), 'T066: retried confirm writes the marker');

    const retriedCounts = dbCounts(dataDir);
    assert(
      retriedCounts.jobs === before.counts.jobs + retryRows.length,
      `T066: retried confirm stores every row exactly once (${retriedCounts.jobs})`,
    );
    assert(
      retriedCounts.changes === before.counts.changes + retryRows.length,
      `T066: retried confirm records one create change per row (${retriedCounts.changes})`,
    );
  } finally {
    rmSync(stateBlocker, { force: true, recursive: true });
    child.kill('SIGTERM');
    await sleep(300);
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
}

/**
 * T068: a confirm whose cleanup fails must report `rolledBack: false` plus the
 * `cleanupErrors` entries, and the Import preview screen must warn about the
 * leftover rows instead of showing a plain failure that invites a duplicating
 * retry (FR-013).
 */
async function runResidualStateCase() {
  console.log('[self-check] T068: failed confirm names the state it could not restore');
  const port = PORT + 14;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-t068-data-'));
  const sourceDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-t068-src-'));
  mkdirSync(path.join(sourceDir, '80-residual-general-folder'));

  const { child, up } = await startServerOn(dataDir, port, 't068');
  // `state` as a regular file makes the marker write throw after the insert
  // transaction committed, and this trigger makes the row cleanup throw too.
  const stateBlocker = path.join(dataDir, 'state');
  let trigger = null;

  try {
    assert(up, 'T068 server starts against the temp data dir');

    trigger = new Database(path.join(dataDir, 'db', 'jobs.db'));
    trigger.run(
      "CREATE TRIGGER block_job_delete BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT, 'blocked by self-check'); END;",
    );
    trigger.close();
    trigger = null;

    writeFileSync(stateBlocker, 'not a directory\n');

    const preview = await fetchJsonOn(port, 'POST', '/api/import/preview', {
      applicationsDir: sourceDir,
    });
    assert(preview.status === 200, 'T068: preview responds 200');
    const rows = preview.data.rows ?? [];
    assert(rows.length > 0, `T068: preview has rows to confirm (${rows.length})`);

    const failed = await fetchJsonOn(
      port,
      'POST',
      `/api/import/preview/${preview.data.previewId}/confirm`,
      {},
    );
    assert(failed.status === 500, `T068: failed confirm answers 500 (${failed.status})`);
    assert(
      failed.data.rolledBack === false,
      'T068: the 500 reports that the pre-confirm state was NOT restored',
    );
    const cleanupErrors = Array.isArray(failed.data.cleanupErrors)
      ? failed.data.cleanupErrors
      : [];
    assert(cleanupErrors.length > 0, 'T068: the 500 names the cleanup failures');
    assert(
      cleanupErrors.some((entry) => entry.includes('could not delete the job rows')),
      `T068: the leftover job rows are named (${cleanupErrors.join(' | ')})`,
    );

    // The Import preview screen reads this exact body through request()/apiError.
    const clientErr = apiError(failed.data, 'Confirm failed');
    const view = describeConfirmFailure(clientErr);
    assert(view.type === 'warn', 'T068: the UI warns instead of showing a plain failure');
    assert(
      view.message.includes('could NOT restore the pre-confirm state'),
      'T068: the warning states that the rollback failed',
    );
    assert(
      view.message.includes('could not delete the job rows'),
      'T068: the warning names the surviving job rows',
    );
    assert(
      view.cleanupErrors.length === cleanupErrors.length,
      'T068: every cleanup entry reaches the warning',
    );

    const after = dbCounts(dataDir);
    assert(
      after.jobs === rows.length && after.changes === rows.length,
      `T068: the reported leftover rows really survived (${after.jobs} jobs, ${after.changes} changes)`,
    );
    assert(!existsSync(markerPath(dataDir)), 'T068: no first-confirm marker after the failure');
  } finally {
    if (trigger) trigger.close();
    rmSync(stateBlocker, { force: true, recursive: true });
    child.kill('SIGTERM');
    await sleep(300);
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
}

async function main() {
  console.log('[self-check] import preview/confirm');

  await runMarkerSignalCase();
  await runAtomicConfirmCase();
  await runMarkerFailureCase();
  await runResidualStateCase();

  if (!applicationsDir) {
    console.log('  skip  JOBHUNTER_GENERAL_APPLICATIONS_DIR is not set');
    process.exit(0);
  }

  const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-import-check-'));
  const server = spawn('bun', ['run', 'server/index.js'], {
    cwd: PACKAGE_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      JOBHUNTER_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (data) => process.stdout.write(`  [server] ${data}`));
  server.stderr.on('data', (data) => process.stderr.write(`  [server:err] ${data}`));

  let restarted = null;
  let lateDir = null;

  try {
    const up = await waitForHealth();
    if (!up) {
      console.error('  FAIL  server did not become healthy');
      process.exit(1);
    }

    // Preview → Cancel leaves an empty store.
    const preview = await fetchJson('POST', '/api/import/preview', {});
    assert(preview.status === 200, 'preview responds 200');
    const expectedTotal = preview.data.rows?.length ?? 0;
    assert(expectedTotal >= 40, `preview includes the mapping plus extras (${expectedTotal})`);
    assert(
      preview.data.counts?.sent === 31 &&
        preview.data.counts?.closed === 8 &&
        preview.data.counts?.draft === 1,
      'unedited counts are 31 sent / 8 closed / 1 draft',
    );
    const repostRow = preview.data.rows.find(
      (row) => row.sourceFolder === '18-espadana-senior-test-engineer',
    );
    assert(
      repostRow?.repostOfFolder === '02-spadana-senior-test-engineer',
      'mapping repost link pre-filled',
    );

    const cancelled = await fetchJson(
      'POST',
      `/api/import/preview/${preview.data.previewId}/cancel`,
      {},
    );
    assert(cancelled.status === 200, 'cancel responds 200');
    const empty = await fetchJson('GET', '/api/jobs');
    assert(empty.data.jobs?.length === 0, 'cancel leaves the tracker empty');

    // UI Confirm path (T047): ImportPreview PATCHes every row, including the
    // 8 closed rows with their close reasons, before confirming.
    const preview2 = await fetchJson('POST', '/api/import/preview', {});
    const patched = await fetchJson(
      'PATCH',
      `/api/import/preview/${preview2.data.previewId}`,
      { rows: preview2.data.rows },
    );
    assert(
      patched.status === 200,
      'UI confirm path: PATCH of all preview rows (incl. closed) succeeds',
    );
    const closedRow = patched.data.rows?.find(
      (row) => row.sourceFolder === '27-laitec-backend-api-developer',
    );
    assert(closedRow?.closeReason === 'skipped', 'closed row keeps its close reason after PATCH');

    const closedWithoutReason = await fetchJson(
      'PATCH',
      `/api/import/preview/${preview2.data.previewId}`,
      { rows: [{ sourceFolder: '27-laitec-backend-api-developer', closeReason: null }] },
    );
    assert(
      closedWithoutReason.status === 400,
      'closed row without a close reason is rejected by preview PATCH',
    );

    const confirmed = await fetchJson(
      'POST',
      `/api/import/preview/${preview2.data.previewId}/confirm`,
      {},
    );
    assert(confirmed.status === 200, 'confirm responds 200');
    assert(
      existsSync(path.join(dataDir, 'state', 'import-confirmed.json')),
      'first confirm is persisted in the data dir',
    );
    assert(
      confirmed.data.created === expectedTotal,
      `confirm creates every previewed row (${confirmed.data.created}/${expectedTotal})`,
    );
    assert(
      confirmed.data.foldersCopied === expectedTotal,
      'confirm copies/creates one folder per previewed row',
    );

    const imported = await fetchJson('GET', '/api/jobs');
    assert(
      imported.data.jobs?.length === expectedTotal,
      'store has every previewed application after confirm',
    );

    const detailed = await Promise.all(
      imported.data.jobs.map((job) => fetchJson('GET', `/api/jobs/${job.id}`)),
    );
    const row12 = detailed.find((entry) =>
      entry.data.job.folder?.endsWith('12-mes3-ai-engineer'),
    )?.data.job;
    assert(row12?.applicationStage === 'sent', 'row 12 imported as sent');
    assert(row12?.sentDate === '2026-11-25', 'mapping sent date used, not import date');

    const row20 = detailed.find((entry) =>
      entry.data.job.folder?.endsWith('20-persia-khodro-senior-fullstack'),
    )?.data.job;
    assert(row20?.sentDateApproximate === 1, 'approximate sent date preserved');

    const row18 = detailed.find((entry) =>
      entry.data.job.folder?.endsWith('18-espadana-senior-test-engineer'),
    )?.data.job;
    assert(Boolean(row18?.repostOfJobId), 'repost_of_job_id resolved to a job id');

    // Re-run: no duplicates, no overwrite of later UI edits.
    const row12Title = row12.title;
    await fetchJson('PATCH', `/api/jobs/${row12.id}`, { title: 'Edited After Import' });
    const preview3 = await fetchJson('POST', '/api/import/preview', {});
    assert(
      preview3.data.rows?.every((row) => row.alreadyImported),
      'after confirm every preview row is marked already imported',
    );
    const rerun = await fetchJson(
      'POST',
      `/api/import/preview/${preview3.data.previewId}/confirm`,
      {},
    );
    assert(rerun.status === 200, 're-run confirm responds 200');
    assert(rerun.data.created === 0, 're-run creates no duplicates');
    const afterRerun = await fetchJson('GET', `/api/jobs/${row12.id}`);
    assert(
      afterRerun.data.job.title === 'Edited After Import' &&
        afterRerun.data.job.title !== row12Title,
      're-run does not overwrite later UI edits',
    );
    const finalList = await fetchJson('GET', '/api/jobs');
    assert(
      finalList.data.jobs?.length === expectedTotal,
      're-run keeps the store count stable',
    );

    // T048: after a restart, a General folder added after the first confirm is
    // still not auto-imported (the signal lives in the data dir, not memory).
    server.kill('SIGTERM');
    await sleep(500);

    restarted = spawn('bun', ['run', 'server/index.js'], {
      cwd: PACKAGE_DIR,
      env: {
        ...process.env,
        PORT: String(PORT),
        JOBHUNTER_DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    restarted.stdout.on('data', (data) => process.stdout.write(`  [server2] ${data}`));
    restarted.stderr.on('data', (data) => process.stderr.write(`  [server2:err] ${data}`));

    const upAgain = await waitForHealth();
    assert(upAgain, 'server restarts against the same data dir');

    lateDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-late-folder-'));
    mkdirSync(path.join(lateDir, '41-late-added-startup'));
    const afterRestart = await fetchJson('POST', '/api/import/preview', {
      applicationsDir: lateDir,
    });
    const lateRow = afterRestart.data.rows?.find(
      (row) => row.sourceFolder === '41-late-added-startup',
    );
    assert(
      lateRow?.unmatchedAfterConfirm === true,
      'General folder added after confirm stays unmatched across a restart',
    );
  } finally {
    server.kill('SIGTERM');
    restarted?.kill('SIGTERM');
    await sleep(300);
    if (lateDir) rmSync(lateDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }

  if (failures === 0) {
    console.log('OK');
    process.exit(0);
  } else {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
}

main();
