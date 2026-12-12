import {
  activeReceipt,
  numbersIn,
  appendEvent,
  appendReceipt,
  createReceipt,
  factsFromIssue,
  fingerprintFacts,
  rankQueue,
  shortFingerprint,
  verdictFor,
} from '../engine/index.js';

// Application service shared by the resolver (UI), the Rovo agent/MCP
// actions, the issue-updated trigger, and the workflow validator. One
// implementation, four surfaces. Dependencies are injected so the whole
// service is unit-testable with fakes; Forge adapters live in forge.js.
//
// jira:  { getIssue(key), listFields(), addComment(key, text), createIssue(fields), listProjects() }
// store: { getLedger(issueKey), setLedger(issueKey, ledger), listIssueKeys(), getConfig(), setConfig(cfg) }

const AMOUNT_FIELD = /amount|total|cost|price|budget|value/i;
const VENDOR_FIELD = /vendor|supplier|payee|beneficiary/i;

export function discoverFieldMap(fields) {
  const map = {};
  for (const field of fields || []) {
    if (!field || !field.id || !field.name || field.custom !== true) continue;
    const type = field.schema && field.schema.type;
    if (!map.amount && type === 'number' && AMOUNT_FIELD.test(field.name)) map.amount = field.id;
    if (!map.vendor && (type === 'string' || type === 'option') && VENDOR_FIELD.test(field.name)) {
      map.vendor = field.id;
    }
  }
  return map;
}

// Money at stake for register ordering: the sealed amount field when the
// installation has one, otherwise the largest number in the approved
// summary (where demo and many real approvals state the amount). This is
// an ordering signal only; verdicts never use it.
export function amountAtRisk(receipt, facts) {
  if (receipt && receipt.facts && typeof receipt.facts.amount === 'number') return receipt.facts.amount;
  const summary = (receipt && receipt.facts && receipt.facts.summary) || (facts && facts.summary);
  const numbers = numbersIn(summary);
  return numbers.length ? Math.max(...numbers) : null;
}

