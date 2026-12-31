/** Display projections only; reporting ownership and authority stay on the server. */
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useI18n } from '@jini-ai/ui';
import { z } from 'zod';
import { appErrorSchema, campaignKeySchema, epochSchema, idSchema, reportMetricsInputSchema, metricValuesSchema, timeWindowSchema } from '@open-marketing/contracts';
import { connectionOptions, readAdConnections, type AdConnection, type MeasureAccount } from '../../../entities/integrations/index.js';
import type { ConfirmationCard, IntegrationSummary, Outcome, ToolCall, ToolResult } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { leadCountText, metricText, observationText, reportingPeriod, scaledMetricText } from '../../../widgets/workspace-canvas/index.js';

type Copy = Pick<ReturnType<typeof useI18n>, 'locale' | 't'>;
export type MeasureProps = { api: StudioApiPort; runtime: StudioRuntime; storage?: Pick<Storage, 'getItem' | 'setItem'> | null };
const querySchema = z.strictObject({ pluginId: idSchema, connectionId: idSchema, accountId: idSchema,
  days: reportMetricsInputSchema.shape.days.refine(days => Date.parse(days.end) - Date.parse(days.start) <= 31 * 86400000) });
const leadSchema = z.discriminatedUnion('status', [z.object({ status: z.literal('available'), count: epochSchema }),
  z.object({ status: z.literal('unavailable'), reason: appErrorSchema.shape.code })]);
const resultsSchema = z.object({ query: querySchema, currency: z.string().length(3).nullable(), timezone: z.string().max(100).nullable(),
  attributionModel: z.literal('last_paid_touch_30d.v1'), workspaceUnattributed: leadSchema,
  leadWindow: timeWindowSchema.optional(), complete: z.boolean(), missingDays: z.array(z.iso.date()).max(31),
  campaigns: z.array(z.object({ campaign: campaignKeySchema, metrics: metricValuesSchema, verifiedLeads: leadSchema })).max(5000),
  observations: z.array(z.object({ day: z.iso.date(), retrievedAt: epochSchema, dataThrough: epochSchema,
    freshness: z.enum(['fresh', 'stale']), finality: z.enum(['provisional', 'final']), restated: z.boolean() })).max(31) });
/** A report is displayed only for the exact scope that was requested. */
function sameQuery(required: { actual: z.infer<typeof querySchema>; expected: z.infer<typeof querySchema> }): boolean {
  const { actual, expected } = required;
  return actual.pluginId === expected.pluginId && actual.connectionId === expected.connectionId && actual.accountId === expected.accountId
    && actual.days.start === expected.days.start && actual.days.end === expected.days.end;
}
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
async function reportingCall(required: { api: StudioApiPort; call: ToolCall & { name: 'om_measure_results' | 'om_measure_refresh' | 'om_jobs_get' }; signal: AbortSignal }) {
  const response = await required.api.tool?.({ call: required.call, signal: required.signal });
  if (!response) throw new Error('Reporting request unavailable');
  return response;
}

/** The reporting API uses the generic unavailable code when it has no more specific reason. */
function detailedLeadCount({ value }: { value: z.infer<typeof leadSchema> }) {
  return value.status === 'unavailable' && value.reason === 'unavailable' ? undefined : value;
}

/** Localized display of persisted evidence, bounded by the results schema. */
function verifiedLeadHref({ row, report }: { row: z.infer<typeof resultsSchema>['campaigns'][number]; report: z.infer<typeof resultsSchema> }) {
  if (!report.leadWindow || row.verifiedLeads.status !== 'available' || row.verifiedLeads.count === 0) return;
  return '#activity?' + new URLSearchParams({ tab: 'leads', campaign: JSON.stringify(row.campaign), createdAt: JSON.stringify(report.leadWindow) }).toString();
}
function resultsDisplay({ report, ...copy }: Copy & { report: z.infer<typeof resultsSchema> }) {
  const { t } = copy;
  return { ...reportingPeriod({ days: report.query.days, missingDays: report.missingDays, ...copy }), timezone: report.timezone ?? t('Unavailable'),
    coverage: report.complete ? t('Complete') : t('Incomplete'),
    unattributed: leadCountText({ value: detailedLeadCount({ value: report.workspaceUnattributed }), ...copy }),
    rows: report.campaigns.map(row => ({ id: row.campaign.vendorCampaignId, leadHref: verifiedLeadHref({ row, report }),
      spend: scaledMetricText({ value: row.metrics.spend, ...copy }) + (typeof row.metrics.spend === 'string' ? ` ${report.currency ?? t('Unknown currency')}` : ''),
      impressions: metricText({ value: row.metrics.impressions, ...copy }), clicks: metricText({ value: row.metrics.clicks, ...copy }),
      conversions: scaledMetricText({ value: row.metrics.vendorConversions, ...copy }), leads: leadCountText({ value: detailedLeadCount({ value: row.verifiedLeads }), ...copy }) })),
    observations: report.observations.map(item => observationText({ item, ...copy })) };
}

/** One explicit results read or enqueue per action; integrations supply readiness.
 * Editing the query clears old evidence; unmount aborts I/O. No polling or retries.
 * @example useMeasure({ api, runtime })
 * @complexity <=100 connections, <=5,000 campaign rows and <=31 evidence dates.
 */
