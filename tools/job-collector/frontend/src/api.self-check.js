// Self-check for frontend/src/api.js error bodies.
// Run: cd tools/job-collector && bun run frontend/src/api.self-check.js
//
// The 409 undo refusal and the 500 failed-import-confirm bodies carry fields the
// UI has to render, so the fetch wrapper must not drop everything but code.
import { api, apiError } from './api.js';

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

function stubFetch(status, body, statusText = '') {
  globalThis.fetch = async () => ({
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => body,
  });
}

const realFetch = globalThis.fetch;

try {
  // 409 UNDO_CONFLICT — the newer change must survive the wrap
  const newerChange = {
    id: 42,
    jobId: 7,
    actor: 'claude',
    action: 'update',
    reason: 'stage change',
    createdAt: '2026-01-02T03:04:05.000Z',
    oldValues: { application_stage: 'sent' },
    newValues: { application_stage: 'rejected' },
  };
  stubFetch(409, {
    error: 'A later change touched the same fields. Undo that change first.',
    code: 'UNDO_CONFLICT',
    newerChange,
  });

  let undoErr = null;
  try {
    await api.undoChange(7, 41);
  } catch (err) {
    undoErr = err;
  }
  assert(Boolean(undoErr), 'T067: a 409 undo refusal throws');
  assert(undoErr.code === 'UNDO_CONFLICT', 'T067: the error keeps the UNDO_CONFLICT code');
  assert(
    undoErr.message.startsWith('A later change touched the same fields.'),
    'T067: the error keeps the server message',
  );
  assert(
    undoErr.newerChange?.id === newerChange.id,
    'T067: the newer change row is attached to the thrown error',
  );
  assert(
    undoErr.newerChange?.action === 'update' &&
      undoErr.newerChange?.actor === 'claude' &&
      undoErr.newerChange?.createdAt === newerChange.createdAt,
    'T067: the attached newer change carries action, actor and time',
  );
  assert(
    JSON.stringify(undoErr.newerChange?.oldValues) ===
      JSON.stringify(newerChange.oldValues) &&
      JSON.stringify(undoErr.newerChange?.newValues) ===
        JSON.stringify(newerChange.newValues),
    'T067: the attached newer change carries old and new values',
  );
  assert(undoErr.body?.newerChange?.id === newerChange.id, 'T067: the full body stays on err.body');

  // 500 failed import confirm that could not restore the pre-confirm state
  stubFetch(500, {
    error: 'disk full',
    code: 'INTERNAL_ERROR',
    rolledBack: false,
    cleanupErrors: [
      'could not delete the job rows this confirm inserted: database is locked',
      'could not remove copied folder 40-x: EACCES',
    ],
  });

  let confirmErr = null;
  try {
    await api.confirmImportPreview('preview-1');
  } catch (err) {
    confirmErr = err;
  }
  assert(Boolean(confirmErr), 'T068: a failed confirm throws');
  assert(confirmErr.code === 'INTERNAL_ERROR', 'T068: the error keeps the server code');
  assert(confirmErr.rolledBack === false, 'T068: rolledBack: false reaches the caller');
  assert(
    Array.isArray(confirmErr.cleanupErrors) && confirmErr.cleanupErrors.length === 2,
    'T068: every cleanupErrors entry reaches the caller',
  );
  assert(
    confirmErr.cleanupErrors[1].includes('40-x'),
    'T068: a cleanup error names the folder that survived',
  );

  // 500 failed confirm that did roll back — no residual state to warn about
  stubFetch(500, {
    error: 'cannot write state/import-confirmed.json',
    code: 'INTERNAL_ERROR',
    rolledBack: true,
  });
  let restoredErr = null;
  try {
    await api.confirmImportPreview('preview-2');
  } catch (err) {
    restoredErr = err;
  }
  assert(restoredErr.rolledBack === true, 'T068: rolledBack: true reaches the caller');
  assert(restoredErr.cleanupErrors === undefined, 'T068: a clean rollback carries no cleanupErrors');

  // Non-JSON body keeps a usable message and the default code
  stubFetch(502, {}, 'Bad Gateway');
  let gatewayErr = null;
  try {
    await api.getJobs();
  } catch (err) {
    gatewayErr = err;
  }
  assert(gatewayErr.message === 'Bad Gateway', 'fallback keeps the HTTP status text');
  assert(gatewayErr.code === 'INTERNAL_ERROR', 'fallback defaults the error code');

  // apiError tolerates a non-object body
  const bare = apiError(null, 'Request failed');
  assert(bare.code === 'INTERNAL_ERROR' && bare.body, 'apiError normalises a missing body');
} finally {
  globalThis.fetch = realFetch;
}

if (failures === 0) {
  console.log('OK');
  process.exit(0);
} else {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
