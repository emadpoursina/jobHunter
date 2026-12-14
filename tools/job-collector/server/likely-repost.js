// Likely-repost detection for `add_application`. Runs before any insert or
// mkdir: a match without `confirm_separate: true` returns the matches and
// writes nothing.
//
// Documented rule (specs/001-claude-uses-tracker/contracts/repost.md):
//   1. Link: same source/apply URL after trim, trailing-slash strip, lowercase host.
//   2. Contact: both non-empty and equal after trim + case-fold.
//   3. Company + similar title: companies equal after trim + case-fold, and the
//      titles similar by the documented title rules (equal, containment ≥ 12
//      characters, or token Jaccard ≥ 0.55).
//
// Pinned extensions — each exists only because the same contract also mandates
// the pairs 18/02, 22/20, 25/17 and 29/28, and each is deliberately narrow.
// They are asserted in likely-repost.self-check.js so they cannot drift wider:
//   a. One-edit company typo (single-token names, both ≥ 5 chars) → pair 18/02
//      (Spadana / Espadana) is not equal after case-fold.
//   b. Title token subset ("Dotnet" vs "Dotnet Developer") → pairs 22/20 and
//      25/17 survive neither containment (shorter side < 12 chars) nor Jaccard
//      0.55.
//   c. Title that is really the other side's company name ("Ronexer" as both
//      company and title) → pair 29/28.
// No other company tolerance is allowed: legal-suffix stripping, multi-token
// Jaccard, and abbreviation folding were removed to match the documented rule.
import { getRepostCandidates } from './db.js';

const NOISE_TITLE_TOKENS = new Set([
  'senior',
  'sr',
  'staff',
  'lead',
  'junior',
  'intern',
  'mfd',
]);

function words(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** Lowercase, punctuation → spaces, collapse, drop seniority noise. */
export function normalizeTitle(value) {
  return words(value)
    .filter((token) => !NOISE_TITLE_TOKENS.has(token))
    .join(' ');
}

/** Same normalization as titles, without dropping any tokens. */
export function normalizeCompany(value) {
  return words(value).join(' ');
}

function tokenSet(normalized) {
  return new Set(normalized.split(' ').filter(Boolean));
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

function isTokenSubset(a, b) {
  if (a.size === 0 || b.size === 0) return false;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) if (!large.has(token)) return false;
  return true;
}

function levenshtein(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, i) => i);

  for (let i = 1; i < rows; i += 1) {
    const current = [i];
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      );
    }
    previous = current;
  }

  return previous[cols - 1];
}

export function titlesSimilar(left, right) {
  const a = normalizeTitle(left);
  const b = normalizeTitle(right);
  if (!a || !b) return false;
  if (a === b) return true;

  const ta = tokenSet(a);
  const tb = tokenSet(b);
  if (jaccard(ta, tb) >= 0.55) return true;

  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 12 && longer.includes(shorter)) return true;

  // Pinned extension (header note, rule b): "Dotnet" vs "Dotnet Developer".
  if (isTokenSubset(ta, tb)) return true;

  return false;
}

export function companiesSimilar(left, right) {
  const a = normalizeCompany(left);
  const b = normalizeCompany(right);
  if (!a || !b) return false;

  // Documented rule: equal after trim + case-fold.
  if (a === b) return true;

  const ta = tokenSet(a);
  const tb = tokenSet(b);
  if (ta.size !== 1 || tb.size !== 1) return false;

  // Pinned extension (header note, rule a): one typo in a single-token name.
  const sa = [...ta][0];
  const sb = [...tb][0];
  return sa.length >= 5 && sb.length >= 5 && levenshtein(sa, sb) <= 1;
}

// Pinned extension (header note, rule c): the posting's title repeats the other
// application's company name, e.g. company "Ronexer" with title "Ronexer".
function titleLooksLikeCompany(candidate, existing) {
  const candidateTitle = normalizeTitle(candidate.title);
  const existingTitle = normalizeTitle(existing.title);
  const candidateCompany = normalizeCompany(candidate.company);
  const existingCompany = normalizeCompany(existing.company);

  return Boolean(
    (candidateTitle && existingCompany && candidateTitle === existingCompany) ||
      (existingTitle && candidateCompany && existingTitle === candidateCompany),
  );
}

/** Normalize a URL for link comparison; trailing slashes and host case ignored. */
export function normalizeUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;

  try {
    const parsed = new URL(raw);
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return raw.toLowerCase().replace(/\/+$/, '');
  }
}

function urlsOf(row) {
  return [row?.source_url ?? row?.sourceUrl, row?.apply_url ?? row?.applyUrl]
    .map(normalizeUrl)
    .filter(Boolean);
}

function linksMatch(candidate, existing) {
  const left = urlsOf(candidate);
  if (left.length === 0) return false;
  const right = new Set(urlsOf(existing));
  return left.some((url) => right.has(url));
}

function contactsMatch(candidate, existing) {
  const left = String(candidate?.contact ?? '').trim().toLowerCase();
  const right = String(existing?.contact ?? '').trim().toLowerCase();
  return Boolean(left && right && left === right);
}

/** Return `link`, `contact`, `company_title`, or null for one existing row. */
export function classifyRepostMatch(candidate, existing) {
  if (linksMatch(candidate, existing)) return 'link';
  if (contactsMatch(candidate, existing)) return 'contact';

  const companyMatch = companiesSimilar(candidate.company, existing.company);
  if (!companyMatch) return null;

  if (titlesSimilar(candidate.title, existing.title)) return 'company_title';
  if (titleLooksLikeCompany(candidate, existing)) return 'company_title';

  return null;
}

/**
 * Find likely reposts for a candidate add. `rows` may be supplied for pure
 * tests; otherwise the current jobs table is read (ids/companies/titles/links).
 */
export function findLikelyReposts(candidate, { rows = null, excludeId = null } = {}) {
  const existingRows = rows ?? getRepostCandidates();
  const matches = [];
  const seen = new Set();

  for (const row of existingRows) {
    if (excludeId !== null && Number(row.id) === Number(excludeId)) continue;
    const match = classifyRepostMatch(candidate, row);
    if (!match) continue;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    matches.push({
      id: row.id,
      company: row.company ?? null,
      title: row.title ?? null,
      match,
    });
  }

  return matches.sort((a, b) => Number(a.id) - Number(b.id));
}
