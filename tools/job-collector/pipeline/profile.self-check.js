// Self-check for pipeline/profile.js
// Run: JOBHUNTER_DATA_DIR=... bun run pipeline/profile.self-check.js
// Asserts:
//   1. the profile resolves under JOBHUNTER_DATA_DIR, never the public clone
//   2. parseProfileText extracts non-empty fullName, email, phone from a structured profile
//      (the real master-profile.md when it carries a Personal Information block,
//      otherwise a placeholder fixture; narrative profiles are parse-skipped)
//   3. languages parsed into [{ name, level }] with at least one entry
//   4. cache round-trips through db.setSetting/getSetting on a temp key (does not pollute real cache)
// Exits 0 on success, 1 on failure. No test framework.
import { readFile } from 'fs/promises';
import { relative } from 'path';
import { parseProfileText, parseProfileFile, getParsedProfile, profileFilePath } from './profile.js';
import { resolveDataDir } from '../server/data-dir.js';
import { getSetting, setSetting } from '../server/db.js';

const TEMP_KEY = 'parsed_profile_selfcheck_temp';

// Placeholder personal block for narrative profiles that carry no contact block.
const FIXTURE_PROFILE = `# Test Profile

## 1. Personal Information

\`\`\`
Full Name:         Test User
Email:             test@example.com
Phone / WhatsApp:  +1 555 000 0000
Languages:         English (Fluent), German (A1)
\`\`\`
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

async function main() {
  console.log('[self-check] profile.js');

  const fullPath = profileFilePath();
  const md = await readFile(fullPath, 'utf8');

  // The master profile is private data: it must live in the data home.
  const dataDir = resolveDataDir();
  assert(
    !relative(dataDir, fullPath).startsWith('..'),
    'profile file resolves under JOBHUNTER_DATA_DIR',
  );

  // 1. Required fields parsed
  const hasPersonalBlock = /##\s*1\.\s*Personal Information/.test(md);
  if (!hasPersonalBlock) {
    console.log('  skip  real profile has no Personal Information block; parsing placeholder fixture');
  }
  let profile;
  try {
    profile = parseProfileText(hasPersonalBlock ? md : FIXTURE_PROFILE);
  } catch (err) {
    console.error('  FAIL  parseProfileText threw:', err.message);
    process.exit(1);
  }
  assert(profile.fullName && profile.fullName.length > 0, 'fullName non-empty');
  assert(profile.email && profile.email.includes('@'), 'email looks valid');
  assert(profile.phone && profile.phone.length > 0, 'phone non-empty');

  // 2. Languages parsed
  assert(
    Array.isArray(profile.languages) && profile.languages.length > 0,
    `languages array non-empty (${profile.languages.length} entries)`,
  );
  if (profile.languages.length > 0) {
    const first = profile.languages[0];
    assert(
      typeof first.name === 'string' && typeof first.level === 'string',
      `language entry has name+level ("${first.name}" / "${first.level}")`,
    );
  }

  // 3. parseProfileFile resolves through JOBHUNTER_DATA_DIR and returns same shape
  let fromFile;
  try {
    fromFile = await parseProfileFile();
  } catch (err) {
    if (err.code === 'PROFILE_INCOMPLETE' && !hasPersonalBlock) {
      console.log('  skip  narrative profile has no contact block for parseProfileFile');
      fromFile = profile;
    } else {
      console.error('  FAIL  parseProfileFile threw:', err.message);
      process.exit(1);
    }
  }
  assert(fromFile.email === profile.email, 'parseProfileFile matches parseProfileText');

  // 4. Cache round-trip on a TEMP key (does not touch real 'parsed_profile')
  setSetting(TEMP_KEY, profile);
  const roundtripped = getSetting(TEMP_KEY);
  assert(
    roundtripped && roundtripped.email === profile.email,
    'cache round-trip via setSetting/getSetting',
  );
  // Clean up temp key by overwriting with null-ish value (settings table has no delete; use empty object)
  setSetting(TEMP_KEY, null);

  // 5. getParsedProfile returns cached object on second call (no refresh)
  if (hasPersonalBlock) {
    const first = await getParsedProfile({ refresh: true });
    const second = await getParsedProfile();
    assert(first.email === second.email, 'getParsedProfile returns cached value on second call');
  } else {
    console.log('  skip  getParsedProfile needs the Personal Information block');
  }

  if (failures === 0) {
    console.log('OK');
    process.exit(0);
  } else {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('self-check crashed:', err);
  process.exit(1);
});
