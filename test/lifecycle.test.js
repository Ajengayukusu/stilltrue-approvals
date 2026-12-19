import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createService,
  normaliseThresholds,
  validateThresholds,
  validatorDecision,
} from '../src/lib/service.js';
import {
  addApprover,
  appendReceipt,
  createReceipt,
  requiredApprovalsFor,
  verdictFor,
  verifyChain,
} from '../src/engine/index.js';

// Quorum-sealed, expiring, hash-chained approvals: the lifecycle upgrade.
// Amounts decide the quorum: 10,000+ needs two distinct approvers,
// 100,000+ needs three. Seals expire (default 90 days, admin setting
// 1 to 730). Receipts hash-chain onto the previous receipt.

function fakeWorld({ amount = 12500, admin = true } = {}) {
  const issues = {
    'FIN-1': {
      id: '10001',
      key: 'FIN-1',
      fields: {
        summary: 'Pay invoice for laptops',
        description: null,
        duedate: '2026-12-20',
        assignee: { accountId: 'user-1' },
        priority: { name: 'High' },
        labels: ['finance'],
        status: { name: 'Approved' },
        customfield_10001: amount,
        customfield_10002: 'Acme Supplies',
      },
    },
  };
  const comments = [];
  const ledgers = new Map();
  let config = null;
  let clock = '2026-12-12T10:00:00.000Z';
  let currentName = 'Approver One';
  const jira = {
    async getIssue(key) {
      if (!issues[key]) throw new Error('not found');
      return structuredClone(issues[key]);
    },
    async listFields() {
      return [
        { id: 'customfield_10001', name: 'Amount', custom: true, schema: { type: 'number' } },
        { id: 'customfield_10002', name: 'Vendor', custom: true, schema: { type: 'string' } },
      ];
    },
    async addComment(key, text) {
      comments.push({ key, text });
      return {};
    },
    async getMyself() {
      return { displayName: currentName };
    },
    async canEditIssue() {
      return true;
    },
    async canAdminister() {
      return admin;
    },
  };
  const store = {
    async getLedger(key) {
      return ledgers.get(key) || null;
    },
    async setLedger(key, ledger) {
      ledgers.set(key, structuredClone(ledger));
    },
    async deleteLedger(key) {
      ledgers.delete(key);
    },
    async listIssueKeys() {
      return [...ledgers.keys()];
    },
    async getConfig() {
      return config;
    },
    async setConfig(next) {
      config = structuredClone(next);
    },
  };
  const service = createService({ jira, store, now: () => clock });
  return {
    issues,
    comments,
    ledgers,
    service,
    setClock(iso) {
      clock = iso;
    },
    setName(name) {
      currentName = name;
    },
  };
}

test('quorum tiers are deterministic at the boundaries', () => {
  assert.equal(requiredApprovalsFor(null), 1);
  assert.equal(requiredApprovalsFor(0), 1);
  assert.equal(requiredApprovalsFor(9999.99), 1);
  assert.equal(requiredApprovalsFor(10000), 2);
  assert.equal(requiredApprovalsFor(99999), 2);
  assert.equal(requiredApprovalsFor(100000), 3);
  assert.equal(requiredApprovalsFor(5000000), 3);
  // Amount stated only in the summary still sets the tier.
  const receipt = createReceipt({
    issueKey: 'FIN-9',
    approvedBy: 'user-1',
    approvedAt: '2026-12-12T10:00:00.000Z',
    facts: { summary: 'Renew contract for 48,000 annual' },
  });
  assert.equal(receipt.requiredApprovals, 2);
});

test('first seal collects, second distinct approver completes the same receipt', async () => {
  const { service, ledgers } = fakeWorld({ amount: 12500 });
  const first = await service.approve('FIN-1', 'user-1');
  assert.equal(first.verdict, 'COLLECTING');
  assert.deepEqual(
    { approved: first.quorum.approved, required: first.quorum.required },
    { approved: 1, required: 2 },
  );
  assert.match(first.explanation, /1 of 2 approvals/);
  assert.equal(first.chainValid, true);
  assert.ok(first.expiresAt > first.receipt.approvedAt);

  const second = await service.approve('FIN-1', 'user-2');
  assert.equal(second.verdict, 'VALID');
  assert.equal(second.receipt.id, first.receipt.id); // same receipt, not a new one
  assert.equal(second.history.length, 1);
  assert.deepEqual(
    second.receipt.approvers.map((a) => a.accountId),
    ['user-1', 'user-2'],
  );
  assert.equal(verifyChain(ledgers.get('id:10001')).valid, true);
});

