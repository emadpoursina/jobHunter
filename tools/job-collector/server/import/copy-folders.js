// Copy General application folders into the private data home. Only confirm calls this.
import { cpSync, existsSync, mkdirSync } from 'fs';
import path from 'path';
import { resolveDataDir } from '../data-dir.js';

function assertSafeName(name) {
  const value = String(name ?? '');
  if (
    !value ||
    value.includes('/') ||
    value.includes('\\') ||
    value === '.' ||
    value === '..' ||
    value.includes('..')
  ) {
    const err = new Error(`Invalid folder name: ${value}`);
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return value;
}

export function applicationFolderPath(name, env = process.env) {
  const dataDir = resolveDataDir(env);
  return path.join(dataDir, 'applications', assertSafeName(name));
}

export function folderCopied(name, env = process.env) {
  return existsSync(applicationFolderPath(name, env));
}

// Copy one source folder unchanged. Returns { copied } and skips existing targets.
export function copyApplicationFolder(sourceApplicationsDir, targetName, env = process.env) {
  const name = assertSafeName(targetName);
  const source = path.join(sourceApplicationsDir, name);
  const target = applicationFolderPath(name, env);

  if (!existsSync(source)) {
    const err = new Error(`Source folder not found: ${name}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  if (existsSync(target)) return { copied: false, target };

  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true });
  return { copied: true, target };
}

// Create an empty target folder for no-folder applications (39/40).
export function createApplicationFolder(targetName, env = process.env) {
  const target = applicationFolderPath(targetName, env);
  if (existsSync(target)) return { created: false, target };
  mkdirSync(target, { recursive: true });
  return { created: true, target };
}
