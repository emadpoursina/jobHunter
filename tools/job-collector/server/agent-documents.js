// Agent document projection for `get_application`: names and types for every
// file; inline content only for text documents, never binary bytes.
import { readFileSync, statSync } from 'fs';
import path from 'path';
import { listApplicationFiles } from './application-documents.js';

export const AGENT_TEXT_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.json',
  '.csv',
  '.yml',
  '.yaml',
  '.html',
]);

// 200 KiB inline ceiling so a folder of markdown cannot blow the MCP payload.
export const MAX_INLINE_BYTES = 200 * 1024;

export function listAgentDocuments(job) {
  const { base, files } = listApplicationFiles(job);
  if (!base) return [];

  return files.map((file) => {
    const type = AGENT_TEXT_EXTENSIONS.has(file.extension) ? 'text' : 'binary';
    const document = { name: file.relPath, type };
    if (type !== 'text') return document;

    const absolute = path.join(base, file.relPath);
    try {
      const size = statSync(absolute).size;
      if (size > MAX_INLINE_BYTES) {
        const buffer = readFileSync(absolute).subarray(0, MAX_INLINE_BYTES);
        document.content = buffer.toString('utf8');
        document.truncated = true;
      } else {
        document.content = readFileSync(absolute, 'utf8');
      }
    } catch (err) {
      document.content = null;
      document.error = err.message;
    }

    return document;
  });
}
