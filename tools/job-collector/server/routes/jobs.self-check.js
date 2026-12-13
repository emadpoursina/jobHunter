// Self-check for the jobs routes that back reachable undo and quick mark-applied.
// Run: cd tools/job-collector && bun run server/routes/jobs.self-check.js
// Asserts:
//   1. DELETE records a delete the UI can list (GET /api/jobs/deleted)
//   2. POST /api/jobs/:id/history/:changeId/undo restores a listed delete
//   3. POST /api/jobs/:id/applied returns a today+7 proposedFollowUpDate
//   4. An explicit follow-up date is stored and suppresses the proposal
//   5. Saving an already-`sent` application never fabricates a sent date
//      (an empty sent date survives an edit and an explicit clear)
// No test framework.
import { spawn } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const DATA_DIR = mkdtempSync(resolve(tmpdir(), 'jobhunter-jobs-route-check-'));
const PACKAGE_DIR = resolve(import.meta.dir, '../..');
process.env.JOBHUNTER_DATA_DIR = DATA_DIR;
const PORT = Number(process.env.PORT) || 3098;
const BASE = `http://localhost:${PORT}/api`;
const HEALTH_TIMEOUT_MS = 15000;

const { insertJob, getJobById, close } = await import('../db.js');

let failures = 0;
function assert(cond, msg) {
  if (cond) {
    console.log(`  ok  ${msg}`);
  } else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function localToday(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitForHealth() {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  return false;
}

async function main() {
  console.log('[self-check] jobs.js routes');

  const server = spawn('bun', ['run', 'server/index.js'], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, PORT: String(PORT), JOBHUNTER_DATA_DIR: DATA_DIR },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write(`  [server] ${d}`));
  server.stderr.on('data', (d) => process.stderr.write(`  [server:err] ${d}`));

  let undoableId = null;
  let appliedId = null;

  try {
    const up = await waitForHealth();
    if (!up) {
      console.error('  FAIL  server did not become healthy within timeout');
      return 1;
    }
    console.log(`  ok  server healthy on port ${PORT}`);

    // --- Delete → list → undo -------------------------------------------------
    const stamp = Date.now();
    undoableId = insertJob({
      source: 'selfcheck',
      sourceUrl: `selfcheck-jobs-undo-${stamp}`,
      rawText: 'jobs route self-check',
      title: 'Undo Route Check',
      company: 'Selfcheck Co',
      applicationStage: 'sent',
      sentDate: localToday(-10),
    });
    assert(undoableId !== null, 'insert throwaway job for delete');

    const del = await fetchJson(`${BASE}/jobs/${undoableId}`, { method: 'DELETE' });
    assert(del.status === 200, `delete returns 200 (got ${del.status})`);
    const deleteChangeId = del.data?.undo?.id;
    assert(Number.isInteger(deleteChangeId), 'delete returns its history change id');
    assert(getJobById(undoableId) === null, 'job row is gone after delete');

    const listed = await fetchJson(`${BASE}/jobs/deleted`);
    assert(listed.status === 200, `GET /jobs/deleted returns 200 (got ${listed.status})`);
    const entry = (listed.data?.deleted ?? []).find(
      (row) => row.jobId === undoableId && row.changeId === deleteChangeId,
    );
    assert(Boolean(entry), 'deleted list exposes the delete for the UI');
    assert(entry?.company === 'Selfcheck Co', 'deleted list carries the company label');
    assert(entry?.title === 'Undo Route Check', 'deleted list carries the title label');
    assert(entry?.applicationStage === 'sent', 'deleted list carries the stage');

    const undo = await fetchJson(
      `${BASE}/jobs/${undoableId}/history/${deleteChangeId}/undo`,
      { method: 'POST' },
    );
    assert(undo.status === 200, `undo returns 200 (got ${undo.status})`);
    assert(getJobById(undoableId) !== null, 'undo restores the application row');
    assert(
      undo.data?.job?.applicationStage === 'sent',
      'restored application keeps its stage',
    );

    const listedAfterUndo = await fetchJson(`${BASE}/jobs/deleted`);
    const stillListed = (listedAfterUndo.data?.deleted ?? []).some(
      (row) => row.changeId === deleteChangeId,
    );
    assert(!stillListed, 'undone delete drops out of the deleted list');

    // --- Quick mark applied → follow-up proposal -----------------------------
    appliedId = insertJob({
      source: 'selfcheck',
      sourceUrl: `selfcheck-jobs-applied-${stamp}`,
      rawText: 'jobs route self-check',
      title: 'Applied Route Check',
      company: 'Selfcheck Co',
      applicationStage: 'draft',
    });
    assert(appliedId !== null, 'insert throwaway job for mark-applied');

    const applied = await fetchJson(`${BASE}/jobs/${appliedId}/applied`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert(applied.status === 200, `mark applied returns 200 (got ${applied.status})`);
    assert(applied.data?.job?.applicationStage === 'sent', 'mark applied sets stage sent');
    assert(
      applied.data?.job?.sentDate === localToday(),
      'mark applied stores today as sent date',
    );
    assert(
      applied.data?.proposedFollowUpDate === localToday(7),
      `mark applied proposes today+7 (got ${applied.data?.proposedFollowUpDate})`,
    );
    assert(
      !applied.data?.job?.followUpDate,
      'mark applied leaves follow_up_date empty until accepted',
    );

    const withFollowUp = await fetchJson(`${BASE}/jobs/${appliedId}/applied`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ followUpDate: localToday(14) }),
    });
    assert(withFollowUp.status === 200, `explicit follow-up returns 200 (got ${withFollowUp.status})`);
    assert(
      withFollowUp.data?.job?.followUpDate === localToday(14),
      'explicit follow-up date is stored',
    );
    assert(
      withFollowUp.data?.proposedFollowUpDate === undefined,
      'explicit follow-up suppresses the proposal',
    );

    const badFollowUp = await fetchJson(`${BASE}/jobs/${insertJob({
      source: 'selfcheck',
      sourceUrl: `selfcheck-jobs-bad-${stamp}`,
      rawText: 'jobs route self-check',
      title: 'Bad Follow-up Check',
      company: 'Selfcheck Co',
    })}/applied`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ followUpDate: '2025-02-30' }),
    });
    assert(badFollowUp.status === 400, `impossible date returns 400 (got ${badFollowUp.status})`);
    assert(
      badFollowUp.data?.code === 'VALIDATION_ERROR',
      `impossible date code VALIDATION_ERROR (got ${badFollowUp.data?.code})`,
    );

    // --- Already-sent saves must not stamp a sent date -----------------------
    const unknownSentId = insertJob({
      source: 'selfcheck',
      sourceUrl: `selfcheck-jobs-unknown-sent-${stamp}`,
      rawText: 'jobs route self-check',
      title: 'Unknown Sent Date Check',
      company: 'Selfcheck Co',
      applicationStage: 'sent',
    });
    assert(unknownSentId !== null, 'insert a sent application with an empty sent date');

    const followUpOnly = await fetchJson(`${BASE}/jobs/${unknownSentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ followUpDate: localToday(3) }),
    });
    assert(followUpOnly.status === 200, `follow-up-only patch returns 200 (got ${followUpOnly.status})`);
    assert(
      !followUpOnly.data?.job?.sentDate,
      `editing an already-sent row keeps sent_date empty (got ${followUpOnly.data?.job?.sentDate})`,
    );
    assert(
      followUpOnly.data?.proposedFollowUpDate === undefined,
      'editing an already-sent row proposes no follow-up',
    );

    const clearSent = await fetchJson(`${BASE}/jobs/${unknownSentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ applicationStage: 'sent', sentDate: '', sentDateApproximate: false }),
    });
    assert(clearSent.status === 200, `explicit clear returns 200 (got ${clearSent.status})`);
    assert(
      !clearSent.data?.job?.sentDate,
      'an explicit sent-date clear is kept, not re-stamped with today',
    );

    const transitionId = insertJob({
      source: 'selfcheck',
      sourceUrl: `selfcheck-jobs-transition-${stamp}`,
      rawText: 'jobs route self-check',
      title: 'Stage Transition Check',
      company: 'Selfcheck Co',
      applicationStage: 'draft',
    });
    const transition = await fetchJson(`${BASE}/jobs/${transitionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ applicationStage: 'sent', sentDate: '' }),
    });
    assert(transition.status === 200, `stage→sent patch returns 200 (got ${transition.status})`);
    assert(
      transition.data?.job?.sentDate === localToday(),
      `stage→sent stores today as sent date (got ${transition.data?.job?.sentDate})`,
    );
    assert(
      transition.data?.proposedFollowUpDate === localToday(7),
      `stage→sent proposes today+7 (got ${transition.data?.proposedFollowUpDate})`,
    );

    // --- Documents: only list links the file endpoint can actually serve -----
    const docFolder = join(DATA_DIR, 'applications', 'doc-check');
    mkdirSync(join(docFolder, 'rendercv_output'), { recursive: true });
    writeFileSync(join(docFolder, 'Emad_Poursina_CV.yaml'), 'cv:\n  name: Self Check\n');
    writeFileSync(join(docFolder, 'email.txt'), 'hello\n');
    writeFileSync(
      join(docFolder, 'rendercv_output', 'Emad_Poursina_CV.html'),
      '<html></html>\n',
    );
    writeFileSync(join(docFolder, 'rendercv_output', 'Emad_Poursina_CV.pdf'), '%PDF-1.4\n');

    const docJobId = insertJob({
      source: 'selfcheck',
      sourceUrl: `selfcheck-jobs-documents-${stamp}`,
      rawText: 'jobs route self-check',
      title: 'Documents Check',
      company: 'Selfcheck Co',
      folder: 'applications/doc-check',
    });
    assert(docJobId !== null, 'insert a job with a document folder');

    const docs = await fetchJson(`${BASE}/jobs/${docJobId}/documents`);
    assert(docs.status === 200, `GET /jobs/:id/documents returns 200 (got ${docs.status})`);
    const listedFiles = docs.data?.files ?? [];
    const byPath = new Map(listedFiles.map((file) => [file.relPath, file]));
    assert(listedFiles.length === 4, `documents list every folder file (got ${listedFiles.length})`);
    assert(byPath.get('email.txt')?.openable === true, 'email.txt is marked openable');
    assert(
      byPath.get('Emad_Poursina_CV.yaml')?.openable === false,
      'the RenderCV yaml is listed but not openable',
    );
    assert(
      byPath.get('rendercv_output/Emad_Poursina_CV.html')?.openable === false,
      'the generated HTML is listed but not openable',
    );
    assert(
      byPath.get('rendercv_output/Emad_Poursina_CV.pdf')?.openable === true,
      'the rendercv_output PDF is marked openable',
    );

    const openTxt = await fetch(`${BASE}/jobs/${docJobId}/documents/file?path=email.txt`);
    assert(openTxt.status === 200, `a listed openable file opens (got ${openTxt.status})`);
    assert(
      (await openTxt.text()).includes('hello'),
      'the opened file returns its content, not an error body',
    );

    const openYaml = await fetchJson(
      `${BASE}/jobs/${docJobId}/documents/file?path=Emad_Poursina_CV.yaml`,
    );
    assert(
      openYaml.status === 400 && openYaml.data?.code === 'VALIDATION_ERROR',
      `an unopenable file still answers a coded 400 (got ${openYaml.status})`,
    );

    const missingDoc = await fetchJson(
      `${BASE}/jobs/${docJobId}/documents/file?path=gone.txt`,
    );
    assert(
      missingDoc.status === 404 && missingDoc.data?.code === 'NOT_FOUND',
      `a missing file answers a coded 404 (got ${missingDoc.status})`,
    );

    // The UI must not offer a plain link for an entry it cannot open.
    const jobDetailSource = readFileSync(
      resolve(PACKAGE_DIR, 'frontend/src/pages/JobDetail.jsx'),
      'utf8',
    );
    assert(
      /documentIsOpenable\(file\)/.test(jobDetailSource),
      'Job detail decides which documents are openable',
    );
    assert(
      /setDocumentError/.test(jobDetailSource),
      'Job detail surfaces an open failure inside the page',
    );
  } finally {
    server.kill('SIGTERM');
    await sleep(500);
    try {
      close();
    } catch {
      // already closed by the killed process
    }
    rmSync(DATA_DIR, { recursive: true, force: true });
  }

  if (failures === 0) {
    console.log('OK');
    return 0;
  }
  console.error(`${failures} assertion(s) failed`);
  return 1;
}

process.exit(await main());
