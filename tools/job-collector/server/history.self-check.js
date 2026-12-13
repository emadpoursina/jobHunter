// Self-check for history rows + undo.
// Run: cd tools/job-collector && bun run server/history.self-check.js
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-history-check-'));
process.env.JOBHUNTER_DATA_DIR = dataDir;

const { close } = await import('./db.js');
const {
  createApplication,
  deleteApplication,
  getHistory,
  undoChange,
  updateApplication,
} = await import('./history.js');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

function localToday() {
  const date = new Date();
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

try {
  console.log('[self-check] history.js');

  const job = createApplication(
    {
      source: 'selfcheck',
      sourceUrl: `history-check-${Date.now()}`,
      rawText: 'history throwaway',
      title: 'History Job',
      company: 'Selfcheck Co',
      applicationStage: 'draft',
    },
    { actor: 'ui' },
  );
  assert(Boolean(job?.id), 'createApplication returns a job');
  assert(Boolean(job.folder?.startsWith('applications/')), 'create allocates a folder');

  let changes = getHistory(job.id);
  assert(changes.length === 1 && changes[0].action === 'create', 'create writes one history row');
  assert(changes[0].actor === 'ui', 'create actor is ui');

  const first = updateApplication(
    job.id,
    { applicationStage: 'sent', sentDate: localToday() },
    { actor: 'ui' },
  );
  assert(first.job.applicationStage === 'sent', 'stage changed to sent');
  assert(first.job.sentDate === localToday(), 'sent_date stored as date-only');

  const undo = undoChange(job.id, first.change.id);
  assert(undo.job.applicationStage === 'draft', 'undo restores stage');
  assert(!undo.job.sentDate, 'undo restores empty sent_date');
  assert(undo.undo.action === 'undo' && undo.undo.undoOfId === first.change.id, 'undo row appended');
  assert(
    getHistory(job.id).some((row) => row.id === first.change.id),
    'original change row remains',
  );

  const second = updateApplication(
    job.id,
    { applicationStage: 'sent', sentDate: localToday() },
    { actor: 'ui' },
  );
  updateApplication(job.id, { applicationStage: 'interview' }, { actor: 'ui' });
  const conflict = undoChange(job.id, second.change.id);
  assert(Boolean(conflict.conflict), 'second edit refuses undo of the first');
  assert(conflict.conflict.action === 'update', 'conflict returns the newer change');

  const deleteTarget = createApplication(
    {
      source: 'selfcheck',
      sourceUrl: `history-delete-${Date.now()}`,
      rawText: 'history delete throwaway',
      title: 'Delete Me',
      company: 'Selfcheck Co',
      applicationStage: 'closed',
      closeReason: 'no_response',
    },
    { actor: 'ui' },
  );
  const removed = deleteApplication(deleteTarget.id, { actor: 'ui', reason: 'self-check' });
  assert(Boolean(removed.change), 'delete writes history');
  const restored = undoChange(deleteTarget.id, removed.change.id);
  assert(restored.job?.id === deleteTarget.id, 'undo delete re-inserts the job');
  assert(restored.job.closeReason === 'no_response', 'undo delete restores fields');

  const createdOnly = createApplication(
    {
      source: 'selfcheck',
      sourceUrl: `history-create-${Date.now()}`,
      rawText: 'history create throwaway',
      title: 'Create Then Undo',
      company: 'Selfcheck Co',
    },
    { actor: 'ui' },
  );
  const createRow = getHistory(createdOnly.id)[0];
  const undoCreate = undoChange(createdOnly.id, createRow.id);
  assert(undoCreate.job === null, 'undo create removes the job');

  // T049: a folder already used by another application is a validation error,
  // not a raw SQLite UNIQUE constraint failure.
  const other = createApplication(
    {
      source: 'selfcheck',
      sourceUrl: `history-folder-${Date.now()}`,
      rawText: 'history folder throwaway',
      title: 'Folder Clash',
      company: 'Selfcheck Co',
    },
    { actor: 'ui' },
  );
  let folderError = null;
  try {
    updateApplication(other.id, { folder: job.folder }, { actor: 'ui' });
  } catch (err) {
    folderError = err;
  }
  assert(
    folderError?.code === 'VALIDATION_ERROR',
    'duplicate folder on update is a validation error, not a DB constraint',
  );
  assert(
    updateApplication(other.id, { folder: other.folder }, { actor: 'ui' }).job?.folder ===
      other.folder,
    'keeping its own folder is allowed',
  );
} finally {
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
