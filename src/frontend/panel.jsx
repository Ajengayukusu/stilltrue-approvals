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
  NONE: 'default',
};

const VERDICT_LABEL = {
  VALID: 'Still true',
  DRIFTED: 'Drifted',
  VOID: 'Void',
  NONE: 'Not sealed',
};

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
          Seal this approval to record the exact facts being approved. If a material fact changes
          later, StillTrue voids the approval instead of letting it look valid.
        </Text>
      ) : (
        <Stack space="space.050">
          <Text>
            Sealed by {result.receipt.approvedByName || 'the approver'}{' '}
            {new Date(result.receipt.approvedAt).toLocaleString()} · receipt {result.receipt.seal}
            {result.history.length > 1 ? ` · ${result.history.length} receipts on record` : ''}
          </Text>
          <Text>{result.explanation}</Text>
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
            : result.verdict === 'VALID'
              ? 'Re-seal as me'
              : 'Re-approve current facts'}
        </Button>
        {result.verdict === 'VOID' || result.verdict === 'DRIFTED' ? (
          <Button isDisabled={busy} onClick={() => act('requestReapproval')}>
            Request re-approval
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
