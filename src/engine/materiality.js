import { canonicalFacts, DEFAULT_THRESHOLDS, FACT_FIELDS } from './facts.js';

// Materiality rules: given the facts at approval time and the facts now,
// classify every field change as none / drift / material with a reason a
// finance approver can read without knowing the engine. Deterministic:
// thresholds are data, never a model.

const SEVERITY_RANK = { none: 0, drift: 1, material: 2 };

function tokens(text) {
  if (!text) return new Set();
  return new Set(text.toLowerCase().match(/[a-z0-9]+(?:\.[0-9]+)?%?/g) || []);
}

export function numbersIn(text) {
  if (!text) return [];
  return (text.match(/\d[\d,]*\.?\d*/g) || [])
    .map((n) => Number(n.replace(/,/g, '')))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

export function textSimilarity(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 && tb.size === 0) return 1;
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  return shared / (ta.size + tb.size - shared);
}

function fmt(value) {
  if (value === null || value === undefined) return 'not set';
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'none';
  return String(value);
}

function compareNumber(field, before, after, t) {
  if (before === after) return null;
  if (before === null || after === null) {
    return {
      severity: 'material',
      reason: `${field.label} ${before === null ? 'was added' : 'was removed'} after approval (${fmt(before)} → ${fmt(after)}).`,
    };
  }
  const delta = after - before;
  const pct = before === 0 ? Infinity : Math.abs(delta / before) * 100;
  const material = pct >= t.amountPercent || Math.abs(delta) >= t.amountAbsolute;
  const pctText = Number.isFinite(pct) ? `${pct.toFixed(1)}%` : 'from zero';
  return {
    severity: material ? 'material' : 'drift',
    reason: `${field.label} changed ${fmt(before)} → ${fmt(after)} (${delta >= 0 ? '+' : ''}${delta}, ${pctText}).`,
  };
}

function compareDate(field, before, after, t) {
  if (before === after) return null;
  if (!before || !after) {
    // Gaining a due date after approval is scheduling, not a changed
    // promise; losing the approved date is material.
    return {
      severity: !before ? 'drift' : 'material',
      reason: `${field.label} ${!before ? 'was set' : 'was removed'} after approval (${fmt(before)} → ${fmt(after)}).`,
    };
  }
  const days = Math.round((Date.parse(after) - Date.parse(before)) / 86400000);
  if (!Number.isFinite(days)) {
    return { severity: 'material', reason: `${field.label} changed ${before} → ${after}.` };
  }
  const material = Math.abs(days) > t.dueDateDays;
  return {
    severity: material ? 'material' : 'drift',
    reason: `${field.label} moved ${days > 0 ? '+' : ''}${days} day${Math.abs(days) === 1 ? '' : 's'} (${before} → ${after}).`,
  };
}

function compareText(field, before, after, t) {
  if (before === after) return null;
  // A changed number inside approved wording (a price in the summary, a
  // quantity in the scope) is material even if every other word matches.
  const beforeNumbers = numbersIn(before);
  const afterNumbers = numbersIn(after);
  if (JSON.stringify(beforeNumbers) !== JSON.stringify(afterNumbers)) {
    return {
      severity: 'material',
      reason: `Numbers in the approved ${field.label.toLowerCase()} changed (${beforeNumbers.join(', ') || 'none'} → ${afterNumbers.join(', ') || 'none'}).`,
    };
  }
  const similarity = textSimilarity(before, after);
  const material = similarity < t.textSimilarity;
  return {
    severity: material ? 'material' : 'drift',
    reason: material
      ? `${field.label} was substantially rewritten after approval (${Math.round(similarity * 100)}% of the approved wording remains).`
      : `${field.label} was lightly edited after approval (${Math.round(similarity * 100)}% of the approved wording remains).`,
  };
}

function comparePartyOrEnum(field, before, after) {
  if (before === after) return null;
  // Case/whitespace-only differences were already normalised away, so any
  // remaining difference is a different party or a different level.
  if (before && after && before.toLowerCase() === after.toLowerCase()) return null;
  // The payee is a material fact: paying a different vendor on the old
  // approval is exactly the fraud this product exists to stop. Who the
  // work is assigned to and its priority are workflow, not the approved
  // bargain, so they drift and are recorded instead of voiding.
  const material = field.key === 'vendor';
  return {
    severity: material ? 'material' : 'drift',
    reason: `${field.label} changed after approval (${fmt(before)} → ${fmt(after)}).`,
  };
}

function compareSet(field, before, after) {
  const added = after.filter((v) => !before.includes(v));
  const removed = before.filter((v) => !after.includes(v));
  if (!added.length && !removed.length) return null;
  const approvalLabelRemoved = removed.some((v) => /approv/i.test(v));
  const parts = [];
  if (added.length) parts.push(`added ${added.join(', ')}`);
  if (removed.length) parts.push(`removed ${removed.join(', ')}`);
  return {
    severity: approvalLabelRemoved ? 'material' : 'drift',
    reason: `${field.label} changed after approval (${parts.join('; ')}).`,
  };
}

const COMPARATORS = {
  number: compareNumber,
  date: compareDate,
  text: compareText,
  party: comparePartyOrEnum,
  enum: comparePartyOrEnum,
  set: compareSet,
};

// Returns one entry per changed field, worst first. Unchanged fields are
// omitted; an empty array means the approval still describes reality.
export function compareFacts(approvedFacts, currentFacts, thresholds = DEFAULT_THRESHOLDS) {
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const before = canonicalFacts(approvedFacts);
  const after = canonicalFacts(currentFacts);
  const changes = [];
  for (const field of FACT_FIELDS) {
    const result = COMPARATORS[field.type](field, before[field.key], after[field.key], t);
    if (result) {
      changes.push({
        field: field.key,
        label: field.label,
        before: before[field.key],
        after: after[field.key],
        severity: result.severity,
        reason: result.reason,
      });
    }
  }
  return changes.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
}
