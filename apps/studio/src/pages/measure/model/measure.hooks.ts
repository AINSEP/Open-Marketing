/** Display projections only; reporting ownership and authority stay on the server. */
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { z } from 'zod';
import { appErrorSchema, campaignKeySchema, epochSchema, idSchema, integrationListSchema, reportMetricsInputSchema, metricValuesSchema } from '@open-marketing/contracts';
import type { ConfirmationCard, IntegrationSummary, Outcome, ToolCall, ToolResult } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { metricText, scaledMetricText } from '../../../widgets/workspace-canvas/index.js';

export type MeasureProps = { api: StudioApiPort; runtime: StudioRuntime; storage?: Pick<Storage, 'getItem' | 'setItem'> | null };
const querySchema = z.strictObject({ pluginId: idSchema, connectionId: idSchema, accountId: idSchema,
  days: reportMetricsInputSchema.shape.days.refine(days => Date.parse(days.end) - Date.parse(days.start) <= 31 * 86400000) });
const leadSchema = z.discriminatedUnion('status', [z.object({ status: z.literal('available'), count: epochSchema }),
  z.object({ status: z.literal('unavailable'), reason: appErrorSchema.shape.code })]);
const resultsSchema = z.object({ query: querySchema, currency: z.string().length(3).nullable(), timezone: z.string().max(100).nullable(),
  attributionModel: z.literal('last_paid_touch_30d.v1'), workspaceUnattributed: leadSchema,
  complete: z.boolean(), missingDays: z.array(z.iso.date()).max(31),
  campaigns: z.array(z.object({ campaign: campaignKeySchema, metrics: metricValuesSchema, verifiedLeads: leadSchema })).max(5000),
  observations: z.array(z.object({ day: z.iso.date(), retrievedAt: epochSchema, dataThrough: epochSchema,
    freshness: z.enum(['fresh', 'stale']), finality: z.enum(['provisional', 'final']), restated: z.boolean() })).max(31) });
const receiptSchema = z.object({ jobId: idSchema, operationId: idSchema, status: z.enum(['enqueued', 'existing']) });
const savedReceiptSchema = z.strictObject({ receipt: receiptSchema, query: querySchema });
const receiptKey = 'om.measure.refresh.v1';
const jobSchema = z.object({ jobId: idSchema, operationId: idSchema,
  state: z.enum(['pending', 'leased', 'dispatching', 'retry', 'succeeded', 'denied', 'failed', 'reconcile', 'cancelled']) });
const jobStatuses: Record<z.infer<typeof jobSchema>['state'], string> = {
  pending: 'Refresh queued.', leased: 'Refresh in progress.', dispatching: 'Refresh in progress.', retry: 'Refresh scheduled to retry.',
  succeeded: 'Refresh completed. Use Load to read saved results.', denied: 'Refresh denied.', failed: 'Refresh failed.',
  reconcile: 'Interrupted. Check results before requesting a new refresh.', cancelled: 'Refresh cancelled.',
};
type RefreshOperation = { kind: 'operation'; operationId: string; cardId?: string };
type RefreshFollowUp = RefreshOperation | { kind: 'job'; jobId: string; operationId: string };

/** All reporting actions share the bounded owner tool transport. */
async function reportingCall(required: { api: StudioApiPort; call: ToolCall; signal: AbortSignal }) {
  const response = await required.api.tool?.({ call: required.call, signal: required.signal });
  if (!response) throw new Error('Reporting request unavailable');
  return response;
}

/** Exact count or explicit failure; unavailable never becomes a numeric zero. */
function leadText(required: { value: z.infer<typeof leadSchema> }): string {
  if (required.value.status === 'available') return String(required.value.count);
  return required.value.reason === 'unavailable' ? 'Unavailable' : `Unavailable (${required.value.reason})`;
}
/** Reuse exact integer formatters; O(campaigns + days), bounded by display schemas. */
function resultsDisplay(required: { report: z.infer<typeof resultsSchema> }) {
  const report = required.report;
  return { period: `${report.query.days.start} to ${report.query.days.end} (end exclusive)`, timezone: report.timezone ?? 'Unavailable',
    coverage: report.complete ? 'Complete' : 'Incomplete', missingDays: report.missingDays.join(', ') || 'None',
    unattributed: leadText({ value: report.workspaceUnattributed }),
    rows: report.campaigns.map(row => ({ id: row.campaign.vendorCampaignId,
      spend: scaledMetricText({ value: row.metrics.spend }) + (typeof row.metrics.spend === 'string' ? ` ${report.currency ?? 'Unknown currency'}` : ''),
      impressions: metricText({ value: row.metrics.impressions }), clicks: metricText({ value: row.metrics.clicks }),
      conversions: scaledMetricText({ value: row.metrics.vendorConversions }), leads: leadText({ value: row.verifiedLeads }) })),
    observations: report.observations.map(item => `${item.day}: ${item.freshness}; ${item.finality}; retrieved ${new Date(item.retrievedAt).toISOString()}; data through ${item.dataThrough === 0 ? 'unknown' : new Date(item.dataThrough).toISOString()}${item.restated ? '; restated' : ''}`) };
}

