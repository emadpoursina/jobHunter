// Human-readable summary of one recorded application change.
//
// A refused undo (409 UNDO_CONFLICT) returns the newer change that blocks it,
// so the UI must be able to name that change — id, action, actor, time and the
// field values it wrote — instead of printing "#unknown".

const DEFAULT_FIELD_LIMIT = 4;
const VALUE_LIMIT = 80;

// Render one stored value without letting a long text field take over the alert
export function formatChangeValue(value, limit = VALUE_LIMIT) {
  if (value === undefined) return 'unset';
  if (value === null) return 'null';
  if (value === '') return 'empty';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text == null) return 'unset';
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

// Old/new value pairs for a change, capped so a full snapshot stays readable
export function changeFields(change, { limit = DEFAULT_FIELD_LIMIT } = {}) {
  const oldValues = change?.oldValues ?? {};
  const newValues = change?.newValues ?? {};
  const keys = [...new Set([...Object.keys(oldValues), ...Object.keys(newValues)])];
  const fields = keys.slice(0, limit).map((field) => ({
    field,
    from: oldValues[field] ?? null,
    to: newValues[field] ?? null,
  }));
  return { fields, hidden: Math.max(0, keys.length - limit) };
}

// One-line description of a change: "#12 update by claude at <time> · note (a: 1 → 2)"
export function describeChange(change) {
  if (!change || change.id == null) return 'an unknown change';

  const action = change.action ?? 'change';
  const actor = change.actor ?? 'unknown actor';
  const at = change.createdAt ?? 'unknown time';
  const reason = change.reason ? ` · ${change.reason}` : '';
  const { fields, hidden } = changeFields(change);
  const values = fields.map(
    ({ field, from, to }) => `${field}: ${formatChangeValue(from)} → ${formatChangeValue(to)}`,
  );
  const detail =
    values.length > 0
      ? ` (${values.join('; ')}${hidden > 0 ? `; +${hidden} more` : ''})`
      : '';

  return `#${change.id} ${action} by ${actor} at ${at}${reason}${detail}`;
}