test('the same person cannot count twice toward a quorum', async () => {
  const { service } = fakeWorld({ amount: 12500 });
  await service.approve('FIN-1', 'user-1');
  await assert.rejects(
    () => service.approve('FIN-1', 'user-1'),
    /already approved these facts \(1 of 2 approvals\).*different approver/i,
  );
  assert.equal((await service.checkApproval('FIN-1')).verdict, 'COLLECTING');
});

test('three approvers for 100,000 or more, collecting until the third', async () => {
  const { service } = fakeWorld({ amount: 250000 });
  assert.equal((await service.approve('FIN-1', 'user-1')).verdict, 'COLLECTING');
  const two = await service.approve('FIN-1', 'user-2');
  assert.equal(two.verdict, 'COLLECTING');
  assert.equal(two.quorum.approved, 2);
  assert.equal(two.quorum.required, 3);
  assert.equal((await service.approve('FIN-1', 'user-3')).verdict, 'VALID');
});

test('small amounts still seal with one approver', async () => {
  const { service } = fakeWorld({ amount: 8500 });
  const sealed = await service.approve('FIN-1', 'user-1');
  assert.equal(sealed.verdict, 'VALID');
  assert.equal(sealed.quorum.required, 1);
});

test('material change while collecting voids instead of collecting', async () => {
  const { issues, service } = fakeWorld({ amount: 12500 });
  await service.approve('FIN-1', 'user-1');
  issues['FIN-1'].fields.customfield_10002 = 'Other Vendor';
  assert.equal((await service.checkApproval('FIN-1')).verdict, 'VOID');
});

test('expiry: seal expires after the configured period, renewal re-seals', async () => {
  const { service, setClock } = fakeWorld({ amount: 8500 });
  const sealed = await service.approve('FIN-1', 'user-1');
  assert.equal(sealed.verdict, 'VALID');
  assert.equal(sealed.expiresAt, '2027-03-12T10:00:00.000Z'); // 90 days
  setClock('2027-03-13T10:00:00.000Z');
  const expired = await service.checkApproval('FIN-1');
  assert.equal(expired.verdict, 'EXPIRED');
  assert.match(expired.explanation, /expired on 2027-03-12/);
  const renewed = await service.approve('FIN-1', 'user-1');
  assert.equal(renewed.verdict, 'VALID');
  assert.equal(renewed.history.length, 2);
  assert.equal(renewed.history[0].status, 'SUPERSEDED');
  assert.equal(renewed.chainValid, true);
});

test('VOID wins over expiry when facts also changed materially', async () => {
  const { issues, service, setClock } = fakeWorld({ amount: 8500 });
  await service.approve('FIN-1', 'user-1');
  issues['FIN-1'].fields.customfield_10001 = 20000;
  setClock('2027-06-01T10:00:00.000Z');
  assert.equal((await service.checkApproval('FIN-1')).verdict, 'VOID');
});

test('expired notification comments once per receipt via the scan path', async () => {
  const { comments, service, setClock } = fakeWorld({ amount: 8500 });
  await service.approve('FIN-1', 'user-1');
  assert.equal((await service.notifyIfVoid('FIN-1')).notified, false);
  setClock('2027-04-01T10:00:00.000Z');
  const first = await service.scanAll();
  assert.equal(first.notified, 1);
  assert.match(comments[0].text, /EXPIRED/);
  const second = await service.scanAll();
  assert.equal(second.notified, 0);
  assert.equal(comments.length, 1);
});

test('hash chain verifies across receipts and detects tampering', async () => {
  const { issues, ledgers, service } = fakeWorld({ amount: 8500 });
  await service.approve('FIN-1', 'user-1');
  issues['FIN-1'].fields.customfield_10001 = 9000; // drift-sized, re-seal anyway
  await service.approve('FIN-1', 'user-2');
  const ledger = ledgers.get('id:10001');
  assert.equal(ledger.receipts.length, 2);
  assert.equal(ledger.receipts[0].prevChainHash, null);
  assert.equal(ledger.receipts[1].prevChainHash, ledger.receipts[0].chainHash);
  assert.deepEqual(verifyChain(ledger), { valid: true, brokenAt: null, brokenReceiptId: null });

  // Editing a sealed approver breaks the chain at that receipt.
  const tampered = structuredClone(ledger);
  tampered.receipts[0].approvers[0].accountId = 'attacker';
  const broken = verifyChain(tampered);
  assert.equal(broken.valid, false);
  assert.equal(broken.brokenAt, 0);

  // Removing the first receipt breaks the second receipt's link.
  const removed = { ...ledger, receipts: [ledger.receipts[1]] };
  assert.equal(verifyChain(removed).valid, false);
  assert.equal(verifyChain(removed).brokenAt, 0);
});

