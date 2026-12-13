// In-process daily backup for the private data repo.
// Runs only while the tracker process is alive (launchd is Phase 3).
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { resolveDataDir } from './data-dir.js';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const RESULT_RELATIVE = path.join('state', 'backup-result.json');
// Files the daily backup commits: the copies, the readable export, the live-DB
// exclusion, and the backup record itself (plan: data repo contents).
const DATA_PATHS = ['applications', 'export', '.gitignore'];

export function backupResultPath(dataDir = resolveDataDir()) {
  return path.join(dataDir, RESULT_RELATIVE);
}

export function readBackupResult(dataDir = resolveDataDir()) {
  const file = backupResultPath(dataDir);
  if (!existsSync(file)) {
    return { lastAttemptAt: null, ok: null, error: null, commit: null };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return {
      lastAttemptAt: parsed.lastAttemptAt ?? null,
      ok: parsed.ok ?? null,
      error: parsed.error ?? null,
      commit: parsed.commit ?? null,
    };
  } catch {
    return { lastAttemptAt: null, ok: null, error: 'Backup result file is unreadable', commit: null };
  }
}

function writeBackupResult(dataDir, result) {
  const file = backupResultPath(dataDir);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
}

function localDate(iso = new Date()) {
  const date = iso instanceof Date ? iso : new Date(iso);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Keep credentials and tokens out of recorded/logged git errors.
function sanitizeGitError(message) {
  return String(message ?? '')
    .replace(/https:\/\/[^@\s]+@/g, 'https://***@')
    .replace(/x-access-token:[^@\s]+@/g, 'x-access-token:***@')
    .replace(/ghp_[A-Za-z0-9]+/g, 'ghp_***')
    .replace(/github_pat_[A-Za-z0-9_]+/g, 'github_pat_***')
    .slice(0, 500);
}

function runGit(dataDir, args) {
  return spawnSync('git', ['-C', dataDir, ...args], {
    encoding: 'utf8',
    timeout: 120000,
  });
}

/**
 * Commit + push private data at most once per local calendar day when
 * applications/, export/, the data-repo .gitignore or the backup record
 * changed. Push failures are recorded; never fatal.
 */
export function runDailyBackup({ force = false } = {}) {
  const dataDir = resolveDataDir();
  const now = new Date();
  const previous = readBackupResult(dataDir);

  if (!existsSync(path.join(dataDir, '.git'))) {
    const result = {
      lastAttemptAt: now.toISOString(),
      ok: false,
      error: 'JOBHUNTER_DATA_DIR is not a git repository',
      commit: null,
    };
    writeBackupResult(dataDir, result);
    return { ...result, skipped: true };
  }

  if (!force && previous.lastAttemptAt && localDate(previous.lastAttemptAt) === localDate(now)) {
    return { ...previous, skipped: true };
  }

  const status = runGit(dataDir, ['status', '--porcelain', '--', ...DATA_PATHS]);
  if (status.error || status.status !== 0) {
    const result = {
      lastAttemptAt: now.toISOString(),
      ok: false,
      error: sanitizeGitError(status.error?.message ?? status.stderr ?? 'git status failed'),
      commit: null,
    };
    writeBackupResult(dataDir, result);
    return result;
  }

  const dataDirty = Boolean(status.stdout.trim());
  let dataCommit = null;

  if (dataDirty) {
    const add = runGit(dataDir, ['add', '--', ...DATA_PATHS]);
    if (add.error || add.status !== 0) {
      const result = {
        lastAttemptAt: now.toISOString(),
        ok: false,
        error: sanitizeGitError(add.error?.message ?? add.stderr ?? 'git add failed'),
        commit: null,
      };
      writeBackupResult(dataDir, result);
      return result;
    }

    const message = `Daily tracker backup ${localDate(now)}`;
    const commit = runGit(dataDir, ['commit', '-m', message]);
    if (commit.error || commit.status !== 0) {
      const result = {
        lastAttemptAt: now.toISOString(),
        ok: false,
        error: sanitizeGitError(commit.error?.message ?? commit.stderr ?? 'git commit failed'),
        commit: null,
      };
      writeBackupResult(dataDir, result);
      return result;
    }

    const rev = runGit(dataDir, ['rev-parse', '--short', 'HEAD']);
    dataCommit = rev.status === 0 ? rev.stdout.trim() : null;
  }

  // Record the attempt and commit the record, so the private remote carries the
  // last backup result instead of it living only in the local working tree.
  let result = {
    lastAttemptAt: now.toISOString(),
    ok: true,
    error: null,
    commit: dataCommit,
  };
  writeBackupResult(dataDir, result);

  const addResult = runGit(dataDir, ['add', '--', RESULT_RELATIVE]);
  if (addResult.error || addResult.status !== 0) {
    result = {
      ...result,
      ok: false,
      error: sanitizeGitError(addResult.error?.message ?? addResult.stderr ?? 'git add failed'),
    };
    writeBackupResult(dataDir, result);
    return result;
  }

  const staged = runGit(dataDir, ['diff', '--cached', '--name-only', '--', RESULT_RELATIVE]);
  let resultCommit = null;
  if (staged.status === 0 && staged.stdout.trim()) {
    const recordCommit = runGit(dataDir, [
      'commit',
      '-m',
      `Record tracker backup result ${localDate(now)}`,
    ]);
    if (recordCommit.error || recordCommit.status !== 0) {
      result = {
        ...result,
        ok: false,
        error: sanitizeGitError(
          recordCommit.error?.message ?? recordCommit.stderr ?? 'git commit failed',
        ),
      };
      writeBackupResult(dataDir, result);
      return result;
    }
    const rev = runGit(dataDir, ['rev-parse', '--short', 'HEAD']);
    resultCommit = rev.status === 0 ? rev.stdout.trim() : null;
  }

  const push = runGit(dataDir, ['push']);
  if (push.error || push.status !== 0) {
    result = {
      ...result,
      ok: false,
      error: sanitizeGitError(push.error?.message ?? push.stderr ?? 'git push failed'),
    };
    // Keep the failed attempt visible in Settings; the next run commits it.
    writeBackupResult(dataDir, result);
    return result;
  }

  return { ...result, skipped: !dataDirty && !resultCommit };
}

// Start the hourly check. The timer is unref'd so it does not keep a CLI alive.
export function startBackupScheduler() {
  const timer = setInterval(() => {
    try {
      runDailyBackup();
    } catch (err) {
      console.error(`[WARN] [backup] ${err.message}`);
    }
  }, CHECK_INTERVAL_MS);
  timer.unref?.();

  // Try once at startup without blocking the server.
  const kickoff = setTimeout(() => {
    try {
      runDailyBackup();
    } catch (err) {
      console.error(`[WARN] [backup] ${err.message}`);
    }
  }, 10000);
  kickoff.unref?.();

  return timer;
}
