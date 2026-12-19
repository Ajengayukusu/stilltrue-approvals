# StillTrue Approvals

**Approvals that stay true after the facts change, or void themselves.**

A Jira approval is given against facts: an amount, a vendor, a due date, a
scope. Those facts get edited afterwards, and the approval still looks
valid. Finance pays the new amount on the old approval. StillTrue seals a
fingerprint of the material facts at approval time and voids the approval
when a material fact changes, so a stale approval can never quietly pass
as a current one.

Approvals are quorum-sealed, expiring, and hash-chained: larger amounts
need more distinct approvers on the same facts, every seal expires after
a configured period, and each receipt is cryptographically chained to
the one before it so tampering with the audit trail is detectable.

Built for Codegeist 2026, Apps for Business Teams. Bonus surfaces: Rovo
agent (`rovo:agent`) and Atlassian MCP (`rovo:mcp`), both backed by the
same four actions the UI uses.

## How it works

1. **Seal, with a quorum.** From the StillTrue issue panel, seal the
   approval (edit permission on the issue is required; each approver's
   name is recorded on the receipt). StillTrue records a receipt: the
   material facts (summary, description, amount, vendor, due date,
   assignee, priority, labels), their SHA-256 fingerprint, who approved,
   and when. The amount at risk in the sealed facts sets the quorum:
   10,000 or more needs two distinct approvers, 100,000 or more needs
   three, anything smaller needs one. Further approvers seal the
   identical facts and join the same receipt; the same person cannot
   count twice. Until the quorum is met the verdict is `COLLECTING`.
   Amount/vendor custom fields are discovered from field metadata by
   name; without them, the amount is read from the approved summary and
   numbers inside the approved wording are still guarded.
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
3. **Verdict.** `VALID` (quorum complete, facts unchanged), `DRIFTED`
   (within tolerance), `VOID` (a material fact changed), `COLLECTING`
   (quorum incomplete), or `EXPIRED` (the seal is past its expiry and no
   material fact changed; a material change still voids first). Every
   seal expires a configurable number of days after it was first sealed
   (default 90, admin setting from 1 to 730 days, stamped on the receipt
   so later setting changes never move existing expiries). Void,
   expired, collecting, and drifted approvals appear in the global
   register ordered by money at risk, severity, and age. A void approval
   posts one comment per void state and an expired approval one comment
   per receipt. The optional StillTrue workflow validator blocks
   completion transitions while an approval is void, expired, or still
   collecting; issues without a sealed approval pass.
4. **Re-approve, on a hash chain.** Sealing again creates a new
   receipt. Receipts are append-only and keyed by issue ID, so the audit
   trail follows an issue that moves between projects; the original is
   marked superseded, never edited or deleted. Each receipt stores the
   previous receipt's chain hash and its own SHA-256 chain hash over the
   previous hash, fact fingerprint, seal time, approver account ids,
   and expiry. Editing, removing, or reordering a receipt breaks chain
   verification, which the panel, register, and agent report as chain
   verified, chain broken, or not recorded for older receipts sealed
   before chaining existed (those receipts stay readable under the
   single-approver, non-expiring rules they were sealed with; quorum and
   expiry are never applied retroactively). Segregation of duties: the
   person who changed a material fact (identified from the issue
   changelog) cannot re-approve their own change while another approver
   is on record, so a different approver must re-seal. A solo approver
   with no other approver recorded can still re-seal, but amounts at or
   above the quorum tiers still need the other distinct approvers before
   the approval counts.

Materiality thresholds (amount percent, amount absolute, due-date
days) and the approval expiry period are configurable per installation
by a Jira administrator in the register's settings section; the
defaults above apply until changed. A daily scheduled scan re-checks
every sealed approval and comments once per void state and once per
expired receipt, catching anything the update trigger missed and every
expiry as it passes. Collecting approvals are shown in the panel and
register with their quorum progress instead of being commented on.

No LLM decides verdicts. The Rovo agent and MCP tools call the same
deterministic engine as the UI; sealing an approval is a human action in
the panel and is deliberately not exposed to the agent.

## Surfaces

- **Issue panel** (UI Kit): verdict including Collecting approvals and
  Expired, quorum progress with approver names, expiry date, chain
  status, changed facts, seal / add my approval / re-approve, request
  re-approval or another approver.
- **Global register** (Custom UI): every void, expired, collecting, and
  drifted approval, riskiest first, with totals, quorum progress,
  expiry, chain status, and fact-level diffs. Empty state offers
  one-click labelled demo issues. Admin settings cover the materiality
  thresholds and the expiry period.