export function useMeasure(required: MeasureProps) {
  const { t, locale } = useI18n();
  const { api, runtime, storage } = required;
  const [defaultAccount, setDefaultAccount] = useState<MeasureAccount | null>(null);
  const [connections, setConnections] = useState<AdConnection[] | null>(null);
  const [form, setForm] = useState({ connectionId: '', accountId: '', start: '', end: '' });
  const [report, setReport] = useState<z.infer<typeof resultsSchema> | null>(null);
  const [busy, setBusy] = useState(true), [error, setError] = useState(''), [status, setStatus] = useState('');
  const [followUp, setFollowUp] = useState<RefreshFollowUp | null>(null);
  const [card, setCard] = useState<ConfirmationCard | null>(null);
  const [attempt, setAttempt] = useState(0), [retryLoad, setRetryLoad] = useState<(() => void) | undefined>(undefined);
  const controller = useRef<AbortController | null>(null), pending = useRef(false), retrying = useRef(false);
  const selected = connections?.find(item => item.connectionId === form.connectionId);
  const query = querySchema.safeParse({ pluginId: selected?.pluginId, connectionId: form.connectionId, accountId: form.accountId,
    days: { start: form.start, end: form.end } });

  /** API response is validated before any selector or readiness state is accepted. */
  async function initialize(input: { signal: AbortSignal }) {
    try {
      const ads = await readAdConnections({ api, runtime, signal: input.signal });
      if (input.signal.aborted) return;
      if (ads.failed) throw new Error('Integrations unavailable');
      setError(''); setRetryLoad(undefined);
      setConnections(ads.connections);
      const saved = readReceipt({ storage, connections: ads.connections });
      setDefaultAccount(ads.account);
      setForm(initializeForm({ account: ads.account, saved, connections: ads.connections }));
      if (saved) setFollowUp({ kind: 'job', jobId: saved.receipt.jobId, operationId: saved.receipt.operationId });
    } catch {
      if (input.signal.aborted) return;
      setError('Connections unavailable. Open Agent Plugins to check your setup.');
      setRetryLoad(() => () => { retrying.current = true; setAttempt(current => current + 1); });
    }
    finally { if (!input.signal.aborted) { pending.current = false; setBusy(false); } }
  }
  useEffect(() => {
    const active = runtime.abort(); controller.current = active; pending.current = true; setBusy(true);
    setConnections(null); setDefaultAccount(null); setReport(null); setStatus(''); setFollowUp(null); setCard(null);
    // Try again keeps its failure message mounted until the new read settles.
    if (!retrying.current) { setError(''); setRetryLoad(undefined); }
    retrying.current = false;
    void initialize({ signal: active.signal });
    return () => controller.current?.abort();
  }, [api, runtime, storage, attempt]);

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
      const parsed = resultsSchema.parse(result.value.output);
      if (!sameQuery({ actual: parsed.query, expected: query.data })) throw new Error('Reporting response mismatch');
      setReport(parsed);
    } });
  }
  function update(input: Partial<typeof form>) {
    controller.current?.abort(); controller.current = runtime.abort(); pending.current = false; setBusy(false);
    setForm(current => ({ ...current, ...input })); setReport(null); setStatus(''); setError(''); setFollowUp(null); setCard(null);
  }
  // React change/click callback ABIs; all derived state and handlers stay outside TSX.
  const onConnection = ({ value }: { value: string }) => { if (!busy) update({ connectionId: value, accountId: defaultAccount?.connectionId === value ? defaultAccount.accountId : '' }); };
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
          case 'cancelled': case 'interrupted': setFollowUp(null); setCard(null); setStatus(value.status === 'cancelled' ? 'Refresh request cancelled.' : 'Refresh request interrupted.'); return;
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
  return { retryLoad, form, accountName: matchingAccountLabel({ form, account: defaultAccount }), busy, error: error && t(error), status: status && t(status), emptyConnections: !busy && connections?.length === 0, reconnect: selected?.status === 'reconnect_required',
    connectionOptions: [{ value: '', label: t('Choose a connection') }, ...connectionOptions({ connections: connections ?? [] })],
    disconnected: selected?.status === 'disconnected', display: report ? resultsDisplay({ report, t, locale }) : null,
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
  } catch { /* Malformed preferences cannot identify an active connection. */ return null; }
}

function initializeForm(input: { account: MeasureAccount | null; saved: ReturnType<typeof readReceipt>; connections: IntegrationSummary[] }) {
  if (input.saved) {
    const { connectionId, accountId, days } = input.saved.query;
    return { connectionId, accountId, ...days };
  }
  return { connectionId: input.account?.connectionId ?? input.connections[0]?.connectionId ?? '',
    accountId: input.account?.accountId ?? '', start: '', end: '' };
}
function matchingAccountLabel({ form, account }: { form: { connectionId: string; accountId: string }; account: MeasureAccount | null }) {
  return account?.connectionId === form.connectionId && account.accountId === form.accountId ? account.label : '';
}

export type MeasureDisplay = NonNullable<ReturnType<typeof useMeasure>['display']>;
