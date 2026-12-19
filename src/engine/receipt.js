import { createHash } from 'node:crypto';
import { canonicalFacts, DEFAULT_THRESHOLDS } from './facts.js';
import { fingerprintFacts } from './fingerprint.js';
import { compareFacts, numbersIn } from './materiality.js';

// A receipt is the sealed record of what was approved: the facts, their
// fingerprint, who approved, and when. Receipts are append-only. A
// re-approval seals a new receipt and marks the previous one superseded;
// the original facts are never edited or deleted, so the audit trail can
// always answer "what exactly did we approve, and what changed since?"
//
// Approvals are quorum-sealed, expiring, and hash-chained:
// - Quorum: the amount at risk in the sealed facts decides how many
//   distinct approvers must seal the same facts (see tiers below). The
//   first seal creates the receipt; further approvers of the identical
//   fingerprint join the same active receipt instead of creating new
//   ones. Until the quorum is met the verdict is COLLECTING.
// - Expiry: a receipt expires a configurable number of days after it
//   was first sealed (expiresAt). Past that point the verdict is
//   EXPIRED, unless a material change already made it VOID.
// - Hash chain: every receipt links to the previous receipt in the
//   ledger (prevChainHash) and carries a chainHash over its own seal
//   data, so editing or removing a receipt breaks verification.

export const QUORUM_TIERS = Object.freeze([
  { minAmount: 100000, requiredApprovals: 3 },
  { minAmount: 10000, requiredApprovals: 2 },
]);

// Money at stake in a fact set: the amount field when present, otherwise
// the largest number in the approved summary (where many approvals state
// the amount). Null when no amount is stated anywhere.
export function amountAtRiskFacts(facts) {
  const canonical = canonicalFacts(facts || {});
  if (typeof canonical.amount === 'number') return canonical.amount;
  const numbers = numbersIn(canonical.summary);
  return numbers.length ? Math.max(...numbers) : null;
}

export function requiredApprovalsFor(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return 1;
  for (const tier of QUORUM_TIERS) {
    if (amount >= tier.minAmount) return tier.requiredApprovals;
  }
  return 1;
}

export function normaliseExpiryDays(value) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 730) return DEFAULT_THRESHOLDS.expiryDays;
  return Math.round(n);
}

// Approvers recorded on a receipt. Receipts sealed before quorum existed
// carry only approvedBy; they read back as a single-approver receipt.
export function approversOf(receipt) {
  if (!receipt) return [];
  if (Array.isArray(receipt.approvers) && receipt.approvers.length) {
    return receipt.approvers.map((a) => ({
      accountId: a.accountId,
      name: a.name || null,
      at: a.at || receipt.approvedAt,
    }));
  }
  return receipt.approvedBy
    ? [{ accountId: receipt.approvedBy, name: receipt.approvedByName || null, at: receipt.approvedAt }]
    : [];
}

