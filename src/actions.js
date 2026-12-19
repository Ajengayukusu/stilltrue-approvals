import { userService } from './lib/forge.js';
import { optionalNote, optionalProjectKey, requireAccountId, requireIssueKey } from './lib/validate.js';

// Rovo agent + MCP action handlers. Payload inputs come from conversation
// and are treated as untrusted; the account id always comes from context.
// Every handler delegates to the same service the UI uses.

function contextIssueKey(payload) {
  const jira = payload && payload.context && payload.context.jira;
  return jira && typeof jira.issueKey === 'string' ? jira.issueKey : undefined;
}

export async function checkApproval(payload, context) {
  const issueKey = requireIssueKey(payload && payload.issueKey, contextIssueKey(payload));
  const result = await userService().checkApproval(issueKey);
  return {
    issueKey: result.issueKey,
    verdict: result.verdict,
    explanation: result.explanation,
    seal: result.receipt ? result.receipt.seal : null,
    approvedAt: result.receipt ? result.receipt.approvedAt : null,
    approvedByName: result.receipt ? result.receipt.approvedByName : null,
    quorum: result.quorum,
    approvers: result.receipt ? result.receipt.approvers : [],
    expiresAt: result.expiresAt,
    chainValid: result.chainValid,
    changes: result.changes.map((c) => ({ field: c.label, severity: c.severity, reason: c.reason })),
  };
}

export async function listVoidApprovals(payload) {
  const projectKey = optionalProjectKey(payload && payload.projectKey);
  const queue = await userService().listQueue(projectKey);
  return {
    count: queue.length,
    approvals: queue.map((entry) => ({
      issueKey: entry.issueKey,
      summary: entry.summary,
      verdict: entry.verdict,
      amountAtRisk: entry.amountAtRisk,
      approvedByName: entry.receipt ? entry.receipt.approvedByName : null,
      quorum: entry.quorum,
      expiresAt: entry.expiresAt,
      chainValid: entry.chainValid,
      riskScore: entry.riskScore,
      explanation: entry.explanation,
    })),
  };
}

export async function explainDrift(payload) {
  const issueKey = requireIssueKey(payload && payload.issueKey, contextIssueKey(payload));
  return userService().explainDrift(issueKey);
}

export async function requestReapproval(payload, context) {
  const issueKey = requireIssueKey(payload && payload.issueKey, contextIssueKey(payload));
  return userService().requestReapproval(
    issueKey,
    requireAccountId(context && context.accountId),
    optionalNote(payload && payload.note),
  );
}
