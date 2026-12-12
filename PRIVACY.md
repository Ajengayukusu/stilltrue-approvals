# StillTrue Approvals — Privacy Policy

Last updated: 12 December 2026
Publisher: Ajeng Wardani
Support: liojutuin@gmail.com

StillTrue Approvals is an Atlassian Forge app for Jira. It records an approval receipt when a user seals an approval on a Jira issue, then compares the issue's current material facts with that receipt so the approval can be shown as still true, drifted, or void.

## Data the app stores

The app stores the following in Atlassian Forge app storage (KVS), inside the Atlassian site where the app is installed:

- The Jira issue key and the material facts captured at approval time (summary, description, amount, vendor, due date, assignee, priority, and labels, where present).
- A cryptographic fingerprint of those facts.
- The name and account identifier of the user who sealed the approval, and the time it was sealed.
- The history of receipts for the issue. Receipts are append-only: re-approval creates a new receipt and never edits or deletes an old one.

## Data the app does not collect

- The app sends no data to any server outside Atlassian. It declares no external egress permissions.
- The app does not use advertising, analytics trackers, or third-party SDKs.
- The app does not sell or share personal data with third parties.

## How data is used

Stored receipts are used only to compute approval verdicts, show them in the issue panel and register, answer Rovo agent and MCP tool requests made by users of the same Atlassian site, post a comment on an issue when its approval becomes void, and enforce an optional workflow validator.

## Access and permissions

The app requests only the Jira permissions it needs to read and write issues, read user display information for the approver record, and use Forge app storage. Actions run with the permissions of the user who invokes them.

## Retention and deletion

Receipts are retained while the app is installed so the approval audit trail remains intact. Uninstalling the app removes its access; site administrators can request deletion of stored app data through the support contact above.

## Changes

Material changes to this policy will be reflected on this page with a new date.

## Contact

Questions about this policy or the app: liojutuin@gmail.com