test('adding an approver keeps the chain valid and rejects duplicates in the engine', () => {
  const receipt = createReceipt({
    issueKey: 'FIN-1',
    approvedBy: 'user-1',
    approvedAt: '2026-12-12T10:00:00.000Z',
    facts: { summary: 'Pay', amount: 50000 },
  });
  const joined = addApprover(receipt, { accountId: 'user-2', name: 'Two', at: '2026-12-12T11:00:00.000Z' });
  const ledger = appendReceipt(null, joined);
  assert.equal(verifyChain(ledger).valid, true);
  assert.throws(() => addApprover(joined, { accountId: 'user-2' }), /already approved/);
});

test('legacy receipt without quorum, expiry, or chain stays readable and honest', async () => {
  const { ledgers, service } = fakeWorld({ amount: 12500 });
  const legacy = createReceipt({
    issueKey: 'FIN-1',
    issueId: '10001',
    approvedBy: 'user-1',
    approvedByName: 'Approver One',
    approvedAt: '2026-12-12T09:00:00.000Z',
    facts: {
      summary: 'Pay invoice for laptops',
      amount: 12500,
      vendor: 'Acme Supplies',
      dueDate: '2026-12-20',
      assignee: 'user-1',
      priority: 'High',
      labels: ['finance'],
    },
  });
  delete legacy.approvers;
  delete legacy.requiredApprovals;
  delete legacy.expiresAt;
  delete legacy.chainHash;
  delete legacy.prevChainHash;
  ledgers.set('id:10001', { issueKey: 'FIN-1', issueId: '10001', receipts: [legacy], events: [] });
  const checked = await service.checkApproval('FIN-1');
  assert.equal(checked.verdict, 'VALID'); // single-approver rules, no retroactive quorum or expiry
  assert.equal(checked.chainValid, null); // not chained, never claimed valid
  assert.equal(checked.quorum.required, 1);
  assert.equal(checked.expiresAt, null);
  assert.deepEqual(verifyChain(ledgers.get('id:10001')).valid, null);
  // A second approver sealing the identical facts joins the legacy
  // receipt; it stays under its original single-approver rules and its
  // chain status stays honestly not recorded, never manufactured.
  const resealed = await service.approve('FIN-1', 'user-2');
  assert.equal(resealed.verdict, 'VALID');
  assert.equal(resealed.quorum.approved, 2);
  assert.equal(resealed.chainValid, null);
  assert.equal(verifyChain(ledgers.get('id:10001')).brokenAt, null);
});

