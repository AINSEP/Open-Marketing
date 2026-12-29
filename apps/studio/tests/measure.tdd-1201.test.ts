/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ChangeEvent } from 'react';
import { boundedJsonSchema } from '@open-marketing/contracts';
import type { AppError, ToolOperation } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { useMeasure } from '../src/pages/measure/model/measure.hooks.js';
import type { MeasureProps } from '../src/pages/measure/model/measure.hooks.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

type Tool = NonNullable<StudioApiPort['tool']>;
type Integrations = NonNullable<StudioApiPort['addons']>['integrations'];
const connection = { pluginId: 'fixture-ads', connectionId: 'owner-connection', status: 'saved' } as const;
const query = { pluginId: connection.pluginId, connectionId: connection.connectionId, accountId: 'owner-account',
  days: { start: '2026-10-01', end: '2026-10-03' } };
const label = 'Choose a connection, account and a period of 1–31 days (end exclusive).';
const resultsError = 'Results unavailable. Check the connection and try again.';
const statusError = 'Refresh status unavailable. Check status again to confirm the outcome.';
const receiptKey = 'om.measure.refresh.v1';
const receipt = { jobId: 'fixture-job', operationId: 'fixture-refresh', status: 'existing' };
const unavailable = { code: 'unavailable', message: 'Fixture transport unavailable', retryable: true } as const;
afterEach(cleanup);

function completed({ output }: { output: unknown }): Awaited<ReturnType<Tool>> {
  return { ok: true, value: { status: 'completed', output: boundedJsonSchema.parse(output) } };
}
function report(scope = query) {
  return { query: scope, currency: null, timezone: null, attributionModel: 'last_paid_touch_30d.v1',
    workspaceUnattributed: { status: 'unavailable', reason: 'forbidden' }, complete: true, missingDays: [],
    campaigns: [{ campaign: { pluginId: scope.pluginId, accountId: scope.accountId, vendorCampaignId: scope.accountId + '-campaign' },
      metrics: { spend: '1234567', impressions: '9007199254740993', clicks: null }, verifiedLeads: { status: 'available', count: 0 } }],
    observations: [{ day: '2026-10-01', retrievedAt: 2000, dataThrough: 0, freshness: 'fresh', finality: 'final', restated: false }] };
}
const integrations: Integrations = async ({ query: listQuery }) => {
  expect(listQuery).toEqual({ limit: 100 });
  return { ok: true, value: { items: [connection], cursor: null } };
};
const adPlugins: NonNullable<StudioApiPort['addons']>['list'] = async () => ({ ok: true, value: { items: [
  { id: connection.pluginId, kind: 'agent-plugin', name: 'Fixture ads', description: '', version: '1', revision: '1', enabled: true, accountKinds: ['ad'] },
], cursor: null } });
const unexpectedTool: Tool = async ({ call }) => { throw new Error('Unexpected reporting operation ' + call.name); };
function fixture({ tool = unexpectedTool, storage }: { tool?: Tool; storage?: MeasureProps['storage'] } = {}) {
  const host = testRuntime();
  const sample = createSampleStudioApi({ runtime: host.runtime });
  const defaultAccount: Tool = input => input.call.name === 'om_measure_account_default'
    ? Promise.resolve(completed({ output: { account: null } })) : tool(input);
  const props: MeasureProps = { api: { ...sample, addons: { ...sample.addons!, integrations, list: adPlugins }, tool: defaultAccount }, runtime: host.runtime, storage };
  return props;
}
function mount(props: MeasureProps) {
  return renderHook(useMeasure, { initialProps: props });
}
function event({ value }: { value: string }): ChangeEvent<HTMLInputElement> {
  return { target: { value } } as ChangeEvent<HTMLInputElement>;
}
function setPeriod(state: ReturnType<typeof mount>['result'], options: { days?: typeof query.days; accountId?: string } = {}) {
  act(() => {
    state.current.onAccount(event({ value: options.accountId ?? query.accountId }));
    state.current.onStart(event({ value: options.days?.start ?? query.days.start }));
    state.current.onEnd(event({ value: options.days?.end ?? query.days.end }));
  });
}
async function ready(state: ReturnType<typeof mount>['result']) {
  await waitFor(() => expect(state.current.form.connectionId).toBe(connection.connectionId));
}
function checkCall(call: Parameters<Tool>[0]['call'], expected: { name: string; input: unknown }) {
  expect({ name: call.name, input: call.input }).toEqual(expected);
}

