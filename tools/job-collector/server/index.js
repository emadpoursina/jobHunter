import 'dotenv/config';
import { existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { closeBrowser } from '../collectors/linkedin.js';
import { close as closeDb, failOrphanedRuns, initDatabase } from './db.js';
import { resolveDataDir } from './data-dir.js';
import { localAccess } from './local-access.js';
import { startBackupScheduler } from './backup.js';
import { catchUpExport } from './export.js';
import { statusForError } from './errors.js';
import settingsRouter from './routes/settings.js';
import pipelineRouter from './routes/pipeline.js';
import collectRouter from './routes/collect.js';
import jobsRouter from './routes/jobs.js';
import applyRouter from './routes/apply.js';
import profileRouter from './routes/profile.js';
import importRouter from './routes/import.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../frontend/dist');
const DIST_INDEX = path.join(DIST_DIR, 'index.html');

// Fail closed before opening SQLite or mounting any route.
try {
  resolveDataDir();
  initDatabase();
} catch (err) {
  console.error(`[FATAL] [server] ${err.message}`);
  process.exit(1);
}

const app = express();
const PORT = Number(process.env.PORT) || 3061;

// In-memory queue dies with the process; clear stuck DB rows on boot
failOrphanedRuns();

// The export snapshot must not fall behind the store across restarts: a stop
// inside the debounce window would otherwise leave it stale indefinitely.
// A populated snapshot next to an empty store is the restore case, so the
// catch-up refuses to overwrite it (T069).
try {
  catchUpExport({ force: true });
} catch (err) {
  console.error(`[WARN] [export] Startup refresh failed: ${err.message}`);
}

app.use(express.json());

// Loopback-only access gate covers /api/health, every API route, and the SPA.
app.use(localAccess);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.use('/api/settings', settingsRouter);
app.use('/api', pipelineRouter);
app.use('/api', collectRouter);
app.use('/api', importRouter);
app.use('/api/jobs', jobsRouter);
app.use('/api/apply', applyRouter);
app.use('/api/profile', profileRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
});

if (existsSync(DIST_INDEX)) {
  app.use(express.static(DIST_DIR));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(DIST_INDEX);
  });
}

// Global error handler — all routes return { error, code }
app.use((err, _req, res, _next) => {
  const status = statusForError(err);
  const code = err.code ?? 'INTERNAL_ERROR';
  console.error(`[ERROR] [server] ${err.message}`, err.stack);
  res.status(status).json({ error: err.message, code });
});

async function shutdown() {
  try {
    // Flush any pending debounced export before the process exits.
    catchUpExport();
  } catch (err) {
    console.warn(`[WARN] [export] Shutdown refresh failed: ${err.message}`);
  }

  try {
    await closeBrowser();
  } catch (err) {
    console.warn(`[WARN] [server] Failed to close browser: ${err.message}`);
  }
  closeDb();
  process.exit(0);
}

process.on('SIGINT', () => {
  shutdown();
});
process.on('SIGTERM', () => {
  shutdown();
});

startBackupScheduler();

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[INFO] [server] Listening on http://127.0.0.1:${PORT}`);
});
