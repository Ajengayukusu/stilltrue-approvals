// Same CJS/ESM interop normalisation as src/resolvers/index.js: the
// @forge packages are CommonJS, and under "type": "module" the Forge
// webpack bundle exposes the namespace object instead of the default
// export. Pick whichever shape actually carries the API surface.
import * as apiModule from '@forge/api';
import * as kvsModule from '@forge/kvs';

const api =
  apiModule.default && typeof apiModule.default.asUser === 'function'
    ? apiModule.default
    : apiModule;
const route = apiModule.route ?? api.route;
const kvs = kvsModule.kvs ?? (kvsModule.default && kvsModule.default.kvs);
const WhereConditions =
  kvsModule.WhereConditions ?? (kvsModule.default && kvsModule.default.WhereConditions);
import { createService } from './service.js';

// Forge adapters. Reads and user-initiated writes run asUser so Jira
// permissions always follow the signed-in person; only the trigger's
// void notification runs asApp (no user is present on an event).

async function jiraJson(response, what) {
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Jira ${what} failed (${response.status}). ${body.slice(0, 200)}`);
  }
  return response.json();
}

function adf(text) {
  return {
    type: 'doc',
    version: 1,
    content: text
      .split(/\n{2,}/)
      .filter(Boolean)
      .map((paragraph) => ({
        type: 'paragraph',
        content: [{ type: 'text', text: paragraph }],
      })),
  };
}

const MATERIAL_CHANGELOG_FIELDS = new Set([
  'summary', 'description', 'duedate', 'assignee', 'priority', 'labels',
]);

// Latest author of a material-field change after `sinceIso`, from the
// issue changelog. Covered by the existing read:jira-work scope.
async function lastEditorWith(client, issueKey, sinceIso) {
  const data = await jiraJson(
    await client.requestJira(route`/rest/api/3/issue/${issueKey}?expand=changelog&fields=summary`),
    'issue changelog read',
  );
  const histories = (data.changelog && data.changelog.histories) || [];
  const sorted = [...histories].sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  for (const history of sorted) {
    if (sinceIso && !(Date.parse(history.created) > Date.parse(sinceIso))) continue;
    const touched = (history.items || []).some(
      (item) =>
        MATERIAL_CHANGELOG_FIELDS.has(String(item.fieldId || item.field || '').toLowerCase()) ||
        String(item.fieldId || '').startsWith('customfield_'),
    );
    if (touched && history.author && history.author.accountId) {
      return {
        accountId: history.author.accountId,
        displayName: history.author.displayName || null,
        at: history.created,
      };
    }
  }
  return null;
}

export function jiraAsUser() {
  const client = api.asUser();
  return {
    async getLastEditor(issueKey, sinceIso) {
      return lastEditorWith(client, issueKey, sinceIso);
    },
    async canAdminister() {
      const data = await jiraJson(
        await client.requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`),
        'admin permission check',
      );
      return Boolean(
        data.permissions && data.permissions.ADMINISTER && data.permissions.ADMINISTER.havePermission,
      );
    },
    async getIssue(issueKey) {
      return jiraJson(await client.requestJira(route`/rest/api/3/issue/${issueKey}`), 'issue read');
    },
    async listFields() {
      return jiraJson(await client.requestJira(route`/rest/api/3/field`), 'field list');
    },
    async addComment(issueKey, text) {
      return jiraJson(
        await client.requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ body: adf(text) }),
        }),
        'comment',
      );
    },
    async createIssue({ projectKey, summary, description, labels }) {
      const created = await jiraJson(
        await client.requestJira(route`/rest/api/3/issue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fields: {
              project: { key: projectKey },
              summary,
              description: adf(description),
              labels,
              issuetype: { name: 'Task' },
            },
          }),
        }),
        'issue create',
      );
      return { key: created.key, id: created.id };
    },
    async getMyself() {
      return jiraJson(await client.requestJira(route`/rest/api/3/myself`), 'current user read');
    },
    async canEditIssue(issueKey) {
      const data = await jiraJson(
        await client.requestJira(
          route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=EDIT_ISSUES`,
        ),
        'permission check',
      );
      return Boolean(
        data.permissions && data.permissions.EDIT_ISSUES && data.permissions.EDIT_ISSUES.havePermission,
      );
    },
    async searchDemoIssues(projectKey) {
      const data = await jiraJson(
        await client.requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jql: `project = ${projectKey} AND labels = stilltrue-demo ORDER BY created ASC`,
            fields: ['summary', 'labels'],
            maxResults: 10,
          }),
        }),
        'demo issue search',
      );
      return (data.issues || []).map((issue) => ({
        key: issue.key,
        summary: issue.fields ? issue.fields.summary : null,
      }));
    },
    async listProjects() {
      const data = await jiraJson(
        await client.requestJira(route`/rest/api/3/project/search?maxResults=50`),
        'project list',
      );
      return (data.values || []).map((p) => ({ key: p.key, name: p.name }));
    },
  };
}

export function jiraAsApp() {
  const base = jiraAsUser();
  const client = api.asApp();
  return {
    ...base,
    async getIssue(issueKey) {
      return jiraJson(await client.requestJira(route`/rest/api/3/issue/${issueKey}`), 'issue read');
    },
    async addComment(issueKey, text) {
      return jiraJson(
        await client.requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ body: adf(text) }),
        }),
        'comment',
      );
    },
    async getLastEditor(issueKey, sinceIso) {
      return lastEditorWith(client, issueKey, sinceIso);
    },
    async listFields() {
      return jiraJson(await client.requestJira(route`/rest/api/3/field`), 'field list');
    },
  };
}

const LEDGER_PREFIX = 'ledger:';
const CONFIG_KEY = 'config';

export function kvsStore() {
  return {
    async getLedger(issueKey) {
      return (await kvs.get(`${LEDGER_PREFIX}${issueKey}`)) || null;
    },
    async setLedger(issueKey, ledger) {
      await kvs.set(`${LEDGER_PREFIX}${issueKey}`, ledger);
    },
    async deleteLedger(issueKey) {
      await kvs.delete(`${LEDGER_PREFIX}${issueKey}`);
    },
    async listIssueKeys() {
      const keys = [];
      let cursor;
      do {
        const page = await kvs
          .query()
          .where('key', WhereConditions.beginsWith(LEDGER_PREFIX))
          .limit(100)
          .cursor(cursor)
          .getMany();
        for (const result of page.results || []) {
          keys.push(String(result.key).slice(LEDGER_PREFIX.length));
        }
        cursor = page.nextCursor;
      } while (cursor);
      return keys;
    },
    async getConfig() {
      return (await kvs.get(CONFIG_KEY)) || null;
    },
    async setConfig(config) {
      await kvs.set(CONFIG_KEY, config);
    },
  };
}

export function userService() {
  return createService({ jira: jiraAsUser(), store: kvsStore() });
}

export function appService() {
  return createService({ jira: jiraAsApp(), store: kvsStore() });
}
