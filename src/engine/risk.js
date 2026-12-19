// Risk queue ordering for the global register: the approvals a finance
// lead should look at first. Score grows with the money at stake, how
// long the approval has been untrue, and whether it is void or merely
// drifted. Log-scaled amount keeps one huge invoice from permanently
// burying every other void approval.

// VOID is worst (facts changed), then EXPIRED (seal ran out), then
// COLLECTING (quorum incomplete) and DRIFTED (within tolerance).
const SEVERITY_WEIGHT = { VOID: 3, EXPIRED: 2, COLLECTING: 1.5, DRIFTED: 1, VALID: 0, NONE: 0 };

export function riskScore({ verdict, amount, approvedAt, now }) {
  const weight = SEVERITY_WEIGHT[verdict] || 0;
  if (!weight) return 0;
  const ageDays = Math.max(0, (Date.parse(now) - Date.parse(approvedAt)) / 86400000);
  const money = Math.log10(Math.max(0, amount || 0) + 10);
  return Math.round(weight * money * (1 + ageDays) * 100) / 100;
}

// entries: [{ issueKey, verdict, amount, approvedAt, ... }] -> sorted copy,
// riskiest first; ties break by issue key so ordering is deterministic.
export function rankQueue(entries, now = new Date().toISOString()) {
  return entries
    .map((entry) => ({ ...entry, riskScore: riskScore({ ...entry, now }) }))
    .sort((a, b) => b.riskScore - a.riskScore || String(a.issueKey).localeCompare(String(b.issueKey)));
}
