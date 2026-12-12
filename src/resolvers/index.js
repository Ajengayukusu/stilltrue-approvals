// @forge/resolver is CommonJS with the class on exports.default. Under
// "type": "module" the Forge webpack bundle hands back the module namespace
// object as the default import, so `new Resolver()` throws
// "out_namespaceObject is not a constructor" at runtime. Normalise both
// shapes (namespace.default in the bundle, module.exports.default in Node).
import ResolverModule from '@forge/resolver';

const Resolver = ResolverModule.default ?? ResolverModule;
import { userService } from '../lib/forge.js';
import { optionalNote, optionalProjectKey, requireAccountId, requireIssueKey } from '../lib/validate.js';

const resolver = new Resolver();

function contextIssueKey(context) {
  const ext = context && context.extension;
  return ext && ext.issue ? ext.issue.key : undefined;
}

resolver.define('getQueue', async ({ payload }) => {
  const projectKey = optionalProjectKey(payload && payload.projectKey);
  const { queue, totals, settings } = await userService().getRegister(projectKey);
  return { queue, totals, settings, generatedAt: new Date().toISOString() };
});

resolver.define('getSettings', async () => userService().getSettings());

resolver.define('updateSettings', async ({ payload, context }) =>
  userService().updateSettings(payload && payload.thresholds, requireAccountId(context.accountId)),
);

resolver.define('checkIssue', async ({ payload, context }) => {
  const issueKey = requireIssueKey(payload && payload.issueKey, contextIssueKey(context));
  return userService().checkApproval(issueKey, context.accountId || null);
});

resolver.define('approveIssue', async ({ payload, context }) => {
  const issueKey = requireIssueKey(payload && payload.issueKey, contextIssueKey(context));
  return userService().approve(issueKey, requireAccountId(context.accountId));
});

resolver.define('requestReapproval', async ({ payload, context }) => {
  const issueKey = requireIssueKey(payload && payload.issueKey, contextIssueKey(context));
  return userService().requestReapproval(
    issueKey,
    requireAccountId(context.accountId),
    optionalNote(payload && payload.note),
  );
});

resolver.define('seedDemo', async ({ payload, context }) => {
  const projectKey = optionalProjectKey(payload && payload.projectKey);
  return userService().seedDemo(projectKey, requireAccountId(context.accountId));
});

export const handler = resolver.getDefinitions();
