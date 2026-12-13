// Self-check for profile API routes (HTTP smoke, mocked LLM).
// Run: cd tools/job-collector && bun run server/routes/profile.self-check.js
// Phase 3: the Hermes-owned profile is read-only from this tracker.
import { spawn } from 'child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const PACKAGE_DIR = resolve(import.meta.dir, '../..');
const PORT = 3098;
const HEALTH_TIMEOUT_MS = 15000;

const VALID_PROFILE = `# Test Profile

## 1. Personal Information

\`\`\`
Full Name:         Test User
Email:             test@example.com
Phone / WhatsApp:  +1 555 000 0000
Languages:         English (Fluent)
\`\`\`

## 2. Professional Summary

Backend engineer.
`;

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

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitForHealth() {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://localhost:${PORT}/api/health`);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  return false;
}

async function main() {
  console.log('[self-check] profile API routes');

  const tempRoot = await mkdtemp(join(tmpdir(), 'profile-route-'));
  const profileRel = 'test-profile.md';
  // The master profile lives in the private data home, not the code clone.
  const dataDir = join(tempRoot, 'private-data');
  await mkdir(dataDir, { recursive: true });
  const profileFile = join(dataDir, profileRel);
  await writeFile(profileFile, VALID_PROFILE, 'utf8');
  await mkdir(join(tempRoot, 'docs/agents'), { recursive: true });
  await writeFile(
    join(tempRoot, 'docs/agents/profile-editor.md'),
    '# Profile editor agent\nReturn full document only.\n',
    'utf8',
  );

  const server = spawn('bun', ['run', 'server/index.js'], {
    cwd: PACKAGE_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      REPO_ROOT: tempRoot,
      PROFILE_PATH: profileRel,
      AGENTS_DIR: join(tempRoot, 'docs/agents'),
      PROFILE_AI_MOCK: '1',
      JOBHUNTER_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write(`  [server] ${d}`));
  server.stderr.on('data', (d) => process.stderr.write(`  [server:err] ${d}`));

  try {
    const up = await waitForHealth();
    if (!up) {
      console.error('  FAIL  server did not become healthy within timeout');
      return 1;
    }
    console.log(`  ok  server healthy on port ${PORT}`);

    const loaded = await fetchJson(`http://localhost:${PORT}/api/profile`);
    assert(loaded.status === 200, `GET profile returns 200 (got ${loaded.status})`);
    assert(typeof loaded.data?.markdown === 'string', 'GET returns markdown');
    assert(typeof loaded.data?.revision === 'string', 'GET returns revision');
    const baseRevision = loaded.data.revision;

    // --- Writes are refused ------------------------------------------------
    const edited = VALID_PROFILE.replace('Backend engineer.', 'Backend engineer (edited).');
    const saved = await fetchJson(`http://localhost:${PORT}/api/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown: edited, baseRevision }),
    });
    assert(saved.status === 403, `PUT profile returns 403 (got ${saved.status})`);
    assert(saved.data?.code === 'PROFILE_READ_ONLY', 'PUT returns PROFILE_READ_ONLY');
    const afterPut = await readFile(profileFile, 'utf8');
    assert(afterPut === VALID_PROFILE, 'PUT does not mutate the profile file');

    // AI preview is allowed and must not write the file.
    const preview = await fetchJson(`http://localhost:${PORT}/api/profile/ai-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Mention mocked update', baseRevision }),
    });
    assert(preview.status === 200, `AI preview returns 200 (got ${preview.status})`);
    assert(typeof preview.data?.proposal === 'string', 'AI preview returns proposal');
    const afterPreview = await readFile(profileFile, 'utf8');
    assert(afterPreview === VALID_PROFILE, 'AI preview does not write the profile file');

    const applied = await fetchJson(`http://localhost:${PORT}/api/profile/ai-apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        proposal: preview.data.proposal,
        baseRevision: preview.data.baseRevision,
      }),
    });
    assert(applied.status === 403, `AI apply returns 403 (got ${applied.status})`);
    assert(applied.data?.code === 'PROFILE_READ_ONLY', 'AI apply returns PROFILE_READ_ONLY');
    const afterApply = await readFile(profileFile, 'utf8');
    assert(afterApply === VALID_PROFILE, 'AI apply does not mutate the profile file');

    const reloaded = await fetchJson(`http://localhost:${PORT}/api/profile`);
    assert(reloaded.status === 200, 'GET still works after refused writes');
    assert(reloaded.data?.revision === baseRevision, 'profile revision is unchanged byte-for-byte');
  } finally {
    server.kill('SIGTERM');
    await sleep(500);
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
