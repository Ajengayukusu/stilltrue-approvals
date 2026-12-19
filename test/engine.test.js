import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalFacts,
  factsFromIssue,
  adfToText,
  fingerprintFacts,
  serialiseFacts,
  compareFacts,
  createReceipt,
  appendReceipt,
  appendEvent,
  activeReceipt,
  verdictFor,
  addApprover,
  rankQueue,
  riskScore,
} from '../src/engine/index.js';

const BASE = {
  summary: 'Pay invoice 1042 for office laptops',
  description: 'Ten laptops for the Jakarta office, delivered in March.',
  amount: 12500,
  vendor: 'Acme Supplies',
  dueDate: '2026-12-20',
  assignee: 'user-1',
  priority: 'High',
  labels: ['finance', 'approved'],
};
const change = (patch) => compareFacts(BASE, { ...BASE, ...patch });
const only = (patch) => {
  const changes = change(patch);
  assert.equal(changes.length, 1, JSON.stringify(changes));
  return changes[0];
};

test('canonicalFacts normalises whitespace, numbers, dates, label sets', () => {
  const facts = canonicalFacts({
    summary: '  Pay   invoice ',
    amount: '12,500.005',
    dueDate: '2026-12-20T00:00:00.000Z',
    labels: ['b', 'a', 'b', ' '],
    unknown: 'dropped',
  });
  assert.equal(facts.summary, 'Pay invoice');
  assert.equal(facts.amount, 12500.01);
  assert.equal(facts.dueDate, '2026-12-20');
  assert.deepEqual(facts.labels, ['a', 'b']);
  assert.equal('unknown' in facts, false);
  assert.equal(facts.vendor, null);
});

test('adfToText extracts text and ignores structure', () => {
  const adf = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Pay ' }, { type: 'text', text: 'vendor' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'in March' }] },
    ],
  };
  assert.equal(adfToText(adf), 'Pay vendor in March');
  assert.equal(adfToText(null), null);
  assert.equal(adfToText(' plain '), 'plain');
});

test('factsFromIssue maps standard fields and custom amount/vendor', () => {
  const issue = {
    fields: {
      summary: 'Pay invoice',
      description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Scope' }] }] },
      duedate: '2026-12-20',
      assignee: { accountId: 'user-9' },
      priority: { name: 'High' },
      labels: ['finance'],
      customfield_10001: 4200,
      customfield_10002: { value: 'Acme' },
    },
  };
  const facts = factsFromIssue(issue, { amount: 'customfield_10001', vendor: 'customfield_10002' });
  assert.equal(facts.amount, 4200);
  assert.equal(facts.vendor, 'Acme');
  assert.equal(facts.assignee, 'user-9');
  assert.equal(facts.description, 'Scope');
  const unmapped = factsFromIssue(issue);
  assert.equal(unmapped.amount, null);
  assert.equal(unmapped.vendor, null);
});

test('fingerprint is deterministic and fact-sensitive', () => {
  assert.equal(fingerprintFacts(BASE), fingerprintFacts({ ...BASE, labels: ['approved', 'finance'] }));
  assert.notEqual(fingerprintFacts(BASE), fingerprintFacts({ ...BASE, amount: 12501 }));
  assert.match(fingerprintFacts(BASE), /^[0-9a-f]{64}$/);
  assert.equal(serialiseFacts(BASE), serialiseFacts(canonicalFacts(BASE)));
});

test('identical facts produce no changes', () => {
  assert.deepEqual(change({}), []);
});

test('amount: small move drifts, percent breach voids', () => {
  assert.equal(only({ amount: 12700 }).severity, 'drift'); // +1.6%
  const voided = only({ amount: 14000 }); // +12%
  assert.equal(voided.severity, 'material');
  assert.match(voided.reason, /Amount changed 12500 → 14000/);
});

test('amount: absolute breach voids even under percent threshold', () => {
  const big = { ...BASE, amount: 100000 };
  const changes = compareFacts(big, { ...big, amount: 101500 }); // +1.5% but +1500
  assert.equal(changes[0].severity, 'material');
});

test('amount: added or removed after approval is material', () => {
  assert.equal(only({ amount: null }).severity, 'material');
  const noAmount = { ...BASE, amount: null };
  assert.equal(compareFacts(noAmount, BASE)[0].severity, 'material');
});

test('amount thresholds are configurable', () => {
  const changes = compareFacts(BASE, { ...BASE, amount: 14000 }, { amountPercent: 50, amountAbsolute: 999999 });
  assert.equal(changes[0].severity, 'drift');
});

test('due date: within a week drifts, beyond voids, removal voids', () => {
  assert.equal(only({ dueDate: '2026-12-25' }).severity, 'drift');
  const voided = only({ dueDate: '2027-01-15' });
  assert.equal(voided.severity, 'material');
  assert.match(voided.reason, /\+26 days/);
  assert.equal(only({ dueDate: null }).severity, 'material');
  assert.equal(only({ dueDate: '2026-12-01' }).severity, 'material'); // pulled earlier counts too
});

