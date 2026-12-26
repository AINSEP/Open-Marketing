/** Activity reads a minimal alert projection; persistence and authority stay on the server. */
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@jini-ai/ui';
import { z } from 'zod';
import { epochSchema, idSchema, metricValuesSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { formatDateTime } from '../../../shared/ui/format-date.js';
import { leadSourceLabels } from '../../../shared/ui/lead-source.js';

/** OM-verified lead count, or the server's reason it is unavailable. */
const leadCountSchema = z.discriminatedUnion('status', [z.object({ status: z.literal('available'), count: epochSchema }),
  z.object({ status: z.literal('unavailable'), reason: z.string() })]);
/** Minimal display projection; the server owns full row validation, source identity and byte bounds. */
const weeklySchema = z.object({ days: z.object({ start: z.iso.date(), end: z.iso.date() }),
  currency: z.string().nullable(), timezone: z.string().nullable(), complete: z.boolean(), missingDays: z.array(z.iso.date()).max(31),
  observations: z.array(z.object({ day: z.iso.date(), retrievedAt: epochSchema, dataThrough: epochSchema,
    freshness: z.enum(['fresh', 'stale']), restated: z.boolean() })).max(31),
  campaigns: z.array(z.object({ campaign: z.object({ vendorCampaignId: idSchema }), metrics: metricValuesSchema,
    verifiedLeads: leadCountSchema })).max(10), omittedCampaigns: z.number().int().nonnegative(),
  workspaceUnattributed: leadCountSchema.optional() });
/** Only displayed fields are projected; approver identities stay opaque. */
const noticeSchema = z.object({ noticeId: idSchema, createdAt: epochSchema,
  candidate: z.discriminatedUnion('kind', [z.object({ kind: z.enum(['approval_waiting', 'ad_disapproved', 'pacing', 'weekly_pacing', 'failure_burst']) }),
    z.object({ kind: z.literal('weekly_report'), report: weeklySchema }),
    z.object({ kind: z.literal('budget_pause'), outcome: z.enum(['paused', 'not_paused']), reason: z.string().max(40).optional(),
      campaignName: z.string().max(200).optional(), campaign: z.object({ vendorCampaignId: idSchema }) }),
    z.object({ kind: z.literal('new_lead'), leadId: idSchema.optional(), source: z.object({ kind: idSchema }), replyDraft: z.string().min(1).max(1000) }),
    z.object({ kind: z.literal('reminder'), title: z.string().min(1).max(200), body: z.string().min(1).max(4000), conversationId: idSchema.optional() })]),
  acknowledgement: z.object({ at: epochSchema }).nullable() });
const pageSchema = z.object({ items: z.array(noticeSchema).max(100), cursor: z.string().min(1).max(4096).nullable() });
type Notice = z.infer<typeof noticeSchema>;
/** The workspace's existing injected API and lifecycle dependencies. */
export interface AlertsFeedProps { readonly api: StudioApiPort; readonly runtime: StudioRuntime;
  openChat?(required: { conversationId: string }): void }
const titles: Record<Notice['candidate']['kind'], string> = {
  failure_burst: 'More failures than usual',
  approval_waiting: 'Approval waiting', ad_disapproved: 'Ad disapproved', pacing: 'Overspend / pacing',
  weekly_pacing: 'Spend is ahead of the weekly cap pace', weekly_report: 'Weekly report', new_lead: 'New lead', budget_pause: 'Budget pause', reminder: 'Reminder',
};
const unchecked = 'Not paused: current figures could not be checked.';
const notPaused: Record<string, string> = {
  already_paused: 'Not paused: it was already paused.', ended: 'Not paused: it has ended.',
  no_longer_over: 'Not paused: it is no longer over its budget.', no_current_figures: unchecked, figures_incomplete: unchecked, status_unavailable: unchecked,
  other_currency: 'Not paused: its spend is in a different currency from its budget.',
  pause_unconfirmed: 'Not paused: the ad platform did not confirm it. Check the campaign there.',
};

type BudgetPause = Extract<z.infer<typeof noticeSchema>['candidate'], { kind: 'budget_pause' }>;
function pauseDisplay({ candidate, t }: Pick<ReturnType<typeof useI18n>, 't'> & { candidate: BudgetPause }) {
  return { campaign: candidate.campaignName ?? candidate.campaign.vendorCampaignId,
    text: t(candidate.outcome === 'paused' ? 'Paused because it passed its budget.' : notPaused[candidate.reason ?? ''] ?? unchecked) };
}

type NewLead = Extract<Notice['candidate'], { kind: 'new_lead' }>;
/** The notice carries no contact details, so it says where the enquiry came from and links to the lead. */
function leadDisplay({ candidate, t }: Pick<ReturnType<typeof useI18n>, 't'> & { candidate: NewLead }) {
  return { source: t(leadSourceLabels[candidate.source.kind] ?? 'New lead'), replyDraft: candidate.replyDraft,
    href: candidate.leadId && '#activity?' + new URLSearchParams({ tab: 'leads', lead: candidate.leadId }).toString() };
}

type Copy = Pick<ReturnType<typeof useI18n>, 'locale' | 't'>;

/** Missing cells preserve unsupported vs unavailable; observed zero remains visible. O(1). */
export function metricText({ value, locale, t }: Copy & { value?: string | null }): string {
  if (value === undefined) return t('Unsupported');
  return value === null ? t('Unavailable') : locale === 'en' ? value : new Intl.NumberFormat(locale).format(BigInt(value));
}
/** Exact six-decimal display for currency micros and platform conversion millionths, without Number rounding. */
export function scaledMetricText(required: Copy & { value?: string | null }): string {
  if (required.value == null) return metricText(required);
  const digits = required.value.padStart(7, '0');
  const decimal = `${digits.slice(0, -6)}.${digits.slice(-6)}` as Intl.StringNumericLiteral;
  return new Intl.NumberFormat(required.locale, { maximumFractionDigits: 6, useGrouping: required.locale !== 'en' }).format(decimal);
}
/** Older notices predate the field and show Unavailable, never 0. O(1). */
export function leadCountText({ value, t, locale }: Copy & { value?: z.infer<typeof leadCountSchema> }): string {
  if (!value) return t('Unavailable');
  return value.status === 'available' ? new Intl.NumberFormat(locale).format(value.count) : t('Unavailable ({reason})', { reason: value.reason });
}

type ReportPeriod = { start: string; end: string };
export function reportingPeriod({ locale, t, days, missingDays }: Copy & { days: ReportPeriod; missingDays: readonly string[] }) {
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeZone: 'UTC' });
  const day = ({ value }: { value: string }) => locale === 'en' ? value : format.format(Date.parse(value));
  return { period: t('{start} to {end} (end exclusive)', { start: day({ value: days.start }), end: day({ value: days.end }) }),
    missingDays: missingDays.length ? new Intl.ListFormat(locale, { type: 'unit' }).format(missingDays.map(value => day({ value }))) : t('None') };
}

