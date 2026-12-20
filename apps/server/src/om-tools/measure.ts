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
        { ...serviceDefinition({ name: 'om_measure_experiment_sample_size', capability: 'Estimate how many people your A/B test needs. Uses a fixed 5% two-sided error rate, 80% power and absolute lift', schema: sampleSizeInputSchema, policy: 'read',
            invoke: async ({ value }) => calculateExperimentSampleSize(value) }),
            search: { keywords: ['AB test size', 'how many visitors', 'sample'],
                queries: ['How many people do I need for this A/B test?', 'What\'s the sample size for this lift?'] } },
        { ...serviceDefinition({ name: 'om_measure_experiment_readout', capability: 'Compare qualified-lead results from a completed A/B test. Supply randomized assignments, complete observation including lag, and guardrail evidence. The CPL goal is separate', schema: abReadoutInputSchema, policy: 'read',
            invoke: async ({ value }) => readExperiment(value) }),
            search: { keywords: ['split test winner', 'experiment readout', 'qualified leads'],
                queries: ['Which version brought in more qualified leads in my A/B test?', 'Can you read the results of my completed split test?'] } },
        { ...serviceDefinition({ name: 'om_measure_creative_fatigue', capability: 'Check how ad creative performance changed between comparable periods. Compare whole periods with the same creative, audience, placement, objective and timezone. Results are descriptive', schema: creativeFatigueInputSchema, policy: 'read',
            invoke: async ({ value }) => calculateCreativeFatigue(value) }),
            search: { keywords: ['ad fatigue', 'wear out', 'creative trend'],
                queries: ['Are people getting tired of seeing this ad?', 'Is my creative performing worse than last week?'] } },
    ];
}

/** Conversion ingestion/delivery stay typed verified-source/server jobs, never arbitrary agent inputs. */
export function measureDefinitions(required: { measure?: MeasureService }) {
    const service = required.measure;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_measure_create_link', capability: 'Make a campaign link with tracking tags', policy: 'write', schema: z.strictObject({ destinationUrl: z.url().max(2048), campaignId: idSchema, utm: z.record(idSchema, z.string().max(1024)).refine(value => Object.keys(value).length <= 10) }),
            invoke: ({ context, value: request, signal }) => service.createTrackedLink({ context, request }, { signal }) }),
            search: { keywords: ['UTM', 'track link', 'campaign URL'],
                queries: ['Make me a tracking link for this campaign.', 'Can you add UTM tags to my website link?'] } },
        { ...serviceDefinition({ name: 'om_measure_report_cac', capability: 'Show what it cost to acquire a customer in the sandbox account. Uses local fixtures', policy: 'read', schema: z.strictObject({ definitionId: idSchema, accountId: idSchema, attributionWindow: idSchema, window: timeWindowSchema, currency: z.string().length(3), timezone: idSchema, attributionModel: idSchema }),
            async invoke({ context, value: query, signal }) {
                const result = await service.reportCac({ context, query }, { signal });
                return result.ok ? { ok: true, value: { ...result.value, dataSource: 'sandbox_fixture', currency: result.value.spend.currency, window: query.window, timezone: query.timezone } } : result;
            } }),
            search: { keywords: ['CAC', 'customer acquisition cost', 'sandbox'],
                queries: ['What was my cost per new customer in the sandbox?', 'Show me the test account CAC.'] } },
    ];
}

/** Grant changes use the single owner-only exact-card path across HTTP, CLI and assistant.
 * @complexity O(1) declarations; one schema-bound service call per invocation. */
export function measurementGrantDefinitions(required: { grants?: OmFeatureServices['measurementGrants'] }) {
    const service = required.grants;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_measure_grants_list', capability: 'Show existing permissions to share conversions', policy: 'read', schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => service.list({ context, query }, { signal }) }),
            search: { keywords: ['sharing permissions', 'conversion access', 'grants'],
                queries: ['Who has permission to receive conversions?', 'Show me our conversion sharing permissions.'] } },
        { ...serviceDefinition({ name: 'om_measure_grant', capability: 'Request permission to share conversions', policy: 'write', delegatedOwnerApproval: true, schema: grantFieldsSchema,
            invoke: ({ context, value: grant, signal }) => service.grant({ context, grant }, { signal }) }),
            search: { keywords: ['allow tracking sharing', 'conversion access'],
                queries: ['Can you enable conversion sharing for this account?', 'Let this connection receive conversion events.'] } },
        { ...serviceDefinition({ name: 'om_measure_revoke_grant', capability: 'Remove permission to share conversions', policy: 'write', delegatedOwnerApproval: true, schema: z.strictObject({ grantId: idSchema }),
            invoke: ({ context, value, signal }) => service.revoke({ context, ...value }, { signal }) }),
            search: { keywords: ['stop conversion sharing', 'revoke access'],
                queries: ['Can you stop sharing conversions with this account?', 'Revoke that conversion permission.'] } },
    ];
}

/** Visit tokens remain bounded; owning web-events service verifies their scope/expiry and subject. */
export function webEventDefinitions(required: { webEvents?: WebEventService }) {
    const service = required.webEvents;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_web_events_touches', capability: 'Show the website visits or events linked to a contact', policy: 'read', schema: z.strictObject({ subjectId: idSchema, window: timeWindowSchema, limit: z.number().int().min(1).max(100) }),
            invoke: ({ context, value, signal }) => service.touchesFor({ context, ...value }, { signal }) }),
            search: { keywords: ['customer journey', 'attribution', 'touchpoints'],
                queries: ['What visits led to this enquiry?', 'Can you show me this contact\'s website touchpoints?'] } },
        { ...serviceDefinition({ name: 'om_web_events_bind_visitor', capability: 'Link a tracked website visitor to a contact', policy: 'write', schema: z.strictObject({ visitToken: z.string().min(1).max(4096), subjectId: idSchema }),
            invoke: ({ context, value, signal }) => service.bindVisitor({ context, ...value }, { signal }) }),
            search: { keywords: ['match visitor', 'bind visit', 'contact'],
                queries: ['Can you link this website visit to the lead?', 'Match this visitor to the contact I just created.'] } },
    ];
}

/** Setup shares the authenticated tool transport used by CLI and Studio; output is text only. */
export function trackingDefinitions(required: { tracking?: OmFeatureServices['tracking'] }) {
    const service = required.tracking;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_web_events_snippet', capability: 'Get the code for website tracking', schema: trackingSnippetInputSchema, policy: 'read', outputSchema: trackingSnippetOutputSchema,
            invoke: ({ context, value, signal }) => service.snippet({ context, ...value }, { signal }) }),
            search: { keywords: ['tracking code', 'install script', 'paste website'],
                queries: ['What tracking code do I paste on my website?', 'Can you give me the tracking snippet?'] } },
        { ...serviceDefinition({ name: 'om_tracking_readiness', capability: 'Check whether website tracking is active and which forms are live. Select fallbackSlug if needed and pass the exact encoded testQuery for a read-only hosted-form test link. Does not install, publish or submit', schema: trackingReadinessInputSchema, policy: 'read', outputSchema: trackingReadinessOutputSchema,
            invoke: ({ context, value, signal }) => service.readiness({ context, ...value }, { signal }) }),
            search: { keywords: ['tracking check', 'heartbeat', 'test form'],
                queries: ['Is my website tracking working?', 'Can I get a link to test the live signup form?'] } },
    ];
}