it('M1 replaces a connection initialization error with the new API’s selected connection', async () => {
  const props = fixture();
  const failure = Promise.withResolvers<Awaited<ReturnType<Integrations>>>();
  const rejected: Integrations = ({ query: request }) => { expect(request).toEqual({ limit: 100 }); return failure.promise; };
  const invalid = { ...props, api: { ...props.api, addons: { ...props.api.addons!, integrations: rejected } } };
  const { result, rerender } = mount(invalid);
  expect(result.current.busy).toBe(true);
  await act(async () => failure.resolve({ ok: false, error: unavailable }));
  expect(result.current.error).toBe('Connections unavailable. Open Agent Plugins to check your setup.');
  rerender(props);
  await ready(result);
  expect(result.current.connectionOptions).toEqual([
    { value: '', label: 'Choose a connection' },
    { value: connection.connectionId, label: 'Fixture ads' },
  ]);
  expect(result.current.error).toBe('');
});

it('M2 enforces the 1–31 day range and preserves the exact half-open dates across seeded inputs', async () => {
  const accepted: unknown[] = [];
  const { result } = mount(fixture({ tool: async ({ call }) => {
    expect(call.name).toBe('om_measure_results');
    const input = call.input as { query: typeof query };
    expect(Object.keys(input)).toEqual(['query']);
    expect({ ...input.query, days: query.days }).toEqual(query);
    accepted.push(input.query.days);
    return completed({ output: report(input.query) });
  } }));
  await ready(result);
  let seed = 1201;
  const generated = Array.from({ length: 14 }, () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed % 47) - 5; });
  const date = ({ difference }: { difference: number }) => new Date(Date.UTC(2026, 9, 10 + difference)).toISOString().slice(0, 10);
  const expected = [];
  for (const span of [1, 31, 32, 0, -1, ...generated]) {
    const days = { start: date({ difference: 0 }), end: date({ difference: span }) };
    setPeriod(result, { days });
    await act(async () => result.current.load());
    if (span >= 1 && span <= 31) {
      expected.push(days);
      expect(result.current.display?.period).toBe(`${days.start} to ${days.end} (end exclusive)`);
    } else {
      expect(result.current.error).toBe(label);
    }
  }
  expect(accepted).toEqual(expected);
});

it('M3 surfaces an expired-result reason and loads the saved report on explicit retry', async () => {
  let revoked = true;
  const tool: Tool = async ({ call }) => {
    checkCall(call, { name: 'om_measure_results', input: { query } });
    return revoked ? { ok: false, error: { code: 'expired', message: 'Refresh this account’s retained results.', retryable: false } } : completed({ output: report() });
  };
  const { result } = mount(fixture({ tool }));
  await ready(result);
  setPeriod(result);
  await act(async () => result.current.load());
  expect(result.current.error).toBe('Refresh this account’s retained results.');
  expect(result.current.display).toBeNull();
  revoked = false;
  await act(async () => result.current.load());
  expect(result.current.error).toBe('');
  expect(result.current.display?.rows.map(row => row.id)).toEqual(['owner-account-campaign']);
});

