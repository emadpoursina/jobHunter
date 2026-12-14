// Self-check for the always-on LaunchAgent assets (scriptable parts only; the
// actual login/crash behaviour is an operator check).
// Run: cd tools/job-collector && bun run server/launchd/always-on.self-check.js
import { readFileSync } from 'fs';
import { resolve } from 'path';

const LAUNCHD_DIR = import.meta.dir;
const PACKAGE_DIR = resolve(LAUNCHD_DIR, '../..');
const REPO_ROOT = resolve(PACKAGE_DIR, '../..');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL  ${msg}`);
    failures += 1;
  }
}

function read(path) {
  return readFileSync(path, 'utf8');
}

function main() {
  console.log('[self-check] launchd always-on');

  const plist = read(resolve(LAUNCHD_DIR, 'jobhunter-tracker.plist.template'));
  assert(plist.includes('<string>com.jobhunter.tracker</string>'), 'plist declares the user LaunchAgent label');
  assert(/<key>RunAtLoad<\/key>\s*<true\/>/.test(plist), 'plist starts at login (RunAtLoad)');
  assert(/<key>KeepAlive<\/key>\s*<true\/>/.test(plist), 'plist restarts after a crash (KeepAlive)');
  assert(/<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/.test(plist), 'plist throttles crashes to 10s');
  assert(plist.includes('__BUN_PATH__'), 'plist has a Bun placeholder');
  assert(plist.includes('__PACKAGE_DIR__/server/index.js'), 'plist runs tools/job-collector/server/index.js');
  assert(plist.includes('<key>JOBHUNTER_DATA_DIR</key>'), 'plist passes JOBHUNTER_DATA_DIR');
  assert(plist.includes('__DATA_DIR__'), 'plist data dir is an install-time placeholder');
  assert(
    /<key>StandardOutPath<\/key>\s*<string>__LOG_DIR__\/tracker\.out\.log<\/string>/.test(plist) &&
      /<key>StandardErrorPath<\/key>\s*<string>__LOG_DIR__\/tracker\.err\.log<\/string>/.test(plist),
    'plist logs only under the data-dir placeholder',
  );
  assert(!plist.includes('/Users/'), 'plist does not commit a filled home path');
  assert(!/agent-tokens|JOBHUNTER_AGENT_TOKEN|Authorization/.test(plist), 'plist contains no token material');
  assert(!plist.includes('0.0.0.0'), 'plist does not widen the bind');

  const install = read(resolve(LAUNCHD_DIR, 'install.sh'));
  assert(install.includes('Library/LaunchAgents'), 'installer writes a user LaunchAgent');
  assert(install.includes('launchctl bootstrap'), 'installer bootstraps the LaunchAgent');
  assert(install.includes('launchctl bootout'), 'installer can replace an older copy');
  assert(install.includes('DATA_DIR="$JOBHUNTER_DATA_DIR"') || install.includes('DATA_DIR=${JOBHUNTER_DATA_DIR:-}'), 'installer requires the private data dir');
  assert(install.includes('LOG_DIR="$DATA_DIR/logs"'), 'installer keeps logs under the data dir');
  assert(install.includes('bootstrap-tokens.js'), 'installer creates the agent token file once');
  assert(!/agent-tokens|JOBHUNTER_AGENT_TOKEN/.test(install), 'installer never reads or prints tokens');
  assert(!/cat\s+[^\n]*token/i.test(install), 'installer never cats a token file');

  const makefile = read(resolve(REPO_ROOT, 'Makefile'));
  for (const target of ['tracker-start', 'tracker-stop', 'tracker-status', 'tracker-logs']) {
    assert(new RegExp(`^${target}:`, 'm').test(makefile), `Makefile has a ${target} target`);
  }
  assert(/^jc-start:/m.test(makefile) && /^jc-stop:/m.test(makefile), 'foreground jc-start/jc-stop remain');
  assert(/^tracker-start:\n(?:.*\n)*?.*launchd\/install\.sh/m.test(makefile), 'tracker-start installs the plist when missing');
  assert(/tail[^\n]*tracker\.out\.log/.test(makefile), 'tracker-logs tails the data-dir log');

  if (failures === 0) {
    console.log('OK');
    return 0;
  }
  console.error(`${failures} check(s) failed`);
  return 1;
}

process.exit(main());
