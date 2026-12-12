import { appService } from './lib/forge.js';

// avi:jira:updated:issue — when an edit voids a sealed approval, post one
// comment per void state. Events can arrive up to ~3 minutes late, and
// our own comment also fires an update event, so ignore changelogs that
// touch no material field (comment-only, status-only, etc.).

const MATERIAL_CHANGELOG_FIELDS = new Set([
  'summary',
  'description',
  'duedate',
  'assignee',
  'priority',
  'labels',
]);

export async function onIssueUpdated(event) {
  const issueKey = event && event.issue && event.issue.key;
  if (!issueKey) return;
  const issueId = event.issue.id || null;
  const items = (event.changelog && event.changelog.items) || [];
  const touched = items.some(
    (item) =>
      MATERIAL_CHANGELOG_FIELDS.has(String(item.fieldId || item.field || '').toLowerCase()) ||
      String(item.fieldId || '').startsWith('customfield_'),
  );
  if (items.length && !touched) return;
  try {
    const service = appService();
    const editor = event.user && event.user.accountId
      ? { accountId: event.user.accountId, displayName: event.user.displayName || null }
      : null;
    if (editor) await service.recordEditor(issueKey, issueId, editor);
    await service.notifyIfVoid(issueKey, issueId);
  } catch (error) {
    // A failed notification must not fail the trigger; the panel, queue,
    // and validator still compute the verdict live from the receipt.
    console.error(`StillTrue notify failed for ${issueKey}: ${error.message}`);
  }
}
