// Self-check for SPA deep links served by server/index.js.
// Run: cd tools/job-collector && bun run server/spa.self-check.js
//
// Express 5 bundles send@1.x, which treats an absolute filename without a
// `root` as relative to cwd and throws `NotFoundError: Not Found`. That made
// /profile, /jobs and /jobs/1 fall through to the global error handler and
// answer 404 JSON instead of the SPA shell (T050). This check boots the real
// server on a temp data dir and asserts the shell is served for every
// non-/api path while /api/* keeps answering JSON.
import { spawn } from 'child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(__dirname, '..');
const DIST_INDEX = path.resolve(PACKAGE_DIR, 'frontend/dist/index.html');
const PORT = Number(process.env.SELF_CHECK_PORT) || 3098;
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForHealth() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`, {
        headers: { Host: `127.0.0.1:${PORT}` },
      });
      if (res.ok) return true;
    } catch {
      // server not up yet
    }
    await sleep(300);
  }
  return false;
}

async function get(pathname) {
  const res = await fetch(`${BASE}${pathname}`, {
    headers: { Host: `127.0.0.1:${PORT}`, Accept: 'text/html' },
  });
  const body = await res.text();
  return { status: res.status, type: res.headers.get('content-type') ?? '', body };
}

async function main() {
  console.log('[self-check] spa deep links');

  if (!existsSync(DIST_INDEX)) {
    console.error(`  FAIL  frontend build missing at ${DIST_INDEX} (run: bun run build)`);
    process.exit(1);
  }

  const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-spa-check-'));
  const server = spawn('bun', ['run', 'server/index.js'], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, PORT: String(PORT), JOBHUNTER_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Keep the server output so a sendFile failure cannot hide behind a passing
  // status code elsewhere.
  const serverLog = [];
  const record = (prefix) => (data) => {
    const text = data.toString();
    serverLog.push(text);
    process.stdout.write(`  [server${prefix}] ${text}`);
  };
  server.stdout.on('data', record(''));
  server.stderr.on('data', record(':err'));

  try {
    const up = await waitForHealth();
    if (!up) {
      console.error('  FAIL  server did not become healthy');
      process.exit(1);
    }

    // The shell itself, then the two deep links the UI router owns.
    for (const pathname of ['/', '/profile', '/jobs', '/jobs/1']) {
      const res = await get(pathname);
      assert(res.status === 200, `${pathname} → 200`);
      assert(
        res.type.includes('text/html'),
        `${pathname} → content-type text/html (got "${res.type}")`,
      );
      assert(
        res.body.trimStart().toLowerCase().startsWith('<!doctype html>'),
        `${pathname} → body starts with <!DOCTYPE html>`,
      );
    }

    // Unknown non-API paths are SPA routes, not 404s.
    const unknown = await get('/no-such-page');
    assert(unknown.status === 200, '/no-such-page → 200 (SPA catch-all)');
    assert(
      unknown.type.includes('text/html') &&
        unknown.body.trimStart().toLowerCase().startsWith('<!doctype html>'),
      '/no-such-page → HTML shell',
    );

    // API space stays JSON: the catch-all must not swallow /api/*.
    const apiMissing = await fetch(`${BASE}/api/nope`, {
      headers: { Host: `127.0.0.1:${PORT}` },
    });
    const apiBody = await apiMissing.text();
    assert(apiMissing.status === 404, '/api/nope → 404');
    assert(
      (apiMissing.headers.get('content-type') ?? '').includes('application/json'),
      '/api/nope → JSON content-type',
    );
    let parsed = {};
    try {
      parsed = JSON.parse(apiBody);
    } catch {
      // asserted below
    }
    assert(parsed.code === 'NOT_FOUND', '/api/nope → code NOT_FOUND');
    assert(!/<html/i.test(apiBody), '/api/nope → no HTML body');

    const logText = serverLog.join('');
    assert(!/sendFile/.test(logText), 'no request logs sendFile');
    assert(!/NotFoundError/.test(logText), 'no NotFoundError from sendFile in server log');
  } finally {
    server.kill('SIGTERM');
    await sleep(300);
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
