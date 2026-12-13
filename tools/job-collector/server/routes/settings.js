import { Router } from 'express';
import { DEFAULT_LLM_TASKS, getAllSettings, getSetting, setSetting } from '../db.js';
import { asyncHandler } from '../errors.js';
import { callLlm } from '../llm.js';
import { readBackupResult } from '../backup.js';

const router = Router();

const SETTING_KEYS = [
  'llm_provider',
  'openai_api_key',
  'openai_base_url',
  'openai_model',
  'openrouter_api_key',
  'openrouter_model',
  'openrouter_provider_order',
  'llm_tasks',
  'collectors',
];

const REMOVED_PROVIDERS = new Set(['ollama', 'anthropic']);

// Keep stored key when the client sends '' or omits the field; null clears it
function resolveApiKey(incoming, current) {
  if (incoming === null) return '';
  if (incoming === '') return current ?? '';
  return incoming ?? current ?? '';
}

// Normalize per-task provider/model overrides
function normalizeLlmTasks(incoming, current) {
  const base = current && typeof current === 'object' ? current : {};
  const next = incoming && typeof incoming === 'object' ? incoming : base;

  const result = {};
  for (const task of Object.keys(DEFAULT_LLM_TASKS)) {
    const taskIn = next[task] && typeof next[task] === 'object' ? next[task] : {};
    const taskCur = base[task] && typeof base[task] === 'object' ? base[task] : {};
    result[task] = {
      provider: (() => {
        const p = String(taskIn.provider ?? taskCur.provider ?? '');
        return REMOVED_PROVIDERS.has(p) ? '' : p;
      })(),
      model: String(taskIn.model ?? taskCur.model ?? ''),
      provider_order: String(taskIn.provider_order ?? taskCur.provider_order ?? ''),
    };
  }
  return result;
}

// Shape settings for API responses, redacting sensitive values
function formatSettingsForResponse(settings) {
  const {
    openai_api_key: openaiKey,
    openrouter_api_key: openrouterKey,
    ...rest
  } = settings;

  return {
    ...rest,
    openai_api_key_set: Boolean(openaiKey),
    openrouter_api_key_set: Boolean(openrouterKey),
  };
}

// Return all settings with API keys redacted
router.get('/', (_req, res) => {
  const settings = getAllSettings();
  if (!settings.llm_tasks) {
    settings.llm_tasks = Object.fromEntries(
      Object.entries(DEFAULT_LLM_TASKS).map(([task, cfg]) => [task, { ...cfg }]),
    );
  } else {
    // Ensure newer tasks (e.g. cover_letter) appear even if DB was seeded earlier
    settings.llm_tasks = normalizeLlmTasks(settings.llm_tasks, DEFAULT_LLM_TASKS);
  }
  res.json({
    settings: formatSettingsForResponse(settings),
    backup: readBackupResult(),
  });
});

// Replace all settings; empty API key fields preserve stored keys
router.put('/', (req, res) => {
  const body = req.body?.settings ?? req.body;

  if (!body || typeof body !== 'object') {
    return res.status(400).json({
      error: 'Request body must be a settings object',
      code: 'VALIDATION_ERROR',
    });
  }

  const current = getAllSettings();

  let llmProvider = body.llm_provider ?? current.llm_provider ?? 'openai';
  if (REMOVED_PROVIDERS.has(llmProvider)) llmProvider = 'openai';

  const updated = {
    llm_provider: llmProvider,
    openai_api_key: resolveApiKey(body.openai_api_key, current.openai_api_key),
    openai_base_url: body.openai_base_url ?? current.openai_base_url ?? 'https://api.openai.com/v1',
    openai_model: body.openai_model ?? current.openai_model ?? '',
    openrouter_api_key: resolveApiKey(body.openrouter_api_key, current.openrouter_api_key),
    openrouter_model: body.openrouter_model ?? current.openrouter_model ?? '',
    openrouter_provider_order: body.openrouter_provider_order ?? current.openrouter_provider_order ?? '',
    llm_tasks: normalizeLlmTasks(body.llm_tasks, current.llm_tasks),
    collectors: body.collectors ?? {},
  };

  for (const key of SETTING_KEYS) {
    setSetting(key, updated[key]);
  }

  res.json({ settings: formatSettingsForResponse(updated) });
});

// Ping the configured LLM provider with a tiny prompt
// ponytail: 256 covers reasoning-model hidden tokens that burn a tiny max_tokens (e.g. DeepSeek) before any visible content; raise if a model needs a larger thinking budget for "ping"
router.post('/test', asyncHandler(async (_req, res) => {
  const provider = getSetting('llm_provider') ?? 'openai';
  const reply = await callLlm({
    system: 'Reply with exactly one short word.',
    user: 'ping',
    maxTokens: 256,
  });

  res.json({
    ok: true,
    provider,
    reply: String(reply ?? '').trim(),
  });
}));

export default router;