test('vendor change is material; assignee and priority drift; case-only is not a change', () => {
  assert.equal(only({ vendor: 'Other Supplies' }).severity, 'material');
  // Reassignment and reprioritisation are workflow, not a changed bargain:
  // recorded as drift, never a void on their own.
  assert.equal(only({ assignee: 'user-2' }).severity, 'drift');
  assert.equal(only({ assignee: null }).severity, 'drift');
  assert.equal(only({ priority: 'Low' }).severity, 'drift');
  assert.deepEqual(change({ vendor: 'acme supplies' }), []);
});

test('text: cosmetic edit drifts, rewrite voids', () => {
  assert.equal(
    only({ description: 'Ten laptops for the Jakarta office, delivered in March!' }).severity,
    'drift',
  );
  assert.equal(
    only({ description: 'Twenty monitors for the Surabaya warehouse, delivered in June.' }).severity,
    'material',
  );
});

test('text: changed number in approved wording voids even if words match', () => {
  const voided = only({ summary: 'Pay invoice 1042 for office laptops 15000' });
  assert.equal(voided.severity, 'material');
  assert.match(voided.reason, /Numbers in the approved summary changed/);
  const swapped = only({ summary: 'Pay invoice 2048 for office laptops' });
  assert.equal(swapped.severity, 'material');
});

test('labels: ordinary change drifts, removing approval label voids', () => {
  assert.equal(only({ labels: ['finance', 'approved', 'q4'] }).severity, 'drift');
  assert.equal(only({ labels: ['finance'] }).severity, 'material');
});

test('changes sort worst first with readable reasons', () => {
  const changes = change({ amount: 20000, dueDate: '2026-12-22', labels: ['finance', 'approved', 'x'] });
  assert.equal(changes[0].severity, 'material');
  assert.ok(changes.every((c) => typeof c.reason === 'string' && c.reason.length > 10));
});

test('receipt seals facts and fingerprint; ledger is append-only', () => {
  const first = createReceipt({ issueKey: 'FIN-1', approvedBy: 'user-1', approvedAt: '2026-12-12T00:00:00Z', facts: BASE });
  assert.equal(first.fingerprint, fingerprintFacts(BASE));
  assert.equal(first.status, 'ACTIVE');
  let ledger = appendReceipt(null, first);
  const second = createReceipt({
    issueKey: 'FIN-1',
    approvedBy: 'user-2',
    approvedAt: '2026-12-13T00:00:00Z',
    facts: { ...BASE, amount: 14000 },
    supersedes: first.id,
  });
  ledger = appendReceipt(ledger, second);
  assert.equal(ledger.receipts.length, 2);
  assert.equal(ledger.receipts[0].status, 'SUPERSEDED');
  assert.equal(ledger.receipts[0].facts.amount, 12500); // original never edited
  assert.equal(activeReceipt(ledger).id, second.id);
  ledger = appendEvent(ledger, { type: 'verdict', verdict: 'VOID' });
  assert.equal(ledger.events.length, 1);
  assert.throws(() => createReceipt({ approvedBy: 'x', facts: BASE }), /issueKey/);
});

test('verdictFor: NONE, VALID, DRIFTED, VOID with summaries', () => {
  assert.equal(verdictFor(null, BASE).verdict, 'NONE');
  // BASE amount is 12,500, so the quorum is two distinct approvers.
  const sealed = createReceipt({ issueKey: 'FIN-1', approvedBy: 'user-1', facts: BASE });
  const receipt = addApprover(sealed, { accountId: 'user-2' });
  const ledger = appendReceipt(null, receipt);
  assert.equal(verdictFor(ledger, BASE).verdict, 'VALID');
  assert.equal(verdictFor(ledger, { ...BASE, dueDate: '2026-12-23' }).verdict, 'DRIFTED');
  const voided = verdictFor(ledger, { ...BASE, vendor: 'Other' });
  assert.equal(voided.verdict, 'VOID');
  assert.match(voided.summary, /Approval void/);
});

test('risk queue: void outranks drift, money and age raise score, order deterministic', () => {
  const now = '2026-12-20T00:00:00Z';
  const entries = [
    { issueKey: 'FIN-2', verdict: 'DRIFTED', amount: 999999, approvedAt: '2026-12-01T00:00:00Z' },
    { issueKey: 'FIN-1', verdict: 'VOID', amount: 500, approvedAt: '2026-12-19T00:00:00Z' },
    { issueKey: 'FIN-3', verdict: 'VOID', amount: 50000, approvedAt: '2026-12-01T00:00:00Z' },
    { issueKey: 'FIN-4', verdict: 'VALID', amount: 50000, approvedAt: '2026-12-01T00:00:00Z' },
  ];
  const ranked = rankQueue(entries, now);
  assert.equal(ranked[0].issueKey, 'FIN-3');
  assert.equal(ranked[ranked.length - 1].riskScore, 0);
  assert.ok(riskScore({ verdict: 'VOID', amount: 100, approvedAt: '2026-12-19T00:00:00Z', now }) > 0);
  assert.equal(riskScore({ verdict: 'VALID', amount: 100, approvedAt: '2026-12-19T00:00:00Z', now }), 0);
});
