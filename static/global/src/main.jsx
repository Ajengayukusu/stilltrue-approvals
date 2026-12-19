import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke, view } from '@forge/bridge';
import './styles.css';

function Row({ entry, siteUrl }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  const request = async () => {
    setBusy(true);
    try {
      const result = await invoke('requestReapproval', { issueKey: entry.issueKey });
      setNote(result.commented ? 'Re-approval requested on the issue.' : result.explanation);
    } catch (error) {
      setNote(error.message || 'Request failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="row">
      <span className={`stamp ${entry.verdict.toLowerCase()}`}>{entry.verdict}</span>
      <div>
        <h2>
          {siteUrl ? (
            <a className="key" href={`${siteUrl}/browse/${entry.issueKey}`} target="_top">
              {entry.issueKey}
            </a>
          ) : (
            <span className="key">{entry.issueKey}</span>
          )}
          {entry.summary || ''}
        </h2>
        <p className="explanation">{entry.explanation}</p>
        <p className="meta">
          Sealed
          {entry.receipt && entry.receipt.approvedByName ? ` by ${entry.receipt.approvedByName}` : ''}{' '}
          {entry.receipt ? new Date(entry.receipt.approvedAt).toLocaleString() : '—'} · receipt{' '}
          <code>{entry.receipt ? entry.receipt.seal : '—'}</code>
          {entry.status ? ` · status ${entry.status}` : ''}
          {entry.amountAtRisk ? ` · ${entry.amountAtRisk.toLocaleString()} at risk` : ''}
          {entry.quorum
            ? ` · ${entry.quorum.approved} of ${entry.quorum.required} approvals (${entry.quorum.approvers
                .map((a) => a.name || a.accountId)
                .join(', ')})`
            : ''}
          {entry.expiresAt
            ? ` · ${entry.verdict === 'EXPIRED' ? 'expired' : 'expires'} ${new Date(entry.expiresAt).toLocaleDateString()}`
            : ''}
          {entry.chainValid === true
            ? ' · chain verified'
            : entry.chainValid === false
              ? ' · chain broken'
              : ' · chain not recorded for older receipts'}
        </p>
        {open && (
          <div className="diff">
            {entry.changes.map((change) => (
              <div key={change.field}>
                <span className={`field ${change.severity}`}>{change.label}</span>
                <span>{change.reason}</span>
              </div>
            ))}
          </div>
        )}
        <div>
          {entry.changes.length ? (
            <>
              <button className="toggle" onClick={() => setOpen(!open)}>
                {open ? 'Hide changed facts' : `Show ${entry.changes.length} changed fact${entry.changes.length === 1 ? '' : 's'}`}
              </button>{' '}
            </>
          ) : null}
          <button className="toggle" disabled={busy} onClick={request}>
            {entry.verdict === 'COLLECTING' ? 'Request another approver' : 'Request re-approval'}
          </button>
        </div>
        {note && <p className="meta">{note}</p>}
      </div>
      <div className="risk">
        <b>{entry.riskScore}</b>
        risk
      </div>
    </article>
  );
}

function SettingsForm({ settings, onSaved }) {
  const thresholds = (settings && settings.thresholds) || { amountPercent: 5, amountAbsolute: 1000, dueDateDays: 7, expiryDays: 90 };
  const [form, setForm] = useState(thresholds);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  useEffect(() => { setForm(thresholds); }, [settings]);
  const field = (name, label, step) => (
    <label>
      {label}
      <input
        type="number"
        step={step}
        value={form[name]}
        onChange={(e) => setForm({ ...form, [name]: e.target.value })}
      />
    </label>
  );
  const save = async () => {
    setBusy(true);
    try {
      const saved = await invoke('updateSettings', {
        thresholds: {
          amountPercent: Number(form.amountPercent),
          amountAbsolute: Number(form.amountAbsolute),
          dueDateDays: Number(form.dueDateDays),
          expiryDays: Number(form.expiryDays),
        },
      });
      setNote('Settings saved. Verdicts now use these thresholds; new seals use this expiry.');
      onSaved(saved);
    } catch (error) {
      setNote(error.message || 'Could not save settings.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="settings">
      <p>
        Materiality and expiry settings (Jira administrators only). An amount change voids an
        approval at or above either amount threshold; a due date moving more than the day
        threshold voids it. Approvals expire after the expiry period (1 to 730 days); changing it
        affects new seals only, never receipts already sealed. Defaults: 5%, 1,000, 7 days, expiry
        90 days.
      </p>
      <div className="settings-form">
        {field('amountPercent', 'Amount %', '0.1')}
        {field('amountAbsolute', 'Amount absolute', '1')}
        {field('dueDateDays', 'Due date days', '1')}
        {field('expiryDays', 'Expiry days', '1')}
        <button className="primary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save settings'}
        </button>
      </div>
      {note && <p>{note}</p>}
    </div>
  );
}

function App() {
  const [state, setState] = useState({ loading: true, queue: [], totals: null, settings: null });
  const [projectKey, setProjectKey] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [seeded, setSeeded] = useState(null);
  const [siteUrl, setSiteUrl] = useState(null);

  useEffect(() => {
    view
      .getContext()
      .then((context) => setSiteUrl(context && context.siteUrl ? context.siteUrl : null))
      .catch(() => setSiteUrl(null));
  }, []);

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const { queue, totals, settings } = await invoke('getQueue', {});
      setState({ loading: false, queue, totals, settings });
    } catch (error) {
      setState({ loading: false, queue: [], totals: null, error: error.message || 'Could not load the register.' });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const seed = async () => {
    setSeeding(true);
    try {
      const result = await invoke('seedDemo', { projectKey: projectKey.trim() || undefined });
      setSeeded(result);
      await load();
    } catch (error) {
      setState((s) => ({ ...s, error: error.message || 'Seeding failed.' }));
    } finally {
      setSeeding(false);
    }
  };

  const totals = state.totals || { sealed: 0, valid: 0, void: 0, drifted: 0, collecting: 0, expired: 0 };

  return (
    <main className="register">
      <header className="masthead">
        <div className="seal-mark" aria-hidden="true">ST</div>
        <div>
          <h1>StillTrue Approvals</h1>
          <p>Approvals that stay true after the facts change — or void themselves.</p>
        </div>
        <div className="actions">
          <button onClick={load} disabled={state.loading}>
            Refresh register
          </button>
        </div>
      </header>

      <div className="ledger-counts">
        <span className="void">
          <b>{totals.void}</b>void
        </span>
        <span className="drifted">
          <b>{totals.drifted}</b>drifted
        </span>
        <span className="collecting">
          <b>{totals.collecting || 0}</b>collecting approvals
        </span>
        <span className="expired">
          <b>{totals.expired || 0}</b>expired
        </span>
        <span>
          <b>{totals.valid}</b>still true
        </span>
        <span>ordered by money at risk × age</span>
      </div>

      {seeded ? (
        <div className="notice seeded">
          <p>
            Demo issues ready in {seeded.projectKey}:{' '}
            {seeded.issues.map((key, i) => (
              <span key={key}>
                {i > 0 ? ', ' : ''}
                {siteUrl ? (
                  <a href={`${siteUrl}/browse/${key}`} target="_top">
                    {key}
                  </a>
                ) : (
                  key
                )}
              </span>
            ))}
            . {seeded.sealedIssue} is sealed and {seeded.verdict.toLowerCase()}.
          </p>
          <p>{seeded.nextStep}</p>
        </div>
      ) : null}

      {state.loading ? (
        <div className="notice">Reading the register…</div>
      ) : state.error ? (
        <div className="notice error">
          <p>{state.error}</p>
          <button onClick={load}>Try again</button>
          <p>Or start with three labelled demo issues:</p>
          <div className="seed-form">
            <input
              value={projectKey}
              onChange={(e) => setProjectKey(e.target.value)}
              placeholder="Project key"
              aria-label="Project key for demo issues"
            />
            <button className="primary" onClick={seed} disabled={seeding}>
              {seeding ? 'Creating…' : 'Create demo issues'}
            </button>
          </div>
        </div>
      ) : state.queue.length === 0 ? (
        <section className="empty">
          <div className="seal-mark" aria-hidden="true">ST</div>
          <h2>No approval is untrue</h2>
          <p>
            Seal an approval from the StillTrue panel on any issue. If a material fact changes
            afterwards, it appears here as VOID; approvals still collecting their quorum and
            expired seals appear here too. New here? Create three labelled demo issues and try it
            in two minutes.
          </p>
          <div className="seed-form">
            <input
              value={projectKey}
              onChange={(e) => setProjectKey(e.target.value)}
              placeholder="Project key"
              aria-label="Project key for demo issues"
            />
            <button className="primary" onClick={seed} disabled={seeding}>
              {seeding ? 'Creating…' : 'Create demo issues'}
            </button>
          </div>
        </section>
      ) : (
        <section className="rows">
          {state.queue.map((entry) => (
            <Row key={entry.issueKey} entry={entry} siteUrl={siteUrl} />
          ))}
        </section>
      )}

      <p className="footnote">
        Verdicts are computed live from each sealed receipt and the current issue. Receipts are
        append-only and hash-chained to the receipt before them; re-approval seals a new receipt
        and never edits the old one.
      </p>
      <details className="rules">
        <summary>What voids an approval, and how to add the workflow gate</summary>
        <p>
          Material: amount moves {state.settings ? state.settings.thresholds.amountPercent : 5}% or{' '}
          {state.settings ? state.settings.thresholds.amountAbsolute.toLocaleString() : '1,000'} or
          more, vendor changes, due date moves more than{' '}
          {state.settings ? state.settings.thresholds.dueDateDays : 7} days or is removed, a number
          inside the approved wording changes, the scope is substantially rewritten, or an
          approval label is removed. Assignee, priority, small amount and date moves, and light
          wording edits drift and are recorded without voiding. The person who changed a material
          fact cannot re-approve their own change while another approver is on record.
        </p>
        <p>
          Quorum, expiry, and chain: amounts of 10,000 or more need two distinct approvers on the
          same facts, and 100,000 or more need three; until then the approval is COLLECTING and
          the same person cannot count twice. Every seal expires after the configured expiry
          period (default 90 days) and then reads EXPIRED until renewed; a material change still
          voids it first. Each receipt is hash-chained to the one before it, so editing, removing,
          or reordering a receipt breaks chain verification in the panel and this register.
        </p>
        <SettingsForm
          settings={state.settings}
          onSaved={(saved) => setState((s) => ({ ...s, settings: saved }))}
        />
        <p>
          Workflow gate (optional, project admin): open the workflow, edit the completion
          transition, add the validator “StillTrue approval is not void”, publish. Void, expired,
          and still-collecting approvals can then no longer be completed; issues without a sealed
          approval pass.
        </p>
      </details>
    </main>
  );
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
