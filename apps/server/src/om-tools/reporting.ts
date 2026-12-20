import { parseBoundary, timeWindowSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { adResultsQuerySchema, adResultsSchema } from '../composition/ad-results.js';
import { localDayStart } from '../composition/reporting.js';
import { localFailure } from '../composition/local-auth.js';
import { campaignResultsQuerySchema, campaignResultsSchema, type CampaignResults } from '@open-marketing/measure';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

/** Results and refresh share the existing tool transport and jobs outbox.
 * Refresh reads vendor metrics into local reporting records.
 * @complexity O(1) declarations; one bounded service call per invocation.
 */
export const savedResultsToolName = 'om_measure_results';
const reportingQuerySchema = z.strictObject({ query: adResultsQuerySchema.partial({ vendorAdId: true }) });

const reportActions = { export: false, schedule: false, share: false, browserImport: false } as const;
const resultsOutput = campaignResultsSchema.extend({ leadWindow: timeWindowSchema.optional(),
    provenance: z.strictObject({ source: z.literal('saved_account'), currency: campaignResultsSchema.shape.currency,
        window: campaignResultsQuerySchema.shape.days, timezone: campaignResultsSchema.shape.timezone }),
    reportActions: z.strictObject({ export: z.literal(false), schedule: z.literal(false), share: z.literal(false), browserImport: z.literal(false) }) });
function leadWindow({ value }: { value: CampaignResults }) {
    if (!value.timezone) return undefined;
    const start = localDayStart({ day: value.query.days.start, timezone: value.timezone });
    const end = localDayStart({ day: value.query.days.end, timezone: value.timezone });
    return start === null || end === null ? undefined : { start, end };
}
export function savedResultsDefinition(required: { reporting: NonNullable<OmFeatureServices['reporting']> }): OmToolDefinition {
    return { ...serviceDefinition({ name: savedResultsToolName, capability: 'Campaign Results for lead attribution and ad performance. Read attributed and unattributed verified lead counts for enquiries, plus saved clicks, impressions and spend. Supply vendorAdId for saved daily ad metrics and the plan that deployed that ad', policy: 'read',
        schema: reportingQuerySchema, outputSchema: z.union([resultsOutput, adResultsSchema]),
        async invoke({ context, value, signal }) {
            const { vendorAdId, ...account } = value.query;
            if (vendorAdId !== undefined) return required.reporting.adResults?.({ context, query: { ...account, vendorAdId } }, { signal })
                ?? localFailure({ code: 'unavailable', message: 'Ad reporting unavailable' });
            const result = await required.reporting.results({ context, query: account }, { signal });
            if (!result.ok) return result;
            const window = leadWindow(result);
            const { currency, timezone, query } = result.value;
            return { ok: true, value: { ...result.value, ...(window ? { leadWindow: window } : {}),
                provenance: { source: 'saved_account' as const, currency, timezone, window: query.days }, reportActions } };
        } }),
        search: { keywords: ['how are my campaigns doing', 'campaign performance results metrics'],
            queries: ['How are my campaigns doing?'] } };
}

export function reportingDefinitions(required: { reporting?: OmFeatureServices['reporting'] }): OmToolDefinition[] {
    const service = required.reporting;
    if (!service) return [];
    return [
        savedResultsDefinition({ reporting: service }),
        ...(service.defaultAccount ? [serviceDefinition({ name: 'om_measure_account_default', schema: z.strictObject({}), policy: 'read',
            capability: 'Find the single connected reporting account by name. Returns no default if there is more than one bound account',
            invoke: ({ context, signal }) => service.defaultAccount!({ context }, { signal }) })] : []),
        { ...serviceDefinition({ name: 'om_measure_refresh', capability: 'Refresh campaign results or supply vendorAdId to refresh the account’s ad-grain observations', policy: 'write', sideEffects: 'local-record', schema: reportingQuerySchema,
            invoke: ({ context, value: { query }, signal }) => service.enqueue({ context, request: {
                pluginId: query.pluginId, connectionId: query.connectionId, accountId: query.accountId,
                input: { grain: query.vendorAdId === undefined ? 'campaign' : 'ad', days: query.days } } }, { signal }) }),
            async preflight(input) {
                const parsed = parseBoundary({ schema: reportingQuerySchema, input: input.input });
                if (!parsed.ok) return parsed;
                return service.preflight?.({ context: input.context, query: parsed.value.query, grain: parsed.value.query.vendorAdId === undefined ? 'campaign' : 'ad' }, { signal: input.signal })
                    ?? localFailure({ code: 'unavailable', message: 'Reporting preflight unavailable' });
            } },
    ];
}
