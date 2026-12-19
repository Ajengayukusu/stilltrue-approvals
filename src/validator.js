import { userService } from './lib/forge.js';
import { validatorDecision } from './lib/service.js';

// Optional workflow gate: an admin adds this validator to a completion
// transition and approvals that are VOID (material facts changed),
// EXPIRED (seal ran out), or COLLECTING (quorum incomplete) can no
// longer be completed. Issues with no sealed approval pass, as do VALID
// and DRIFTED approvals (the validator guards approvals, it does not
// force every issue to have one). Infrastructure errors fail open and
// are logged: only a proven blocking verdict stops the transition, so a
// storage hiccup can never freeze a whole workflow.

export async function validateApproval(args) {
  const issueKey = args && args.issue && args.issue.key;
  if (!issueKey) return { result: true };
  try {
    const checked = await userService().checkApproval(issueKey);
    return validatorDecision(checked);
  } catch (error) {
    console.error(`StillTrue validator failed open for ${issueKey}: ${error.message}`);
    return { result: true };
  }
}
