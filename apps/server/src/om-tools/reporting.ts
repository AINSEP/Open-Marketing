import { parseBoundary, ratioResultSchema, timeWindowSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { adResultsQuerySchema, adResultsSchema } from '../composition/ad-results.js';
import { localDayStart } from '../composition/reporting.js';
import { localFailure } from '../composition/local-auth.js';
import { campaignResultsQuerySchema, campaignResultsSchema, costGoal, type CampaignResults } from '@open-marketing/measure';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

/** Results and refresh share the existing tool transport and jobs outbox.
 * Refresh reads vendor metrics into local reporting records.
 * @complexity O(1) declarations; one bounded service call per invocation.
 */
export const savedResultsToolName = 'om_measure_results';
const reportingQuerySchema = z.strictObject({ query: adResultsQuerySchema.partial({ vendorAdId: true }).describe('Reporting account, date interval and optional ad ID.') });

const reportActions = { export: false, schedule: false, share: false, browserImport: false } as const;
const resultsOutput = campaignResultsSchema.extend({ leadWindow: timeWindowSchema.optional(),
    campaigns: campaignResultsSchema.shape.campaigns.element.extend({ cplMicros: ratioResultSchema }).array().max(5000),
    provenance: z.strictObject({ source: z.literal('saved_account'), currency: campaignResultsSchema.shape.currency,
        window: campaignResultsQuerySchema.shape.days, timezone: campaignResultsSchema.shape.timezone }),
    reportActions: z.strictObject({ export: z.literal(false), schedule: z.literal(false), share: z.literal(false), browserImport: z.literal(false) }) });
function leadWindow({ value }: { value: CampaignResults }) {
    if (!value.timezone) return undefined;
    const start = localDayStart({ day: value.query.days.start, timezone: value.timezone });
    const end = localDayStart({ day: value.query.days.end, timezone: value.timezone });
    return start === null || end === null ? undefined : { start, end };
}
/** Actual cost per verified lead per row, from the measure feature's exact calculation. */
function withCostPerLead({ rows }: { rows: CampaignResults['campaigns'] }) {
    return rows.map(row => ({ ...row, cplMicros: costGoal({ spend: row.metrics.spend ?? null,
        leads: row.verifiedLeads.status === 'available' ? row.verifiedLeads.count : null, target: null }).cplMicros }));
}
export function savedResultsDefinition(required: { reporting: NonNullable<OmFeatureServices['reporting']> }): OmToolDefinition {
    return { ...serviceDefinition({ name: savedResultsToolName, capability: `Read campaign results with attributed and unattributed verified lead counts for enquiries.
Use when: You need saved clicks, impressions, spend or verified leads for an account or ad.
Don't use when: You want to fetch new numbers from the ad platform — use om_measure_refresh instead.
Arguments: Use the account identifiers and local reporting days. Provide vendorAdId for one ad's saved metrics and deployment plan.
Returns: Campaign results with observations, missingDays, and attributed and unattributed verified lead counts for enquiries, or the saved ad result. Each campaign row has cplMicros, the exact cost per verified lead in account-currency micros. Leads the owner entered by hand are not verified and are not counted; they stay in the lead inbox. Check coverage and provenance before reporting totals.
Side effects: None; read-only.
Fails when: The reporting window or account inputs are invalid (invalid_input) or saved ad reporting is unavailable (unavailable)`, policy: 'read',
        schema: reportingQuerySchema, outputSchema: z.union([resultsOutput, adResultsSchema]),
        async invoke({ context, value, signal }) {
            const { vendorAdId, ...account } = value.query;
            if (vendorAdId !== undefined) return required.reporting.adResults?.({ context, query: { ...account, vendorAdId } }, { signal })
                ?? localFailure({ code: 'unavailable', message: 'Ad reporting unavailable' });
            const result = await required.reporting.results({ context, query: account }, { signal });
            if (!result.ok) return result;
            const window = leadWindow(result);
            const { currency, timezone, query } = result.value;
            return { ok: true, value: { ...result.value, campaigns: withCostPerLead({ rows: result.value.campaigns }), ...(window ? { leadWindow: window } : {}),
                provenance: { source: 'saved_account' as const, currency, timezone, window: query.days }, reportActions } };
        } }),
        search: { keywords: ['campaign performance', 'saved ad results', 'historical metrics', 'verified lead counts'],
            queries: ['How are my campaigns doing?', 'Summarize the clicks and spend already captured for these dates.'] } };
}

export function reportingDefinitions(required: { reporting?: OmFeatureServices['reporting'] }): OmToolDefinition[] {
    const service = required.reporting;
    if (!service) return [];
    return [
        savedResultsDefinition({ reporting: service }),
        ...(service.defaultAccount ? [{ ...serviceDefinition({ name: 'om_measure_account_default', schema: z.strictObject({}), policy: 'read',
            capability: `Find the single connected account eligible for default reporting.
Use when: You have no selected reporting account or want to discover its name and IDs.
Don't use when: You already know which account to read — use om_measure_results instead.
Arguments: The active workspace determines eligible reporting accounts.
Returns: A default account result if there is exactly one eligible binding. Use its IDs in the reporting query.
Side effects: None; read-only.
Fails when: The lookup is cancelled (cancelled) or the connected reporting inventory cannot be read`,
            invoke: ({ context, signal }) => service.defaultAccount!({ context }, { signal }) }),
            search: { keywords: ['default reporting account', 'selected ad reporting account', 'metrics account'],
                queries: ['Which ad account is selected by default for reporting?'] } }] : []),
        { ...serviceDefinition({ name: 'om_measure_refresh', capability: `Queue a refresh of advertising metrics from the platform.
Use when: You need newer observations in Open Marketing for a particular account and date range.
Don't use when: You only want to read numbers already saved — use om_measure_results instead.
Arguments: Use the account identifiers and account-local dates. Supplying vendorAdId selects ad-grain refresh for the account.
Returns: A job receipt with the queued job ID. Check its state with om_jobs_get before reading the refreshed results.
Side effects: Queues a platform read and stores observations locally when the job runs. It does not change campaigns or platform budgets.
Fails when: Reporting preflight is unavailable (unavailable) or the request has invalid reporting inputs (invalid_input)`, policy: 'write', sideEffects: 'local-record', schema: reportingQuerySchema,
            invoke: ({ context, value: { query }, signal }) => service.enqueue({ context, request: {
                pluginId: query.pluginId, connectionId: query.connectionId, accountId: query.accountId,
                input: { grain: query.vendorAdId === undefined ? 'campaign' : 'ad', days: query.days } } }, { signal }) }),
            search: { keywords: ['refresh metrics', 'sync ad data', 'fetch campaign performance', 'reporting update'],
                queries: ['Fetch new performance data for this account.', 'Sync the platform report for those dates.'] },
            async preflight(input) {
                const parsed = parseBoundary({ schema: reportingQuerySchema, input: input.input });
                if (!parsed.ok) return parsed;
                return service.preflight?.({ context: input.context, query: parsed.value.query, grain: parsed.value.query.vendorAdId === undefined ? 'campaign' : 'ad' }, { signal: input.signal })
                    ?? localFailure({ code: 'unavailable', message: 'Reporting preflight unavailable' });
            } },
    ];
}
