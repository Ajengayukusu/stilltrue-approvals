import {
  activeReceipt,
  addApprover,
  amountAtRiskFacts,
  approversOf,
  DEFAULT_THRESHOLDS,
  appendEvent,
  appendReceipt,
  createReceipt,
  factsFromIssue,
  fingerprintFacts,
  quorumOf,
  rankQueue,
  shortFingerprint,
  verdictFor,
} from '../engine/index.js';

// Application service shared by the resolver (UI), the Rovo agent/MCP
// actions, the issue-updated trigger, and the workflow validator. One
// implementation, four surfaces. Dependencies are injected so the whole
// service is unit-testable with fakes; Forge adapters live in forge.js.
//
// jira:  { getIssue(key), listFields(), addComment(key, text), createIssue(fields), listProjects(),
//          getLastEditor?(key, sinceIso), canEditIssue?(key), canAdminister?(), getMyself?() }
// store: { getLedger(storageKey), setLedger(storageKey, ledger), deleteLedger?(storageKey),
//          listIssueKeys() -> storage keys, getConfig(), setConfig(cfg) }
//
// Ledgers are keyed by issue ID (`id:<issueId>`) so the audit trail
// follows an issue that moves between projects. Ledgers written by
// older versions under the bare issue key are read as a fallback and
// migrated to the ID key on first touch.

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
  if (receipt && receipt.facts) return amountAtRiskFacts(receipt.facts);
  return amountAtRiskFacts(facts || {});
}

// Admin-configurable materiality thresholds. Defaults are exactly the
// values the engine shipped with; an installation that never opens
// settings behaves identically to before.
export function normaliseThresholds(input) {
  const t = { ...DEFAULT_THRESHOLDS };
  if (!input || typeof input !== 'object') return t;
  const num = (value, min, max) => {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  const percent = num(input.amountPercent, 0.1, 100);
  if (percent !== null) t.amountPercent = percent;
  const absolute = num(input.amountAbsolute, 0, 1000000000);
  if (absolute !== null) t.amountAbsolute = absolute;
  const days = num(input.dueDateDays, 0, 365);
  if (days !== null) t.dueDateDays = Math.round(days);
  const expiry = num(input.expiryDays, 1, 730);
  if (expiry !== null) t.expiryDays = Math.round(expiry);
  return t;
}

export function validateThresholds(input) {
  if (!input || typeof input !== 'object') throw new Error('Settings must be an object.');
  const check = (name, value, min, max, label) => {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n) || n < min || n > max) {
      throw new Error(`${label} must be a number between ${min} and ${max}.`);
    }
    return name === 'dueDateDays' || name === 'expiryDays' ? Math.round(n) : n;
  };
  return {
    amountPercent: check('amountPercent', input.amountPercent, 0.1, 100, 'Amount percent threshold'),
    amountAbsolute: check('amountAbsolute', input.amountAbsolute, 0, 1000000000, 'Amount absolute threshold'),
    dueDateDays: check('dueDateDays', input.dueDateDays, 0, 365, 'Due date threshold (days)'),
    // Optional on the wire so settings saved before expiry existed (and
    // clients that do not send it) keep the default instead of failing;
    // when sent it is validated like every other threshold.
    expiryDays:
      input.expiryDays === undefined || input.expiryDays === null
        ? DEFAULT_THRESHOLDS.expiryDays
        : check('expiryDays', input.expiryDays, 1, 730, 'Approval expiry (days)'),
  };
}

// Workflow validator decision, kept pure so it is unit-testable without
// Forge. VOID, EXPIRED, and COLLECTING block the transition, each with
// its reason; NONE (nothing sealed), VALID, and DRIFTED pass. The
// validator handler itself fails open on infrastructure errors.
export function validatorDecision(checked) {
  if (!checked || checked.verdict === 'NONE' || checked.verdict === 'VALID' || checked.verdict === 'DRIFTED') {
    return { result: true };
  }
  if (checked.verdict === 'COLLECTING') {
    const quorum = checked.quorum || {};
    return {
      result: false,
      errorMessage:
        `StillTrue Approvals: this approval is still collecting approvals ` +
        `(${quorum.approved} of ${quorum.required} distinct approvers sealed). ` +
        'A different approver must add their approval in the StillTrue panel before this can complete.',
    };
  }
  if (checked.verdict === 'EXPIRED') {
    return {
      result: false,
      errorMessage:
        `StillTrue Approvals: this approval has expired. ${checked.explanation} ` +
        'Re-approve the current facts from the StillTrue panel to renew the seal.',
    };
  }
  return {
    result: false,
    errorMessage: `StillTrue Approvals: this approval is void. ${checked.explanation} Re-approve from the StillTrue panel or revert the change.`,
  };
}