it('M4 aborts the in-flight query and displays only the replacement account’s report', async () => {
  const old = Promise.withResolvers<Awaited<ReturnType<Tool>>>();
  const newer = { ...query, accountId: 'replacement-account' };
  let oldSignal: AbortSignal | undefined;
  const tool: Tool = ({ call, signal }) => {
    if (!oldSignal) {
      checkCall(call, { name: 'om_measure_results', input: { query } });
      oldSignal = signal;
      return old.promise;
    }
    checkCall(call, { name: 'om_measure_results', input: { query: newer } });
    return Promise.resolve(completed({ output: report(newer) }));
  };
  const { result } = mount(fixture({ tool }));
  await ready(result);
  setPeriod(result);
  act(() => result.current.load());
  expect(result.current.busy).toBe(true);
  setPeriod(result, { accountId: newer.accountId });
  await act(async () => result.current.load());
  await act(async () => old.resolve(completed({ output: report() })));
  expect(oldSignal?.aborted).toBe(true);
  expect(result.current.display?.rows.map(row => row.id)).toEqual(['replacement-account-campaign']);
});

it('M5 preserves exact values and distinct unavailable, unsupported and zero projections', async () => {
  const { result } = mount(fixture({ tool: async ({ call }) => {
    checkCall(call, { name: 'om_measure_results', input: { query } });
    return completed({ output: report() });
  } }));
  await ready(result);
  setPeriod(result);
  await act(async () => result.current.load());
  const retrieved = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'long' }).format(2000);
  expect(result.current.display).toEqual({ period: '2026-10-01 to 2026-10-03 (end exclusive)', timezone: 'Unavailable', coverage: 'Complete',
    missingDays: 'None', unattributed: 'Unavailable (forbidden)', rows: [{ id: 'owner-account-campaign', spend: '1.234567 Unknown currency',
      impressions: '9007199254740993', clicks: 'Unavailable', conversions: 'Unsupported', leads: '0' }],
    observations: [`2026-10-01: fresh; final; retrieved ${retrieved}; data through unknown`] });
});

function persisted({ value = JSON.stringify({ receipt, query }) }: { value?: string } = {}): NonNullable<MeasureProps['storage']> {
  return { getItem(key: string) { return key === receiptKey ? value : null; }, setItem() { throw new Error('Read-only fixture'); } };
}
function job({ state, operationId = receipt.operationId }: { state: string; operationId?: string }) {
  return completed({ output: { jobId: receipt.jobId, operationId, state } });
}

it('M6 rejects a job for another operation, then reconciles on a matching retry', async () => {
  let evidence = job({ state: 'succeeded', operationId: 'other-operation' });
  const tool: Tool = async ({ call }) => { checkCall(call, { name: 'om_jobs_get', input: { jobId: receipt.jobId } }); return evidence; };
  const { result } = mount(fixture({ tool, storage: persisted() }));
  await ready(result);
  await act(async () => result.current.checkStatus());
  expect(result.current.error).toBe(statusError);
  expect(result.current.status).toBe('');
  evidence = job({ state: 'succeeded' });
  await act(async () => result.current.checkStatus());
  expect(result.current.status).toBe('Refresh completed. Use Load to read saved results.');
  expect(result.current.error).toBe('');
});

it('M7 translates every job state to its exact owner-facing instruction', async () => {
  const statuses = { pending: 'Refresh queued.', leased: 'Refresh in progress.', dispatching: 'Refresh in progress.', retry: 'Refresh scheduled to retry.',
    succeeded: 'Refresh completed. Use Load to read saved results.', denied: 'Refresh denied.', failed: 'Refresh failed.',
    reconcile: 'Interrupted. Check results before requesting a new refresh.', cancelled: 'Refresh cancelled.' };
  let state = 'pending';
  const { result } = mount(fixture({ tool: async ({ call }) => {
    checkCall(call, { name: 'om_jobs_get', input: { jobId: receipt.jobId } });
    return job({ state });
  }, storage: persisted() }));
  await ready(result);
  for (const [next, expected] of Object.entries(statuses)) {
    state = next;
    await act(async () => result.current.checkStatus());
    expect(result.current.status).toBe(expected);
  }
});

