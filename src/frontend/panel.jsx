import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const VERDICT_LOZENGE = {
  VALID: 'success',
  DRIFTED: 'moved',
  VOID: 'removed',
  COLLECTING: 'inprogress',
  EXPIRED: 'removed',
  NONE: 'default',
};

const VERDICT_LABEL = {
  VALID: 'Still true',
  DRIFTED: 'Drifted',
  VOID: 'Void',
  COLLECTING: 'Collecting approvals',
  EXPIRED: 'Expired',
  NONE: 'Not sealed',
};

function chainText(chainValid) {
  if (chainValid === true) return 'Receipt chain verified.';
  if (chainValid === false) return 'Receipt chain broken: a sealed receipt was edited, removed, or reordered.';
  return 'Receipt chain not recorded for older receipts.';
}

function App() {
  const context = useProductContext();
  const issueKey = context && context.extension && context.extension.issue
    ? context.extension.issue.key
    : undefined;
  const [state, setState] = useState({ loading: true });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await invoke('checkIssue', { issueKey });
      setState({ loading: false, result });
    } catch (error) {
      setState({ loading: false, error: error.message || 'Could not check this approval.' });
    }
  }, [issueKey]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (name) => {
    setBusy(true);
    try {
      await invoke(name, { issueKey });
      await load();
    } catch (error) {
      setState((s) => ({ ...s, error: error.message || 'Action failed.' }));
    } finally {
      setBusy(false);
    }
  };

  if (state.loading) return <Text>Checking the sealed facts…</Text>;
  if (state.error && !state.result) {
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error" title="StillTrue could not load">
          <Text>{state.error}</Text>
        </SectionMessage>
        <Button onClick={load}>Try again</Button>
      </Stack>
    );
  }

  const { result } = state;
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">Approval seal</Heading>
        <Lozenge appearance={VERDICT_LOZENGE[result.verdict]}>{VERDICT_LABEL[result.verdict]}</Lozenge>
      </Inline>

      {result.verdict === 'NONE' ? (
        <Text>
          Seal this approval to record the exact facts being approved. Amounts of 10,000 or more
          need two distinct approvers, and 100,000 or more need three. If a material fact changes
          later, StillTrue voids the approval instead of letting it look valid, and every seal
          expires after the configured period.
        </Text>
      ) : (
        <Stack space="space.050">
          <Text>
            Sealed by {result.receipt.approvedByName || 'the approver'}{' '}
            {new Date(result.receipt.approvedAt).toLocaleString()} · receipt {result.receipt.seal}
            {result.history.length > 1 ? ` · ${result.history.length} receipts on record` : ''}
          </Text>
          <Text>{result.explanation}</Text>
          {result.quorum ? (
            <Text>
              {result.quorum.approved} of {result.quorum.required} approval
              {result.quorum.required === 1 ? '' : 's'}
              {result.quorum.approvers.length
                ? `: ${result.quorum.approvers.map((a) => a.name || a.accountId).join(', ')}`
                : ''}
            </Text>
          ) : null}
          <Text>
            {result.expiresAt
              ? `${result.verdict === 'EXPIRED' ? 'Expired' : 'Expires'} ${new Date(result.expiresAt).toLocaleDateString()}. `
              : ''}
            {chainText(result.chainValid)}
          </Text>
          {result.receipt.facts &&
          (result.receipt.facts.amount !== null ||
            result.receipt.facts.vendor ||
            result.receipt.facts.dueDate) ? (
            <Text>
              Approved facts:
              {result.receipt.facts.amount !== null ? ` amount ${result.receipt.facts.amount}` : ''}
              {result.receipt.facts.vendor ? ` · vendor ${result.receipt.facts.vendor}` : ''}
              {result.receipt.facts.dueDate ? ` · due ${result.receipt.facts.dueDate}` : ''}
            </Text>
          ) : null}
          {result.segregation && result.segregation.lastEditorName ? (
            <Text>
              Last material change by {result.segregation.lastEditorName}.
              {result.segregation.blocked
                ? ' Segregation of duties: a different approver must re-approve this change.'
                : ''}
            </Text>
          ) : null}
          {result.changes.map((change) => (
            <Text key={change.field}>
              {change.severity === 'material' ? '✕' : '△'} {change.reason}
            </Text>
          ))}
        </Stack>
      )}

      {state.error ? <Text>{state.error}</Text> : null}

      <Inline space="space.100">
        <Button
          appearance={result.verdict === 'VALID' ? 'subtle' : 'primary'}
          isDisabled={busy || Boolean(result.segregation && result.segregation.blocked)}
          onClick={() => act('approveIssue')}
        >
          {result.verdict === 'NONE'
            ? 'Seal approval'
            : result.verdict === 'COLLECTING' || result.verdict === 'VALID'
              ? 'Add my approval'
              : 'Re-approve current facts'}
        </Button>
        {['VOID', 'DRIFTED', 'EXPIRED', 'COLLECTING'].includes(result.verdict) ? (
          <Button isDisabled={busy} onClick={() => act('requestReapproval')}>
            {result.verdict === 'COLLECTING' ? 'Request another approver' : 'Request re-approval'}
          </Button>
        ) : null}
      </Inline>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
