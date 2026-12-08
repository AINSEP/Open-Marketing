import { parseBoundary } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import { campaignResultsQuerySchema, campaignResultsSchema } from '@open-marketing/measure';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

/** Results and refresh share the existing tool transport and jobs outbox.
 * Refresh reads vendor metrics into local reporting records.
 * @complexity O(1) declarations; one bounded service call per invocation.
 */
export const savedResultsToolName = 'om_measure_results';
const reportingQuerySchema = z.strictObject({ query: campaignResultsQuerySchema });

export function savedResultsDefinition(required: { reporting: NonNullable<OmFeatureServices['reporting']> }): OmToolDefinition {
    return serviceDefinition({ name: savedResultsToolName, capability: 'Campaign Results for lead attribution and ad performance. Read attributed and unattributed verified lead counts for enquiries, plus saved clicks, impressions and spend', policy: 'read',
        schema: reportingQuerySchema, outputSchema: campaignResultsSchema,
        invoke: ({ context, value, signal }) => required.reporting.results({ context, query: value.query }, { signal }) });
}

export function reportingDefinitions(required: { reporting?: OmFeatureServices['reporting'] }): OmToolDefinition[] {
    const service = required.reporting;
    if (!service) return [];
    return [
        savedResultsDefinition({ reporting: service }),
        { ...serviceDefinition({ name: 'om_measure_refresh', capability: 'Refresh campaign results', policy: 'write', sideEffects: 'local-record', schema: reportingQuerySchema,
            invoke: ({ context, value: { query }, signal }) => service.enqueue({ context, request: {
                pluginId: query.pluginId, connectionId: query.connectionId, accountId: query.accountId,
                input: { grain: 'campaign', days: query.days } } }, { signal }) }),
            async preflight(input) {
                const parsed = parseBoundary({ schema: reportingQuerySchema, input: input.input });
                if (!parsed.ok) return parsed;
                return service.preflight?.({ context: input.context, query: parsed.value.query }, { signal: input.signal })
                    ?? localFailure({ code: 'unavailable', message: 'Reporting preflight unavailable' });
            } },
    ];
}
