import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createService, discoverFieldMap } from '../src/lib/service.js';
import { optionalProjectKey, requireIssueKey } from '../src/lib/validate.js';

function fakeWorld() {
  const issues = {
    'FIN-1': {
      id: '10001',
      key: 'FIN-1',
      fields: {
        summary: 'Pay invoice 1042 — 12,500 for laptops',
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ten laptops.' }] }] },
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
  let created = 0;
  const jira = {
    async getIssue(key) {
      if (!issues[key]) throw new Error('not found');
      return structuredClone(issues[key]);
    },
    async listFields() {
      return [
        { id: 'customfield_10001', name: 'Amount', custom: true, schema: { type: 'number' } },
        { id: 'customfield_10002', name: 'Vendor', custom: true, schema: { type: 'string' } },
        { id: 'summary', name: 'Summary', custom: false, schema: { type: 'string' } },
      ];
    },
    async addComment(key, text) {
      comments.push({ key, text });
      return {};
    },
    async createIssue({ projectKey, summary, description, labels }) {
      created += 1;
      const key = `${projectKey}-${100 + created}`;
      issues[key] = {
        id: String(20000 + created),
        key,
        fields: {
          summary,
          description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: description }] }] },
          labels,
          status: { name: 'To Do' },
        },
      };
      return { key, id: issues[key].id };
    },
    async listProjects() {
      return [{ key: 'FIN', name: 'Finance' }];
    },
    async getMyself() {
      return { accountId: 'user-1', displayName: 'Ajeng Wardani' };
    },
    async canEditIssue() {
      return true;
    },
    async searchDemoIssues(projectKey) {
      return Object.values(issues)
        .filter(
          (issue) =>
            issue.key.startsWith(`${projectKey}-`) &&
            (issue.fields.labels || []).includes('stilltrue-demo'),
        )
        .map((issue) => ({ key: issue.key, summary: issue.fields.summary }));
    },
  };
  const store = {
    async getLedger(key) {
      return ledgers.get(key) || null;
    },
    async setLedger(key, ledger) {
      ledgers.set(key, structuredClone(ledger));
    },
    async listIssueKeys() {
      return [...ledgers.keys()];
    },
    async getConfig() {
      return config;
    },
    async setConfig(next) {
      config = next;
    },
  };
  const service = createService({ jira, store, now: () => '2026-12-12T10:00:00.000Z' });
  return { issues, comments, ledgers, service, jira };
}

test('discoverFieldMap matches amount/vendor custom fields by name and type', () => {
  assert.deepEqual(
    discoverFieldMap([
      { id: 'customfield_1', name: 'Total cost', custom: true, schema: { type: 'number' } },
      { id: 'customfield_2', name: 'Supplier', custom: true, schema: { type: 'option' } },
      { id: 'customfield_3', name: 'Amount note', custom: true, schema: { type: 'string' } },
    ]),
    { amount: 'customfield_1', vendor: 'customfield_2' },
  );
});

test('approve seals, edit voids, queue lists it, re-approve restores VALID', async () => {
  const { issues, service } = fakeWorld();
  assert.equal((await service.checkApproval('FIN-1')).verdict, 'NONE');
  // 12,500 needs two distinct approvers: first seal collects, second completes.
  const collecting = await service.approve('FIN-1', 'user-1');
  assert.equal(collecting.verdict, 'COLLECTING');
  const sealed = await service.approve('FIN-1', 'user-2');
  assert.equal(sealed.verdict, 'VALID');
  assert.equal(sealed.receipt.id, collecting.receipt.id);
  assert.ok(sealed.receipt.seal.includes('…'));

  issues['FIN-1'].fields.customfield_10001 = 15000; // +20%
  const voided = await service.checkApproval('FIN-1');
  assert.equal(voided.verdict, 'VOID');
  assert.match(voided.explanation, /Amount changed 12500 → 15000/);

  const queue = await service.listQueue('FIN');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].issueKey, 'FIN-1');
  assert.equal((await service.listQueue('OPS')).length, 0);

  // Re-sealing 15,000 starts a new receipt that also needs two approvers.
  const resealing = await service.approve('FIN-1', 'user-2');
  assert.equal(resealing.verdict, 'COLLECTING');
  const resealed = await service.approve('FIN-1', 'user-1');
  assert.equal(resealed.verdict, 'VALID');
  assert.equal(resealed.history.length, 2);
  assert.equal(resealed.history[0].status, 'SUPERSEDED');
});

test('requestReapproval comments only when void or drifted', async () => {
  const { issues, comments, service } = fakeWorld();
  await assert.rejects(() => service.requestReapproval('FIN-1', 'user-1'), /no sealed approval/);
  await service.approve('FIN-1', 'user-1');
  await service.approve('FIN-1', 'user-2'); // complete the two-approver quorum
  const valid = await service.requestReapproval('FIN-1', 'user-1');
  assert.equal(valid.commented, false);
  assert.equal(comments.length, 0);
  issues['FIN-1'].fields.customfield_10002 = 'Other Vendor';
  const requested = await service.requestReapproval('FIN-1', 'user-1', 'Please re-check.');
  assert.equal(requested.commented, true);
  assert.match(comments[0].text, /VOID/);
  assert.match(comments[0].text, /Please re-check/);
});

