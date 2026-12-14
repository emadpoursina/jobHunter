// Self-check for likely-repost detection and the add_application gate.
// Run: cd tools/job-collector && bun run server/likely-repost.self-check.js
// Fixtures are sanitized (company/title/example.com links, marker contact only).
import { spawn } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const DATA_DIR = mkdtempSync(resolve(tmpdir(), 'jobhunter-repost-check-'));
process.env.JOBHUNTER_DATA_DIR = DATA_DIR;
const PORT = 3100;
const BASE = `http://127.0.0.1:${PORT}`;

const { bootstrapAgentTokens, agentTokensPath } = await import('./agent-tokens.js');
const { countRows, insertJob } = await import('./db.js');
const { findLikelyReposts, normalizeUrl, classifyRepostMatch } = await import(
  './likely-repost.js'
);
const { companiesSimilar, titlesSimilar } = await import('./likely-repost.js');
const {
  KNOWN_REPOST_FIXTURES,
  LINK_FIXTURE,
  CONTACT_FIXTURE,
  DIFFERENT_COMPANY_SAME_TITLE,
} = await import('./likely-repost.fixtures.js');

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

async function agent(tool, body) {
  const res = await fetch(`${BASE}/api/agent/${tool}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

function pureMatchTest(label, candidate, existing, expected) {
  const rows = [{ id: 101, company: existing.company ?? null, title: existing.title ?? null, source_url: existing.source_url ?? null, apply_url: existing.apply_url ?? null, contact: existing.contact ?? null }];
  const matches = findLikelyReposts(candidate, { rows });
  assert(
    matches.length === 1 && matches[0].match === expected,
    `${label}: pure match → ${expected}`,
  );
}

function seed(row) {
  return insertJob({
    source: 'selfcheck',
    rawText: `repost fixture ${row.company}`,
    title: row.title,
    company: row.company,
    sourceUrl: row.source_url ?? null,
    applyUrl: row.apply_url ?? null,
    contact: row.contact ?? null,
    applicationStage: 'sent',
    sentDate: '2026-01-01',
  });
}

async function main() {
  console.log('[self-check] likely-repost.js');

  // --- Pure matcher -------------------------------------------------------
  for (const fixture of KNOWN_REPOST_FIXTURES) {
    pureMatchTest(fixture.label, fixture.later, fixture.earlier, fixture.expectedMatch);
  }
  pureMatchTest('link', LINK_FIXTURE.later, LINK_FIXTURE.earlier, 'link');
  pureMatchTest('contact', CONTACT_FIXTURE.later, CONTACT_FIXTURE.earlier, 'contact');

  const differentCompany = findLikelyReposts(DIFFERENT_COMPANY_SAME_TITLE.later, {
    rows: [{ id: 1, ...DIFFERENT_COMPANY_SAME_TITLE.earlier, source_url: null, apply_url: null, contact: null }],
  });
  assert(differentCompany.length === 0, 'similar title at a different company is not a match');
  assert(
    normalizeUrl('https://Example.COM/jobs/x/') === normalizeUrl('https://example.com/jobs/x'),
    'URL normalize ignores host case and trailing slash',
  );
  assert(
    classifyRepostMatch(
      { company: 'Link Fixture GmbH', title: 'Backend Engineer', source_url: '' },
      { company: 'Link Fixture GmbH', title: 'Backend Engineer', source_url: '' },
    ) === 'company_title',
    'empty links do not match on link',
  );

  // --- Pinned tolerance (contract repost.md rule 3 + header note) ---------
  // Allowed: companies equal after trim + case-fold.
  assert(
    companiesSimilar('Acme Systems', '  acme   SYSTEMS '),
    'companies equal after trim + case-fold match',
  );
  // Allowed title rules: equal, containment >= 12, Jaccard >= 0.55.
  assert(
    titlesSimilar('Backend Engineering', 'Backend Engineer'),
    'title containment needs the shorter normalized title to be >= 12 chars',
  );
  assert(
    titlesSimilar('Backend Node Platform Engineer', 'Backend Node Platform Developer'),
    'title Jaccard >= 0.55 matches (0.60 here, neither side a token subset)',
  );

  // Pinned extension a: one typo in a single-token company (pair 18/02).
  assert(companiesSimilar('Spadana', 'Espadana'), 'single-token company tolerates one typo (18/02)');
  assert(
    !companiesSimilar('Spadana', 'Spadanno'),
    'single-token company does not tolerate two edits',
  );
  assert(
    !companiesSimilar('Angie', 'Angi'),
    'one-edit tolerance needs both names >= 5 characters',
  );
  // Dropped tolerances: legal suffixes and multi-token Jaccard are not in the
  // documented company rule and no mandated pair needs them.
  assert(
    !companiesSimilar('Acme GmbH', 'Acme AG'),
    'legal-suffix stripping is not a company match',
  );
  assert(
    !companiesSimilar('Acme Systems Labs', 'Acme Systems Labs Berlin'),
    'multi-token company Jaccard >= 0.75 is not a company match',
  );
  assert(
    !companiesSimilar('Acme Systems Labs', 'Different Systems Labs'),
    'partial token overlap is not a company match',
  );

  // Pinned extension b: title token subset (22/20 and 25/17).
  assert(titlesSimilar('Dotnet', 'Dotnet Developer'), 'title token subset matches (25/17)');
  assert(titlesSimilar('Khodro', 'Khodro Senior Fullstack'), 'title token subset ignores seniority (22/20)');
  assert(!titlesSimilar('Dotnet Developer', 'Backend Engineer'), 'unrelated titles are not similar');

  // Pinned extension c: title that repeats the other side's company (29/28).
  assert(
    classifyRepostMatch(
      { company: 'Ronexer', title: 'Ronexer' },
      { company: 'Ronexer', title: 'Senior Product Engineer Ai' },
    ) === 'company_title',
    'title repeating the company name matches (29/28)',
  );
  assert(
    classifyRepostMatch(
      { company: 'Beta Fixture', title: 'Alpha Fixture' },
      { company: 'Alpha Fixture', title: 'Senior Backend Engineer' },
    ) === null,
    'title-equals-company tolerance still requires a company match',
  );

  // --- HTTP add gate ------------------------------------------------------
  const earlierIds = new Map();
  for (const fixture of KNOWN_REPOST_FIXTURES) {
    earlierIds.set(fixture.label, seed(fixture.earlier));
  }
  const linkId = seed(LINK_FIXTURE.earlier);
  const contactId = seed(CONTACT_FIXTURE.earlier);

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

    for (const fixture of KNOWN_REPOST_FIXTURES) {
      const before = countRows('jobs');
      const blocked = await agent('add_application', fixture.later);
      assert(blocked.status === 409, `${fixture.label}: later posting without confirmation → 409`);
      assert(blocked.data?.code === 'LIKELY_REPOST', `${fixture.label}: code LIKELY_REPOST`);
      assert(blocked.data?.saved === false, `${fixture.label}: response says not saved`);
      assert(
        (blocked.data?.matches ?? []).some((match) => match.id === earlierIds.get(fixture.label)),
        `${fixture.label}: matches include the earlier application`,
      );
      assert(countRows('jobs') === before, `${fixture.label}: nothing written on warning`);

      const confirmed = await agent('add_application', {
        ...fixture.later,
        confirm_separate: true,
      });
      assert(confirmed.status === 200 && confirmed.data?.saved === true, `${fixture.label}: confirm_separate saves`);
      assert(countRows('jobs') === before + 1, `${fixture.label}: exactly one new row saved`);
    }

    const linkBefore = countRows('jobs');
    const linkBlocked = await agent('add_application', LINK_FIXTURE.later);
    assert(linkBlocked.status === 409, 'link pair: without confirmation → 409');
    assert(
      (linkBlocked.data?.matches ?? []).some((match) => match.id === linkId && match.match === 'link'),
      'link pair: match type link',
    );
    assert(countRows('jobs') === linkBefore, 'link pair: nothing written on warning');

    const linkConfirmed = await agent('add_application', {
      ...LINK_FIXTURE.later,
      confirm_separate: true,
    });
    assert(
      linkConfirmed.status === 200 && linkConfirmed.data?.saved === true,
      'link pair: confirm_separate saves',
    );
    assert(
      countRows('jobs') === linkBefore + 1,
      'link pair: confirm_separate writes exactly one row',
    );

    const contactBefore = countRows('jobs');
    const contactBlocked = await agent('add_application', CONTACT_FIXTURE.later);
    assert(contactBlocked.status === 409, 'contact pair: without confirmation → 409');
    assert(
      (contactBlocked.data?.matches ?? []).some((match) => match.id === contactId && match.match === 'contact'),
      'contact pair: match type contact',
    );
    assert(countRows('jobs') === contactBefore, 'contact pair: nothing written on warning');

    const nonMatch = await agent('add_application', {
      company: 'Totally New Fixture',
      title: 'Staff Platform Architect',
      confirm_separate: true,
    });
    assert(nonMatch.status === 200 && nonMatch.data?.saved === true, 'confirm_separate on a non-match still saves');
  } finally {
    server.kill('SIGTERM');
    await sleep(300);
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
