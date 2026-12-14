# Contract: Likely repost

Used only by `add_application` before any insert or mkdir.

## Match an existing application if

1. **Link:** candidate `source_url` or `apply_url` equals existing `source_url` or `apply_url` after normalize (trim, strip trailing `/`, lowercase hostname). Empty URLs do not match.
2. **Contact:** both sides non-empty and equal after trim + lowercase.
3. **Company + similar title:** companies equal after trim + case-fold **and** titles similar as below.

Title-only at a different company is not a match.

## Similar title

1. Lowercase.
2. Replace non-alphanumeric with spaces; collapse spaces.
3. Drop tokens: `senior`, `sr`, `staff`, `lead`, `junior`, `intern`, `mfd`.
4. Match if any of: strings equal; either contains the other and the shorter length ≥ 12; Jaccard of token sets ≥ 0.55.

## Required pairs

An add that repeats the **later** posting of each pair, without `confirm_separate`, MUST 409 with that earlier (or both) id in `matches`:

| Later | Earlier |
|-------|---------|
| 18 | 02 |
| 22 | 20 |
| 25 | 17 |
| 29 | 28 |

Public tests use sanitized company/title/link fixtures derived from those rows (no personal addresses). A private self-check may assert live ids when the real data dir is present.

## Persist

- No confirmation → no `jobs` row, no folder, no history.
- `confirm_separate: true` → insert even when matches exist.
- `confirm_separate` on a non-match → insert as a normal new application.