// Approvals required for this receipt. A legacy receipt without the
// field was sealed under single-approver rules, so it requires one;
// quorum is never applied retroactively.
export function requiredApprovalsOf(receipt) {
  const n = receipt && receipt.requiredApprovals;
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

export function quorumOf(receipt) {
  const approvers = approversOf(receipt);
  const required = requiredApprovalsOf(receipt);
  return {
    approved: approvers.length,
    required,
    complete: approvers.length >= required,
    approvers,
  };
}

// SHA-256 over the chain link and the seal data: previous chain hash,
// fact fingerprint, seal time, approver account ids in seal order, and
// expiry. Changing any of them (or the previous receipt) breaks the hash.
export function computeChainHash(receipt) {
  const approverIds = approversOf(receipt).map((a) => a.accountId);
  const payload = JSON.stringify([
    receipt.prevChainHash || null,
    receipt.fingerprint,
    receipt.approvedAt,
    approverIds,
    receipt.expiresAt || null,
  ]);
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

// Verify the hash chain over a ledger's receipts, oldest first.
// Returns { valid, brokenAt, brokenReceiptId }:
// - valid true: every receipt is chained and every link recomputes.
// - valid false: a chained receipt was edited, removed, or reordered;
//   brokenAt is the index of the first receipt that fails.
// - valid null: the chain cannot be fully verified because at least one
//   receipt predates chaining (no chainHash). That is reported honestly
//   as not chained, never as valid. Chained receipts after a legacy one
//   are still checked, and tampering with them returns valid false.
export function verifyChain(ledger) {
  const receipts = (ledger && ledger.receipts) || [];
  if (!receipts.length) return { valid: null, brokenAt: null, brokenReceiptId: null };
  let hasLegacy = false;
  let previousChainHash = null;
  for (let i = 0; i < receipts.length; i += 1) {
    const receipt = receipts[i];
    if (!receipt.chainHash) {
      hasLegacy = true;
      previousChainHash = null;
      continue;
    }
    const linkOk = (receipt.prevChainHash || null) === previousChainHash;
    const hashOk = computeChainHash(receipt) === receipt.chainHash;
    if (!linkOk || !hashOk) {
      return { valid: false, brokenAt: i, brokenReceiptId: receipt.id || null };
    }
    previousChainHash = receipt.chainHash;
  }
  return { valid: hasLegacy ? null : true, brokenAt: null, brokenReceiptId: null };
}

export function createReceipt({
  issueKey,
  issueId,
  approvedBy,
  approvedByName = null,
  approvedAt,
  facts,
  supersedes = null,
  expiryDays = DEFAULT_THRESHOLDS.expiryDays,
  prevChainHash = null,
}) {
  if (!issueKey || typeof issueKey !== 'string') throw new Error('receipt requires an issueKey');
  if (!approvedBy || typeof approvedBy !== 'string') throw new Error('receipt requires approvedBy');
  const at = approvedAt || new Date().toISOString();
  const canonical = canonicalFacts(facts);
  const fingerprint = fingerprintFacts(canonical);
  const expiresAt = new Date(Date.parse(at) + normaliseExpiryDays(expiryDays) * 86400000).toISOString();
  const receipt = {
    id: `${issueKey}:${fingerprint.slice(0, 12)}:${Date.parse(at)}`,
    issueKey,
    issueId: issueId || null,
    approvedBy,
    approvedByName: approvedByName || null,
    approvedAt: at,
    approvers: [{ accountId: approvedBy, name: approvedByName || null, at }],
    requiredApprovals: requiredApprovalsFor(amountAtRiskFacts(canonical)),
    expiresAt,
    facts: canonical,
    fingerprint,
    status: 'ACTIVE',
    supersedes,
    prevChainHash: prevChainHash || null,
  };
  receipt.chainHash = computeChainHash(receipt);
  return receipt;
}

// Add a distinct approver to an existing receipt (same sealed facts).
// The chain hash is recomputed because the approver set is part of it;
// the receipt is the active, latest one, so no later receipt points at
// the old hash yet. The input receipt is not mutated.
export function addApprover(receipt, { accountId, name = null, at }) {
  if (!accountId || typeof accountId !== 'string') throw new Error('approver requires an accountId');
  const approvers = approversOf(receipt);
  if (approvers.some((a) => a.accountId === accountId)) {
    throw new Error('This approver has already approved these facts.');
  }
  const next = {
    ...receipt,
    approvers: [...approvers, { accountId, name: name || null, at: at || new Date().toISOString() }],
  };
  // A legacy receipt without a chain hash stays unchained: joining it
  // must not retroactively manufacture a verifiable chain link.
  if (receipt.chainHash) next.chainHash = computeChainHash(next);
  return next;
}

// Append a new receipt to an issue's ledger, superseding the active one.
// The chain link is set from the ledger itself, so a receipt created
// without knowledge of the ledger still chains onto its predecessor.
// Returns a new ledger object; the input is not mutated.
export function appendReceipt(ledger, receipt) {
  const previous = (ledger && ledger.receipts) || [];
  const last = previous[previous.length - 1] || null;
  const prevChainHash = (last && last.chainHash) || null;
  const chained =
    receipt.prevChainHash === prevChainHash && receipt.chainHash
      ? receipt
      : { ...receipt, prevChainHash, chainHash: computeChainHash({ ...receipt, prevChainHash }) };
  const receipts = previous.map((r) =>
    r.status === 'ACTIVE' ? { ...r, status: 'SUPERSEDED', supersededBy: chained.id } : r,
  );
  receipts.push(chained);
  return {
    ...(ledger || {}),
    issueKey: chained.issueKey,
    issueId: chained.issueId || (ledger && ledger.issueId) || null,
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

// The verdict: does the active receipt still describe the issue, with a
// complete quorum, inside its expiry?
// VOID       - a material fact changed; the approval no longer applies.
//              Wins over every other verdict.
// EXPIRED    - past expiresAt and no material change. The approval was
//              true, but its seal has run out and must be renewed.
// COLLECTING - facts have not materially changed, but fewer distinct
//              approvers have sealed than the amount requires.
// DRIFTED    - quorum complete, facts moved within approved tolerance.
// VALID      - quorum complete and every material fact is as approved.
// NONE       - no receipt exists; nothing was ever sealed.
// `now` is injectable for tests; legacy receipts without expiresAt do
// not expire, and without requiredApprovals they need one approver.
export function verdictFor(ledger, currentFacts, thresholds, now = new Date().toISOString()) {
  const receipt = activeReceipt(ledger);
  const chain = verifyChain(ledger);
  if (!receipt) {
    return {
      verdict: 'NONE',
      receipt: null,
      changes: [],
      summary: 'No approval has been sealed for this issue.',
      quorum: null,
      expiresAt: null,
      chainValid: chain.valid,
    };
  }
  const changes = compareFacts(receipt.facts, currentFacts, thresholds);
  const material = changes.filter((c) => c.severity === 'material');
  const quorum = quorumOf(receipt);
  const expiresAt = receipt.expiresAt || null;
  const expired = Boolean(expiresAt && Date.parse(now) > Date.parse(expiresAt));
  let verdict;
  let summary;
  if (material.length) {
    verdict = 'VOID';
    summary = `Approval void: ${material.map((c) => c.reason).join(' ')}`;
  } else if (expired) {
    verdict = 'EXPIRED';
    summary =
      `Approval expired on ${expiresAt.slice(0, 10)}: the sealed facts have not materially ` +
      'changed, but the approval seal has run out. Re-approve the current facts to renew it.';
  } else if (!quorum.complete) {
    verdict = 'COLLECTING';
    summary =
      `Collecting approvals: ${quorum.approved} of ${quorum.required} approvals sealed. ` +
      `An amount at this level needs ${quorum.required} distinct approvers on the same facts ` +
      'before the approval counts.';
  } else if (changes.length) {
    verdict = 'DRIFTED';
    summary = `Approval still holds, with drift: ${changes.map((c) => c.reason).join(' ')}`;
  } else {
    verdict = 'VALID';
    summary = 'Approval is still true: every material fact matches the sealed receipt.';
  }
  return { verdict, receipt, changes, summary, quorum, expiresAt, chainValid: chain.valid };
}