type ReportObservation = z.infer<typeof weeklySchema>['observations'][number] & { finality?: 'provisional' | 'final' };
export function observationText({ item, locale, t }: Copy & { item: ReportObservation }) {
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeZone: 'UTC' });
  const formatInstant = ({ value }: { value: number }) => formatDateTime({ value, locale });
  const vars = { day: locale === 'en' ? item.day : day.format(Date.parse(item.day)), freshness: item.freshness === 'fresh' ? t('fresh') : t('stale'),
    retrieved: formatInstant({ value: item.retrievedAt }), through: item.finality && item.dataThrough === 0 ? t('unknown') : formatInstant({ value: item.dataThrough }),
    finality: item.finality === 'final' ? t('final') : t('provisional') };
  const text = item.finality ? t('{day}: {freshness}; {finality}; retrieved {retrieved}; data through {through}', vars)
    : t('{day}: {freshness}; retrieved {retrieved}; data through {through}', vars);
  return item.restated ? t('{observation}; restated', { observation: text }) : text;
}
/** A scheduled run's notice leads to its chat, where the owner can finish what was not done. */
function chatOpener({ candidate, openChat }: { candidate: Notice['candidate']; openChat?: AlertsFeedProps['openChat'] }) {
  if (candidate.kind !== 'reminder' || !candidate.conversationId || !openChat) return undefined;
  const { conversationId } = candidate;
  return (): void => { openChat({ conversationId }); };
}
/** Display only; no cross-campaign totals or OM/vendor arithmetic. O(rows + days), bounded by the notice. */
function weeklyDisplay({ report, ...copy }: Copy & { report: z.infer<typeof weeklySchema> }) {
  const { t } = copy;
  return { ...reportingPeriod({ days: report.days, missingDays: report.missingDays, ...copy }),
    currency: report.currency ?? t('Unavailable'), timezone: report.timezone ?? t('Unavailable'),
    coverage: report.complete ? t('Complete') : t('Incomplete'),
    observations: report.observations.map(item => observationText({ item, ...copy })),
    campaigns: report.campaigns.map(item => ({ id: item.campaign.vendorCampaignId, spend: scaledMetricText({ value: item.metrics.spend, ...copy }),
      clicks: metricText({ value: item.metrics.clicks, ...copy }), impressions: metricText({ value: item.metrics.impressions, ...copy }),
      conversions: scaledMetricText({ value: item.metrics.vendorConversions, ...copy }),
      leads: item.verifiedLeads.status === 'available' ? leadCountText({ value: item.verifiedLeads, ...copy }) : t('Unavailable') })),
    omittedCampaigns: report.omittedCampaigns, unattributed: leadCountText({ value: report.workspaceUnattributed, ...copy }) };
}

