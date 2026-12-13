// Self-check for agent token auth, agent Host/Origin split, and log/export
// redaction (US3).
// Run: cd tools/job-collector && bun run server/agent-access.self-check.js
import { spawn } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const DATA_DIR = mkdtempSync(resolve(tmpdir(), 'jobhunter-agent-access-check-'));
process.env.JOBHUNTER_DATA_DIR = DATA_DIR;
const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;

const { bootstrapAgentTokens, agentTokensPath, redactSecretText } = await import(
  './agent-tokens.js'
);
const { writeExportNow } = await import('./export.js');

bootstrapAgentTokens();
const TOKEN = JSON.parse(readFileSync(agentTokensPath(), 'utf8')).claude;

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHealth() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  return false;
}

async function call(path, { method = 'POST', body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function main() {
  console.log('[self-check] agent access');

  const mode = statSync(agentTokensPath()).mode & 0o777;
  assert(mode === 0o600, 'agent token file is mode 0600');
  assert(agentTokensPath().startsWith(DATA_DIR), 'agent token file lives under JOBHUNTER_DATA_DIR');

  const server = spawn('bun', ['server/index.js'], {
    cwd: resolve(import.meta.dir, '..'),
    env: { ...process.env, PORT: String(PORT), JOBHUNTER_DATA_DIR: DATA_DIR },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write(`  [server] ${d}`));
  server.stderr.on('data', (d) => process.stderr.write(`  [server:err] ${d}`));

  try {
    if (!(await waitForHealth())) {
      console.error('  FAIL  server did not become healthy');
      return 1;
    }

    // --- 401 without a valid token ---------------------------------------
    const noToken = await call('/api/agent/list_applications', { body: {} });
    assert(noToken.status === 401 && noToken.data.code === 'UNAUTHORIZED', 'no token → 401 UNAUTHORIZED');
    assert(!('applications' in noToken.data), '401 reveals no application data');

    const badToken = await call('/api/agent/list_applications', {
      body: {},
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    assert(badToken.status === 401, 'unknown token → 401');
    assert(!('applications' in badToken.data), 'bad token reveals no application data');

    const malformed = await call('/api/agent/list_applications', {
      body: {},
      headers: { Authorization: 'Basic abc' },
    });
    assert(malformed.status === 401, 'malformed Authorization → 401');

    const queryString = await call(`/api/agent/list_applications?token=${TOKEN}`, { body: {} });
    assert(queryString.status === 401, 'token in query string is ignored');

    // --- Host / Origin split ---------------------------------------------
    const badHost = await call('/api/agent/list_applications', {
      body: {},
      headers: { Host: 'example.com', Authorization: `Bearer ${TOKEN}` },
    });
    assert(badHost.status === 403 && badHost.data.code === 'FORBIDDEN_HOST', 'agent bad Host → 403');
    assert(!('applications' in badHost.data), 'host rejection reveals no application data');

    const badOrigin = await call('/api/agent/list_applications', {
      body: {},
      headers: { Origin: 'http://evil.example.com', Authorization: `Bearer ${TOKEN}` },
    });
    assert(badOrigin.status === 403 && badOrigin.data.code === 'FORBIDDEN_ORIGIN', 'agent bad Origin → 403');

    const wrongOriginPort = await call('/api/agent/list_applications', {
      body: {},
      headers: { Origin: 'http://127.0.0.1:5173', Authorization: `Bearer ${TOKEN}` },
    });
    assert(wrongOriginPort.status === 403, 'agent Origin on another port → 403');

    const goodOrigin = await call('/api/agent/list_applications', {
      body: {},
      headers: {
        Origin: `http://127.0.0.1:${PORT}`,
        Authorization: `Bearer ${TOKEN}`,
      },
    });
    assert(goodOrigin.status === 200, 'agent approved loopback Origin succeeds');

    const dockerHost = await call('/api/agent/list_applications', {
      body: {},
      headers: { Host: `host.docker.internal:${PORT}`, Authorization: `Bearer ${TOKEN}` },
    });
    assert(dockerHost.status === 200, 'agent Host host.docker.internal is allowed');

    const dockerHostOnUi = await call('/api/jobs', {
      method: 'GET',
      headers: { Host: `host.docker.internal:${PORT}` },
    });
    assert(dockerHostOnUi.status === 403, 'UI still rejects host.docker.internal');

    const dockerHealth = await call('/api/health', {
      method: 'GET',
      headers: { Host: `host.docker.internal:${PORT}` },
    });
    assert(dockerHealth.status === 403, 'health/SPA gate still rejects host.docker.internal');

    const localUi = await call('/api/jobs', {
      method: 'GET',
      headers: { Host: `127.0.0.1:${PORT}` },
    });
    assert(localUi.status === 200, 'UI loopback request still succeeds');

    // --- History actor from the token ------------------------------------
    const added = await call('/api/agent/add_application', {
      body: { company: 'Access Check Firma', title: 'Backend Engineer' },
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    assert(added.status === 200, 'agent add with a valid token succeeds');
    const id = added.data.application.id;

    const updated = await call('/api/agent/update_application', {
      body: { id, fit: 'good', reason: 'Emad said "good fit after reading it"' },
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    assert(updated.status === 200, 'agent update with a valid token succeeds');
    const got = await call('/api/agent/get_application', {
      body: { id },
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    const lastChange = got.data.history?.[got.data.history.length - 1];
    assert(lastChange?.actor === 'claude', 'history records actor claude for the valid token');

    // A second configured token is attributed to its own actor. `hermes` is
    // reserved and unused by Claude this phase, but the mapping exists.
    const HERMES_TOKEN = JSON.parse(readFileSync(agentTokensPath(), 'utf8')).hermes;
    const hermesUpdate = await call('/api/agent/update_application', {
      body: { id, fit: 'maybe', reason: 'Emad said "maybe later"' },
      headers: { Authorization: `Bearer ${HERMES_TOKEN}` },
    });
    assert(hermesUpdate.status === 200, 'the reserved hermes token is a valid agent token');
    const hermesGot = await call('/api/agent/get_application', {
      body: { id },
      headers: { Authorization: `Bearer ${HERMES_TOKEN}` },
    });
    assert(
      hermesGot.data.history?.at(-1)?.actor === 'hermes',
      'a valid token is attributed to its own actor in history',
    );

    // --- Tokens stay out of export and logs ------------------------------
    const written = writeExportNow();
    assert(written.applications === 1, 'export still writes applications');
    const exported =
      readFileSync(join(DATA_DIR, 'export', 'applications.jsonl'), 'utf8') +
      readFileSync(join(DATA_DIR, 'export', 'history.jsonl'), 'utf8');
    assert(!exported.includes(TOKEN), 'export contains no token value');
    assert(!exported.includes('Authorization'), 'export contains no Authorization header');

    const fakeLog = redactSecretText(
      `[ERROR] Authorization: Bearer ${TOKEN} failed for token ${TOKEN}`,
    );
    assert(!fakeLog.includes(TOKEN), 'fake log line contains no token');
    assert(
      redactSecretText(`header=Bearer ${TOKEN}`) === 'header=Bearer [REDACTED]',
      'redaction replaces bearer values',
    );
    assert(!fakeLog.includes('agent-tokens.json'), 'redaction does not print the token file path');
  } finally {
    server.kill('SIGTERM');
    await sleep(400);
    server.kill('SIGKILL');
    rmSync(DATA_DIR, { recursive: true, force: true });
  }

  if (failures === 0) {
    console.log('OK');
    return 0;
  }
  console.error(`${failures} check(s) failed`);
  return 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('self-check crashed:', err);
    process.exit(1);
  });
