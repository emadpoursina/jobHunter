// Self-check for export/restore (SC-006) and forbidden keys.
// Run: cd tools/job-collector && bun run server/export.self-check.js
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const firstDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-export-a-'));
const secondDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-export-b-'));
// T069: an empty store next to a populated snapshot (the restore case).
const restoreDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-export-restore-'));

process.env.JOBHUNTER_DATA_DIR = firstDir;
// Short debounce so the scheduled-write check does not wait the 30s default.
process.env.JOBHUNTER_EXPORT_DEBOUNCE_MS = '400';

const db = await import('./db.js');
const history = await import('./history.js');
const exporter = await import('./export.js');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

try {
  console.log('[self-check] export.js');

  db.setSetting('openai_api_key', 'sk-self-check-secret');
  db.setSetting('openrouter_api_key', 'or-self-check-secret');

  const job = history.createApplication(
    {
      source: 'selfcheck',
      sourceUrl: `export-check-${Date.now()}`,
      rawText: 'export throwaway',
      title: 'Export Job',
      company: 'Selfcheck Co',
      applicationStage: 'sent',
      sentDate: '2026-11-25',
      followUpDate: '2026-12-02',
    },
    { actor: 'ui' },
  );
  history.updateApplication(job.id, { applicationStage: 'interview' }, { actor: 'ui' });

  const written = exporter.writeExportNow();
  assert(written.applications === 1, 'export writes one application');
  assert(written.history === 2, 'export writes both history rows');

  const applicationsText = readFileSync(
    path.join(firstDir, 'export', 'applications.jsonl'),
    'utf8',
  );
  const historyText = readFileSync(path.join(firstDir, 'export', 'history.jsonl'), 'utf8');
  const combined = applicationsText + historyText;

  for (const forbidden of ['openai_api_key', 'openrouter_api_key', 'self-check-secret', 'sk-']) {
    assert(!combined.includes(forbidden), `export omits ${forbidden}`);
  }

  db.close();

  // Restore into a fresh, empty store (same process, new data dir).
  cpSync(path.join(firstDir, 'export'), path.join(secondDir, 'export'), {
    recursive: true,
  });
  process.env.JOBHUNTER_DATA_DIR = secondDir;
  db.initDatabase();
  const restored = exporter.restoreExport('export');
  assert(restored.applications === 1, 'restore inserts the exported application');
  assert(restored.history === 2, 'restore inserts the exported history');

  const restoredJob = db.getJobById(job.id);
  assert(restoredJob?.title === 'Export Job', 'restored application keeps its id and fields');
  assert(restoredJob?.applicationStage === 'interview', 'restored application keeps stage');
  assert(history.getHistory(job.id).length === 2, 'restored history is complete');

  // T052: a non-history job write still refreshes the export snapshot, and the
  // pipeline/collect routes schedule that write after their updateJob calls.
  exporter.cancelScheduledExport();
  rmSync(path.join(secondDir, 'export'), { recursive: true, force: true });
  db.updateJob(job.id, { status: 'cv_generated' });
  exporter.scheduleExport();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const scheduled = readFileSync(
    path.join(secondDir, 'export', 'applications.jsonl'),
    'utf8',
  );
  assert(scheduled.includes('cv_generated'), 'scheduled export refreshes after a non-history write');

  // T061: a snapshot left behind (process stopped inside the debounce window)
  // must catch up on demand, while a fresh snapshot is left untouched.
  exporter.cancelScheduledExport();
  const fresh = exporter.catchUpExport();
  assert(fresh.skipped === true, 'catchUpExport leaves a fresh snapshot alone');

  const historyFile = path.join(secondDir, 'export', 'history.jsonl');
  const historyLines = readFileSync(historyFile, 'utf8').split('\n').filter(Boolean);
  writeFileSync(historyFile, `${historyLines[0]}\n`, 'utf8');
  assert(exporter.exportIsStale() === true, 'exportIsStale detects a lagging snapshot');

  const caughtUp = exporter.catchUpExport();
  assert(caughtUp.skipped === false, 'catchUpExport rewrites a lagging snapshot');
  assert(caughtUp.history === 2, 'catchUpExport restores every history row');
  assert(
    exporter.newestExportedChangeId() === exporter.newestStoreChangeId(),
    'snapshot matches the store after catch-up',
  );

  // The fix only holds if the server actually runs the catch-up on boot/shutdown.
  const serverSource = readFileSync(new URL('index.js', import.meta.url), 'utf8');
  assert(/catchUpExport\(/.test(serverSource), 'server start/shutdown catch up the export snapshot');

  // T069: starting against an empty store beside a populated snapshot must not
  // erase the snapshot, and restore must still reproduce every row.
  db.close();
  cpSync(path.join(secondDir, 'export'), path.join(restoreDir, 'export'), {
    recursive: true,
  });
  process.env.JOBHUNTER_DATA_DIR = restoreDir;
  db.initDatabase();
  assert(db.countRows('jobs') === 0, 'restore-check store starts empty');

  const restoreSnapshotBefore = exporter.snapshotRowCounts();
  assert(
    restoreSnapshotBefore.applications === 1 && restoreSnapshotBefore.history === 2,
    `restore-check snapshot starts populated (got ${restoreSnapshotBefore.applications} applications, ${restoreSnapshotBefore.history} history rows)`,
  );

  const quietLog = { log() {}, warn() {}, error() {} };
  const guarded = exporter.catchUpExport({ force: true, log: quietLog });
  assert(guarded.skipped === true, 'startup catch-up refuses an empty store');
  assert(
    guarded.reason === 'empty-store-populated-snapshot',
    `startup catch-up reports why it skipped (got ${guarded.reason})`,
  );

  const applicationsFile = path.join(restoreDir, 'export', 'applications.jsonl');
  const historyFileRestore = path.join(restoreDir, 'export', 'history.jsonl');
  const keptApplications = readFileSync(applicationsFile, 'utf8').split('\n').filter(Boolean);
  const keptHistory = readFileSync(historyFileRestore, 'utf8').split('\n').filter(Boolean);
  assert(keptApplications.length === 1, 'snapshot applications survive startup with an empty store');
  assert(keptHistory.length === 2, 'snapshot history survives startup with an empty store');

  // The debounced writer must be just as careful.
  exporter.scheduleExport();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert(
    readFileSync(applicationsFile, 'utf8').split('\n').filter(Boolean).length === 1,
    'scheduled export does not erase a restorable snapshot',
  );

  const restoredFromSnapshot = exporter.restoreExport('export');
  assert(
    restoredFromSnapshot.applications === 1,
    `restore still reproduces the application (got ${restoredFromSnapshot.applications})`,
  );
  assert(
    restoredFromSnapshot.history === 2,
    `restore still reproduces every history row (got ${restoredFromSnapshot.history})`,
  );
  assert(
    db.getJobById(job.id)?.applicationStage === 'interview',
    'restore after startup reproduces the application fields',
  );
  assert(
    history.getHistory(job.id).length === 2,
    'restore after startup reproduces the full history',
  );

  // With rows back in the store the guard steps aside again.
  const afterRestore = exporter.catchUpExport({ force: true, log: quietLog });
  assert(afterRestore.skipped === false, 'catch-up writes again once the store has rows');

  const routeFiles = ['routes/pipeline.js', 'routes/collect.js'];
  for (const file of routeFiles) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const updates = source.match(/updateJob\(/g)?.length ?? 0;
    const scheduledWrites = source.match(/scheduleExport\(\);/g)?.length ?? 0;
    assert(
      updates > 0 && scheduledWrites >= updates,
      `${file} schedules the export after every updateJob write`,
    );
  }
} finally {
  db.close();
  rmSync(firstDir, { recursive: true, force: true });
  rmSync(secondDir, { recursive: true, force: true });
  rmSync(restoreDir, { recursive: true, force: true });
}

if (failures === 0) {
  console.log('OK');
  process.exit(0);
} else {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
