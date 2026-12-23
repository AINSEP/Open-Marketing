import { useT } from '@jini-ai/ui';
/** Tracking setup uses the shared tool transport; all generated code stays inert text. */
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { z } from 'zod';
import { campaignKeySchema, epochSchema, parseBoundary } from '@open-marketing/contracts';
import type { Outcome, ToolCall } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useAccountLink } from '../../../shared/integrations/account-link.hooks.js';
import { useAccountCheck, useAdChoices } from '../../../shared/integrations/ad-choices.hooks.js';
import { connectionFor, useAdConnections, type AdConnections } from '../../../shared/integrations/ad-connections.hooks.js';
import type { MeasureAccount } from '../../../shared/integrations/default-account.js';
import { selectChange } from '../../../shared/ui/select-change.js';

const destinationSchema = z.url({ protocol: /^https$/ }).max(2048);
const campaignKeysSchema = z.array(campaignKeySchema).max(2);
const setupOutputSchema = z.strictObject({ source: z.string().max(64512), campaignUrlTemplates: z.array(z.strictObject({ campaignKey: campaignKeySchema, template: z.string().max(4096) })).max(2),
  consentBanner: z.strictObject({ head: z.string().max(65536), body: z.string().max(65536) }) });
const readinessSchema = z.strictObject({ status: z.enum(['missing', 'stale', 'ready']), heartbeatAt: epochSchema.nullable(), fallbackUrl: z.url({ protocol: /^https$/ }).nullable(),
  publishedForms: z.array(z.strictObject({ slug: z.string(), publicationId: z.string(), url: z.url({ protocol: /^https$/ }) })).max(10).default([]),
  testUrl: z.url({ protocol: /^https$/ }).nullable().default(null) });
export type TrackingTemplate = z.infer<typeof setupOutputSchema>['campaignUrlTemplates'][number];
export type TrackingProps = { api: StudioApiPort; runtime: StudioRuntime };
export type TrackingCampaignKey = z.infer<typeof campaignKeySchema>;

/** Blank optional rows are omitted; populated rows keep the existing CampaignKey payload. */
function setupInput(required: { destinationUrl: string; campaignKeys: TrackingCampaignKey[]; consentBanner: boolean }) {
  return parseBoundary({ schema: z.strictObject({ destinationUrl: destinationSchema, campaignKeys: campaignKeysSchema, consentBanner: z.boolean() }),
    input: { ...required, campaignKeys: required.campaignKeys.filter(key => Object.values(key).some(Boolean)) } });
}
function unavailable(required: { message: string }): Outcome<never> {
  return { ok: false, error: { code: 'unavailable', message: required.message, retryable: false } };
}

/** One bounded tool request; runtime supplies cancellation, IDs and deadline. No polling/retry. */
async function trackingCall(required: TrackingProps & { name: 'om_web_events_snippet' | 'om_tracking_readiness'; input: ToolCall['input']; controller: AbortController }): Promise<Outcome<unknown>> {
  const { controller, runtime } = required;
  const handle = runtime.timers.schedule({ delayMs: 25000, callback: () => controller.abort() });
  try {
    const result = await required.api.tool?.({ call: { name: required.name, input: required.input, operationId: runtime.ids.next({}) }, signal: controller.signal });
    if (!result?.ok || result.value.status !== 'completed') return unavailable({ message: 'Tracking request unavailable. Check connections and try again.' });
    return { ok: true, value: result.value.output };
  } catch { return unavailable({ message: 'Tracking request unavailable.' }); }
  finally { runtime.timers.cancel({ handle }); }
}

/** A plugin choice prefills its only account. A typed account is kept; an earlier prefill follows the plugin. */
export function withPlugin({ key, pluginId, account }: { key: TrackingCampaignKey; pluginId: string; account: MeasureAccount | null }): TrackingCampaignKey {
  const prefill = ({ id }: { id: string }) => account?.pluginId === id ? account.accountId : '';
  const typed = key.accountId && key.accountId !== prefill({ id: key.pluginId }) ? key.accountId : '';
  return { ...key, pluginId, accountId: typed || prefill({ id: pluginId }) };
}

export function hasLinkedPlugin({ keys }: { keys: readonly TrackingCampaignKey[] }): boolean {
  return keys.some(key => key.pluginId);
}

/** Form state and visitor-install text; editing inputs discards previous evidence.
 * @example useTracking({ api, runtime })
 * @complexity <=2 campaign keys and one bounded tool request per action, no background work.
 */
/** An account or campaign picked or typed. A campaign belongs to one account, so another account starts without one. */
export function withChoice({ key, field, value }: { key: TrackingCampaignKey; field: 'accountId' | 'vendorCampaignId'; value: string }): TrackingCampaignKey {
  const otherAccount = field === 'accountId' && key.accountId !== '' && value !== key.accountId;
  return { ...key, [field]: value, ...(otherAccount ? { vendorCampaignId: '' } : {}) };
}