type OperationState = (required: { operationId: string }) => ToolOperation;
const failure: AppError = { code: 'unavailable', message: 'The refresh was refused after submission.', retryable: false };
const operationCases: { make: OperationState; status: string; error?: string; awaiting: boolean; canCheck: boolean }[] = [
  { make: ({ operationId }) => ({ status: 'pending', operationId }), status: 'Refresh is awaiting review.', awaiting: true, canCheck: true },
  { make: ({ operationId }) => ({ status: 'unknown', operationId, error: failure }), status: '', error: statusError, awaiting: true, canCheck: true },
  { make: ({ operationId }) => ({ status: 'failed', operationId, error: failure }), status: '', error: failure.message, awaiting: false, canCheck: false },
  { make: ({ operationId }) => ({ status: 'interrupted', operationId }), status: 'Refresh request interrupted.', awaiting: false, canCheck: false },
  { make: ({ operationId }) => ({ status: 'cancelled', operationId }), status: 'Refresh request cancelled.', awaiting: false, canCheck: false },
  { make: ({ operationId }) => ({ status: 'completed', operationId, output: receipt }), status: 'Refresh queued. Use Load to read persisted results after it completes.', awaiting: false, canCheck: true },
];

it('M8 keeps the uncertain refresh identity and reconciles each operation outcome', async () => {
  for (const scenario of operationCases) {
    const base = fixture({ tool: async ({ call }) => {
      checkCall(call, { name: 'om_measure_refresh', input: { query } });
      expect(call.operationId).toBe('test-2');
      throw new Error('Refresh receipt lost');
    } });
    const operation: NonNullable<StudioApiPort['operation']> = async ({ operationId }) => {
      expect(operationId).toBe('test-2');
      return { ok: true, value: scenario.make({ operationId }) };
    };
    const { result, unmount } = mount({ ...base, api: { ...base.api, operation } });
    await ready(result);
    setPeriod(result);
    await act(async () => result.current.refresh());
    expect(result.current.awaitingOperation).toBe(true);
    expect(result.current.error).toBe('Refresh response unavailable. Check status before requesting another refresh.');
    await act(async () => result.current.checkStatus());
    expect({ status: result.current.status, error: result.current.error, awaiting: result.current.awaitingOperation, canCheck: result.current.checkingAvailable })
      .toEqual({ status: scenario.status, error: scenario.error ?? '', awaiting: scenario.awaiting, canCheck: scenario.canCheck });
    unmount();
  }
});

it('M9 restores exact scoped receipt data and ignores malformed, oversized, blocked or foreign storage', async () => {
  const denied = { getItem() { throw new Error('Storage disabled'); }, setItem() { throw new Error('Storage disabled'); } };
  const invalid = [persisted({ value: 'not JSON' }), persisted({ value: 'x'.repeat(4097) }), persisted({ value: '{"receipt":{}}' }), denied,
    persisted({ value: JSON.stringify({ receipt, query: { ...query, pluginId: 'other-owner' } }) })];
  for (const storage of invalid) {
    const { result, unmount } = mount(fixture({ storage }));
    await ready(result);
    expect(result.current.form).toEqual({ connectionId: query.connectionId, accountId: '', start: '', end: '' });
    expect(result.current.checkingAvailable).toBe(false);
    unmount();
  }
  const { result } = mount(fixture({ storage: persisted() }));
  await ready(result);
  expect(result.current.form).toEqual({ connectionId: query.connectionId, accountId: query.accountId, ...query.days });
  expect(result.current.checkingAvailable).toBe(true);
});

// Regression: a schema-valid report was displayed even when its account differed from the requested account.
it('M10 refuses a valid report for another account', async () => {
  const { result } = mount(fixture({ tool: async ({ call }) => {
    checkCall(call, { name: 'om_measure_results', input: { query } });
    return completed({ output: report({ ...query, accountId: 'wrong-account' }) });
  } }));
  await ready(result);
  setPeriod(result);
  await act(async () => result.current.load());
  expect(result.current.error).toBe(resultsError);
  expect(result.current.display).toBeNull();
});

