# StillTrue Approvals

**Approvals that stay true after the facts change — or void themselves.**

A Jira approval is given against facts: an amount, a vendor, a due date, a
scope. Those facts get edited afterwards, and the approval still looks
valid. Finance pays the new amount on the old approval. StillTrue seals a
fingerprint of the material facts at approval time and voids the approval
when a material fact changes, so a stale approval can never quietly pass
as a current one.

Built for Codegeist 2026, Apps for Business Teams. Bonus surfaces: Rovo
agent (`rovo:agent`) and Atlassian MCP (`rovo:mcp`), both backed by the
same four actions the UI uses.

## How it works

1. **Seal.** From the StillTrue issue panel, seal the approval (edit
   permission on the issue is required; the approver's name is recorded
   on the receipt). StillTrue
   records a receipt: the material facts (summary, description, amount,
   vendor, due date, assignee, priority, labels), their SHA-256
   fingerprint, who approved, and when. Amount/vendor custom fields are
   discovered from field metadata by name; without them, numbers inside
   the approved summary/description are still guarded.
2. **Watch.** Every issue update re-checks the receipt. Deterministic
   materiality rules classify each change:
   - Amount moves ≥5% or ≥1000 → material; smaller moves drift.
   - Due date slips >7 days or is removed → material; gaining a due
     date drifts.
   - Vendor changes → material. Assignee and priority changes drift:
     reassignment is workflow, not a changed bargain.
   - A changed number inside approved wording → material; a substantial
     rewrite (<85% of approved wording remains) → material; light edits drift.
   - Removing an approval label → material; other label changes drift.
3. **Verdict.** `VALID` (facts unchanged), `DRIFTED` (within tolerance),
   or `VOID` (a material fact changed). A void approval posts one comment
   per void state, appears in the global register ordered by money at
   risk × age, and can block workflow completion via the optional
   StillTrue workflow validator.
4. **Re-approve.** Sealing again creates a new receipt. Receipts are
   append-only and keyed by issue ID, so the audit trail follows an
   issue that moves between projects; the original is marked
   superseded, never edited or deleted. Segregation of duties: the
   person who changed a material fact (identified from the issue
   changelog) cannot re-approve their own change while another
   approver is on record — a different approver must re-seal. A solo
   approver with no other approver recorded can still re-seal, so
   single-person teams keep working.

Materiality thresholds (amount percent, amount absolute, due-date
days) are configurable per installation by a Jira administrator in
the register's settings section; the defaults above apply until
changed. A daily scheduled scan re-checks every sealed approval and
comments once per void state, catching anything the update trigger
missed.

No LLM decides verdicts. The Rovo agent and MCP tools call the same
deterministic engine as the UI; sealing an approval is a human action in
the panel and is deliberately not exposed to the agent.

## Surfaces

- **Issue panel** (UI Kit): verdict, changed facts, seal / re-approve,
  request re-approval.
- **Global register** (Custom UI): every void/drifted approval, riskiest
  first, with fact-level diffs. Empty state offers one-click labelled
  demo issues.
- **Rovo agent**: check an approval, list void approvals, explain drift,
  request re-approval on explicit request.
- **MCP tools**: the same four actions for Rovo Studio / MCP clients.
- **Trigger**: comments once when an edit voids an approval, and
  records the material editor for segregation of duties.
- **Daily scan** (scheduled trigger): re-checks every sealed approval
  and comments once per void state.
- **Workflow validator** (optional): blocks completion transitions while
  an approval is void; issues without a sealed approval pass.

## Permissions

- `read:jira-work` — read issues/fields/projects to fingerprint facts.
- `read:jira-user` — record the approver's display name on the receipt.
- `write:jira-work` — post void/re-approval comments, create labelled
  demo issues on request.
- `storage:app` — store append-only receipts and configuration.

No external egress. Data stays in Forge storage for the installation.

## Development

```bash
npm install
npm test            # engine + service unit tests (node:test)
npm run build:global
forge lint
```

The Rovo agent needs Rovo active on the site (the Forge demo site
includes it); the panel, register, trigger, and validator work without
Rovo.

## Try it in two minutes (judge path)

1. Install the app in Jira and open **StillTrue Approvals** from the
   Apps menu.
2. Click **Create demo issues** (pick a project key you can create
   issues in, or leave it blank). Three clearly labelled demo issues
   are created; the first is already sealed. Clicking again reuses
   them instead of duplicating.
3. Open the sealed demo issue, edit the amount in its summary
   (12,500 → 15,000), and save.
4. Refresh the register: the approval is **VOID**, with the changed
   fact named. A comment on the issue says the same. Open the issue
   panel to re-approve the current facts; the original receipt stays
   on record, superseded.
5. Optional gate (project admin): workflow → completion transition →
   add validator **StillTrue approval is not void** → publish. Void
   approvals can no longer be completed.
6. With Rovo active, ask the StillTrue agent “Which approvals are
   void right now?” The MCP tools expose the same four actions to
   Rovo Studio / MCP clients after a site admin enables them.

## Status

Registered as app `25709e97-4e3e-457e-926d-e1239b98bd27`. Development
v3.1.0 is installed in Jira on the Forge demo site
`one-atlas-azqc.atlassian.net` (12 Dec 2026), and the same code is
deployed to the production environment as v2.1.0 (13 Dec 2026, Runs on
Atlassian eligible; version numbers are per environment). Live flow
verified on the demo site: seed creates three labelled issues,
sealing shows “Still true”, editing the amount in the summary voids
the approval with an automatic comment and a VOID register entry, and
the Rovo agent lists the void approval correctly. Unit tests: 39/39
pass; `forge lint` reports no issues. Scopes are frozen at
`read:jira-work`, `read:jira-user`, `write:jira-work`, `storage:app`
with no external egress. Distribution sharing is enabled for Jira and
the judge installation link is provided in the Codegeist submission;
opening it reaches the install confirmation with exactly the four
permissions above. MCP activation is verified live: the four tools
were enabled in Atlassian Administration under Connected apps, all
four appeared in Rovo Studio, and calling `list_void_approvals`
returned the void approval with its changed-fact reason. Not yet
done: a clean-site production install test.

Known limits, stated plainly: segregation of duties relies on the
issue changelog identifying the last material editor; when no editor
can be identified, re-approval is allowed and the receipt trail
records who sealed. A solo approver can re-approve their own change
by design. Amount/vendor facts need custom fields named
like Amount/Vendor; without them, numbers inside the approved summary
and description are guarded instead. The void-notification trigger
runs as the app, so on issues the app cannot see the comment is
skipped while the panel, register, and validator still compute the
verdict live.