test('notifyIfVoid comments once per void state', async () => {
  const { issues, comments, service } = fakeWorld();
  assert.equal((await service.notifyIfVoid('FIN-1')).notified, false);
  await service.approve('FIN-1', 'user-1');
  assert.equal((await service.notifyIfVoid('FIN-1')).notified, false);
  issues['FIN-1'].fields.duedate = '2027-02-01';
  assert.equal((await service.notifyIfVoid('FIN-1')).notified, true);
  assert.equal((await service.notifyIfVoid('FIN-1')).notified, false);
  assert.equal(comments.length, 1);
  issues['FIN-1'].fields.duedate = '2027-03-01'; // a new void state notifies again
  assert.equal((await service.notifyIfVoid('FIN-1')).notified, true);
  assert.equal(comments.length, 2);
});

test('seedDemo creates labelled issues and seals the first', async () => {
  const { issues, service } = fakeWorld();
  const seeded = await service.seedDemo(null, 'user-1');
  assert.equal(seeded.projectKey, 'FIN');
  assert.equal(seeded.created.length, 3);
  assert.match(issues[seeded.created[0]].fields.summary, /\[StillTrue demo\]/);
  assert.equal(seeded.verdict, 'VALID');
  issues[seeded.sealedIssue].fields.summary = '[StillTrue demo] Pay invoice 1042 — 15,000 for office laptops';
  assert.equal((await service.checkApproval(seeded.sealedIssue)).verdict, 'VOID');
});

test('input validation rejects malformed keys, accepts context fallback', () => {
  assert.equal(requireIssueKey(' fin-12 '), 'FIN-12');
  assert.equal(requireIssueKey(undefined, 'FIN-9'), 'FIN-9');
  assert.throws(() => requireIssueKey('not a key'), /valid Jira issue key/);
  assert.throws(() => requireIssueKey('FIN'), /valid Jira issue key/);
  assert.equal(optionalProjectKey('fin'), 'FIN');
  assert.equal(optionalProjectKey(''), null);
  assert.throws(() => optionalProjectKey('F!N'), /Project key/);
});


test('seal records the approver display name, not only the account id', async () => {
  const { service } = fakeWorld();
  const sealed = await service.approve('FIN-1', 'user-1');
  assert.equal(sealed.receipt.approvedByName, 'Ajeng Wardani');
  assert.equal(sealed.amountAtRisk, 12500);
});

test('sealing without edit permission is refused with a readable reason', async () => {
  const { service } = fakeWorld();
  // Rebuild a service whose Jira denies edit permission.
  const { createService } = await import('../src/lib/service.js');
  const denied = createService({
    jira: {
      async canEditIssue() { return false; },
      async getIssue() { throw new Error('must not be reached'); },
      async listFields() { return []; },
    },
    store: {
      async getLedger() { return null; },
      async setLedger() {},
      async listIssueKeys() { return []; },
      async getConfig() { return null; },
      async setConfig() {},
    },
  });
  await assert.rejects(() => denied.approve('FIN-1', 'user-9'), /edit permission/);
  assert.ok(service);
});

test('seedDemo is idempotent and register totals count every sealed approval', async () => {
  const { service } = fakeWorld();
  const first = await service.seedDemo(null, 'user-1');
  const second = await service.seedDemo(null, 'user-1');
  assert.equal(first.created.length, 3);
  assert.equal(second.created.length, 0);
  assert.equal(second.reused.length, 3);
  assert.deepEqual(second.issues, first.issues);
  assert.match(second.nextStep, /edit the amount/);
  const register = await service.getRegister(null);
  assert.deepEqual(register.totals, { sealed: 1, valid: 1, void: 0, drifted: 0, collecting: 0, expired: 0 });
  assert.equal(register.queue.length, 0);
});

test('queue orders by amount at risk from the summary when no amount field exists', async () => {
  const { issues, service } = fakeWorld();
  const seeded = await service.seedDemo(null, 'user-1');
  // Seal the 48,000 contract too, then void both by editing summaries.
  await service.approve(seeded.issues[1], 'user-1');
  issues[seeded.issues[0]].fields.summary =
    '[StillTrue demo] Pay invoice 1042 — 15,000 for office laptops';
  issues[seeded.issues[1]].fields.summary =
    '[StillTrue demo] Renew vendor contract — 60,000 annual';
  const queue = await service.listQueue(null);
  assert.equal(queue.length, 2);
  assert.equal(queue[0].issueKey, seeded.issues[1]);
  assert.equal(queue[0].amountAtRisk, 48000);
});


test('seedDemo reuses an existing 48,000 demo issue and creates only the missing ones', async () => {
  const { issues, service } = fakeWorld();
  issues['FIN-7'] = {
    id: '10007',
    key: 'FIN-7',
    fields: {
      summary: '[StillTrue demo] Renew vendor contract — 48,000 annual',
      labels: ['stilltrue-demo', 'legal'],
      status: { name: 'To Do' },
    },
  };
  const seeded = await service.seedDemo(null, 'user-1');
  assert.equal(seeded.issues[1], 'FIN-7');
  assert.deepEqual(seeded.reused, ['FIN-7']);
  assert.equal(seeded.created.length, 2);
  assert.match(issues[seeded.issues[0]].fields.summary, /8,500/);
  assert.equal(seeded.verdict, 'VALID');
  const again = await service.seedDemo(null, 'user-1');
  assert.equal(again.created.length, 0);
  assert.equal(again.reused.length, 3);
  assert.deepEqual(again.issues, seeded.issues);
});

test('seedDemo refuses to create blindly when existing demo issues cannot be checked', async () => {
  const { issues, jira, service } = fakeWorld();
  jira.searchDemoIssues = async () => { throw new Error('search unavailable'); };
  await assert.rejects(() => service.seedDemo(null, 'user-1'), /none were created/);
  assert.deepEqual(Object.keys(issues), ['FIN-1']);
});
