// Load the sanitized Appendix C mapping and scan General applications/.
// The mapping has no contacts, phone numbers, or pay figures.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveDataDir } from '../data-dir.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(__dirname, '../..');

export function mappingPath(env = process.env) {
  const configured = String(env.JOBHUNTER_IMPORT_MAPPING ?? '').trim();
  return configured || path.join(PACKAGE_ROOT, 'import-mapping.json');
}

export function loadMapping(env = process.env) {
  const file = mappingPath(env);
  if (!existsSync(file)) {
    const err = new Error(
      `Import mapping not found at ${file}. Set JOBHUNTER_IMPORT_MAPPING to the sanitized JSON file.`,
    );
    err.code = 'MAPPING_NOT_FOUND';
    throw err;
  }
  const mapping = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(mapping.folders)) {
    const err = new Error('Import mapping is missing a folders array');
    err.code = 'MAPPING_INVALID';
    throw err;
  }
  return mapping;
}

export function applicationsDir(env = process.env, override = null) {
  const configured =
    override || String(env.JOBHUNTER_GENERAL_APPLICATIONS_DIR ?? '').trim();
  if (!configured) {
    const err = new Error(
      'JOBHUNTER_GENERAL_APPLICATIONS_DIR is required (or pass applicationsDir to the preview)',
    );
    err.code = 'APPLICATIONS_DIR_MISSING';
    throw err;
  }
  return path.resolve(configured);
}

// Directory names under the General applications/ folder (read-only source).
export function scanApplicationFolders(dir) {
  if (!existsSync(dir)) {
    const err = new Error(`Applications directory not found: ${dir}`);
    err.code = 'APPLICATIONS_DIR_MISSING';
    throw err;
  }
  return readdirSync(dir)
    .filter((name) => {
      if (name.startsWith('.')) return false;
      return statSync(path.join(dir, name)).isDirectory();
    })
    .sort();
}

function titleCase(word) {
  if (!word) return word;
  if (word.length <= 3 && word === word.toUpperCase()) return word;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

// Derive display fields from the folder slug without reading email contents.
export function folderDisplay(folder) {
  const withoutNumber = folder.replace(/^\d+-/, '');
  const withoutMarkers = withoutNumber
    .replace(/-repost-of-\d+$/, '')
    .replace(/-duplicate-of-\d+$/, '')
    .replace(/-not-a-job$/, '')
    .replace(/-no-vacancy$/, '');

  const tokens = withoutMarkers.split('-').filter(Boolean);
  const company = titleCase(tokens[0] ?? 'Unknown');
  const title = tokens.slice(1).map(titleCase).join(' ') || company;

  return { company, title };
}

const CONFIRMED_MARKER = path.join('state', 'import-confirmed.json');

export function importConfirmedMarkerPath(dataDir = resolveDataDir()) {
  return path.join(dataDir, CONFIRMED_MARKER);
}

/**
 * Has a first import confirm already happened for this data dir?
 * Persisted signal so a server restart cannot auto-import General folders
 * that appeared after the first confirm.
 *
 * The marker file (written only by a fully successful confirm) is the one and
 * only on-disk signal (T064). `applications/` contents are deliberately not
 * consulted: a data-repo checkout, a folder created by a UI application, or a
 * half-cleaned confirm would otherwise look like a completed import and make
 * General folders present before the first confirm un-importable.
 */
export function importAlreadyConfirmed(dataDir = resolveDataDir()) {
  return existsSync(importConfirmedMarkerPath(dataDir));
}

// Record the first confirm in the data dir (no private values are stored).
export function markImportConfirmed(dataDir = resolveDataDir()) {
  const file = importConfirmedMarkerPath(dataDir);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ confirmedAt: new Date().toISOString() })}\n`,
    'utf8',
  );
  return file;
}

function targetFolderExists(dataDir, folderName) {
  if (!folderName) return false;
  const target = path.join(dataDir, 'applications', folderName);
  return existsSync(target);
}

export function countStages(rows) {
  const counts = { sent: 0, closed: 0, draft: 0, other: 0 };
  for (const row of rows) {
    if (row.applicationStage === 'sent') counts.sent += 1;
    else if (row.applicationStage === 'closed') counts.closed += 1;
    else if (row.applicationStage === 'draft') counts.draft += 1;
    else counts.other += 1;
  }
  return counts;
}

/**
 * Build preview rows: mapping folders, no-folder apps, and extra General folders.
 * This function performs no writes.
 */
export function buildPreviewRows({
  env = process.env,
  sourceDir = null,
  hasConfirmedOnce = undefined,
} = {}) {
  const dataDir = resolveDataDir(env);
  // Without an explicit override, derive the first-confirm signal from disk so
  // it survives process restarts (T048).
  const confirmedOnce =
    hasConfirmedOnce === undefined
      ? importAlreadyConfirmed(dataDir)
      : Boolean(hasConfirmedOnce);
  const mapping = loadMapping(env);
  const source = applicationsDir(env, sourceDir);
  const scanned = scanApplicationFolders(source);
  const scannedSet = new Set(scanned);

  const mappedFolders = new Set(mapping.folders.map((entry) => entry.folder));
  const rows = [];

  for (const entry of mapping.folders) {
    if (!scannedSet.has(entry.folder)) continue;
    const display = folderDisplay(entry.folder);
    rows.push({
      sourceFolder: entry.folder,
      targetFolder: entry.folder,
      title: display.title,
      company: display.company,
      applicationStage: entry.applicationStage,
      closeReason: entry.closeReason ?? null,
      sentDate: entry.sentDate ?? null,
      sentDateApproximate: Boolean(entry.sentDateApproximate),
      channel: entry.channel ?? null,
      deadline: entry.deadline ?? null,
      fit: entry.fit ?? null,
      repostOfFolder:
        entry.repostOfFolder ?? mapping.repostOfByFolder?.[entry.folder] ?? null,
      notes: entry.note ?? null,
      alreadyImported: targetFolderExists(dataDir, entry.folder),
      unmatchedAfterConfirm: false,
    });
  }

  for (const entry of mapping.noFolderApplications ?? []) {
    rows.push({
      sourceFolder: null,
      targetFolder: entry.targetFolder,
      title: entry.title,
      company: entry.company,
      applicationStage: entry.applicationStage,
      closeReason: entry.closeReason ?? null,
      sentDate: entry.sentDate ?? null,
      sentDateApproximate: Boolean(entry.sentDateApproximate),
      channel: entry.channel ?? null,
      deadline: entry.deadline ?? null,
      fit: entry.fit ?? null,
      repostOfFolder:
        entry.repostOfFolder ?? mapping.repostOfByFolder?.[entry.folder] ?? null,
      notes: entry.note ?? null,
      alreadyImported: targetFolderExists(dataDir, entry.targetFolder),
      unmatchedAfterConfirm: false,
    });
  }

  for (const folder of scanned) {
    if (mappedFolders.has(folder)) continue;
    const display = folderDisplay(folder);
    const alreadyImported = targetFolderExists(dataDir, folder);
    rows.push({
      sourceFolder: folder,
      targetFolder: folder,
      title: display.title,
      company: display.company,
      applicationStage: 'not_started',
      closeReason: null,
      sentDate: null,
      sentDateApproximate: false,
      channel: null,
      deadline: null,
      fit: null,
      repostOfFolder: null,
      notes: null,
      alreadyImported,
      unmatchedAfterConfirm: !alreadyImported && confirmedOnce,
    });
  }

  return rows;
}