it('M11 keeps a queued job available when saving the receipt to browser storage fails', async () => {
  const storage = persisted({ value: '' });
  const { result } = mount(fixture({ storage, tool: async ({ call }) => {
    if (call.name === 'om_measure_refresh') {
      checkCall(call, { name: 'om_measure_refresh', input: { query } });
      return completed({ output: receipt });
    }
    checkCall(call, { name: 'om_jobs_get', input: { jobId: receipt.jobId } });
    return job({ state: 'denied' });
  } }));
  await ready(result);
  setPeriod(result);
  await act(async () => result.current.refresh());
  expect(result.current.status).toBe('Refresh queued. Use Load to read persisted results after it completes.');
  expect(result.current.checkingAvailable).toBe(true);
  await act(async () => result.current.checkStatus());
  expect(result.current.status).toBe('Refresh denied.');
  expect(result.current.error).toBe('');
});

it('M12 rejects a mismatched approval card and recovers the exact pending card on status check', async () => {
  const base = fixture({ tool: async ({ call }) => {
    checkCall(call, { name: 'om_measure_refresh', input: { query } });
    expect(call.operationId).toBe('test-2');
    return { ok: true, value: { status: 'pending', operationId: call.operationId, cardId: 'approval-1' } };
  } });
  const card = { cardId: 'approval-1', operationId: 'test-2', argumentsDigest: 'a'.repeat(64), arguments: { tool: 'om_measure_refresh', input: { query } },
    classification: 'write', allowedChoices: ['allow', 'cancel'], expiresAt: 2000 } satisfies NonNullable<ReturnType<typeof useMeasure>['card']>;
  let correct = false;
  const api: StudioApiPort = { ...base.api, async approvalCard({ cardId }) {
    expect(cardId).toBe(card.cardId);
    return { ok: true, value: correct ? card : { ...card, cardId: 'wrong-card' } };
  }, async operation({ operationId }) {
    expect(operationId).toBe(card.operationId);
    return { ok: true, value: { status: 'pending', operationId } };
  } };
  const { result } = mount({ ...base, api });
  await ready(result);
  setPeriod(result);
  await act(async () => result.current.refresh());
  expect(result.current.card).toBeNull();
  expect(result.current.error).toBe('Refresh response unavailable. Check status before requesting another refresh.');
  correct = true;
  await act(async () => result.current.checkStatus());
  expect(result.current.card).toEqual(card);
  expect(result.current.status).toBe('Refresh is awaiting review.');
});

it('M13 keeps a refresh pending and refuses status evidence bound to a different operation', async () => {
  const submitted: string[] = [];
  const base = fixture({ tool: async ({ call }) => {
    checkCall(call, { name: 'om_measure_refresh', input: { query } });
    submitted.push(call.operationId);
    return { ok: true, value: { status: 'pending', operationId: call.operationId } };
  } });
  const api: StudioApiPort = { ...base.api, async operation({ operationId }) {
    expect(operationId).toBe('test-2');
    return { ok: true, value: { status: 'cancelled', operationId: 'wrong-operation' } };
  } };
  const { result } = mount({ ...base, api });
  await ready(result);
  setPeriod(result);
  await act(async () => result.current.refresh());
  await act(async () => result.current.refresh());
  expect(submitted).toEqual(['test-2']);
  await act(async () => result.current.checkStatus());
  expect(result.current.error).toBe(statusError);
  expect(result.current.awaitingOperation).toBe(true);
});

it('M14 exposes missing reporting transport as a recoverable error for a valid query', async () => {
  const base = fixture();
  const { result } = mount({ ...base, api: { ...base.api, tool: undefined } });
  await ready(result);
  setPeriod(result);
  await act(async () => result.current.load());
  expect(result.current.error).toBe(resultsError);
  expect(result.current.display).toBeNull();
  expect(result.current.busy).toBe(false);
});