- **Rovo agent**: check an approval, list approvals needing attention,
  explain drift, request re-approval on explicit request. Answers carry
  the verdict, quorum, expiry, and chain status. The agent cannot seal,
  add an approval, or renew a seal.
- **MCP tools**: the same four actions for Rovo Studio / MCP clients.
- **Trigger**: comments once when an edit voids an approval, and
  records the material editor for segregation of duties.
- **Daily scan** (scheduled trigger): re-checks every sealed approval
  and comments once per void state and once per expired receipt.
- **Workflow validator** (optional): blocks completion transitions while
  an approval is void, expired, or still collecting its quorum; issues
  without a sealed approval pass.

## Permissions

- `read:jira-work`: read issues/fields/projects to fingerprint facts.
- `read:jira-user`: record the approver's display name on the receipt.
- `write:jira-work`: post void/re-approval comments, create labelled
  demo issues on request.
- `storage:app`: store append-only receipts and configuration.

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
2. Click **Load demo approvals** (pick a project key you can create
   issues in, or leave it blank). Three clearly labelled demo issues
   are created; the first is already sealed. Clicking again reuses
   them instead of duplicating.
3. Open the sealed demo issue, edit the amount in its summary
   (8,500 to 12,000), and save.
4. Refresh the register: the approval is **VOID**, with the changed
   fact named. A comment on the issue says the same. Open the issue
   panel to re-approve the current facts; the original receipt stays
   on record, superseded, and the new receipt is hash-chained onto it.
5. Open the 48,000 vendor contract demo issue and seal it: at that
   amount the panel reads **Collecting approvals**, 1 of 2 approvals,
   with the expiry date and chain status. A second person sealing the
   same facts from the panel completes the quorum; the same person
   sealing again is refused. The register totals count collecting and
   expired approvals alongside void and drifted ones.
6. Optional gate (project admin): workflow, completion transition,
   add validator **StillTrue approval is not void**, publish. Void,
   expired, and still-collecting approvals can no longer be completed.
7. With Rovo active, ask the StillTrue agent "Which approvals need
   attention right now?" The answer carries verdicts with quorum,
   expiry, and chain status. The MCP tools expose the same four actions
   to Rovo Studio / MCP clients after a site admin enables them.

## Status

Registered as app `25709e97-4e3e-457e-926d-e1239b98bd27` and installed
in Jira on the Forge demo site `one-atlas-azqc.atlassian.net`, with the
same app also deployed to the production environment (Runs on Atlassian
eligible). Live flow verified on the demo site for the core loop: seed
creates three labelled issues, sealing shows "Still true", editing the
amount in the summary voids the approval with an automatic comment and a
VOID register entry, and the Rovo agent lists the void approval
correctly. MCP activation is verified live: the four tools were enabled
in Atlassian Administration under Connected apps, all four appeared in
Rovo Studio, and calling `list_void_approvals` returned the void
approval with its changed-fact reason. Distribution sharing is enabled
for Jira and the judge installation link is provided in the Codegeist
submission; opening it reaches the install confirmation with exactly
the four permissions above.

The quorum, expiry, and hash-chain behaviour described above is
implemented in this code and covered by unit tests (57/57 pass;
`forge lint` reports no issues), but it has not been deployed to the
demo site or production yet, so the live verification above covers the
core seal, void, register, agent, and MCP loop, not the new verdicts.
Scopes are frozen at `read:jira-work`, `read:jira-user`,
`write:jira-work`, `storage:app` with no external egress. Not yet done:
deploying this code, live verification of COLLECTING and EXPIRED on the
demo site, and a clean-site production install test.

Known limits, stated plainly: segregation of duties relies on the
issue changelog identifying the last material editor; when no editor
can be identified, re-approval is allowed and the receipt trail
records who sealed. A solo approver can re-seal their own change when
no other approver is on record, but amounts at or above 10,000 still
need the full quorum of distinct approvers before the approval counts,
so a single-person team cannot complete a large approval alone. The
quorum tier reads the amount field when the installation has one and
otherwise the largest number in the approved summary, so an unrelated
large number in a summary can raise the tier. Receipts sealed before
quorum, expiry, and chaining existed stay readable under their original
single-approver rules and report chain status as not recorded rather
than verified. Amount/vendor facts need custom fields named like
Amount/Vendor; without them, numbers inside the approved summary and
description are guarded instead. The void and expiry notification
trigger and scan run as the app, so on issues the app cannot see the
comment is skipped while the panel, register, and validator still
compute the verdict live.
