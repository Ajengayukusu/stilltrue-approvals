import { canonicalFacts } from './facts.js';
import { fingerprintFacts } from './fingerprint.js';
import { compareFacts } from './materiality.js';

// A receipt is the sealed record of what was approved: the facts, their
// fingerprint, who approved, and when. Receipts are append-only. A
// re-approval seals a new receipt and marks the previous one superseded;
// the original facts are never edited or deleted, so the audit trail can
// always answer "what exactly did we approve, and what changed since?"

export function createReceipt({ issueKey, issueId, approvedBy, approvedByName = null, approvedAt, facts, supersedes = null }) {
  if (!issueKey || typeof issueKey !== 'string') throw new Error('receipt requires an issueKey');
  if (!approvedBy || typeof approvedBy !== 'string') throw new Error('receipt requires approvedBy');
  const at = approvedAt || new Date().toISOString();
  const canonical = canonicalFacts(facts);
  const fingerprint = fingerprintFacts(canonical);
  return {
    id: `${issueKey}:${fingerprint.slice(0, 12)}:${Date.parse(at)}`,
    issueKey,
    issueId: issueId || null,
    approvedBy,
    approvedByName: approvedByName || null,
    approvedAt: at,
    facts: canonical,
    fingerprint,
    status: 'ACTIVE',
    supersedes,
  };
}

// Append a new receipt to an issue's ledger, superseding the active one.
// Returns a new ledger object; the input is not mutated.
export function appendReceipt(ledger, receipt) {
  const previous = (ledger && ledger.receipts) || [];
  const receipts = previous.map((r) =>
    r.status === 'ACTIVE' ? { ...r, status: 'SUPERSEDED', supersededBy: receipt.id } : r,
  );
  receipts.push(receipt);
  return {
    ...(ledger || {}),
    issueKey: receipt.issueKey,
    issueId: receipt.issueId || (ledger && ledger.issueId) || null,
    receipts,
    events: [...((ledger && ledger.events) || [])],
  };
}

export function activeReceipt(ledger) {
  if (!ledger || !Array.isArray(ledger.receipts)) return null;
  return ledger.receipts.find((r) => r.status === 'ACTIVE') || null;
}

// Record an audit event (verdict change, re-approval request, comment).
// Events are append-only too; identical consecutive verdict events are
// collapsed by the caller via lastNotified tracking, not by deletion.
export function appendEvent(ledger, event) {
  return {
    ...ledger,
    events: [...((ledger && ledger.events) || []), { at: new Date().toISOString(), ...event }],
  };
}

// The verdict: does the active receipt still describe the issue?
// VALID    - every material fact is exactly as approved.
// DRIFTED  - facts moved, but within the approved tolerance.
// VOID     - a material fact changed; the approval no longer applies.
// NONE     - no receipt exists; nothing was ever sealed.
export function verdictFor(ledger, currentFacts, thresholds) {
  const receipt = activeReceipt(ledger);
  if (!receipt) {
    return { verdict: 'NONE', receipt: null, changes: [], summary: 'No approval has been sealed for this issue.' };
  }
  const changes = compareFacts(receipt.facts, currentFacts, thresholds);
  const material = changes.filter((c) => c.severity === 'material');
  const verdict = material.length ? 'VOID' : changes.length ? 'DRIFTED' : 'VALID';
  const summary =
    verdict === 'VOID'
      ? `Approval void: ${material.map((c) => c.reason).join(' ')}`
      : verdict === 'DRIFTED'
        ? `Approval still holds, with drift: ${changes.map((c) => c.reason).join(' ')}`
        : 'Approval is still true: every material fact matches the sealed receipt.';
  return { verdict, receipt, changes, summary };
}
