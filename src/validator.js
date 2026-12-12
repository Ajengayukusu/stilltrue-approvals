import { userService } from './lib/forge.js';

// Optional workflow gate: an admin adds this validator to a completion
// transition and void approvals can no longer be completed. Issues with
// no sealed approval pass (the validator guards approvals, it does not
// force every issue to have one). Infrastructure errors fail open and
// are logged — only a proven VOID verdict blocks the transition, so a
// storage hiccup can never freeze a whole workflow.

export async function validateApproval(args) {
  const issueKey = args && args.issue && args.issue.key;
  if (!issueKey) return { result: true };
  try {
    const checked = await userService().checkApproval(issueKey);
    if (checked.verdict === 'VOID') {
      return {
        result: false,
        errorMessage: `StillTrue Approvals: this approval is void. ${checked.explanation} Re-approve from the StillTrue panel or revert the change.`,
      };
    }
    return { result: true };
  } catch (error) {
    console.error(`StillTrue validator failed open for ${issueKey}: ${error.message}`);
    return { result: true };
  }
}
