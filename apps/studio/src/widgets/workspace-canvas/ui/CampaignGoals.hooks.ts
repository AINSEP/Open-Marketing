/** Reads shown beside a campaign's own settings: actual cost per lead and the brand kit's offers. */
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { campaignKeySchema, idSchema, ratioResultSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRow, StudioRuntime } from '../../../shared/api/index.js';
import { readBrandRevision } from './BrandProfile.hooks.js';

type Reads = { api: StudioApiPort; runtime: StudioRuntime };
type ToolInput = Parameters<NonNullable<StudioApiPort['tool']>>[0]['call']['input'];
const day = 86_400_000;
const accountSchema = z.object({ account: z.object({ pluginId: idSchema, connectionId: idSchema, accountId: idSchema }).nullable() });
const resultsSchema = z.object({ currency: z.string().length(3).nullable(),
  campaigns: z.array(z.object({ campaign: campaignKeySchema, cplMicros: ratioResultSchema })).max(5000) });

async function toolOutput({ api, runtime, name, input, signal }: Reads & { name: 'om_measure_account_default' | 'om_measure_results'; input: ToolInput; signal: AbortSignal }) {
  const result = await api.tool?.({ call: { name, input, operationId: runtime.ids.next({}) }, signal });
  return result?.ok && result.value.status === 'completed' ? result.value.output : undefined;
}

/** Saved results for the last 30 days. Anything short of one matching campaign with spend and leads is null.
 * @complexity Two bounded reads and at most 5,000 rows. */
async function readCostPerLead({ row, api, runtime, signal }: Reads & { row: StudioRow; signal: AbortSignal }): Promise<{ amount: number; currency: string } | null> {
  const found = accountSchema.safeParse(await toolOutput({ api, runtime, name: 'om_measure_account_default', input: {}, signal }));
  if (!found.success || !found.data.account) return null;
  const account = found.data.account;
  const now = runtime.clock.now({});
  const date = ({ epoch }: { epoch: number }) => new Date(epoch).toISOString().slice(0, 10);
  const query = { ...account, days: { start: date({ epoch: now - 29 * day }), end: date({ epoch: now + day }) } };
  const results = resultsSchema.safeParse(await toolOutput({ api, runtime, name: 'om_measure_results', input: { query }, signal }));
  if (!results.success) return null;
  return costFromRows({ results: results.data, accountId: account.accountId, references: row.vendorReferences ?? [] });
}

/** Zero spend reads as missing data, never as free leads. */
export function costFromRows({ results, accountId, references }: { results: z.infer<typeof resultsSchema>; accountId: string; references: readonly string[] }) {
  const rows = results.campaigns.filter(item => item.campaign.accountId === accountId && references.includes(item.campaign.vendorCampaignId));
  const cost = rows.length === 1 ? rows[0].cplMicros : undefined;
  if (cost?.status !== 'exact' || cost.numerator === '0' || !results.currency) return null;
  return { amount: Number(cost.numerator) / Number(cost.denominator) / 1_000_000, currency: results.currency };
}

export function useCostPerLead({ row, api, runtime }: Reads & { row: StudioRow }) {
  const [cost, setCost] = useState<{ amount: number; currency: string } | null>(null);
  const wanted = !!row.targetCostPerLead && !!row.vendorReferences?.length;
  useEffect(() => {
    setCost(null);
    if (!wanted || !api.tool) return;
    const request = runtime.abort();
    void readCostPerLead({ row, api, runtime, signal: request.signal })
      .then(value => { if (!request.signal.aborted) setCost(value); }).catch(() => { /* Keep the metric unavailable when its optional read fails. */ return undefined; });
    return () => request.abort();
  }, [api, runtime, row, wanted]);
  return cost;
}

/** A saved offer stays in the list after the brand kit drops it. */
export function offerOptions({ offers, saved, none }: { offers: readonly string[] | null; saved: string | undefined; none: string }) {
  const names = [...new Set([...(offers ?? []), ...(saved ? [saved] : [])])];
  return [{ value: '', label: none }, ...names.map(name => ({ value: name, label: name }))];
}

/** Offer names in the confirmed brand kit; null until a read succeeds. */
export function useBrandOffers({ api, runtime, wanted }: Reads & { wanted: boolean }) {
  const [offers, setOffers] = useState<string[] | null>(null);
  useEffect(() => {
    if (!wanted || !api.tool) return;
    const request = runtime.abort();
    void readBrandRevision({ api, runtime, name: 'om_brand_confirmed', signal: request.signal })
      .then(revision => { if (!request.signal.aborted) setOffers(revision?.kit.offers.map(offer => offer.name) ?? []); })
      .catch(() => { /* A failed catalog refresh leaves the saved offer usable. */ return undefined; });
    return () => request.abort();
  }, [api, runtime, wanted]);
  return offers;
}
