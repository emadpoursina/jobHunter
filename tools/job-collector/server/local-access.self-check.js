// Self-check for loopback Host/Origin gate.
// Run: cd tools/job-collector && bun run server/local-access.self-check.js
import { spawn } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.SELF_CHECK_PORT) || 3097;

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
      const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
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

async function main() {
  console.log('[self-check] local-access.js');

  const dataDir = mkdtempSync(path.join(tmpdir(), 'jobhunter-local-check-'));
  const server = spawn('bun', ['run', 'server/index.js'], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, PORT: String(PORT), JOBHUNTER_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (data) => process.stdout.write(`  [server] ${data}`));
  server.stderr.on('data', (data) => process.stderr.write(`  [server:err] ${data}`));

  try {
    const up = await waitForHealth();
    if (!up) {
      console.error('  FAIL  server did not become healthy');
      process.exit(1);
    }

    const badHostJobs = await fetch(`http://127.0.0.1:${PORT}/api/jobs`, {
      headers: { Host: 'example.com' },
    });
    const badHostJobsBody = await badHostJobs.json().catch(() => ({}));
    assert(badHostJobs.status === 403, 'Host: example.com → /api/jobs 403');
    assert(
      badHostJobsBody.code === 'FORBIDDEN_HOST' && !('jobs' in badHostJobsBody),
      'rejected host response has no job payload',
    );

    const badHostHealth = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
      headers: { Host: 'example.com' },
    });
    assert(badHostHealth.status === 403, 'Host: example.com → /api/health 403');

    const badOrigin = await fetch(`http://127.0.0.1:${PORT}/api/jobs`, {
      headers: {
        Host: `127.0.0.1:${PORT}`,
        Origin: 'http://evil.example.com',
      },
    });
    const badOriginBody = await badOrigin.json().catch(() => ({}));
    assert(badOrigin.status === 403, 'unapproved Origin rejected');
    assert(
      badOriginBody.code === 'FORBIDDEN_ORIGIN' && !('jobs' in badOriginBody),
      'origin rejection has no application data',
    );

    const goodOrigin = await fetch(`http://127.0.0.1:${PORT}/api/jobs`, {
      headers: {
        Host: `127.0.0.1:${PORT}`,
        Origin: `http://127.0.0.1:${PORT}`,
      },
    });
    assert(goodOrigin.status === 200, 'approved loopback Host + Origin succeeds');

    // T053: the Vite dev origin is a different port than the API.
    const devOrigin = await fetch(`http://127.0.0.1:${PORT}/api/jobs`, {
      headers: {
        Host: `127.0.0.1:${PORT}`,
        Origin: 'http://127.0.0.1:5173',
      },
    });
    assert(devOrigin.status === 200, 'Vite dev origin (127.0.0.1:5173) is accepted');

    const devOriginLocalhost = await fetch(`http://127.0.0.1:${PORT}/api/jobs`, {
      headers: {
        Host: `127.0.0.1:${PORT}`,
        Origin: 'http://localhost:5173',
      },
    });
    assert(devOriginLocalhost.status === 200, 'Vite dev origin (localhost:5173) is accepted');

    const otherDevPort = await fetch(`http://127.0.0.1:${PORT}/api/jobs`, {
      headers: {
        Host: `127.0.0.1:${PORT}`,
        Origin: 'http://127.0.0.1:9999',
      },
    });
    assert(otherDevPort.status === 403, 'unlisted loopback origin port still rejected');

    const httpsDevOrigin = await fetch(`http://127.0.0.1:${PORT}/api/jobs`, {
      headers: {
        Host: `127.0.0.1:${PORT}`,
        Origin: 'https://127.0.0.1:5173',
      },
    });
    assert(httpsDevOrigin.status === 403, 'non-http dev origin rejected');

    const localhostHost = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
      headers: { Host: `localhost:${PORT}` },
    });
    assert(localhostHost.status === 200, 'Host: localhost succeeds');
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