/** The names for one campaign row; nothing is read until its ad platform, then its account, is chosen. */
export function useCampaignChoices({ api, runtime, ads, campaignKey }: { api: TrackingProps['api']; runtime: TrackingProps['runtime'];
  ads: AdConnections; campaignKey: TrackingCampaignKey }) {
  const { pluginId, accountId } = campaignKey;
  const connectionId = connectionFor({ ads, pluginId });
  const connection = connectionId ? { pluginId, connectionId } : null;
  const accounts = useAdChoices({ api, runtime, query: connection && { ...connection, accountId: null, kind: 'account' } });
  const campaigns = useAdChoices({ api, runtime, query: connection && accountId ? { ...connection, accountId, kind: 'campaign' } : null });
  const accountCheck = useAccountCheck({ api, runtime, connection, accounts, accountId });
  const accountLink = useAccountLink({ api, runtime, connection, accounts, accountCheck, accountId });
  return { accounts, accountCheck, accountLink, campaigns };
}

export function useTracking(required: TrackingProps) {
  const t = useT();
  const ads = useAdConnections(required);
  const [destinationUrl, setDestination] = useState('');
  const [campaignKeys, setCampaignKeys] = useState<TrackingCampaignKey[]>([
    { pluginId: '', accountId: '', vendorCampaignId: '' }, { pluginId: '', accountId: '', vendorCampaignId: '' },
  ]);
  const [fallbackSlug, setFallback] = useState('');
  const [consentBanner, setConsentBanner] = useState(true);
  const [setup, setSetup] = useState<z.infer<typeof setupOutputSchema> | null>(null);
  const [readiness, setReadiness] = useState<z.infer<typeof readinessSchema> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const active = useRef<AbortController | null>(null);
  // A replaced API or runtime scope cancels the request still running against the previous scope.
  useEffect(() => () => { active.current?.abort(); }, [required.api, required.runtime]);
  const request = async (input: { name: 'om_web_events_snippet' | 'om_tracking_readiness'; input: ToolCall['input'] }) => {
    if (active.current) return unavailable({ message: 'A tracking request is already running.' });
    const controller = required.runtime.abort();
    active.current = controller;
    setBusy(true); setError('');
    try {
      const result = await trackingCall({ ...required, ...input, controller });
      if (controller.signal.aborted) return unavailable({ message: 'Tracking request cancelled or timed out.' });
      return result;
    } finally { active.current = null; setBusy(false); }
  };
  const generate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setSetup(null);
    const input = setupInput({ destinationUrl, campaignKeys, consentBanner });
    if (!input.ok) { setError('Enter an HTTPS destination. For each campaign, fill in all three fields or leave the row blank.'); return; }
    const result = await request({ name: 'om_web_events_snippet', input: input.value });
    const parsed = result.ok ? setupOutputSchema.safeParse(result.value) : null;
    if (!parsed?.success) { setError('Could not generate tracking setup. Check the destination and connected accounts.'); return; }
    setSetup(parsed.data);
  };
  const checkReadiness = async () => {
    setReadiness(null);
    const query = destinationSchema.safeParse(destinationUrl).success ? new URL(destinationUrl).search.slice(1) : '';
    const input = z.strictObject({ destinationUrl: destinationSchema, fallbackSlug: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(), testQuery: z.string().max(1024).optional() })
      .safeParse({ destinationUrl, fallbackSlug: fallbackSlug || undefined, testQuery: query || undefined });
    if (!input.success) { setError('Enter an HTTPS destination and a valid optional form slug.'); return; }
    const result = await request({ name: 'om_tracking_readiness', input: input.data });
    const parsed = result.ok ? readinessSchema.safeParse(result.value) : null;
    if (!parsed?.success) { setError('Could not check tracking readiness.'); return; }
    setReadiness(parsed.data);
  };
  const changeDestination = (event: ChangeEvent<HTMLInputElement>) => { setDestination(event.target.value); setSetup(null); setReadiness(null); };
  function choosePlugin({ index, pluginId }: { index: number; pluginId: string }) {
    setCampaignKeys(current => current.map((key, row) => row === index ? withPlugin({ key, pluginId, account: ads.account }) : key));
    setSetup(null);
  }
  const pluginChanges = [
    selectChange({ change: ({ value }) => choosePlugin({ index: 0, pluginId: value }) }),
    selectChange({ change: ({ value }) => choosePlugin({ index: 1, pluginId: value }) }),
  ];
  function chooseKey(choice: { index: number; field: 'accountId' | 'vendorCampaignId'; value: string }) {
    setCampaignKeys(current => current.map((key, row) => row === choice.index ? withChoice({ ...choice, key }) : key));
    setSetup(null);
  }
  const keyChanges = [0, 1].map(index => ({
    accountId: ({ value }: { value: string }) => chooseKey({ index, field: 'accountId', value }),
    vendorCampaignId: ({ value }: { value: string }) => chooseKey({ index, field: 'vendorCampaignId', value }),
  }));
  const changeConsentBanner = (event: ChangeEvent<HTMLInputElement>) => { setConsentBanner(event.target.checked); setSetup(null); };
  const changeFallback = (event: ChangeEvent<HTMLInputElement>) => { setFallback(event.target.value); setReadiness(null); };
  const selectSource = () => { sourceRef.current?.focus(); sourceRef.current?.select(); };
  const selectFallback = () => { if (readiness?.fallbackUrl) { setDestination(readiness.fallbackUrl); setSetup(null); setReadiness(null); } };
  return { api: required.api, runtime: required.runtime, ads, pluginChanges, keyChanges, destinationUrl, campaignKeys, fallbackSlug, consentBanner, setup, readiness, busy, error: error && t(error), sourceRef,
    generate, checkReadiness, changeDestination, changeConsentBanner, changeFallback, selectSource, selectFallback };
}
