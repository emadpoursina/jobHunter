// Resolve and validate the private data home. All durable tracker files live
// under JOBHUNTER_DATA_DIR, which must never be inside the public code repo.
import { realpathSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(__dirname, '..');
export const CODE_REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');

const HOW_TO_SET = `Set JOBHUNTER_DATA_DIR to a directory outside the code repo, for example:
  export JOBHUNTER_DATA_DIR="$HOME/Projects/playground/jobHunter-data"`;

// Resolve the nearest existing ancestor so a not-yet-created data path can be checked
function realpathLoose(target) {
  let current = path.resolve(target);
  const missing = [];

  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(target);
    missing.unshift(path.basename(current));
    current = parent;
  }

  const real = realpathSync(current);
  return path.join(real, ...missing);
}

export function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Return the absolute private data directory.
 * Throws when the env var is missing or points inside the public code repo.
 */
export function resolveDataDir(env = process.env) {
  const configured = String(env.JOBHUNTER_DATA_DIR ?? '').trim();

  if (!configured) {
    const err = new Error(
      `JOBHUNTER_DATA_DIR is required. ${HOW_TO_SET}`,
    );
    err.code = 'DATA_DIR_MISSING';
    throw err;
  }

  if (!path.isAbsolute(configured)) {
    const err = new Error(
      `JOBHUNTER_DATA_DIR must be an absolute path (got "${configured}"). ${HOW_TO_SET}`,
    );
    err.code = 'DATA_DIR_INVALID';
    throw err;
  }

  const resolved = path.resolve(configured);
  const repoRoot = realpathLoose(CODE_REPO_ROOT);
  const dataRoot = realpathLoose(resolved);

  if (isInside(dataRoot, repoRoot)) {
    const err = new Error(
      `JOBHUNTER_DATA_DIR must be outside the jobHunter-public code repo (got "${resolved}"). ${HOW_TO_SET}`,
    );
    err.code = 'DATA_DIR_INSIDE_REPO';
    throw err;
  }

  return resolved;
}

// Convenience accessor for modules that only need the validated path.
export function getDataDir() {
  return resolveDataDir();
}

// Join a path relative to the private data dir, refusing escapes.
export function resolveUnderDataDir(relativePath, env = process.env) {
  const base = resolveDataDir(env);
  const target = path.resolve(base, String(relativePath ?? ''));

  if (!isInside(target, base)) {
    const err = new Error('Path escapes the private data directory');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  return target;
}
