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
          <button className="toggle" onClick={() => setOpen(!open)}>
            {open ? 'Hide changed facts' : `Show ${entry.changes.length} changed fact${entry.changes.length === 1 ? '' : 's'}`}
          </button>{' '}
          <button className="toggle" disabled={busy} onClick={request}>
            Request re-approval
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

function App() {
  const [state, setState] = useState({ loading: true, queue: [], totals: null });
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
      const { queue, totals } = await invoke('getQueue', {});
      setState({ loading: false, queue, totals });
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

  const totals = state.totals || { sealed: 0, valid: 0, void: 0, drifted: 0 };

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
            afterwards, it appears here as VOID. New here? Create three labelled demo issues and
            try it in two minutes.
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
        append-only; re-approval seals a new receipt and never edits the old one.
      </p>
      <details className="rules">
        <summary>What voids an approval, and how to add the workflow gate</summary>
        <p>
          Material: amount moves 5% or 1,000 or more, vendor changes, due date moves more than 7
          days or is removed, a number inside the approved wording changes, the scope is
          substantially rewritten, or an approval label is removed. Assignee, priority, small
          amount and date moves, and light wording edits drift and are recorded without voiding.
        </p>
        <p>
          Workflow gate (optional, project admin): open the workflow, edit the completion
          transition, add the validator “StillTrue approval is not void”, publish. Void approvals
          can then no longer be completed; issues without a sealed approval pass.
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
