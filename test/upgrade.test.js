import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createService,
  normaliseThresholds,
  validateThresholds,
  storageKeyFor,
} from '../src/lib/service.js';
import { appendReceipt, createReceipt } from '../src/engine/index.js';

// Fakes for the upgrade behaviours: segregation of duties, configurable
// thresholds, issue-ID ledgers with legacy migration, scheduled scan.
function fakeWorld({ admin = true } = {}) {
  const issues = {
    'FIN-1': {
      id: '10001',
      key: 'FIN-1',
      fields: {
        summary: 'Pay invoice 1042 — 12,500 for laptops',
        description: null,
        duedate: '2026-12-20',
        assignee: { accountId: 'user-1' },
        priority: { name: 'High' },
        labels: ['finance'],
        status: { name: 'Approved' },
        customfield_10001: 12500,
        customfield_10002: 'Acme Supplies',
      },
    },
  };
  const comments = [];
  const ledgers = new Map();
  let config = null;
  let lastEditor = null;
  const jira = {
    async getIssue(key) {
      const issue = Object.values(issues).find((i) => i.key === key);
      if (!issue) throw new Error('not found');
      return structuredClone(issue);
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
      return { accountId: 'user-1', displayName: 'Approver One' };
    },
    async canEditIssue() {
      return true;
    },
    async canAdminister() {
      return admin;
    },
    async getLastEditor() {
      return lastEditor;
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
  const service = createService({ jira, store, now: () => '2026-12-12T10:00:00.000Z' });
  return {
    issues,
    comments,
    ledgers,
    service,
    setLastEditor(editor) {
      lastEditor = editor;
    },
  };
}

test('segregation: material editor cannot re-approve own change when another approver exists', async () => {
  const { issues, service, setLastEditor } = fakeWorld();
  await service.approve('FIN-1', 'user-1');
  issues['FIN-1'].fields.customfield_10001 = 15000;
  setLastEditor({ accountId: 'user-2', displayName: 'Editor Two' });
  assert.equal((await service.checkApproval('FIN-1', 'user-2')).segregation.blocked, true);
  await assert.rejects(() => service.approve('FIN-1', 'user-2'), /Segregation of duties/);
  // A different approver can re-seal; 15,000 needs two approvers, so the
  // re-seal collects until another distinct approver joins.
  const resealing = await service.approve('FIN-1', 'user-1');
  assert.equal(resealing.verdict, 'COLLECTING');
  const resealed = await service.approve('FIN-1', 'user-3');
  assert.equal(resealed.verdict, 'VALID');
});

test('segregation: solo approver can still re-seal own change (judge demo loop)', async () => {
  const { issues, service, setLastEditor } = fakeWorld();
  await service.approve('FIN-1', 'user-1');
  issues['FIN-1'].fields.customfield_10001 = 15000;
  setLastEditor({ accountId: 'user-1', displayName: 'Approver One' });
  assert.equal((await service.checkApproval('FIN-1', 'user-1')).segregation.blocked, false);
  // The solo approver may re-seal, but 15,000 needs two distinct
  // approvers, so the new receipt collects until someone else joins.
  assert.equal((await service.approve('FIN-1', 'user-1')).verdict, 'COLLECTING');
});

test('segregation: unknown editor never blocks on a guess', async () => {
  const { issues, service } = fakeWorld();
  await service.approve('FIN-1', 'user-1');
  issues['FIN-1'].fields.customfield_10001 = 15000;
  assert.equal((await service.checkApproval('FIN-1', 'user-2')).segregation.lastEditor, null);
  assert.equal((await service.approve('FIN-1', 'user-2')).verdict, 'COLLECTING');
});

test('segregation fallback: editor recorded by trigger is used without changelog', async () => {
  const { issues, service } = fakeWorld();
  // Remove changelog source by rebuilding without getLastEditor effect:
  // recorded editor is stored after sealing, then facts change.
  await service.approve('FIN-1', 'user-1');
  await service.recordEditor('FIN-1', '10001', { accountId: 'user-2', displayName: 'Editor Two' });
  issues['FIN-1'].fields.customfield_10001 = 15000;
  // now() is fixed at seal time in this fake, so recorded.at equals
  // approvedAt and must NOT count as after approval.
  const checked = await service.checkApproval('FIN-1', 'user-2');
  assert.equal(checked.segregation.blocked, false);
});

test('thresholds: defaults unchanged, validation rejects out-of-range values', () => {
  assert.deepEqual(normaliseThresholds(null), {
    amountPercent: 5,
    amountAbsolute: 1000,
    dueDateDays: 7,
    textSimilarity: 0.85,
    expiryDays: 90,
  });
  assert.deepEqual(
    validateThresholds({ amountPercent: 10, amountAbsolute: 500, dueDateDays: 14.6 }),
    { amountPercent: 10, amountAbsolute: 500, dueDateDays: 15, expiryDays: 90 },
  );
  assert.throws(
    () => validateThresholds({ amountPercent: 0, amountAbsolute: 500, dueDateDays: 7 }),
    /Amount percent/,
  );
  assert.throws(
    () => validateThresholds({ amountPercent: 5, amountAbsolute: -1, dueDateDays: 7 }),
    /Amount absolute/,
  );
  assert.throws(
    () => validateThresholds({ amountPercent: 5, amountAbsolute: 500, dueDateDays: 999 }),
    /Due date/,
  );
});

test('settings: admin thresholds change verdicts, non-admin is refused', async () => {
  const { issues, service } = fakeWorld();
  await service.approve('FIN-1', 'user-1');
  await service.approve('FIN-1', 'user-2'); // complete the two-approver quorum
  issues['FIN-1'].fields.customfield_10001 = 13500; // +8%, +1000: VOID by default
  assert.equal((await service.checkApproval('FIN-1')).verdict, 'VOID');
  const saved = await service.updateSettings(
    { amountPercent: 10, amountAbsolute: 2000, dueDateDays: 7 },
    'admin-1',
  );
  assert.equal(saved.thresholds.amountPercent, 10);
  assert.equal((await service.checkApproval('FIN-1')).verdict, 'DRIFTED');
  assert.equal((await service.getRegister(null)).settings.thresholds.amountAbsolute, 2000);

  const denied = fakeWorld({ admin: false });
  await assert.rejects(
    () => denied.service.updateSettings({ amountPercent: 10, amountAbsolute: 1, dueDateDays: 1 }, 'user-9'),
    /administrator/,
  );
});

test('ledger keyed by issue ID: audit trail follows a project move', async () => {
  const { issues, ledgers, service } = fakeWorld();
  await service.approve('FIN-1', 'user-1');
  await service.approve('FIN-1', 'user-2'); // complete the two-approver quorum
  assert.ok(ledgers.has('id:10001'));
  assert.ok(!ledgers.has('FIN-1'));
  // Issue moves to another project: same ID, new key.
  issues['FIN-1'].key = 'OPS-77';
  const checked = await service.checkApproval('OPS-77');
  assert.equal(checked.verdict, 'VALID');
  assert.equal(checked.history.length, 1);
  const register = await service.getRegister('OPS');
  assert.equal(register.totals.sealed, 1);
  assert.equal((await service.getRegister('FIN')).totals.sealed, 0);
});

test('legacy issue-key ledger migrates to issue-ID key on first touch', async () => {
  const { ledgers, service } = fakeWorld();
  const receipt = createReceipt({
    issueKey: 'FIN-1',
    issueId: '10001',
    approvedBy: 'user-1',
    approvedAt: '2026-12-12T09:00:00.000Z',
    facts: {
      summary: 'Pay invoice 1042 — 12,500 for laptops',
      amount: 12500,
      vendor: 'Acme Supplies',
      dueDate: '2026-12-20',
      assignee: 'user-1',
      priority: 'High',
      labels: ['finance'],
    },
  });
  // Simulate a receipt sealed before quorum, expiry, and chaining.
  delete receipt.approvers;
  delete receipt.requiredApprovals;
  delete receipt.expiresAt;
  delete receipt.chainHash;
  delete receipt.prevChainHash;
  ledgers.set('FIN-1', { issueKey: 'FIN-1', receipts: [receipt], events: [] });
  const checked = await service.checkApproval('FIN-1');
  assert.equal(checked.verdict, 'VALID');
  assert.ok(ledgers.has('id:10001'));
  assert.ok(!ledgers.has('FIN-1'));
  // Register de-duplicates migrated ledgers.
  assert.equal((await service.getRegister(null)).totals.sealed, 1);
});

test('appendReceipt preserves notification state and issue ID', () => {
  const first = createReceipt({
    issueKey: 'FIN-1',
    issueId: '10001',
    approvedBy: 'user-1',
    approvedAt: '2026-12-12T09:00:00.000Z',
    facts: { summary: 'A' },
  });
  const ledger = { issueKey: 'FIN-1', issueId: '10001', receipts: [first], events: [], lastNotifiedVoid: 'abc' };
  const second = createReceipt({
    issueKey: 'OPS-77',
    issueId: '10001',
    approvedBy: 'user-2',
    approvedAt: '2026-12-12T10:00:00.000Z',
    facts: { summary: 'B' },
  });
  const next = appendReceipt(ledger, second);
  assert.equal(next.lastNotifiedVoid, 'abc');
  assert.equal(next.issueId, '10001');
  assert.equal(next.issueKey, 'OPS-77');
  assert.equal(next.receipts[0].status, 'SUPERSEDED');
});

test('scheduled scan notifies once per void state and isolates errors', async () => {
  const { issues, comments, ledgers, service } = fakeWorld();
  await service.approve('FIN-1', 'user-1');
  issues['FIN-1'].fields.customfield_10001 = 15000;
  // A second ledger whose issue no longer exists must not fail the scan.
  ledgers.set('id:99999', {
    issueKey: 'GONE-1',
    issueId: '99999',
    receipts: [
      createReceipt({
        issueKey: 'GONE-1',
        issueId: '99999',
        approvedBy: 'user-1',
        approvedAt: '2026-12-12T09:00:00.000Z',
        facts: { summary: 'Gone' },
      }),
    ],
    events: [],
  });
  const first = await service.scanAll();
  assert.equal(first.scanned, 2);
  assert.equal(first.notified, 1);
  assert.equal(comments.length, 1);
  const second = await service.scanAll();
  assert.equal(second.notified, 0);
  assert.equal(comments.length, 1);
});

test('storageKeyFor prefers issue ID and falls back to key', () => {
  assert.equal(storageKeyFor('10001', 'FIN-1'), 'id:10001');
  assert.equal(storageKeyFor(null, 'FIN-1'), 'FIN-1');
});
