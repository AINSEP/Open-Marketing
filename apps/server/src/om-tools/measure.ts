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
        { ...serviceDefinition({ name: 'om_measure_experiment_sample_size', capability: `Estimate how many people an A/B test needs in each group.
Use when: You have a baseline qualified-lead rate and want to plan a test for a meaningful improvement.
Don't use when: The experiment finished and you need the outcome — use om_measure_experiment_readout instead.
Arguments: Use an absolute probability increase, such as 0.02 for two points. This calculation fixes 5% two-sided error and 80% power.
Returns: A sizing status and sampleSizePerArm when feasible. Use that number as the target for each group.
Side effects: None; read-only.
Fails when: The baseline or absolute lift is invalid (invalid_input). Extremely large required samples return insufficient_data`, schema: sampleSizeInputSchema, policy: 'read',
            invoke: async ({ value }) => calculateExperimentSampleSize(value) }),
            search: { keywords: ['AB test size', 'how many visitors', 'sample'],
                queries: ['How many people do I need for this A/B test?', 'What\'s the sample size for this lift?'] } },
        { ...serviceDefinition({ name: 'om_measure_experiment_readout', capability: `Read qualified-lead outcomes from a completed A/B test.
Use when: You have comparable control and treatment counts, randomized assignments and complete observation evidence.
Don't use when: You are still planning sample size — use om_measure_experiment_sample_size instead.
Arguments: Use the originally planned baseline and absolute lift. Include the outcome-lag window and guardrail status. Cost per qualified lead is a separate goal.
Returns: The experiment status, per-arm results and reasons. Check status before claiming a direction.
Side effects: None; read-only.
Fails when: The supplied experiment aggregates or planning inputs are invalid (invalid_input). Weak evidence returns an inconclusive or insufficient-data status`, schema: abReadoutInputSchema, policy: 'read',
            invoke: async ({ value }) => readExperiment(value) }),
            search: { keywords: ['split test winner', 'experiment readout', 'qualified leads'],
                queries: ['Which version brought in more qualified leads in my A/B test?', 'Can you read the results of my completed split test?'] } },
        { ...serviceDefinition({ name: 'om_measure_creative_fatigue', capability: `Compare ad creative metrics across two equivalent time periods.
Use when: You want to see whether click-through fell while ad frequency rose under the same setup.
Don't use when: You want all saved campaign results for a date range — use om_measure_results instead.
Arguments: Use equal nonoverlapping periods, whole-period deduplicated reach and the same creative, placement, audience, objective and time zone.
Returns: Per-period ratios, directions and ctrDownFrequencyUp. Treat the result as a trend rather than proof of fatigue.
Side effects: None; read-only.
Fails when: Period inputs or metrics are malformed (invalid_input). Noncomparable or sparse data is reported in reasons`, schema: creativeFatigueInputSchema, policy: 'read',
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
        { ...serviceDefinition({ name: 'om_measure_create_link', capability: `Create a campaign link with UTM tracking tags.
Use when: You need a landing page URL that identifies the source or campaign of visits.
Don't use when: You need the website tracking installation script — use om_web_events_snippet instead.
Arguments: Use a saved campaign ID and standard keys such as utm_source and utm_campaign.
Returns: A tracked link record containing the tagged URL for use in the campaign.
Side effects: Creates a tracked campaign link. It does not send the link or install site tracking.
Fails when: The URL, campaign identifier or UTM fields fail validation (invalid_input)`, policy: 'write', schema: z.strictObject({ destinationUrl: z.url().max(2048).describe('Landing page to receive the tracking parameters.'), campaignId: idSchema.describe('Saved campaign ID associated with the link.'), utm: z.record(idSchema, z.string().max(1024)).refine(value => Object.keys(value).length <= 10).describe('Standard UTM tag names and their values.') }),
            invoke: ({ context, value: request, signal }) => service.createTrackedLink({ context, request }, { signal }) }),
            search: { keywords: ['UTM', 'track link', 'campaign URL'],
                queries: ['Make me a tracking link for this campaign.', 'Can you add UTM tags to my website link?'] } },
        { ...serviceDefinition({ name: 'om_measure_report_cac', capability: `Report customer acquisition cost from the sandbox fixtures.
Use when: You are checking modeled cost per customer in the local test account.
Don't use when: You want saved metrics from an actual bound account — use om_measure_results instead.
Arguments: Provide the sandbox definition, account and attribution settings. Use epoch milliseconds for the requested window.
Returns: A CAC report with spend, acquisition figures and sandbox_fixture provenance. Check currency and window before presenting it.
Side effects: None; read-only.
Fails when: The query is invalid (invalid_input) or the report inputs cannot be loaded (unavailable)`, policy: 'read', schema: z.strictObject({ definitionId: idSchema.describe('Conversion definition that counts customer acquisition.'), accountId: idSchema.describe('Sandbox reporting account to query.'), attributionWindow: idSchema.describe('Attribution lookback configuration to use.'), window: timeWindowSchema.describe('Reporting window as epoch millisecond start and end.'), currency: z.string().length(3).describe('Three-letter reporting currency.'), timezone: idSchema.describe('Account reporting time zone.'), attributionModel: idSchema.describe('Attribution model of the requested report.') }),
            async invoke({ context, value: query, signal }) {
                const result = await service.reportCac({ context, query }, { signal });
                return result.ok ? { ok: true, value: { ...result.value, dataSource: 'sandbox_fixture', currency: result.value.spend.currency, window: query.window, timezone: query.timezone } } : result;
            } }),
            search: { keywords: ['CAC', 'customer acquisition cost', 'sandbox'],
                queries: ['What was my cost per new customer in the sandbox?', 'Show me the test account CAC.'] } },
    ];
}

/** Read and update the scoped preference through the usual settings tool boundary. */
export function leadConversionDefinitions({ settings }: { settings?: OmFeatureServices['leadConversions'] }) {
    if (!settings) return [];
    const outputSchema = z.strictObject({ enabled: z.boolean(), hasAccountAccess: z.boolean() });
    return [
        serviceDefinition({ name: 'om_lead_conversions_get', capability: `Read whether qualified and won lead conversions are shared.
Use when: Checking lead conversion sharing or ad account setup.
Arguments: None.
Returns: The saved preference and whether a connected, bound account has a lead conversion grant.
Side effects: None.
Fails when: Settings cannot be read (unavailable)`, policy: 'read', schema: z.strictObject({}), outputSchema,
            invoke: ({ context, signal }) => settings({ context }, { signal }) }),
        { ...serviceDefinition({ name: 'om_lead_conversions_set', capability: `Turn qualified and won lead conversion sharing on or off.
Use when: The owner asks to change automatic lead conversion sharing.
Arguments: Set enabled to true or false. Use the destination’s conversion settings to map qualified and won. In chat, the owner sends om om_lead_conversions_set followed by the exact JSON arguments as the whole message.
Returns: The saved preference and whether a bound account has an active grant.
Side effects: Changes a workspace setting. Future qualified and won events require ad account access and visitor consent.
Fails when: Settings cannot be saved (unavailable)`, policy: 'write', sideEffects: 'local-preference',
            schema: z.strictObject({ enabled: z.boolean().describe('Enable automatic lead conversion sharing.') }), outputSchema,
            invoke: ({ context, value, signal }) => settings({ context, ...value }, { signal }) }), requiresOwnerIntent: true as const },
    ];
}

/** Grant changes use the scoped owner settings path across HTTP, CLI and assistant.
 * @complexity O(1) declarations; one schema-bound service call per invocation. */
export function measurementGrantDefinitions(required: { grants?: OmFeatureServices['measurementGrants'] }) {
    const service = required.grants;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_measure_grants_list', capability: `List the saved permissions to share conversion events.
Use when: You want to see which account, definitions or purposes are covered by existing grants.
Don't use when: You want to request a new conversion-sharing grant — use om_measure_grant instead.
Arguments: Use the previous page's cursor when continuing.
Returns: A grant page in items. Use grantId to inspect or revoke the specific authorization.
Side effects: None; read-only.
Fails when: The grant list arguments are invalid (invalid_input) or the grants store cannot be read (unavailable)`, policy: 'read', schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => service.list({ context, query }, { signal }) }),
            search: { keywords: ['sharing permissions', 'conversion access', 'grants'],
                queries: ['Who has permission to receive conversions?', 'Show me our conversion sharing permissions.'] } },
        { ...serviceDefinition({ name: 'om_measure_grant', capability: `Record permission to share scoped conversion events.
Use when: You want one connection to receive particular conversion events for a specific purpose.
Don't use when: You need reporting access or refreshed account numbers — use om_measure_refresh instead.
Arguments: Use the saved connection and account IDs and the exact conversion definition IDs. Choose a stable grantId and expiration in epoch milliseconds. In chat, the owner sends om om_measure_grant followed by the exact JSON arguments as the whole message.
Returns: The stored measurement grant. Use grantId to identify or revoke the permission.
Side effects: Records a narrow grant and its audit entry. It does not immediately send data or bypass consent checks.
Fails when: The owner has not authorized the change (forbidden), the grant was revoked (conflict), or the transaction cannot be confirmed (unavailable)`, policy: 'write', delegatedOwnerApproval: true, schema: grantFieldsSchema,
            invoke: ({ context, value: grant, signal }) => service.grant({ context, grant }, { signal }) }),
            requiresOwnerIntent: true as const, ownerAssistantWrite: true as const,
            search: { keywords: ['allow tracking sharing', 'conversion grant', 'conversion access'],
                queries: ['Can you enable conversion sharing for this account?', 'Let this connection receive conversion events.'] } },
        { ...serviceDefinition({ name: 'om_measure_revoke_grant', capability: `Revoke one saved permission to share conversion events.
Use when: You want to stop future sharing under an existing measurement grant.
Don't use when: You need to identify the permission first — use om_measure_grants_list instead.
Arguments: Use grantId from the saved grant list. In chat, the owner sends om om_measure_revoke_grant followed by the exact JSON arguments as the whole message.
Returns: The updated grant record. Check revoked to confirm the change.
Side effects: Revokes the local grant and records an audit entry. It does not recall events previously shared.
Fails when: The caller lacks scoped owner authority (forbidden) or the audited revocation cannot be confirmed (unavailable)`, policy: 'write', delegatedOwnerApproval: true, schema: z.strictObject({ grantId: idSchema.describe('Measurement grant identifier from the grants list.') }),
            invoke: ({ context, value, signal }) => service.revoke({ context, ...value }, { signal }) }),
            requiresOwnerIntent: true as const, ownerAssistantWrite: true as const,
            search: { keywords: ['stop conversion sharing', 'revoke access', 'withdraw conversion grant'],
                queries: ['Can you stop sharing conversions with this account?', 'Revoke that conversion permission.'] } },
    ];
}

/** Visit tokens remain bounded; owning web-events service verifies their scope/expiry and subject. */
export function webEventDefinitions(required: { webEvents?: WebEventService }) {
    const service = required.webEvents;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_web_events_touches', capability: `Read tracked website touchpoints for one contact.
Use when: You want to trace website activity associated with a saved contact.
Don't use when: You want to link an unbound visitor token to a contact — use om_web_events_bind_visitor instead.
Arguments: Use subjectId from contact lookup and specify the time window and page limit.
Returns: Stored touch records for the contact. Read their campaign evidence to trace attribution.
Side effects: None; read-only.
Fails when: The contact or time window input is invalid (invalid_input), or stored touchpoints cannot be safely read (unavailable)`, policy: 'read', schema: z.strictObject({ subjectId: idSchema.describe('Contact subject ID returned by contact lookup.'), window: timeWindowSchema.describe('Time range for this contact’s website touchpoints.'), limit: z.number().int().min(1).max(100).describe('Maximum touch records to return.') }),
            invoke: ({ context, value, signal }) => service.touchesFor({ context, ...value }, { signal }) }),
            search: { keywords: ['customer journey', 'attribution', 'touchpoints'],
                queries: ['What visits led to this enquiry?', 'Can you show me this contact\'s website touchpoints?'] } },
        { ...serviceDefinition({ name: 'om_web_events_bind_visitor', capability: `Associate a tracked website visit with a saved contact.
Use when: You have a valid visit token and want to attach the visitor's activity to a known contact.
Don't use when: You only want to see the contact's tracked visits — use om_web_events_touches instead.
Arguments: Pass the exact visitToken from the tracked visit and subjectId from contact lookup.
Returns: The saved visitor binding. Use the subject ID to look up related touchpoints.
Side effects: Links the scoped visitor to the contact. It does not create a contact or grant marketing consent.
Fails when: The visit token is malformed (invalid_input), the visit expired (expired), or its scope is not authorized (forbidden)`, policy: 'write', schema: z.strictObject({ visitToken: z.string().min(1).max(4096).describe('Exact scoped token from the observed website visit.'), subjectId: idSchema.describe('Contact subject ID to bind this visit to.') }),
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
        { ...serviceDefinition({ name: 'om_web_events_snippet', capability: `Get the installation code for tracking website visits.
Use when: You need the tracking snippet, consent-banner assets or campaign URL templates for a site.
Don't use when: You want to check whether a page already has a recent heartbeat — use om_tracking_readiness instead.
Arguments: Provide the HTTPS destination and up to two campaign keys. Omit consentBanner for the built-in banner or set it false for a site's own banner.
Returns: source, consentBanner and campaignUrlTemplates. Use source as installation code.
Side effects: None; read-only.
Fails when: The campaign account is unavailable in scope (forbidden) or the tracking host for a requested campaign is unbound (unavailable)`, schema: trackingSnippetInputSchema, policy: 'read', outputSchema: trackingSnippetOutputSchema,
            invoke: ({ context, value, signal }) => service.snippet({ context, ...value }, { signal }) }),
            search: { keywords: ['tracking code', 'install script', 'paste website'],
                queries: ['What tracking code do I paste on my website?', 'Can you give me the tracking snippet?'] } },
        { ...serviceDefinition({ name: 'om_tracking_readiness', capability: `Check saved website tracking evidence and find published fallback forms.
Use when: You want to see if a landing page has a recent heartbeat or get a read-only test link to a live form.
Don't use when: You need to get the code to install first — use om_web_events_snippet instead.
Arguments: Pass the landing page URL. Choose fallbackSlug if needed and pass the exact encoded testQuery without a fragment or full URL.
Returns: status, heartbeatAt, publishedForms, fallbackUrl and testUrl. Use status to interpret the heartbeat.
Side effects: None; read-only.
Fails when: Tracking inputs or the encoded query are invalid (invalid_input), or heartbeat evidence cannot be read (unavailable)`, schema: trackingReadinessInputSchema, policy: 'read', outputSchema: trackingReadinessOutputSchema,
            invoke: ({ context, value, signal }) => service.readiness({ context, ...value }, { signal }) }),
            search: { keywords: ['tracking check', 'heartbeat', 'test form'],
                queries: ['Is my website tracking working?', 'Can I get a link to test the live signup form?'] } },
    ];
}