export function storageKeyFor(issueId, issueKey) {
  return issueId ? `id:${issueId}` : issueKey;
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


  async function settings() {
    const config = (await store.getConfig()) || {};
    return normaliseThresholds(config.thresholds);
  }

  async function getSettings() {
    return { thresholds: await settings(), defaults: { ...DEFAULT_THRESHOLDS } };
  }

  // Changing materiality is an admin act: when the adapter can check
  // the ADMINISTER permission it must pass. Adapters without the check
  // (unit-test fakes) are allowed so the service stays testable; the
  // Forge adapter always implements it.
  async function updateSettings(input, accountId) {
    const thresholds = validateThresholds(input);
    if (typeof jira.canAdminister === 'function' && !(await jira.canAdminister())) {
      throw new Error('Only a Jira administrator can change StillTrue materiality settings.');
    }
    const config = (await store.getConfig()) || {};
    await store.setConfig({
      ...config,
      thresholds,
      thresholdsUpdatedBy: accountId || null,
      thresholdsUpdatedAt: now(),
    });
    return getSettings();
  }

  // Load a ledger by issue ID, falling back to the legacy issue-key
  // entry and migrating it forward (the audit trail then follows the
  // issue across project moves). Returns { ledger, storageKey }.
  async function loadLedger(issueKey, issueId) {
    const idKey = storageKeyFor(issueId, issueKey);
    if (issueId) {
      const byId = await store.getLedger(idKey);
      if (byId) {
        if (byId.issueKey !== issueKey) {
          const moved = { ...byId, issueKey, issueId };
          await store.setLedger(idKey, moved);
          return { ledger: moved, storageKey: idKey };
        }
        return { ledger: byId, storageKey: idKey };
      }
      const legacy = issueKey ? await store.getLedger(issueKey) : null;
      if (legacy) {
        const migrated = { ...legacy, issueKey, issueId };
        await store.setLedger(idKey, migrated);
        if (typeof store.deleteLedger === 'function') {
          try { await store.deleteLedger(issueKey); } catch { /* migrated copy is authoritative */ }
        }
        return { ledger: migrated, storageKey: idKey };
      }
      return { ledger: null, storageKey: idKey };
    }
    const ledger = issueKey ? await store.getLedger(issueKey) : null;
    return { ledger, storageKey: issueKey };
  }

  async function saveLedger(storageKey, ledger) {
    await store.setLedger(storageKey, ledger);
  }

  // Who last changed a material fact after the active receipt was
  // sealed? Primary source is the Jira changelog (read:jira-work).
  // Fallback is the editor recorded by our own issue-updated trigger.
  // If neither is available the answer is honestly null and
  // segregation does not block on a guess.
  async function lastMaterialEditor(issueKey, ledger, receipt) {
    if (typeof jira.getLastEditor === 'function') {
      try {
        const editor = await jira.getLastEditor(issueKey, receipt.approvedAt);
        if (editor && editor.accountId) return editor;
      } catch { /* fall through to the recorded editor */ }
    }
    const recorded = ledger && ledger.lastEditor;
    if (recorded && recorded.accountId && recorded.at > receipt.approvedAt) return recorded;
    return null;
  }

  function segregationFor(ledger, receipt, verdict, editor, viewerAccountId) {
    if (!receipt || verdict !== 'VOID') return null;
    const approvers = [...new Set((ledger.receipts || []).flatMap((r) => approversOf(r).map((a) => a.accountId)))];
    const otherApproverExists = approvers.some((id) => id !== (editor && editor.accountId));
    const blocked = Boolean(
      editor && viewerAccountId && editor.accountId === viewerAccountId && otherApproverExists,
    );
    return {
      lastEditor: editor ? editor.accountId : null,
      lastEditorName: editor ? editor.displayName || null : null,
      otherApproverExists,
      blocked,
      reason: blocked
        ? 'Segregation of duties: you changed the material facts, so a different approver must re-approve. Ask a previous approver to re-seal from this panel.'
        : null,
    };
  }

  async function currentFacts(issueKey) {
    const [issue, map] = await Promise.all([jira.getIssue(issueKey), fieldMap()]);
    return { issue, facts: factsFromIssue(issue, map) };
  }

  function present(issueKey, ledger, facts, issue, thresholds, segregation = null) {
    const { verdict, receipt, changes, summary, quorum, expiresAt, chainValid } =
      verdictFor(ledger, facts, thresholds, now());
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
      segregation,
      quorum,
      expiresAt,
      chainValid,
      receipt: receipt
        ? {
            id: receipt.id,
            approvedBy: receipt.approvedBy,
            approvedByName: receipt.approvedByName || null,
            approvedAt: receipt.approvedAt,
            approvers: approversOf(receipt),
            requiredApprovals: quorum.required,
            expiresAt,
            fingerprint: receipt.fingerprint,
            seal: shortFingerprint(receipt.fingerprint),
            chainHash: receipt.chainHash || null,
            prevChainHash: receipt.prevChainHash || null,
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
            approvers: approversOf(r),
            requiredApprovals: quorumOf(r).required,
            expiresAt: r.expiresAt || null,
            seal: shortFingerprint(r.fingerprint),
          }))
        : [],
    };
  }

  async function checkApproval(issueKey, viewerAccountId = null) {
    const [{ issue, facts }, thresholds] = await Promise.all([currentFacts(issueKey), settings()]);
    const { ledger } = await loadLedger(issueKey, issue && issue.id);
    const { verdict, receipt } = verdictFor(ledger, facts, thresholds, now());
    const editor = receipt && verdict === 'VOID'
      ? await lastMaterialEditor(issueKey, ledger, receipt)
      : null;
    return present(issueKey, ledger, facts, issue, thresholds,
      segregationFor(ledger, receipt, verdict, editor, viewerAccountId));
  }

  // Seal (or re-seal) the approval. Human action from the issue panel;
  // deliberately not exposed to the agent.
  //
  // Quorum path: when the current facts fingerprint identically to the
  // sealed facts and the seal has not expired, a different approver
  // joins that same active receipt (completing the quorum, or adding
  // their name to a complete one). The same person twice is refused, so
  // a complete approval can never be downgraded back to collecting by
  // re-sealing identical facts. Any other seal (first seal, changed
  // facts, expiry renewal) creates a new receipt chained onto the
  // previous one and supersedes it.
  async function approve(issueKey, accountId) {
    if (typeof jira.canEditIssue === 'function' && !(await jira.canEditIssue(issueKey))) {
      throw new Error(`You need edit permission on ${issueKey} to seal its approval.`);
    }
    const [{ issue, facts }, thresholds] = await Promise.all([currentFacts(issueKey), settings()]);
    const { ledger, storageKey } = await loadLedger(issueKey, issue && issue.id);
    // Segregation of duties: the person who changed a material fact
    // cannot re-approve their own change while another approver is on
    // record. A solo approver (no other approver ever recorded) can
    // still re-seal, so single-person teams and the judge demo loop
    // keep working; the receipt trail shows exactly who did what.
    const before = verdictFor(ledger, facts, thresholds, now());
    if (before.receipt && before.verdict === 'VOID') {
      const editor = await lastMaterialEditor(issueKey, ledger, before.receipt);
      const seg = segregationFor(ledger, before.receipt, before.verdict, editor, accountId);
      if (seg && seg.blocked) throw new Error(seg.reason);
    }
    let approvedByName = null;
    try {
      const me = typeof jira.getMyself === 'function' ? await jira.getMyself() : null;
      approvedByName = me && me.displayName ? me.displayName : null;
    } catch {
      approvedByName = null; // the account id on the receipt still identifies the approver
    }
    const previous = activeReceipt(ledger);
    if (
      previous &&
      (before.verdict === 'COLLECTING' || before.verdict === 'VALID') &&
      fingerprintFacts(facts) === previous.fingerprint
    ) {
      const quorum = quorumOf(previous);
      if (quorum.approvers.some((a) => a.accountId === accountId)) {
        throw new Error(
          `You have already approved these facts (${quorum.approved} of ${quorum.required} approvals). ` +
            'A different approver must add the next approval; the same person cannot count twice.',
        );
      }
      const joined = addApprover(previous, { accountId, name: approvedByName, at: now() });
      let next = {
        ...ledger,
        receipts: ledger.receipts.map((r) => (r.id === previous.id ? joined : r)),
      };
      next = appendEvent(next, {
        type: 'approval-added',
        by: accountId,
        receiptId: joined.id,
        approved: quorum.approved + 1,
        required: quorum.required,
        at: now(),
      });
      await saveLedger(storageKey, next);
      return present(issueKey, next, facts, issue, thresholds);
    }
    const last = ledger && ledger.receipts && ledger.receipts.length
      ? ledger.receipts[ledger.receipts.length - 1]
      : null;
    const receipt = createReceipt({
      issueKey,
      issueId: issue.id,
      approvedBy: accountId,
      approvedByName,
      approvedAt: now(),
      facts,
      supersedes: previous ? previous.id : null,
      expiryDays: thresholds.expiryDays,
      prevChainHash: (last && last.chainHash) || null,
    });
    let next = appendReceipt(ledger, receipt);
    next = appendEvent(next, {
      type: previous ? 'reapproved' : 'approved',
      by: accountId,
      receiptId: receipt.id,
      at: now(),
    });
    await saveLedger(storageKey, next);
    return present(issueKey, next, facts, issue, thresholds);
  }

  async function getRegister(projectKey) {
    const storageKeys = await store.listIssueKeys();
    // Resolve storage keys to current issue keys via their ledgers and
    // de-duplicate by issue ID (a migrated ledger and its legacy copy
    // must never appear twice).
    const seen = new Set();
    const issueKeys = [];
    for (const storageKey of storageKeys) {
      let ledger = null;
      try { ledger = await store.getLedger(storageKey); } catch { ledger = null; }
      const key = (ledger && ledger.issueKey) || (storageKey.startsWith('id:') ? null : storageKey);
      const identity = (ledger && ledger.issueId) || key;
      if (!key || seen.has(identity)) continue;
      seen.add(identity);
      issueKeys.push(key);
    }
    const checked = await Promise.all(
      issueKeys.map(async (issueKey) => {
        try {
          return await checkApproval(issueKey);
        } catch {
          // Issue deleted or no longer visible to this user: skip it rather
          // than failing the whole register. The ledger itself is kept.
          return null;
        }
      }),
    );
    const sealed = checked.filter(
      (entry) => entry && entry.verdict !== 'NONE' &&
        (!projectKey || entry.issueKey.startsWith(`${projectKey}-`)),
    );
    const entries = sealed
      .filter((entry) =>
        ['VOID', 'DRIFTED', 'COLLECTING', 'EXPIRED'].includes(entry.verdict),
      )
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
        collecting: sealed.filter((entry) => entry.verdict === 'COLLECTING').length,
        expired: sealed.filter((entry) => entry.verdict === 'EXPIRED').length,
      },
      settings: await getSettings(),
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
      quorum: checked.quorum,
      approvers: checked.receipt ? checked.receipt.approvers : [],
      expiresAt: checked.expiresAt,
      chainValid: checked.chainValid,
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
    const closing =
      checked.verdict === 'COLLECTING'
        ? 'Please add your approval from the StillTrue panel if you agree with these facts. A different approver is needed; the same person cannot count twice.'
        : checked.verdict === 'EXPIRED'
          ? 'Please re-approve the current facts from the StillTrue panel to renew the expired seal.'
          : 'Please review the changed facts and re-approve from the StillTrue panel, or revert the change.';
    const lines = [
      `StillTrue Approvals: the approval on ${issueKey} is ${checked.verdict}.`,
      checked.explanation,
      note ? `Note: ${note}` : null,
      closing,
    ].filter(Boolean);
    await jira.addComment(issueKey, lines.join('\n\n'));
    const { ledger, storageKey } = await loadLedger(issueKey, checked.issueId);
    await saveLedger(
      storageKey,
      appendEvent(ledger, { type: 'reapproval-requested', by: accountId, verdict: checked.verdict, at: now() }),
    );
    return { issueKey, verdict: checked.verdict, commented: true, explanation: checked.explanation };
  }

  // Trigger and daily-scan path: comment once per void state (keyed by
  // current fingerprint) and once per expired receipt, so repeated
  // edits and daily scans do not spam. COLLECTING is not commented: the
  // panel and register show the quorum progress, and the seal itself is
  // the visible act. Re-approval requests for collecting approvals go
  // through the explicit requestReapproval action.
  async function notifyIfVoid(issueKey, issueId = null) {
    const checked = await checkApproval(issueKey);
    const { ledger, storageKey } = await loadLedger(issueKey, issueId || checked.issueId);
    const receipt = activeReceipt(ledger);
    if (!receipt) return { notified: false, reason: 'no-receipt' };
    if (checked.verdict === 'EXPIRED') {
      if (ledger.lastNotifiedExpired === receipt.id) {
        return { notified: false, reason: 'already-notified' };
      }
      await jira.addComment(
        issueKey,
        `StillTrue Approvals: this approval has EXPIRED.\n\n${checked.explanation}\n\nThe sealed receipt (${checked.receipt.seal}) is past its expiry. Re-approve the current facts from the StillTrue panel to renew it.`,
      );
      const next = appendEvent(
        { ...ledger, lastNotifiedExpired: receipt.id },
        { type: 'expired-notified', receiptId: receipt.id, at: now() },
      );
      await saveLedger(storageKey, next);
      return { notified: true, verdict: 'EXPIRED' };
    }
    if (checked.verdict !== 'VOID') return { notified: false, reason: checked.verdict.toLowerCase() };
    const voidKey = fingerprintFacts(checked.currentFacts);
    if (ledger.lastNotifiedVoid === voidKey) return { notified: false, reason: 'already-notified' };
    await jira.addComment(
      issueKey,
      `StillTrue Approvals: this approval is now VOID.\n\n${checked.explanation}\n\nThe sealed receipt (${checked.receipt.seal}) no longer matches the issue. Re-approve from the StillTrue panel or revert the change.`,
    );
    const next = appendEvent({ ...ledger, lastNotifiedVoid: voidKey }, { type: 'void-notified', at: now() });
    await saveLedger(storageKey, next);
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
        summary: '[StillTrue demo] Pay invoice 1042 — 8,500 for office laptops',
        description: 'Demo issue created by StillTrue Approvals. Approve it, then edit the amount in the summary to watch the approval void. Amounts of 10,000 or more need two distinct approvers, and 100,000 or more need three.',
        labels: ['stilltrue-demo', 'finance'],
      },
      {
        summary: '[StillTrue demo] Renew vendor contract — 48,000 annual',
        description: 'Demo issue created by StillTrue Approvals. At 48,000 this needs two distinct approvers: seal it and it collects approvals until a second person seals the same facts. Then move the due date by more than a week to void it.',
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
    // Fail closed: if existing demo issues cannot be checked, creating
    // blindly could duplicate them, so stop with a readable reason.
    let existing = [];
    try {
      existing =
        typeof jira.searchDemoIssues === 'function' ? await jira.searchDemoIssues(project) : [];
    } catch {
      throw new Error(
        `Could not check project ${project} for existing demo issues, so none were created. Try again, or pick another project key.`,
      );
    }
    const bySummary = new Map();
    for (const issue of existing) {
      if (issue.summary && !bySummary.has(issue.summary)) bySummary.set(issue.summary, issue.key);
    }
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

  // Called by the issue-updated trigger: remember who last touched a
  // material field, as the segregation fallback when the changelog is
  // unavailable. Only recorded for sealed issues.
  async function recordEditor(issueKey, issueId, editor) {
    if (!editor || !editor.accountId) return { recorded: false };
    const { ledger, storageKey } = await loadLedger(issueKey, issueId);
    if (!activeReceipt(ledger)) return { recorded: false };
    await saveLedger(storageKey, {
      ...ledger,
      lastEditor: { accountId: editor.accountId, displayName: editor.displayName || null, at: now() },
    });
    return { recorded: true };
  }

  // Daily scheduled scan: re-check every sealed approval and comment
  // once per void state and once per expired receipt, catching anything
  // the update trigger missed and every expiry as it passes.
  // One bad issue never fails the scan.
  async function scanAll() {
    const storageKeys = await store.listIssueKeys();
    const seen = new Set();
    const results = [];
    for (const storageKey of storageKeys) {
      let ledger = null;
      try { ledger = await store.getLedger(storageKey); } catch { ledger = null; }
      const key = (ledger && ledger.issueKey) || (storageKey.startsWith('id:') ? null : storageKey);
      const identity = (ledger && ledger.issueId) || key;
      if (!key || seen.has(identity)) continue;
      seen.add(identity);
      try {
        const result = await notifyIfVoid(key, ledger && ledger.issueId);
        results.push({ issueKey: key, ...result });
      } catch (error) {
        results.push({ issueKey: key, notified: false, reason: 'error', error: error.message });
      }
    }
    return {
      scanned: results.length,
      notified: results.filter((r) => r.notified).length,
      results,
    };
  }

  return {
    checkApproval, approve, listQueue, getRegister, explainDrift,
    requestReapproval, notifyIfVoid, seedDemo,
    getSettings, updateSettings, recordEditor, scanAll,
  };
}