/** One explicit results read or enqueue per action; integrations supply readiness.
 * Editing the query clears old evidence; unmount aborts I/O. No polling or retries.
 * @example useMeasure({ api, runtime })
 * @complexity <=100 connections, <=5,000 campaign rows and <=31 evidence dates.
 */
export function useMeasure(required: MeasureProps) {
  const { api, runtime, storage } = required;
  const [connections, setConnections] = useState<IntegrationSummary[]>([]);
  const [form, setForm] = useState({ connectionId: '', accountId: '', start: '', end: '' });
  const [report, setReport] = useState<z.infer<typeof resultsSchema> | null>(null);
  const [busy, setBusy] = useState(true), [error, setError] = useState(''), [status, setStatus] = useState('');
  const [followUp, setFollowUp] = useState<RefreshFollowUp | null>(null);
  const [card, setCard] = useState<ConfirmationCard | null>(null);
  const controller = useRef<AbortController | null>(null), pending = useRef(false);
  const selected = connections.find(item => item.connectionId === form.connectionId);
  const query = querySchema.safeParse({ pluginId: selected?.pluginId, connectionId: form.connectionId, accountId: form.accountId,
    days: { start: form.start, end: form.end } });

  /** API response is validated before any selector or readiness state is accepted. */
  async function initialize(input: { signal: AbortSignal }) {
    try {
      const response = await api.addons?.integrations({ query: { limit: 100 }, signal: input.signal });
      if (!response?.ok) throw new Error('Integrations unavailable');
      const page = integrationListSchema.parse(response.value);
      if (input.signal.aborted) return;
      setConnections(page.items);
      setForm(current => ({ ...current, connectionId: page.items[0]?.connectionId ?? '' }));
      const saved = readReceipt({ storage, connections: page.items });
      if (!saved) return;
      const { connectionId, accountId, days } = saved.query;
      setForm({ connectionId, accountId, ...days });
      const { jobId, operationId } = saved.receipt;
      setFollowUp({ kind: 'job', jobId, operationId });
    } catch { if (!input.signal.aborted) setError('Connections unavailable. Open Agent Plugins to check your setup.'); }
    finally { if (!input.signal.aborted) { pending.current = false; setBusy(false); } }
  }
  useEffect(() => {
    const active = runtime.abort(); controller.current = active; pending.current = true; setBusy(true);
    setConnections([]); setReport(null); setError(''); setStatus(''); setFollowUp(null); setCard(null);
    void initialize({ signal: active.signal });
    return () => controller.current?.abort();
  }, [api, runtime, storage]);

  /** Share the action lock and the abort signal for the active query. */
  async function perform(input: { work(required: { signal: AbortSignal }): Promise<void>; error: string }) {
    if (pending.current || !controller.current || controller.current.signal.aborted) return;
    const signal = controller.current.signal;
    pending.current = true; setBusy(true); setError('');
    try { await input.work({ signal }); }
    catch { if (!signal.aborted) setError(input.error); }
    finally { if (!signal.aborted) { pending.current = false; setBusy(false); } }
  }

  function retainReceipt(input: { output: unknown }) {
    const receipt = receiptSchema.parse(input.output);
    const { jobId, operationId } = receipt;
    try { if (query.success) storage?.setItem(receiptKey, JSON.stringify({ receipt, query: query.data })); }
    catch { /* A blocked browser store still permits Check status in the mounted view. */ }
    setFollowUp({ kind: 'job', jobId, operationId }); setCard(null);
    setStatus('Refresh queued. Use Load to read persisted results after it completes.');
  }
  async function review(input: { operation: RefreshOperation; signal: AbortSignal }) {
    setFollowUp(input.operation);
    setStatus('Refresh is awaiting review.');
    const { cardId, operationId } = input.operation;
    if (card?.cardId === cardId) return;
    setCard(null);
    if (!cardId) return;
    const response = await api.approvalCard?.({ cardId, signal: input.signal });
    if (input.signal.aborted) return;
    if (!response?.ok || response.value.cardId !== cardId || response.value.operationId !== operationId) throw new Error('Approval unavailable');
    setCard(response.value);
  }
  async function receiveRefresh(input: { result: Outcome<ToolResult>; operationId: string; signal: AbortSignal }) {
    const { result, operationId, signal } = input;
    if (!result.ok && result.error.code === 'forbidden') {
      setFollowUp(null); setError(result.error.message); return;
    }
    if (!result.ok) throw new Error('Reporting request unavailable');
    const response = result.value;
    if (response.status === 'completed') { retainReceipt(response); return; }
    if (response.operationId !== operationId) throw new Error('Reporting response mismatch');
    await review({ operation: { kind: 'operation', operationId, cardId: response.cardId }, signal });
  }
  async function act(input: { action: 'load' | 'refresh' }) {
    if (input.action === 'refresh' && followUp?.kind === 'operation') return;
    if (!query.success) { setError('Choose a connection, account and a period of 1–31 days (end exclusive).'); return; }
    await perform({ error: input.action === 'refresh' ? 'Refresh response unavailable. Check status before requesting another refresh.' : 'Results unavailable. Check the connection and try again.', work: async ({ signal }) => {
      const operationId = runtime.ids.next({});
      setReport(null);
      if (input.action === 'refresh') {
        setFollowUp({ kind: 'operation', operationId }); setStatus('');
      }
      const result = await reportingCall({ api, call: { name: input.action === 'load' ? 'om_measure_results' : 'om_measure_refresh', input: { query: query.data }, operationId }, signal });
      if (signal.aborted) return;
      if (input.action === 'refresh') { await receiveRefresh({ result, operationId, signal }); return; }
      if (!result.ok && result.error.code === 'expired') {
        setError(result.error.message); return;
      }
      if (!result.ok || result.value.status !== 'completed') throw new Error('Reporting request unavailable');
      setReport(resultsSchema.parse(result.value.output));
    } });
  }
  function update(input: Partial<typeof form>) {
    controller.current?.abort(); controller.current = runtime.abort(); pending.current = false; setBusy(false);
    setForm(current => ({ ...current, ...input })); setReport(null); setStatus(''); setError(''); setFollowUp(null); setCard(null);
  }
  // React change/click callback ABIs; all derived state and handlers stay outside TSX.
  const onConnection = (event: ChangeEvent<HTMLSelectElement>) => update({ connectionId: event.target.value });
  const onAccount = (event: ChangeEvent<HTMLInputElement>) => update({ accountId: event.target.value });
  const onStart = (event: ChangeEvent<HTMLInputElement>) => update({ start: event.target.value });
  const onEnd = (event: ChangeEvent<HTMLInputElement>) => update({ end: event.target.value });
  const load = () => { void act({ action: 'load' }); }, refresh = () => { void act({ action: 'refresh' }); };
  const checkStatus = () => {
    if (!followUp) return;
    const { operationId } = followUp;
    void perform({ error: 'Refresh status unavailable. Check status again to confirm the outcome.',
      work: followUp.kind === 'operation' ? async ({ signal }) => {
        const result = await api.operation?.({ operationId, signal });
        if (signal.aborted) return;
        if (!result?.ok || result.value.operationId !== operationId) throw new Error('Operation unavailable');
        const value = result.value;
        switch (value.status) {
          case 'completed': retainReceipt(value); return;
          case 'pending': await review({ operation: { ...followUp, cardId: value.cardId ?? followUp.cardId }, signal }); return;
          case 'failed': setFollowUp(null); setCard(null); setStatus(''); setError(value.error.message); return;
          case 'unknown': setCard(null); setStatus(''); throw new Error('Outcome unresolved');
          case 'cancelled': case 'interrupted': setFollowUp(null); setCard(null); setStatus(`Refresh request ${value.status}.`); return;
        }
      } : async ({ signal }) => {
        const { jobId } = followUp;
        const result = await reportingCall({ api, call: { name: 'om_jobs_get', input: { jobId }, operationId: runtime.ids.next({}) }, signal });
        if (signal.aborted) return;
        if (!result.ok || result.value.status !== 'completed') throw new Error('Job unavailable');
        const job = jobSchema.parse(result.value.output);
        if (job.jobId !== jobId || job.operationId !== operationId) throw new Error('Job identity mismatch');
        setStatus(jobStatuses[job.state]);
      } });
  };
  return { form, connections, busy, error, status, emptyConnections: !busy && !error && connections.length === 0, reconnect: selected?.status === 'reconnect_required',
    disconnected: selected?.status === 'disconnected', display: report ? resultsDisplay({ report }) : null,
    onConnection, onAccount, onStart, onEnd, load, refresh, card, checkingAvailable: followUp !== null, awaitingOperation: followUp?.kind === 'operation', checkStatus };
}
/** Restore a receipt only for a connection visible in the current owner scope. */
function readReceipt(required: { storage: MeasureProps['storage']; connections: IntegrationSummary[] }) {
  try {
    const stored = required.storage?.getItem(receiptKey);
    if (!stored || stored.length > 4096) return null;
    const parsed = savedReceiptSchema.safeParse(JSON.parse(stored));
    if (!parsed.success) return null;
    const { pluginId, connectionId } = parsed.data.query;
    return required.connections.some(item => item.connectionId === connectionId && item.pluginId === pluginId) ? parsed.data : null;
  } catch { return null; }
}

export type MeasureDisplay = NonNullable<ReturnType<typeof useMeasure>['display']>;
