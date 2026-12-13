// Per-agent bearer tokens. Secrets live only in the private data home
// ($JOBHUNTER_DATA_DIR/state/agent-tokens.json, mode 0600) and are never
// logged, exported, or committed. The matching JSON key is the history actor.
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { resolveDataDir } from './data-dir.js';

// `claude` is required this phase. `hermes` is reserved so a later connection
// can attribute `hermes` without a schema change; it is unused here.
export const AGENT_KEYS = ['claude', 'hermes'];
const FILE_MODE = 0o600;

export function agentTokensPath(env = process.env) {
  return path.join(resolveDataDir(env), 'state', 'agent-tokens.json');
}

function newSecret() {
  return randomBytes(32).toString('hex');
}

function readKeyNames(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return Object.keys(parsed).filter((key) => AGENT_KEYS.includes(key));
  } catch {
    return [];
  }
}

/**
 * Create the token file once under JOBHUNTER_DATA_DIR. Never overwrites and
 * never returns secret values — callers that need them read the file locally.
 */
export function bootstrapAgentTokens({ env = process.env } = {}) {
  const file = agentTokensPath(env);

  if (existsSync(file)) {
    try {
      chmodSync(file, FILE_MODE);
    } catch {
      // Best effort; the file may be on a filesystem without POSIX modes.
    }
    return { path: file, created: false, keys: readKeyNames(file) };
  }

  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });

  const tokens = {};
  for (const key of AGENT_KEYS) tokens[key] = newSecret();

  writeFileSync(file, `${JSON.stringify(tokens, null, 2)}\n`, { mode: FILE_MODE });
  try {
    chmodSync(file, FILE_MODE);
  } catch {
    // Best effort.
  }

  return { path: file, created: true, keys: [...AGENT_KEYS] };
}

/** Read actor → secret pairs. Missing or malformed files yield null. */
export function loadAgentTokens(env = process.env) {
  let raw;
  try {
    raw = readFileSync(agentTokensPath(env), 'utf8');
  } catch {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const tokens = {};
  for (const key of AGENT_KEYS) {
    const value = parsed[key];
    if (typeof value === 'string' && value.trim()) tokens[key] = value.trim();
  }
  return Object.keys(tokens).length ? tokens : null;
}

function digest(value) {
  return createHash('sha256').update(String(value)).digest();
}

function secretEquals(candidate, expected) {
  return timingSafeEqual(digest(candidate), digest(expected));
}

/**
 * Resolve the history actor for an `Authorization` header.
 * Accepts only `Bearer <token>`; query strings are never consulted.
 * Returns the token key (`claude` / `hermes`) or null.
 */
export function authenticateAgentToken(authorization, env = process.env) {
  if (typeof authorization !== 'string') return null;

  const match = authorization.match(/^Bearer\s+(\S+)\s*$/i);
  if (!match) return null;

  const tokens = loadAgentTokens(env);
  if (!tokens) return null;

  const presented = match[1];
  for (const [actor, secret] of Object.entries(tokens)) {
    if (secretEquals(presented, secret)) return actor;
  }
  return null;
}

/**
 * Strip bearer tokens and known agent secrets from text before it reaches a
 * log. Never call this to display a token — it only redacts.
 */
export function redactSecretText(text, env = process.env) {
  let out = String(text ?? '');

  out = out.replace(/(bearer\s+)[^\s"',;]+/gi, '$1[REDACTED]');
  out = out.replace(/(JOBHUNTER_AGENT_TOKEN\s*[=:]\s*)\S+/gi, '$1[REDACTED]');

  const candidates = new Set();
  const envToken = String(env?.JOBHUNTER_AGENT_TOKEN ?? '').trim();
  if (envToken) candidates.add(envToken);

  const tokens = loadAgentTokens(env);
  if (tokens) {
    for (const secret of Object.values(tokens)) candidates.add(secret);
  }

  for (const secret of candidates) {
    if (secret.length < 8) continue;
    out = out.split(secret).join('[REDACTED]');
  }

  return out;
}