/** One page per action, no polling. Refresh replaces loaded pages with current persisted state.
 * Failure retains existing rows; teardown aborts reads before they update the view.
 * @example useAlertsFeed({ api, runtime });
 * @complexity <=100 projected notices per read; memory grows only with explicit Load more actions.
 */
export function useAlertsFeed(required: AlertsFeedProps) {
  const { t, locale } = useI18n();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const [items, setItems] = useState<Notice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [queueFailed, setQueueFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState('');
  const controller = useRef<AbortController | null>(null);
  const loading = useRef(false);

  /** Read and validate one tool page; never turn failed or pending tool output into an empty feed. */
  const load = async (input: { cursor?: string }): Promise<void> => {
    if (!required.api.tool) { setLoaded(true); return; }
    if (loading.current) return;
    const signal = controller.current?.signal;
    loading.current = true; setBusy(true); setStatus('');
    try {
      const result = await required.api.tool?.({ call: { name: 'om_alerts_list', input: { limit: 25, ...input },
        operationId: required.runtime.ids.next({}) }, signal });
      if (!result?.ok || result.value.status !== 'completed') throw new Error('Alert feed unavailable');
      const page = pageSchema.parse(result.value.output);
      if (signal?.aborted) return;
      setItems(current => input.cursor ? [...current, ...page.items] : page.items);
      setCursor(page.cursor); setLoaded(true);
    } catch {
      if (!signal?.aborted) setStatus('Alerts unavailable. Refresh to try again.');
    } finally {
      if (!signal?.aborted) { loading.current = false; setBusy(false); }
    }
  };

  useEffect(() => {
    const active = required.runtime.abort(); controller.current = active; loading.current = false;
    setItems([]); setCursor(null); setLoaded(false);
    void load({});
    return () => active.abort();
  }, [required.api, required.runtime]);

  /** Owner writes once, then reads persisted state; failure keeps the current rows. */
  const acknowledge = async (input: { noticeId: string }): Promise<void> => {
    if (busy || !required.api.acknowledgeAlert) return;
    setBusy(true);
    const result = await required.api.acknowledgeAlert({ noticeId: input.noticeId, signal: controller.current?.signal });
    if (!result.ok) {
      setStatus('Acknowledge failed. Refresh to try again.'); setBusy(false);
      return;
    }
    void load({});
  };

  const refresh = (): void => { setRevision(previous => previous + 1); void load({}); };
  const loadMore = (): void => { if (cursor) void load({ cursor }); };
  const reportQueueFailure = ({ failed }: { failed: boolean }): void => { setQueueFailed(failed); };
  return { rows: items.filter(item => queueFailed || !(required.api.approvalQueue && required.api.approvalCard) || item.candidate.kind !== 'approval_waiting').map(item => ({ noticeId: item.noticeId, title: t(titles[item.candidate.kind]),
    createdAt: date.format(item.createdAt), acknowledged: item.acknowledgement !== null, busy,
    onAcknowledge: item.acknowledgement === null && required.api.acknowledgeAlert
      ? (): void => { void acknowledge({ noticeId: item.noticeId }); } : undefined,
    diagnostics: item.candidate.kind === 'failure_burst',
    lead: item.candidate.kind === 'new_lead' ? leadDisplay({ candidate: item.candidate, t }) : null,
    pause: item.candidate.kind === 'budget_pause' ? pauseDisplay({ candidate: item.candidate, t }) : null,
    reminder: item.candidate.kind === 'reminder' ? item.candidate : null,
    onOpenChat: chatOpener({ candidate: item.candidate, openChat: required.openChat }),
    weekly: item.candidate.kind === 'weekly_report' ? weeklyDisplay({ report: item.candidate.report, t, locale }) : null })),
    busy, loaded, revision, reportQueueFailure, status: status && t(status), hasMore: cursor !== null, refresh, loadMore };
}
/** Row props are derived from the hook's display model. */
export type AlertRowProps = ReturnType<typeof useAlertsFeed>['rows'][number];
