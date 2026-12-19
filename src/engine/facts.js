// Material-fact extraction and normalisation. Pure and deterministic:
// no I/O, no clock, no randomness. The same issue always yields the
// same facts, and the same facts always yield the same fingerprint.

export const FACT_FIELDS = [
  { key: 'summary', label: 'Summary', type: 'text' },
  { key: 'description', label: 'Description', type: 'text' },
  { key: 'amount', label: 'Amount', type: 'number' },
  { key: 'vendor', label: 'Vendor', type: 'party' },
  { key: 'dueDate', label: 'Due date', type: 'date' },
  { key: 'assignee', label: 'Assignee', type: 'party' },
  { key: 'priority', label: 'Priority', type: 'enum' },
  { key: 'labels', label: 'Labels', type: 'set' },
];

export const DEFAULT_THRESHOLDS = Object.freeze({
  // Amount is material when it moves by at least this percentage of the
  // approved value OR by at least this absolute amount, whichever trips
  // first. Both are configurable per installation.
  amountPercent: 5,
  amountAbsolute: 1000,
  // A due date that slips more than this many days voids the approval.
  dueDateDays: 7,
  // Text similarity (token Jaccard) at or above this is a cosmetic edit;
  // below it the wording of the approved scope has materially changed.
  textSimilarity: 0.85,
  // A sealed approval expires this many days after it was first sealed,
  // even if no fact changed. Configurable per installation (1 to 730);
  // the expiry is stamped on each receipt at seal time, so changing the
  // setting never moves the expiry of receipts already sealed.
  expiryDays: 90,
});

export function normaliseText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text === '' ? null : text;
}

// Atlassian Document Format -> plain text. Only text nodes matter for
// fact comparison; structure and marks are presentation, not facts.
export function adfToText(node) {
  if (node === null || node === undefined) return null;
  if (typeof node === 'string') return normaliseText(node);
  const parts = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'text' && typeof n.text === 'string') parts.push(n.text);
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  walk(node);
  return normaliseText(parts.join(' '));
}

function normaliseNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function normaliseDate(value) {
  const text = normaliseText(value);
  if (!text) return null;
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : text;
}

function normaliseSet(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((v) => normaliseText(v)).filter(Boolean))].sort();
}

// Build the canonical fact set from a raw logical-facts object. Unknown
// keys are dropped so fingerprints stay stable across app versions that
// add fields; missing keys become null (or [] for labels).
export function canonicalFacts(input = {}) {
  return {
    summary: normaliseText(input.summary),
    description: normaliseText(input.description),
    amount: normaliseNumber(input.amount),
    vendor: normaliseText(input.vendor),
    dueDate: normaliseDate(input.dueDate),
    assignee: normaliseText(input.assignee),
    priority: normaliseText(input.priority),
    labels: normaliseSet(input.labels),
  };
}

// Extract logical facts from a Jira REST issue. `fieldMap` maps logical
// amount/vendor to the installation's custom field ids when known; the
// service layer discovers them from field metadata by name. Without a
// mapping those facts stay null and the remaining fields still guard
// the approval (summary numbers included, see materiality rules).
export function factsFromIssue(issue, fieldMap = {}) {
  const f = (issue && issue.fields) || {};
  const amountRaw = fieldMap.amount ? f[fieldMap.amount] : null;
  const vendorRaw = fieldMap.vendor ? f[fieldMap.vendor] : null;
  return canonicalFacts({
    summary: f.summary,
    description: adfToText(f.description),
    amount: amountRaw && typeof amountRaw === 'object' ? amountRaw.value : amountRaw,
    vendor:
      vendorRaw && typeof vendorRaw === 'object'
        ? vendorRaw.value || vendorRaw.name || vendorRaw.displayName
        : vendorRaw,
    dueDate: f.duedate,
    assignee: f.assignee ? f.assignee.accountId : null,
    priority: f.priority ? f.priority.name : null,
    labels: f.labels,
  });
}