export function createService({ jira, store, now = () => new Date().toISOString() }) {
  async function fieldMap() {
    const config = (await store.getConfig()) || {};
    const cached = config.fieldMap;
    const fresh =
      cached &&
      Object.keys(cached).length > 0 &&
      config.fieldMapAt &&
      Date.parse(now()) - Date.parse(config.fieldMapAt) < 86400000;
    if (fresh) return cached;
    try {
      const discovered = discoverFieldMap(await jira.listFields());
      await store.setConfig({ ...config, fieldMap: discovered, fieldMapAt: now() });
      return discovered;
    } catch {
      return cached || {}; // standard fields still guard the approval
    }
  }

  async function currentFacts(issueKey) {
    const [issue, map] = await Promise.all([jira.getIssue(issueKey), fieldMap()]);
    return { issue, facts: factsFromIssue(issue, map) };
  }

  function present(issueKey, ledger, facts, issue) {
    const { verdict, receipt, changes, summary } = verdictFor(ledger, facts);
    return {
      issueKey,
      issueId: issue ? issue.id : receipt && receipt.issueId,
      summary: issue && issue.fields ? issue.fields.summary : null,
      status: issue && issue.fields && issue.fields.status ? issue.fields.status.name : null,
      verdict,
      explanation: summary,
      changes,
      currentFacts: facts,
      amountAtRisk: amountAtRisk(receipt, facts),
      receipt: receipt
        ? {
            id: receipt.id,
            approvedBy: receipt.approvedBy,
            approvedByName: receipt.approvedByName || null,
            approvedAt: receipt.approvedAt,
            fingerprint: receipt.fingerprint,
            seal: shortFingerprint(receipt.fingerprint),
            facts: receipt.facts,
          }
        : null,
      history: ledger
        ? ledger.receipts.map((r) => ({
            id: r.id,
            status: r.status,
            approvedBy: r.approvedBy,
            approvedByName: r.approvedByName || null,
            approvedAt: r.approvedAt,
            seal: shortFingerprint(r.fingerprint),
          }))
        : [],
    };
  }

  async function checkApproval(issueKey) {
    const [{ issue, facts }, ledger] = await Promise.all([currentFacts(issueKey), store.getLedger(issueKey)]);
    return present(issueKey, ledger, facts, issue);
  }

  // Seal (or re-seal) the approval. Human action from the issue panel;
  // deliberately not exposed to the agent.
  async function approve(issueKey, accountId) {
    if (typeof jira.canEditIssue === 'function' && !(await jira.canEditIssue(issueKey))) {
      throw new Error(`You need edit permission on ${issueKey} to seal its approval.`);
    }
    const [{ issue, facts }, ledger] = await Promise.all([currentFacts(issueKey), store.getLedger(issueKey)]);
    let approvedByName = null;
    try {
      const me = typeof jira.getMyself === 'function' ? await jira.getMyself() : null;
      approvedByName = me && me.displayName ? me.displayName : null;
    } catch {
      approvedByName = null; // the account id on the receipt still identifies the approver
    }
    const previous = activeReceipt(ledger);
    const receipt = createReceipt({
      issueKey,
      issueId: issue.id,
      approvedBy: accountId,
      approvedByName,
      approvedAt: now(),
      facts,
      supersedes: previous ? previous.id : null,
    });
    let next = appendReceipt(ledger, receipt);
    next = appendEvent(next, {
      type: previous ? 'reapproved' : 'approved',
      by: accountId,
      receiptId: receipt.id,
      at: now(),
    });
    await store.setLedger(issueKey, next);
    return present(issueKey, next, facts, issue);
  }

  async function getRegister(projectKey) {
    const keys = (await store.listIssueKeys()).filter(
      (issueKey) => !projectKey || issueKey.startsWith(`${projectKey}-`),
    );
    const checked = await Promise.all(
      keys.map(async (issueKey) => {
        try {
          return await checkApproval(issueKey);
        } catch {
          // Issue deleted or no longer visible to this user: skip it rather
          // than failing the whole register. The ledger itself is kept.
          return null;
        }
      }),
    );
    const sealed = checked.filter((entry) => entry && entry.verdict !== 'NONE');
    const entries = sealed
      .filter((entry) => entry.verdict === 'VOID' || entry.verdict === 'DRIFTED')
      .map((entry) => ({
        ...entry,
        amount: entry.amountAtRisk,
        approvedAt: entry.receipt ? entry.receipt.approvedAt : null,
      }));
    return {
      queue: rankQueue(entries, now()).slice(0, 50),
      totals: {
        sealed: sealed.length,
        valid: sealed.filter((entry) => entry.verdict === 'VALID').length,
        void: sealed.filter((entry) => entry.verdict === 'VOID').length,
        drifted: sealed.filter((entry) => entry.verdict === 'DRIFTED').length,
      },
    };
  }

  async function listQueue(projectKey) {
    return (await getRegister(projectKey)).queue;
  }

  async function explainDrift(issueKey) {
    const checked = await checkApproval(issueKey);
    return {
      issueKey,
      verdict: checked.verdict,
      explanation: checked.explanation,
      changes: checked.changes,
      seal: checked.receipt ? checked.receipt.seal : null,
      approvedAt: checked.receipt ? checked.receipt.approvedAt : null,
      approvedByName: checked.receipt ? checked.receipt.approvedByName : null,
    };
  }

  // Explicit write action: post a re-approval request comment and record
  // it in the audit trail. Never called implicitly by reads or triggers
  // (the trigger uses notifyVoid below, once per void fingerprint).
  async function requestReapproval(issueKey, accountId, note) {
    const checked = await checkApproval(issueKey);
    if (checked.verdict === 'NONE') {
      throw new Error(`${issueKey} has no sealed approval to renew. Seal one from the StillTrue panel first.`);
    }
    if (checked.verdict === 'VALID') {
      return { issueKey, verdict: 'VALID', commented: false, explanation: 'Approval is still true; no re-approval needed.' };
    }
    const lines = [
      `StillTrue Approvals: the approval on ${issueKey} is ${checked.verdict}.`,
      checked.explanation,
      note ? `Note: ${note}` : null,
      'Please review the changed facts and re-approve from the StillTrue panel, or revert the change.',
    ].filter(Boolean);
    await jira.addComment(issueKey, lines.join('\n\n'));
    const ledger = await store.getLedger(issueKey);
    await store.setLedger(
      issueKey,
      appendEvent(ledger, { type: 'reapproval-requested', by: accountId, verdict: checked.verdict, at: now() }),
    );
    return { issueKey, verdict: checked.verdict, commented: true, explanation: checked.explanation };
  }

  // Trigger path: when an edit voids an approval, comment once per void
  // state (keyed by current fingerprint) so repeated edits do not spam.
  async function notifyIfVoid(issueKey) {
    const ledger = await store.getLedger(issueKey);
    if (!activeReceipt(ledger)) return { notified: false, reason: 'no-receipt' };
    const checked = await checkApproval(issueKey);
    if (checked.verdict !== 'VOID') return { notified: false, reason: checked.verdict.toLowerCase() };
    const voidKey = fingerprintFacts(checked.currentFacts);
    if (ledger.lastNotifiedVoid === voidKey) return { notified: false, reason: 'already-notified' };
    await jira.addComment(
      issueKey,
      `StillTrue Approvals: this approval is now VOID.\n\n${checked.explanation}\n\nThe sealed receipt (${checked.receipt.seal}) no longer matches the issue. Re-approve from the StillTrue panel or revert the change.`,
    );
    const next = appendEvent({ ...ledger, lastNotifiedVoid: voidKey }, { type: 'void-notified', at: now() });
    await store.setLedger(issueKey, next);
    return { notified: true, verdict: 'VOID' };
  }

  // One-click demo seed: creates clearly labelled sample issues in a
  // project the user picks (or the first project they can see), seals an
  // approval on the first, and leaves the rest for the judge to edit.
  // Sample data is labelled in the summary and labels, never disguised.
  async function seedDemo(projectKey, accountId) {
    let project = projectKey;
    if (!project) {
      const projects = await jira.listProjects();
      if (!projects.length) throw new Error('No Jira project is visible to seed demo issues into.');
      project = projects[0].key;
    }
    const samples = [
      {
        summary: '[StillTrue demo] Pay invoice 1042 — 12,500 for office laptops',
        description: 'Demo issue created by StillTrue Approvals. Approve it, then edit the amount in the summary to watch the approval void.',
        labels: ['stilltrue-demo', 'finance'],
      },
      {
        summary: '[StillTrue demo] Renew vendor contract — 48,000 annual',
        description: 'Demo issue created by StillTrue Approvals. Seal an approval, then move the due date by more than a week.',
        labels: ['stilltrue-demo', 'legal'],
      },
      {
        summary: '[StillTrue demo] Q4 marketing budget — 7,500',
        description: 'Demo issue created by StillTrue Approvals. Seal an approval, then rewrite this description.',
        labels: ['stilltrue-demo', 'marketing'],
      },
    ];
    // Idempotent: a second click reuses the labelled demo issues instead
    // of littering the project with duplicates.
    let existing = [];
    try {
      existing =
        typeof jira.searchDemoIssues === 'function' ? await jira.searchDemoIssues(project) : [];
    } catch {
      existing = [];
    }
    const bySummary = new Map(existing.map((issue) => [issue.summary, issue.key]));
    const created = [];
    const reused = [];
    const keys = [];
    for (const sample of samples) {
      if (bySummary.has(sample.summary)) {
        keys.push(bySummary.get(sample.summary));
        reused.push(bySummary.get(sample.summary));
        continue;
      }
      let issue;
      try {
        issue = await jira.createIssue({ projectKey: project, ...sample });
      } catch {
        throw new Error(
          `Could not create demo issues in project ${project}. Check the project key and your permission to create issues there.`,
        );
      }
      created.push(issue.key);
      keys.push(issue.key);
    }
    const before = await checkApproval(keys[0]);
    const sealed = before.verdict === 'NONE' ? await approve(keys[0], accountId) : before;
    return {
      projectKey: project,
      created,
      reused,
      issues: keys,
      sealedIssue: keys[0],
      verdict: sealed.verdict,
      nextStep: `Open ${keys[0]}, edit the amount in its summary, then refresh this register: the sealed approval voids itself.`,
    };
  }

  return { checkApproval, approve, listQueue, getRegister, explainDrift, requestReapproval, notifyIfVoid, seedDemo };
}
