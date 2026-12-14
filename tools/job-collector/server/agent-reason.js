// Agent-only reason rules. Every agent update needs a reason; a stage
// transition to `sent` additionally needs a reason that quotes what Emad said.
// UI reasons stay optional and are not validated here (FR-007).

const GENERIC_REASONS = new Set([
  'sent',
  'application sent',
  'applied',
  'applied already',
  'user asked',
  'asked user',
  'updated',
  'update',
  'changed',
  'status changed',
  'statuschanged',
  'mark sent',
  'marked sent',
  'set sent',
  'setsent',
  'moved to sent',
  'na',
  'n a',
  'none',
  'test',
]);

// A quoted dummy word is not evidence of what Emad said.
const PLACEHOLDER_QUOTES = new Set([
  'x',
  'xx',
  'xxx',
  '...',
  '…',
  '?',
  'n a',
  'na',
  'test',
  'foo',
  'bar',
  'foo bar',
  'test test',
  'asdf',
  'asdf asdf',
  'dummy',
  'dummy words',
  'placeholder',
  'quoted',
  'quoted words',
  'quote',
  'words',
  'what he said',
  'insert reason',
  'reason',
]);

const QUOTE_PATTERNS = [
  /"([^"\n]*)"/g,
  /“([^”\n]*)”/g,
  // Single quotes only when they delimit a word, so contractions are not quotes.
  /(?<![\p{L}\p{N}])'([^'\n]*)'(?![\p{L}\p{N}])/gu,
  /(?<![\p{L}\p{N}])‘([^’\n]*)’(?![\p{L}\p{N}])/gu,
];

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu;

function validationError(message) {
  const err = new Error(message);
  err.code = 'VALIDATION_ERROR';
  return err;
}

function wordTokens(value) {
  return String(value ?? '').match(WORD_RE) ?? [];
}

function letterCount(token) {
  return (token.match(/\p{L}/gu) ?? []).length;
}

function normalize(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** All quoted spans (ASCII and curly single/double quotes). */
export function quotedSpans(reason) {
  const spans = [];
  for (const pattern of QUOTE_PATTERNS) {
    const matcher = new RegExp(pattern.source, 'g');
    let match;
    while ((match = matcher.exec(String(reason ?? ''))) !== null) {
      spans.push({ raw: match[0], content: match[1] });
    }
  }
  return spans;
}

/**
 * Analyze a `sent` reason: how many words are quoted, and are they something
 * a person would actually say? Generic placeholder words fail.
 */
export function analyzeSentReason(reason) {
  const spans = quotedSpans(reason);
  let residual = String(reason ?? '');
  let bestQuoteTokens = 0;
  let hasMeaningfulQuote = false;

  for (const span of spans) {
    residual = residual.split(span.raw).join(' ');
    const content = span.content.trim();
    const normalized = normalize(content);
    const tokens = wordTokens(content);

    if (!normalized || PLACEHOLDER_QUOTES.has(normalized)) continue;
    if (content.replace(/\s+/g, '').length < 3) continue;
    if (tokens.length < 2) continue;
    if (!tokens.some((token) => letterCount(token) >= 4)) continue;

    hasMeaningfulQuote = true;
    bestQuoteTokens = Math.max(bestQuoteTokens, tokens.length);
  }

  const outsideTokens = wordTokens(residual).length;
  // A short quote only counts when the reason also says who said it.
  const enough = hasMeaningfulQuote && (bestQuoteTokens >= 3 || outsideTokens >= 2);

  return { hasMeaningfulQuote: enough, bestQuoteTokens, outsideTokens };
}

/** Throw VALIDATION_ERROR unless an agent reason satisfies the phase rules. */
export function assertAgentReason(reason, { becomesSent = false } = {}) {
  const trimmed = typeof reason === 'string' ? reason.trim() : '';

  if (!trimmed) {
    throw validationError('reason is required for agent updates');
  }

  if (!becomesSent) return trimmed;

  const normalized = normalize(trimmed);
  if (GENERIC_REASONS.has(normalized)) {
    throw validationError(
      'A reason that sets the stage to sent must state what Emad said, not a generic label',
    );
  }

  if (!analyzeSentReason(trimmed).hasMeaningfulQuote) {
    throw validationError(
      'A reason that sets the stage to sent must quote what Emad said about sending it',
    );
  }

  return trimmed;
}
