// Action and resolver inputs are untrusted: an agent extracts them from
// conversation, a browser sends them from the client. Validate shape
// here, never rely on them for authorisation (Forge runs as the user).

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,30}-\d{1,10}$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,30}$/;

export function requireIssueKey(value, contextIssueKey) {
  const candidate = typeof value === 'string' && value.trim() ? value.trim().toUpperCase() : contextIssueKey;
  if (!candidate || !ISSUE_KEY.test(candidate)) {
    throw new Error('A valid Jira issue key is required, for example FIN-123.');
  }
  return candidate;
}

export function optionalProjectKey(value) {
  if (value === undefined || value === null || value === '') return null;
  const candidate = String(value).trim().toUpperCase();
  if (!PROJECT_KEY.test(candidate)) throw new Error('Project key must look like FIN.');
  return candidate;
}

export function optionalNote(value, maxLength = 500) {
  if (value === undefined || value === null) return null;
  const note = String(value).trim();
  if (!note) return null;
  if (note.length > maxLength) throw new Error(`Note must be at most ${maxLength} characters.`);
  return note;
}

export function requireAccountId(value) {
  if (!value || typeof value !== 'string') throw new Error('Signed-in user is required.');
  return value;
}
