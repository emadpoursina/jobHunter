// Shared application-folder document walk. Used by the Jobs UI document list
// and the agent `get_application` projection so both see the same files.
import { existsSync, readdirSync, statSync } from 'fs';
import path from 'path';
import { resolveDataDir, isInside } from './data-dir.js';

export const OPENABLE_EXTENSIONS = new Set(['.pdf', '.txt', '.md']);
export const CONTENT_TYPES = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export function jobFolderPath(job) {
  if (!job?.folder) return null;
  const dataDir = resolveDataDir();
  const base = path.resolve(dataDir, job.folder);
  if (!isInside(base, dataDir)) {
    const err = new Error('Job folder escapes JOBHUNTER_DATA_DIR');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return base;
}

function listFiles(dir, prefix = '') {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => {
      if (name.startsWith('.')) return false;
      try {
        return statSync(path.join(dir, name)).isFile();
      } catch {
        return false;
      }
    })
    .sort()
    .map((name) => {
      const extension = path.extname(name).toLowerCase();
      return {
        name,
        relPath: prefix ? `${prefix}/${name}` : name,
        extension,
        // Only these can be served by /documents/file; the UI must not link the rest.
        openable: OPENABLE_EXTENSIONS.has(extension),
      };
    });
}

/**
 * Files directly in the application folder plus one level of `rendercv_output`.
 * Returns `{ base, files }`; `base` is null when the row has no folder.
 */
export function listApplicationFiles(job) {
  const base = jobFolderPath(job);
  if (!base) return { base: null, files: [] };

  return {
    base,
    files: [
      ...listFiles(base),
      ...listFiles(path.join(base, 'rendercv_output'), 'rendercv_output'),
    ],
  };
}