test('validator blocks VOID, EXPIRED, and COLLECTING with reasons; passes the rest', () => {
  for (const verdict of ['NONE', 'VALID', 'DRIFTED']) {
    assert.deepEqual(validatorDecision({ verdict }), { result: true });
  }
  const collecting = validatorDecision({
    verdict: 'COLLECTING',
    quorum: { approved: 1, required: 2 },
    explanation: 'Collecting approvals: 1 of 2 approvals sealed.',
  });
  assert.equal(collecting.result, false);
  assert.match(collecting.errorMessage, /collecting approvals \(1 of 2/);
  const expired = validatorDecision({
    verdict: 'EXPIRED',
    explanation: 'Approval expired on 2027-03-12.',
  });
  assert.equal(expired.result, false);
  assert.match(expired.errorMessage, /expired/);
  const voided = validatorDecision({ verdict: 'VOID', explanation: 'Approval void: amount changed.' });
  assert.equal(voided.result, false);
  assert.match(voided.errorMessage, /void/);
});

test('expiry settings validate 1 to 730 and apply to new seals only', async () => {
  assert.equal(normaliseThresholds({ expiryDays: 30 }).expiryDays, 30);
  assert.equal(normaliseThresholds({ expiryDays: 9999 }).expiryDays, 90);
  assert.equal(normaliseThresholds(null).expiryDays, 90);
  assert.throws(
    () => validateThresholds({ amountPercent: 5, amountAbsolute: 1000, dueDateDays: 7, expiryDays: 0 }),
    /Approval expiry \(days\) must be a number between 1 and 730/,
  );
  assert.throws(
    () => validateThresholds({ amountPercent: 5, amountAbsolute: 1000, dueDateDays: 7, expiryDays: 731 }),
    /Approval expiry/,
  );
  // Omitting expiryDays keeps the default (settings saved before expiry).
  assert.equal(
    validateThresholds({ amountPercent: 5, amountAbsolute: 1000, dueDateDays: 7 }).expiryDays,
    90,
  );

  const { service, setClock } = fakeWorld({ amount: 8500 });
  const before = await service.approve('FIN-1', 'user-1');
  await service.updateSettings(
    { amountPercent: 5, amountAbsolute: 1000, dueDateDays: 7, expiryDays: 1 },
    'admin-1',
  );
  setClock('2026-12-20T10:00:00.000Z'); // 8 days later: old seal still inside its 90 days
  assert.equal((await service.checkApproval('FIN-1')).verdict, 'VALID');
  assert.equal(before.expiresAt, '2027-03-12T10:00:00.000Z');
  setClock('2027-03-13T10:00:00.000Z'); // past the original 90-day expiry
  assert.equal((await service.checkApproval('FIN-1')).verdict, 'EXPIRED');
  const resealed = await service.approve('FIN-1', 'user-1');
  assert.equal(resealed.expiresAt, '2027-03-14T10:00:00.000Z'); // renewal uses the 1-day setting
});

test('register totals and queue include collecting and expired', async () => {
  const collecting = fakeWorld({ amount: 12500 });
  await collecting.service.approve('FIN-1', 'user-1');
  let register = await collecting.service.getRegister(null);
  assert.equal(register.totals.collecting, 1);
  assert.equal(register.totals.expired, 0);
  assert.equal(register.queue.length, 1);
  assert.equal(register.queue[0].verdict, 'COLLECTING');
  assert.equal(register.queue[0].quorum.required, 2);

  const expiring = fakeWorld({ amount: 8500 });
  await expiring.service.approve('FIN-1', 'user-1');
  expiring.setClock('2027-05-01T10:00:00.000Z');
  register = await expiring.service.getRegister(null);
  assert.equal(register.totals.expired, 1);
  assert.equal(register.queue[0].verdict, 'EXPIRED');
  assert.ok(register.queue[0].riskScore > 0);
});

test('explain and check expose quorum, expiry, and chain for the agent', async () => {
  const { service } = fakeWorld({ amount: 12500 });
  await service.approve('FIN-1', 'user-1');
  const explained = await service.explainDrift('FIN-1');
  assert.equal(explained.verdict, 'COLLECTING');
  assert.equal(explained.quorum.approved, 1);
  assert.equal(explained.quorum.required, 2);
  assert.equal(explained.approvers.length, 1);
  assert.ok(explained.expiresAt);
  assert.equal(explained.chainValid, true);
});

test('verdictFor precedence: VOID over EXPIRED over COLLECTING over DRIFTED', () => {
  const receipt = createReceipt({
    issueKey: 'FIN-1',
    approvedBy: 'user-1',
    approvedAt: '2026-12-12T10:00:00.000Z',
    facts: { summary: 'Pay', amount: 50000, dueDate: '2026-12-20' },
    expiryDays: 1,
  });
  const ledger = appendReceipt(null, receipt);
  const facts = { summary: 'Pay', amount: 50000, dueDate: '2026-12-20' };
  assert.equal(verdictFor(ledger, facts, null, '2026-12-12T12:00:00.000Z').verdict, 'COLLECTING');
  assert.equal(
    verdictFor(ledger, { ...facts, dueDate: '2026-12-22' }, null, '2026-12-12T12:00:00.000Z').verdict,
    'COLLECTING',
  );
  assert.equal(verdictFor(ledger, facts, null, '2026-12-20T10:00:00.000Z').verdict, 'EXPIRED');
  assert.equal(
    verdictFor(ledger, { ...facts, amount: 90000 }, null, '2026-12-20T10:00:00.000Z').verdict,
    'VOID',
  );
});

test('extra approver joins a complete approval; re-sealing identical facts never downgrades it', async () => {
  const { service } = fakeWorld({ amount: 12500 });
  await service.approve('FIN-1', 'user-1');
  const complete = await service.approve('FIN-1', 'user-2');
  assert.equal(complete.verdict, 'VALID');
  await assert.rejects(() => service.approve('FIN-1', 'user-1'), /already approved these facts/);
  const joined = await service.approve('FIN-1', 'user-3');
  assert.equal(joined.verdict, 'VALID');
  assert.equal(joined.receipt.id, complete.receipt.id);
  assert.equal(joined.quorum.approved, 3);
  assert.equal(joined.chainValid, true);
});
