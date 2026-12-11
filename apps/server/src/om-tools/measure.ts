import { idSchema, pageQuerySchema, timeWindowSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { grantFieldsSchema } from '../composition/conversions.js';
import { calculateExperimentSampleSize, readExperiment, calculateCreativeFatigue, sampleSizeInputSchema, abReadoutInputSchema, creativeFatigueInputSchema, type MeasureService } from '@open-marketing/measure';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';
import { trackingSnippetInputSchema, trackingSnippetOutputSchema, trackingReadinessInputSchema, trackingReadinessOutputSchema } from '../composition/tracking.js';
import type { WebEventService } from '@open-marketing/web-events';

export function experimentDefinitions() {
    return [
        serviceDefinition({ name: 'om_measure_experiment_sample_size', capability: 'Approximate A/B sample size; fixed 5% two-sided error, 80% power and absolute lift', schema: sampleSizeInputSchema, policy: 'read',
            invoke: async ({ value }) => calculateExperimentSampleSize(value) }),
        serviceDefinition({ name: 'om_measure_experiment_readout', capability: 'A/B qualified-lead readout from caller-supplied randomized assignment, completed observation including lag, and guardrail evidence; CPL goal is separate', schema: abReadoutInputSchema, policy: 'read',
            invoke: async ({ value }) => readExperiment(value) }),
        serviceDefinition({ name: 'om_measure_creative_fatigue', capability: 'Descriptive creative trends from comparable whole periods; unchanged setup includes creative, audience, placement, objective and timezone; no causal verdict', schema: creativeFatigueInputSchema, policy: 'read',
            invoke: async ({ value }) => calculateCreativeFatigue(value) }),
    ];
}

/** Conversion ingestion/delivery stay typed verified-source/server jobs, never arbitrary agent inputs. */
export function measureDefinitions(required: { measure?: MeasureService }) {
    const service = required.measure;
    if (!service) return [];
    return [
        serviceDefinition({ name: 'om_measure_create_link', capability: 'Tracked link creation', policy: 'write', schema: z.strictObject({ destinationUrl: z.url().max(2048), campaignId: idSchema, utm: z.record(idSchema, z.string().max(1024)).refine(value => Object.keys(value).length <= 10) }),
            invoke: ({ context, value: request, signal }) => service.createTrackedLink({ context, request }, { signal }) }),
        serviceDefinition({ name: 'om_measure_report_cac', capability: 'CAC reporting (local sandbox-account fixtures)', policy: 'read', schema: z.strictObject({ definitionId: idSchema, accountId: idSchema, attributionWindow: idSchema, window: timeWindowSchema, currency: z.string().length(3), timezone: idSchema, attributionModel: idSchema }),
            async invoke({ context, value: query, signal }) {
                const result = await service.reportCac({ context, query }, { signal });
                return result.ok ? { ok: true, value: { ...result.value, dataSource: 'sandbox_fixture', currency: result.value.spend.currency, window: query.window, timezone: query.timezone } } : result;
            } }),
    ];
}

/** Grant changes use the single owner-only exact-card path across HTTP, CLI and assistant.
 * @complexity O(1) declarations; one schema-bound service call per invocation. */
export function measurementGrantDefinitions(required: { grants?: OmFeatureServices['measurementGrants'] }) {
    const service = required.grants;
    if (!service) return [];
    return [
        serviceDefinition({ name: 'om_measure_grants_list', capability: 'Measurement grants list', policy: 'read', schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => service.list({ context, query }, { signal }) }),
        serviceDefinition({ name: 'om_measure_grant', capability: 'Grant conversion sharing', policy: 'write', delegatedOwnerApproval: true, schema: grantFieldsSchema,
            invoke: ({ context, value: grant, signal }) => service.grant({ context, grant }, { signal }) }),
        serviceDefinition({ name: 'om_measure_revoke_grant', capability: 'Revoke conversion sharing', policy: 'write', delegatedOwnerApproval: true, schema: z.strictObject({ grantId: idSchema }),
            invoke: ({ context, value, signal }) => service.revoke({ context, ...value }, { signal }) }),
    ];
}

/** Visit tokens remain bounded; owning web-events service verifies their scope/expiry and subject. */
export function webEventDefinitions(required: { webEvents?: WebEventService }) {
    const service = required.webEvents;
    if (!service) return [];
    return [
        serviceDefinition({ name: 'om_web_events_touches', capability: 'Attribution touches', policy: 'read', schema: z.strictObject({ subjectId: idSchema, window: timeWindowSchema, limit: z.number().int().min(1).max(100) }),
            invoke: ({ context, value, signal }) => service.touchesFor({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_web_events_bind_visitor', capability: 'Visitor binding', policy: 'write', schema: z.strictObject({ visitToken: z.string().min(1).max(4096), subjectId: idSchema }),
            invoke: ({ context, value, signal }) => service.bindVisitor({ context, ...value }, { signal }) }),
    ];
}

/** Setup shares the authenticated tool transport used by CLI and Studio; output is text only. */
export function trackingDefinitions(required: { tracking?: OmFeatureServices['tracking'] }) {
    const service = required.tracking;
    if (!service) return [];
    return [
        serviceDefinition({ name: 'om_web_events_snippet', capability: 'Tracking snippet', schema: trackingSnippetInputSchema, policy: 'read', outputSchema: trackingSnippetOutputSchema,
            invoke: ({ context, value, signal }) => service.snippet({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_tracking_readiness', capability: 'Read tracking heartbeat and published workspace forms. Select fallbackSlug if needed, and pass the exact encoded testQuery to generate a read-only hosted-form test link. Does not install, publish or submit', schema: trackingReadinessInputSchema, policy: 'read', outputSchema: trackingReadinessOutputSchema,
            invoke: ({ context, value, signal }) => service.readiness({ context, ...value }, { signal }) }),
    ];
}
