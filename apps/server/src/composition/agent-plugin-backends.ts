import type { WorkTrace } from './work-trace.js';
import { capabilityDescriptions } from './capability-descriptions.js';
import { cooldownRefusal, type createEgressLane, type EgressAttempt } from './egress-lane.js';
/** Installed vendor namespaces contribute to the ONE catalog. Vendor codecs stay in their packages. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { campaignValidateOutputSchema, browserCompanionInstallationSchema, timeWindowSchema } from '@open-marketing/contracts';
import type { BrowserBackendList, BrowserCompanionInstallation } from '@open-marketing/contracts';
import { createMailAdapterContext, createMailProviderRegistry } from '@jini-ai/platform/mail';
import type { MailProviderModule, MailerSendResult } from '@jini-ai/platform/mail';
import { fetchTextWithTimeout } from '@jini-ai/platform/fetch-with-timeout';
import { appErrorSchema, campaignDeploymentReceiptSchema, pluginToolSchema, capabilityCatalog, pluginConfigurationSchema, pluginConnectionConfigurationSchema, capabilityIdSchema, capabilityEnvelopeSchema, effectiveCapabilityEffects, callContextSchema, addonToolEffectsSchema, boundedJsonSchema, generationCostQuoteSchema, moneySchema, dailyLimitRequirementSchema, haltStopRequestSchema, idSchema, mailManifestExtensionSchema, browserManifestExtensionSchema, moneyExposureSchema, parseBoundary, scopeSchema, toolDescriptorSchema, toolDisplayNameSchema, toolFailureDetails } from '@open-marketing/contracts';
import type { AppError, BrowserDriverDescriptor, AddonKind, Page, PageQuery, CampaignDeploymentReceipt, CampaignDeploymentRequired, CallableCapabilityId, CapabilityInput, CapabilityOutput, CapabilityEnvelope, PluginCapabilitiesFactory, PluginToolsFactory, PluginConfiguration, PluginConnectionConfiguration, PluginCapabilityDependencies, PluginCapability, CallContext, CallOptions, ClockPort, HaltStopPermit, IdPort, ObserverPort, Outcome, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { digestArguments, effectRequestSchema } from '@open-marketing/safety';
import type { AccountDispatchLockPort, SafetyRepoPort, SafetyService } from '@open-marketing/safety';
import type { CampaignConstituent, ConfirmationExchangePort, DispatchPermit, EffectRequest, FrozenDispatchRequest } from '@open-marketing/safety';
import type { CampaignValidationEvidence, NeutralCampaignLaunch } from '@open-marketing/contracts';
import type { AccountBinding, AccountBindingListPort, AccountBindingLookupPort } from '@open-marketing/workspaces';
import { appendJobEvidence, enqueueInlineJob, createSqlJobRepo, createSqlOutboxStore, jobTenant } from '@open-marketing/jobs';
import type { JobRequest, LeaseFence, ManagedOutboxStore } from '@open-marketing/jobs';
import { conversionDiagnosticsSchema, createConversionDispatcher, createMeasurementShareabilityAdapter } from '@open-marketing/measure';
import type { ConversionDeliveryOutcome, ConversionDeliveryPort } from '@open-marketing/measure';
import { dispatchDecision } from '@open-marketing/policy';
import type { PolicyService } from '@open-marketing/policy';
import type { MediaLibrary } from '@open-marketing/media-library';
import type { ContactService } from '@open-marketing/contacts';
import type { PaidSendingAllowances } from '@open-marketing/safety';
import type { Addons, AgentPluginState } from '../addons.js';
import { pluginBackendCredentialServiceId } from '../integrations.js';
import type { Integrations } from '../integrations.js';
import type { AlertMailPort } from '../alerts/email.js';
import { readBoundedPages } from '../addon-tools.js';
import { discoverAgentPlugins, mapEnabledAgentPlugins, type AgentPluginDiscovery, type DiscoverAgentPlugins } from '../agent-plugin-discovery.js';
import { refusedBeforeJob, unsentRefusal } from '../om-tools/unsent-refusal.js';
import { toolPolicy } from '../om-tool-types.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { formRetryPolicy } from './forms.js';
import { localFailure } from './local-auth.js';
import { processingAllowed } from './identity.js';
import { bindCampaignActivation, type CampaignActivationHost, type ActivationBinding, type ActivationCapability } from './campaign-activation.js';
import type { createSubjectLane } from './subject-lane.js';
import { organicImageDefinitions, type OrganicImageDestination } from './organic-image-review.js';
import { emailReadinessDefinition } from './email-readiness.js';
import { emailDraftDefinitions } from './email-drafts.js';
import { bindCatalogAudit } from './catalog.js';
import { bindCampaignActivationJobs, pluginOperationKey, type ActivationIntent, type ActivationReadback } from './campaign-activation-jobs.js';

export type { AgentPluginState } from '../addons.js';
/** Native namespace import and fetch are injected by serve; fixtures replace both without networking. */
export type AgentPluginEffects = { organicImageDestination?: OrganicImageDestination; fetch: typeof fetch; loadModule(required: { moduleUrl: string }): Promise<object>;
    moduleDigest(required: { moduleUrl: string }): Promise<string>;
    wait(required: { milliseconds: number }, optional?: CallOptions): Promise<Outcome<void>> };
type ConversionStorage = { unit: UnitOfWork; policyForTransaction(required: { unit: UnitOfWork }): PolicyService };
type Dependencies = AgentPluginEffects & { activationHost?: CampaignActivationHost; trace?: WorkTrace } & { egressLane: ReturnType<typeof createEgressLane>; addons: Pick<Addons, 'list'>; projectRoot: string; clock: ClockPort; observer: ObserverPort;
    state(required: { context: CallContext; pluginId: string }): Promise<AgentPluginState | null>;
    discoverAgentPlugins?: DiscoverAgentPlugins;
    integrations: Pick<Integrations, 'access'> & {
        list?(required: { context: CallContext; query: PageQuery }, optional?: CallOptions): Promise<Outcome<Page<{ connectionId: string; pluginId: string; status: string }>>> };
    accounts: AccountBindingLookupPort; accountList?: AccountBindingListPort; publicOrigin?: string; safetyRepo: Pick<SafetyRepoPort, 'snapshot'>;
    jobs: ReturnType<typeof bindAgentPluginJobs>; activationReadback?: ActivationReadback; media?: Pick<MediaLibrary, 'readImage'>; messaging?: { contacts: Pick<ContactService, 'resolve'>; policy: Pick<PolicyService, 'snapshot'>; paidSending: Pick<PaidSendingAllowances, 'reserve' | 'settle'> }; safety?: SafetyService; confirmations?: ConfirmationExchangePort; accountLocks: AccountDispatchLockPort; subjectLane: ReturnType<typeof createSubjectLane> }
    & ({ mode: 'production' } & ConversionStorage | { mode: 'read_only' | 'sandbox' | 'paused_campaigns' } & Partial<ConversionStorage>);
type Namespace = Record<string, unknown>;
type Factory<T> = (required: Record<string, unknown>) => T;
type Contribution = { ownerOnly?: true; connectionOnly?: true; unavailableReason?: string; capability?: CapabilityEnvelope; capabilityId?: string; name: string; description: string; inputSchema: Record<string, unknown>; effects: readonly string[]; parse(required: { input: unknown }): Outcome<unknown> };
const assistantWriteCapabilities = new Set(['organic.publish.v1']);
const selectionSchema = z.strictObject({ operationId: idSchema.describe('Stable identity of this exact tool operation.'),
    connectionId: idSchema.describe('Verified saved integration connection ID.'), accountId: idSchema.nullable().describe('Bound provider account ID, or null for connection-only tools.'),
    arguments: z.record(z.string(), boundedJsonSchema).describe('Arguments specific to the selected plugin command.'),
    moneyExposure: moneyExposureSchema.nullable().optional().describe('Verified exposure for calls that require spend authority.'),
    requiredLimit: dailyLimitRequirementSchema.nullable().optional().describe('Verified provider cap requirement for an exact spend review.') });
type Selection = z.infer<typeof selectionSchema>;
type Invocation = Parameters<OmToolDefinition['invoke']>[0];
type ExecutableState = AgentPluginState & { packageRevision?: string };
type Execution = { activation?: { createCapabilities: PluginCapabilitiesFactory; guard?: Invocation['activationGuard'] }; egress?: EgressAttempt; egressFailure?: Extract<Outcome<never>, { ok: false }>; campaignHandoff?: { writeStarted: boolean }; dependencies: Dependencies; context: CallContext; pluginId: string; state: ExecutableState; module: Namespace; contribution: Contribution; input: Selection; signal?: AbortSignal; stopPermit?: HaltStopPermit; authorization?: FrozenDispatchRequest; dispatchPermit?: DispatchPermit; checkpoint?: DeploymentCheckpoint; evidence?: Record<string, unknown>[] };
type MailInvocation = { context: CallContext; pluginId: string; request: Omit<Parameters<AlertMailPort['send']>[0], 'context' | 'pluginId'> };
type MailAttempt = { egressed: boolean; refused: boolean };
type WebhookInvocation = { context: CallContext; pluginId: string; connection: { connectionId: string; accountId: string };
    rawBody: Uint8Array; headers: Readonly<Record<string, string | undefined>>; path: string };
type WebhookEntry = (input: { dependencies: PluginCapabilityDependencies; rawBody: Uint8Array;
    headers: Readonly<Record<string, string | undefined>>; path: string }, options?: CallOptions) => Promise<Outcome<{ events: readonly unknown[] }>>;
type DeploymentCheckpoint = (input: { step: string; phase: string; references?: unknown; record?: unknown }) => Promise<Outcome<void>>;
export const deploymentName = 'campaign_deploy_paused';

/** Read enabled installed modules on catalog discovery; namespaces contain no retained credentials.
 * Each call resolves lifecycle/account state again. A broken plugin contributes only an unavailable
 * descriptor; other plugins and the rest of the catalog remain usable.
 * @example const backends = bindAgentPluginBackends({ ...ports, fetch, loadModule });
 * @complexity <=1000 installed packages and <=100 descriptors/plugin; no discovery egress.
 */
export function bindAgentPluginBackends(required: Dependencies) {
    const activation = required.mode === 'production' && required.activationHost && required.confirmations
        ? bindCampaignActivation({ ...required, host: required.activationHost, confirmations: required.confirmations,
            open: (input, options) => openActivation({ ...input, dependencies: required }, options),
            deployment: input => activationDeployment({ ...input, jobs: required.jobs }) }) : undefined;
    return {
        /** Typed server reads use the same guarded invocation as tools. Raised effects require the
         * generic approval dispatcher; discovery never grants execution authority.
         * @example backends.invokeCapability({ context, pluginId, capabilityId: 'campaign.status.v1', connection, input });
         */
        async invokeCapability<K extends CallableCapabilityId>(input: { context: CallContext; pluginId: string; capabilityId: K;
            connection: { connectionId: string; accountId: string }; input: CapabilityInput<K>; egress?: EgressAttempt }, options?: CallOptions): Promise<Outcome<CapabilityOutput<K>>> {
            const result = await pluginJobBoundary({ ...required, context: input.context,
                execute: () => invokeCapability({ dependencies: required, ...input }, options) });
            // The shared execution path validates the catalog output before returning success.
            return result as Outcome<CapabilityOutput<K>>;
        },
        async addAudienceMember(input: { context: CallContext; pluginId: string; operationId?: string; connection: { connectionId: string; accountId: string }; input: CapabilityInput<AudienceCapability> }, options?: CallOptions): Promise<Outcome<CapabilityOutput<AudienceCapability>>> {
            const capabilityId: AudienceCapability = 'audience.member.add.v1';
            const definitions = await pluginDefinitions({ dependencies: required, context: input.context, pluginId: input.pluginId, privateCapability: capabilityId });
            const tool = definitions.find(row => row.typedCapability === capabilityId && !row.unavailableReason);
            if (!tool) return localFailure({ code: 'unavailable', message: 'Audience upload capability unavailable' });
            const operationId = hash({ value: [input.operationId ?? input.context.correlationId, input.pluginId, input.connection, input.input] });
            const result = await tool.invoke({ context: input.context, input: { ...input.connection, operationId, arguments: input.input }, signal: options?.signal });
            return result.ok ? parseBoundary({ schema: capabilityCatalog[capabilityId].output, input: result.value }) : result;
        },
        /** Check the worker's read eligibility without accessing credentials or invoking the plugin. */
        async preflightCapability(input: Omit<CapabilityInvocation, 'dependencies' | 'egress'>, options?: CallOptions): Promise<Outcome<void>> {
            const resolved = await readCapability({ ...input, dependencies: required }, options);
            return resolved.ok ? { ok: true, value: undefined } : resolved;
        },
        /** Inspect only local account bindings, admission, executable bytes and halt before approval. */
        async inspectCampaign(input: { context: CallContext; campaign: NeutralCampaignLaunch }, options?: CallOptions): Promise<Outcome<readonly string[]>> {
            const digests: string[] = [];
            for (const target of input.campaign.targets) {
                const checked = await pluginJobBoundary({ ...required, context: input.context,
                    execute: () => pausedCampaignExecution({ dependencies: required, context: input.context, target }, options) });
                if (!checked.ok) return checked;
                digests.push(checked.value.state.revision);
            }
            return { ok: true, value: digests };
        },
        /** Resolve scoped plans and validate each supported destination prior to dispatch.
         * The owner review gates this guarded read-only vendor preparation. */
        async prepareCampaign(input: { context: CallContext; campaign: NeutralCampaignLaunch; operationId: string }, options?: CallOptions): Promise<Outcome<{ calls: readonly CampaignConstituent[]; validation: readonly CampaignValidationEvidence[]; reviews: readonly (DestinationReview | null)[] }>> {
            const calls: CampaignConstituent[] = [];
            const validation: CampaignValidationEvidence[] = [];
            const reviews: (DestinationReview | null)[] = [];
            for (const target of input.campaign.targets) {
                const prepared = await pluginJobBoundary({ ...required, context: input.context, execute: () => prepareDestination({ dependencies: required, ...input, target }, options) });
                if (!prepared.ok) return prepared;
                calls.push(prepared.value.constituent);
                validation.push(prepared.value.evidence);
                reviews.push(prepared.value.review);
            }
            for (const { accountId } of input.campaign.targets) {
                if (!await campaignDestinationOpen({ dependencies: required, context: input.context, accountId }, options)) return localFailure({ code: 'forbidden', message: 'Campaign account halted or halt pending' });
            }
            return { ok: true, value: { calls, validation, reviews } };
        },
        executeCampaign: (input: CampaignExecution) => pluginJobBoundary({ ...required, context: input.context, execute: () => executeCampaign({ dependencies: required, ...input }) }),
        readCampaign: (input: { context: CallContext; request: EffectRequest }) => pluginJobBoundary({ ...required, context: input.context, execute: () => campaignEvidence({ dependencies: required, context: input.context, operationId: input.request.envelope.operationId }) }),
        /** Measure owns inbox verification, transient contacts identifiers, durable claims and consent.
         * Incompatible plugin DTOs fail closed instead of inferring event categories or grant scope. */
        conversions(input: Omit<Parameters<typeof createConversionDispatcher>[0], 'delivery'> & { authority: ConversionAuthorityFactory }) {
            return { dispatch: (request: ConversionDispatchInput, options?: CallOptions) => dispatchConversion({ dependencies: required, dispatcher: input, input: request }, options),
                reconcile: (request: Parameters<ReturnType<typeof createConversionDispatcher>['reconcile']>[0], options?: CallOptions) => reconcileConversion({ dependencies: required, dispatcher: input, input: request }, options) };
        },
        haltStop: (input: { context: CallContext; pluginId: string; permit: HaltStopPermit }) => haltStop({ dependencies: required, ...input }),
        /** Pause one remote campaign by hand after the owning exact `om_campaign_pause` card. */
        pauseCampaign: (input: Omit<Parameters<typeof pauseCampaign>[0], 'dependencies'>, options?: CallOptions) => pauseCampaign({ dependencies: required, ...input }, options),
        /** Send through the selected installed module; reserve must recheck notification consent.
         * @example backends.mail({ context, pluginId, request: { connectionId, idempotencyKey, message, reserve } }); */
        mail: (input: MailInvocation) => mail({ dependencies: required, ...input }),
        /** Load one declared browser backend factory; the caller owns construction, caching and disposal.
         * @example backends.browserDriver({ context, pluginId: 'ainsep-browser' }); */
        browserDriver: (input: { context: CallContext; pluginId: string }) => browserDriverModule({ dependencies: required, ...input }),
        /** Enabled, admitted browser backends. Only the owner can read companion installation status. */
        browserDrivers: (input: { context: CallContext }) => browserDriverList({ dependencies: required, ...input }),
        /** Signed public callbacks only increase suppression; they are accepted in every mode. */
        ingestWebhook: (input: WebhookInvocation, options?: CallOptions) => ingestWebhook({ dependencies: required, ...input }, options),
        async definitions({ context }: { context: CallContext }): Promise<Outcome<readonly OmToolDefinition[]>> {
            const discovery = backendDiscovery({ dependencies: required, context });
            const installed = await mapEnabledAgentPlugins({ discovery, read: async ({ pluginId }) =>
                (await pluginDefinitions({ dependencies: required, context, pluginId }, { discovery }))
                    .filter(tool => tool.typedCapability !== 'report.metrics.v1'
                        && tool.name !== capabilityToolName({ pluginId, capabilityId: 'report.metrics.v1' })) });
            if (!installed.ok) return installed;
            const definitions = installed.value.flat();
            if (activation) definitions.push(activation.definition);
            if (required.unit || required.organicImageDestination) definitions.push(...organicImageDefinitions(required));
            if (required.unit) definitions.push(...emailDefinitions({ dependencies: required, unit: required.unit }));
            definitions.push(campaignReconciliation({ dependencies: required, activationReadback: activation?.readback }), messageSendDefinition({ dependencies: required }),
                messageConnectionsDefinition({ dependencies: required }), messagePreviewDefinition({ dependencies: required }));
            return { ok: true, value: definitions };
        },
    };
}

function emailDefinitions({ dependencies, unit }: { dependencies: Dependencies; unit: UnitOfWork }) {
    const readers = { ...dependencies, unit, agentPluginState: dependencies.state };
    return [...emailDraftDefinitions(readers), emailReadinessDefinition({ ...readers,
        load: input => mailProvider({ ...input, dependencies }), current: input => current({ ...input, dependencies }),
    })];
}

const messageSendSchema = z.strictObject({ operationId: idSchema.describe('Stable ID for the exact send.'), pluginId: idSchema.describe('Messaging plugin from the connection list.'), connectionId: idSchema.describe('Saved messaging connection to use.'), accountId: idSchema.describe('Account bound to the messaging connection.'),
    recipient: z.string().regex(/^\+[1-9][0-9]{7,14}$/).describe('International phone number of a known contact.'), purpose: idSchema.describe('Purpose for which consent must be checked.'), intent: z.enum(['marketing', 'transactional']).describe('Whether the message is marketing or transactional.'),
    message: z.record(z.string(), boundedJsonSchema).describe('Exact channel-specific message payload.'), maxCost: moneySchema.refine(value => value.currency === 'USD').describe('Maximum approved price of this exact send in USD.') });
const messageAuthoritySchema = z.strictObject({ argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/),
    quote: generationCostQuoteSchema.pick({ quoteId: true, argumentsDigest: true, estimated: true, upperBound: true, pricingEvidenceId: true, expiresAt: true, status: true }) });
const messageReceiptSchema = z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('accepted'), deliveryId: idSchema, providerMessageId: idSchema }),
    z.strictObject({ status: z.literal('unknown'), deliveryId: idSchema }),
]);
type MessageSend = z.infer<typeof messageSendSchema>;
type MessageCall = { dependencies: Dependencies; context: CallContext; input: MessageSend; signal?: AbortSignal };
type MessageAuthority = z.infer<typeof messageAuthoritySchema> & { execute(): Promise<Outcome<unknown>> };
type MessageEntry = (input: { dependencies: PluginCapabilityDependencies & { deadlineSignal(input: { timeoutMs: number }): AbortSignal; authority(input: MessageAuthority): Promise<Outcome<unknown>> };
    context: CallContext; deliveryId: string; recipient: string; message: MessageSend['message'] }, options?: CallOptions) => Promise<Outcome<unknown>>;

/** Owner-only removes remembered grants and offers only Allow/Cancel. The exact arguments show
 * recipient, message and the approved USD ceiling; the plugin's fresh quote must fit that ceiling.
 * @example om tools call om_message_send --input-file message.json
 */
function messageSendDefinition(required: { dependencies: Dependencies }): OmToolDefinition {
    const unavailableReason = required.dependencies.mode === 'read_only' ? 'Local vendor account mode is read-only'
        : !required.dependencies.messaging ? 'Messaging services unavailable' : undefined;
    return { name: 'om_message_send', bindOperationId: true, capability: 'Send one message', description: `Send one exact message to a known contact after owner approval.
Use when: The user has reviewed the recipient, channel and content and wants the message sent.
Don't use when: You only want to see how many SMS segments the text uses — use om_message_preview instead.
To reach everyone with a tag or in a segment: One call reaches one contact. List the people first with om_audience_segment_members or om_leads_list, then send to each of them.
Arguments: Use the connection and account IDs from om_message_connections, and the recipient's international phone number. maxCost is the approved ceiling in USD cents.
Returns: A delivery result with status and deliveryId when available. Read reason on failed results and reconcile unknown delivery before retrying.
Side effects: May send the reviewed message and incur charges within the approved ceiling after consent checks. It does not add contacts or consent.
Fails when: The message input is invalid (invalid_input) or sending is unavailable in local mode (not_implemented). Policy refusals are returned as failed with a reason.`,
        search: { keywords: ['deliver text', 'send SMS', 'send message', 'text a contact'],
            queries: ['Send this reminder to the recipient we reviewed.', 'Deliver the approved SMS to this customer.', 'Text everyone tagged VIP.', 'Send this message to a tag.'] },
        effects: ['send'], policy: 'write', ownerOnly: true, revision: '1', unavailableReason,
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(messageSendSchema, { io: 'input' })),
        parse: input => parseBoundary({ schema: messageSendSchema, input: input.input }),
        invoke: input => pluginJobBoundary({ ...required.dependencies, context: input.context, execute: async () => {
            const stopped = (result: Extract<Outcome<unknown>, { ok: false }>) =>
                refusedBeforeJob({ result, history: required.dependencies.jobs.history }, { context: input.context, operationId: claimedOperation(input) });
            if (unavailableReason) return stopped(localFailure({ code: 'not_implemented', message: unavailableReason }));
            const parsed = parseBoundary({ schema: messageSendSchema, input: input.input });
            if (!parsed.ok) return stopped(parsed);
            const { operationId, pluginId, connectionId, accountId, ...args } = parsed.value;
            return required.dependencies.jobs.dispatch({ context: input.context, pluginId,
                input: { operationId, connectionId, accountId, arguments: args },
                execute: () => dispatchMessage({ ...required, context: input.context, input: parsed.value, signal: input.signal }) });
        } }),
    };
}
function messageFailed(required: { reason: string }): Outcome<{ status: 'failed'; reason: string }> {
    return { ok: true, value: { status: 'failed', reason: required.reason } };
}

/** Resolve a known contact, then keep merged consent current under the same lane as STOP ingress.
 * No plugin call or reservation precedes the decision. @complexity One resolve + bounded lineage.
 */
async function dispatchMessage(required: MessageCall): Promise<Outcome<unknown>> {
    const messaging = required.dependencies.messaging!;
    const contact = await messaging.contacts.resolve({ context: required.context, identifier: { kind: 'phone', raw: required.input.recipient } }, { signal: required.signal });
    if (!contact.ok) return messageFailed({ reason: contact.error.message === 'Subject not found' ? 'unknown_recipient' : 'recipient_unavailable' });
    const execution = await messageExecution(required);
    if (!execution) return messageFailed({ reason: 'not_implemented' });
    const subjectId = contact.value.subjectId;
    return required.dependencies.subjectLane.run({ context: required.context, subjectIds: [subjectId], work: async ({ subjectIds }) => {
        const policy = await messaging.policy.snapshot({ context: required.context, subjectId }, { signal: required.signal });
        if (!policy.ok) return messageFailed({ reason: 'policy_unavailable' });
        const decision = dispatchDecision({ subject: { scope: required.context.scope, subjectId }, policy: policy.value,
            lineage: subjectIds.map(id => ({ subject: { scope: required.context.scope, subjectId: id }, erasure: 'none' as const })),
            action: { kind: 'messaging', channel: { id: execution.messageChannel, intent: required.input.intent }, purpose: required.input.purpose }, now: required.dependencies.clock.now({}) });
        if (!decision.allowed) return messageFailed({ reason: decision.reason });
        return callMessage({ ...required, execution });
    } }, { signal: required.signal });
}

/** Missing/broken exports are a definitive refusal before any vendor egress. */
async function messageExecution(required: { dependencies: Dependencies; context: CallContext; input: { pluginId: string; connectionId: string; accountId: string }; signal?: AbortSignal }): Promise<(Execution & { messageChannel: string }) | undefined> {
    try {
        const execution = await pluginExecution({ ...required, pluginId: required.input.pluginId, connection: required.input, effects: ['write'] }, { signal: required.signal });
        if (!execution) return undefined;
        const moduleUrl = new URL(pluginModuleUrl({ state: execution.state }));
        moduleUrl.searchParams.set('revision', execution.state.revision);
        execution.module = { ...await required.dependencies.loadModule({ moduleUrl: moduleUrl.href }) };
        const channel = z.string().regex(/^[a-z][a-z0-9_-]*$/).safeParse(execution.module.messageChannel);
        if (!channel.success || typeof execution.module.sendMessage !== 'function') return undefined;
        return { ...execution, messageChannel: channel.data };
    } catch { return undefined; }
}

const messageTargetSchema = z.strictObject({ pluginId: idSchema.describe('Messaging plugin ID from the connections list.'), connectionId: idSchema.describe('Saved messaging connection identifier.'), accountId: idSchema.describe('Account ID bound to that messaging connection.') });
const messagePreviewSchema = messageTargetSchema.extend({ content: z.string().min(1).max(1600).describe('Exact draft text to count without sending.') });
const segmentOutcomeSchema = z.union([z.strictObject({ ok: z.literal(true), value: z.number().int().positive().max(1600) }), z.object({ ok: z.literal(false) })]);
const routePluginId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const urlSafeId = /^(?!\.{1,2}$)[A-Za-z0-9._~-]+$/;
type MessageTarget = z.infer<typeof messageTargetSchema>;
type MessageConnection = MessageTarget & { channel: string; inboundWebhookUrl: string | null };
type MessageRead = { dependencies: Dependencies; context: CallContext; signal?: AbortSignal };
type ConnectionRow = { connectionId: string; pluginId: string; status: string };

/** Read-only discovery for Studio, assistant and CLI: bound messaging connections plus the
 * server-computed inbound callback URL. No credential access, egress or effects.
 * @example om tools call om_message_connections --input '{}'
 */
function messageConnectionsDefinition(required: { dependencies: Dependencies }): OmToolDefinition {
    const schema = z.strictObject({});
    return { name: 'om_message_connections', capability: 'Messaging connections', description: `List the messaging connections available for sending in this workspace.
Use when: You need to choose a connected SMS or messaging channel or locate its inbound callback URL.
Don't use when: You already know the connection and want to check a draft's segment count — use om_message_preview instead.
Arguments: The active workspace determines which bound connections appear.
Returns: An items list with channel, pluginId, connectionId, accountId and inboundWebhookUrl. A null URL means no usable public URL is configured for that binding.
Side effects: None; read-only.
Fails when: Messaging discovery has no connection or account listing service (not_implemented).`,
        search: { keywords: ['connected SMS accounts', 'text channels', 'messaging services', 'inbound webhook'],
            queries: ['What phone messaging connections can I choose from?', 'Find the inbound callback for my SMS account.'] },
        effects: ['read'], policy: 'read', revision: '1',
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(schema, { io: 'input' })),
        parse: input => parseBoundary({ schema, input: input.input }),
        invoke: input => pluginJobBoundary({ ...required.dependencies, context: input.context, execute: () => messageConnections({ ...required, context: input.context, signal: input.signal }) }) };
}
/** Segment preview through the plugin's optional pure counter; channels without one return null.
 * @example om tools call om_message_preview --input '{"pluginId":"p","connectionId":"c","accountId":"a","content":"Hi"}'
 */
function messagePreviewDefinition(required: { dependencies: Dependencies }): OmToolDefinition {
    return { name: 'om_message_preview', capability: 'Message segment preview', description: `Preview the segment count of a text message before sending.
Use when: You want to see how many parts your draft will use on a particular messaging connection.
Don't use when: You are ready to send the exact message to a contact — use om_message_send instead.
Arguments: Use the plugin, connection and account IDs from om_message_connections and provide the exact draft text.
Returns: An object with segments. Null means the chosen messaging channel has no segment counter.
Side effects: None; read-only.
Fails when: The connection cannot preview the message (not_implemented), the content cannot be segmented (invalid_input), or the counter fails (unavailable).`,
        effects: ['read'], policy: 'read', ownerOnly: true, revision: '1',
        search: { keywords: ['SMS draft preview', 'count text segments', 'message length', 'SMS parts'],
            queries: ['How many parts will my draft text use?', 'Check the SMS length without delivering anything.'] },
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(messagePreviewSchema, { io: 'input' })),
        parse: input => parseBoundary({ schema: messagePreviewSchema, input: input.input }),
        invoke: input => pluginJobBoundary({ ...required.dependencies, context: input.context, execute: async () => {
            const parsed = parseBoundary({ schema: messagePreviewSchema, input: input.input });
            return parsed.ok ? messagePreview({ ...required, context: input.context, input: parsed.value, signal: input.signal }) : parsed;
        } }) };
}

/** Join scoped account bindings to saved connections; each candidate passes the send path's checks.
 * @complexity <=1000 bindings/connections via readBoundedPages; one module load per candidate, <=100 items.
 */
async function messageConnections(required: MessageRead): Promise<Outcome<{ items: MessageConnection[] }>> {
    const { integrations, accountList } = required.dependencies;
    const listConnections = integrations.list?.bind(integrations);
    if (!listConnections || !accountList) return localFailure({ code: 'not_implemented', message: 'Messaging connections unavailable' });
    // Only the two metadata reads use owner scope. Plugin admission retains the calling run.
    const context = ownerLookup(required);
    const options = { signal: required.signal };
    const connections = await readBoundedPages<ConnectionRow>({ readPage: (input, callOptions) => listConnections({ ...input, context }, callOptions) }, options);
    if (!connections.ok) return connections;
    const bindings = await readBoundedPages({ readPage: (input, callOptions) => accountList.listAccountBindings({ ...input, context }, callOptions) }, options);
    if (!bindings.ok) return bindings;
    const items: MessageConnection[] = [];
    for (const binding of bindings.value) {
        if (items.length >= 100) break;
        const item = await messageConnection({ ...required, binding, connections: connections.value });
        if (item) items.push(item);
    }
    return { ok: true, value: { items } };
}
async function messageConnection(required: MessageRead & { binding: AccountBinding; connections: readonly ConnectionRow[] }): Promise<MessageConnection | undefined> {
    const { binding, context } = required;
    if (binding.scope.ownerId !== context.scope.ownerId || binding.scope.workspaceId !== context.scope.workspaceId) return undefined;
    const connection = required.connections.find(row => row.connectionId === binding.connectionId && row.status !== 'disconnected');
    if (!connection) return undefined;
    const input = { pluginId: connection.pluginId, connectionId: binding.connectionId, accountId: binding.externalAccountId };
    const execution = await messageExecution({ ...required, input });
    if (!execution) return undefined;
    return { ...input, channel: execution.messageChannel, inboundWebhookUrl: inboundWebhookUrl({ ...input, publicOrigin: required.dependencies.publicOrigin }) };
}
/** Only IDs that need no escaping round-trip through the raw-pathname webhook route. */
export function inboundWebhookUrl(required: MessageTarget & { publicOrigin?: string }): string | null {
    const ids = [required.pluginId, required.connectionId, required.accountId];
    if (!required.publicOrigin || !routePluginId.test(required.pluginId) || !ids.every(id => urlSafeId.test(id))) return null;
    return new URL(required.publicOrigin).origin + '/hooks/agent-plugins/' + ids.join('/');
}
/** Pure plugin counter only: no credentials, no fetch. Malformed output refuses. */
async function messagePreview(required: MessageRead & { input: z.infer<typeof messagePreviewSchema> }): Promise<Outcome<{ segments: number | null }>> {
    const execution = await messageExecution(required);
    if (!execution) return localFailure({ code: 'not_implemented', message: 'Messaging connection unavailable' });
    if (typeof execution.module.countMessageSegments !== 'function') return { ok: true, value: { segments: null } };
    try {
        const counted = segmentOutcomeSchema.safeParse(exported<(input: { content: string }) => unknown>({ module: execution.module, name: 'countMessageSegments' })({ content: required.input.content }));
        if (!counted.success) return localFailure({ code: 'unavailable', message: 'Segment count unavailable' });
        return counted.data.ok ? { ok: true, value: { segments: counted.data.value } } : localFailure({ code: 'invalid_input', message: 'Message cannot be segmented' });
    } catch { return localFailure({ code: 'unavailable', message: 'Segment count unavailable' }); }
}

/** Bind guarded credentials/fetch for this call only. Invalid post-send receipts stay uncertain. */
async function callMessage(required: MessageCall & { execution: Execution }): Promise<Outcome<unknown>> {
    const dependencies = await pluginDependencies(required.execution);
    if (!dependencies.ok) return messageFailed({ reason: 'plugin_unavailable' });
    // Adapt the injected wait to the plugin's deadline ABI; cancel every timer at call end.
    const timers: AbortController[] = [];
    const deadlineSignal = ({ timeoutMs }: { timeoutMs: number }) => {
        const timer = new AbortController(), deadline = new AbortController();
        timers.push(timer);
        void required.dependencies.wait({ milliseconds: timeoutMs }, { signal: timer.signal }).then(
            () => { if (!timer.signal.aborted) deadline.abort(); }, () => { if (!timer.signal.aborted) deadline.abort(); });
        return deadline.signal;
    };
    try {
        const result = await exported<MessageEntry>({ module: required.execution.module, name: 'sendMessage' })({
            dependencies: { ...dependencies.value, deadlineSignal, authority: input => messageAuthority({ ...required, authority: input }) },
            context: required.context, deliveryId: required.input.operationId, recipient: required.input.recipient, message: required.input.message }, { signal: required.signal });
        if (!result.ok) return messageFailed({ reason: /^quote_exceeds_approved_maximum: [0-9]+ USD cents$/.test(result.error.message) ? result.error.message : result.error.code });
        const receipt = messageReceiptSchema.safeParse(result.value);
        if (!receipt.success || receipt.data.deliveryId !== required.input.operationId) return { ok: true, value: { status: 'unknown' } };
        return { ok: true, value: receipt.data };
    } catch { return { ok: true, value: { status: 'unknown' } }; }
    finally { timers.forEach(timer => timer.abort()); }
}

/** Accounting adds no authority: reserve only within the exact ceiling; unknown keeps the hold.
 * Accepted sends settle provisionally at the quote. A settlement failure never resends acceptance.
 */
async function messageAuthority(required: MessageCall & { authority: MessageAuthority }): Promise<Outcome<unknown>> {
    const parsed = parseBoundary({ schema: messageAuthoritySchema, input: { quote: required.authority.quote, argumentsDigest: required.authority.argumentsDigest } });
    if (!parsed.ok) return parsed;
    const { quote, argumentsDigest } = parsed.value;
    if (!quote.upperBound || quote.upperBound.currency !== required.input.maxCost.currency) return localFailure({ code: 'forbidden', message: 'quote_unavailable' });
    if (quote.upperBound.minorUnits > required.input.maxCost.minorUnits) return localFailure({ code: 'forbidden', message: 'quote_exceeds_approved_maximum: ' + quote.upperBound.minorUnits + ' USD cents' });
    const paidSending = required.dependencies.messaging!.paidSending;
    const reservation = await paidSending.reserve({ context: required.context, operationId: required.input.operationId, argumentsDigest, quote }, { signal: required.signal });
    if (!reservation.ok) return reservation;
    const outcome = await required.authority.execute();
    const accepted = messageReceiptSchema.options[0].extend({ deliveryId: z.literal(required.input.operationId) }).safeParse(outcome.ok ? outcome.value : null);
    if (outcome.ok && !accepted.success) return outcome;
    await pluginJobBoundary({ ...required.dependencies, context: required.context, execute: () => paidSending.settle({ context: required.context, settlement: {
        reservationId: reservation.value.reservationId, observationId: accepted.success ? accepted.data.providerMessageId : required.input.operationId + ':refused',
        actual: accepted.success ? quote.upperBound! : { currency: 'USD', minorUnits: 0 },
    } }) });
    return outcome;
}

function backendDiscovery(required: { dependencies: Dependencies; context: CallContext }, options?: { metadataOnly?: boolean }): AgentPluginDiscovery {
    const { dependencies, context } = required;
    return discoverAgentPlugins({ context, readers: { ...dependencies, agentPluginState: input => dependencies.state(input) } }, options);
}

/** Frozen deployment names select one plugin; its current exact definition must still exist. */
async function campaignPluginId(required: { dependencies: Dependencies; context: CallContext; tool: string }): Promise<string | undefined> {
    const match = /^vendor_([a-z0-9]+(?:_[a-z0-9]+)*)_campaign_deploy_paused$/.exec(required.tool);
    if (!match) return undefined;
    const pluginId = match[1].replaceAll('_', '-');
    const definitions = await pluginDefinitions({ ...required, pluginId });
    return definitions.some(tool => tool.name === required.tool && !tool.unavailableReason) ? pluginId : undefined;
}

/** Canonical envelopes share the installed package identity; legacy declarations stay non-executable.
 * @complexity O(n) time/space, <=100 rows. No factory or I/O runs during declaration parsing.
 */
function capabilityContributions(required: { module: Namespace; state: AgentPluginState; pluginId: string; pluginDigest: string; privateCapability?: AudienceCapability }): Contribution[] {
    const rows = z.array(z.union([idSchema, z.record(z.string(), z.unknown())])).max(100).parse(required.state.capabilities ?? []);
    const seen = new Set<string>();
    const capabilities = rows.flatMap(row => {
        if (typeof row === 'string') return [];
        const id = capabilityIdSchema.safeParse(row.capabilityId);
        if (!id.success) return [];
        // Metrics remain callable by workers; public definitions omit them from the assistant catalog.
        const catalog = capabilityCatalog[id.data];
        if (id.data !== required.privateCapability && !assistantCapability({ capabilityId: id.data, effects: catalog.requiredEffects })) return [];
        const envelope = capabilityEnvelopeSchema.parse({ ...row, pluginDigest: row.pluginDigest === undefined ? required.pluginDigest : row.pluginDigest });
        if (envelope.pluginId !== required.pluginId || envelope.pluginDigest !== required.pluginDigest) throw new Error('Capability package mismatch');
        if (seen.has(id.data)) throw new Error('Duplicate capability');
        seen.add(id.data);
        // Reserved IDs have no callable schema yet; skip them instead of disabling the whole plugin.
        return capabilityCatalog[id.data].input ? [{ ...envelope, capabilityId: id.data }] : [];
    });
    // A plugin without the factory keeps its other tools; it just contributes no capabilities.
    if (typeof required.module.createCapabilities !== 'function') return [];
    return capabilities.map(capability => {
        const catalog = capabilityCatalog[capability.capabilityId];
        const effects = effectiveCapabilityEffects({ capabilityId: capability.capabilityId, declaredEffects: capability.effects });
        if (!effects.ok || !catalog.input) throw new Error('Capability unavailable');
        const written = capabilityDescriptions[capability.capabilityId];
        const schema = z.toJSONSchema(catalog.input, { io: 'input' });
        return { capability, ownerOnly: assistantWriteCapabilities.has(capability.capabilityId) ? true as const : undefined, name: capability.capabilityId, description: written?.description ?? 'Plugin capability ' + capability.capabilityId,
            effects: effects.value, inputSchema: written ? { ...schema, description: written.arguments } : schema,
            parse: input => parseBoundary<unknown>({ schema: catalog.input!, input: input.input }) };
    });
}

/** Catalog reads and explicitly exposed writes only; admission and cards remain server-owned. */
export function assistantCapability(required: { capabilityId: string; effects: readonly string[] }): boolean {
    if (required.capabilityId === 'campaign.activation-evidence.v1' || required.capabilityId === 'campaign.limit-readback.v1') return false;
    return required.effects.length === 1 && required.effects[0] === 'read' || assistantWriteCapabilities.has(required.capabilityId);
}

type AudienceCapability = 'audience.member.add.v1';
type CapabilityInvocation = { dependencies: Dependencies; context: CallContext; pluginId: string; capabilityId: CallableCapabilityId;
    connection: { connectionId: string; accountId: string }; input: unknown; egress?: EgressAttempt };
/** Only pure reads can bypass cards. Tool calls use definition/invoke with the same catalog parser. */
async function invokeCapability(required: CapabilityInvocation, optional?: CallOptions): Promise<Outcome<unknown>> {
    const resolved = await readCapability(required, optional);
    if (!resolved.ok) return resolved;
    return resolved.value.tool.invoke({ context: resolved.value.context, input: resolved.value.input, signal: optional?.signal });
}

/** Shared metadata and binding check for interactive preflight and typed dispatch. */
async function readCapability(required: CapabilityInvocation, optional?: CallOptions): Promise<Outcome<{ tool: OmToolDefinition; context: CallContext; input: unknown }>> {
    if (optional?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Capability cancelled' });
    const context = parseBoundary({ schema: callContextSchema, input: required.context });
    if (!context.ok) return context;
    const id = capabilityIdSchema.safeParse(required.capabilityId);
    if (!id.success || !capabilityCatalog[id.data].input) return localFailure({ code: 'invalid_input', message: 'Capability has no callable schema' });
    const definitions = await pluginDefinitions(required);
    const name = capabilityToolName({ pluginId: required.pluginId, capabilityId: required.capabilityId });
    const [tool, duplicate] = definitions.filter(tool => tool.name === name);
    if (!tool || duplicate || tool.typedCapability !== required.capabilityId || tool.unavailableReason || tool.policy !== 'read')
        return localFailure({ code: 'forbidden', message: 'Admitted read-only capability required. Use the approval dispatcher for effects.' });
    const input = { ...required.connection, operationId: hash({ value: [required.capabilityId, required.connection, required.input] }), arguments: required.input };
    const parsed = tool.parse({ input });
    if (!parsed.ok) return parsed;
    if (!await boundAccount({ ...required, ...required.connection }, optional)) return localFailure({ code: 'forbidden', message: 'Capability account binding unavailable' });
    return { ok: true, value: { tool, context: context.value, input } };
}

/** One 30s deadline covers factory/handler work and aborts guarded credentials/egress.
 * The injected wait is cancelled on completion; caller cancellation settles even an inert handler.
 */
async function executeCapability(required: Execution): Promise<Outcome<unknown>> {
    const controller = new AbortController();
    const timer = new AbortController();
    const signal = required.signal ? AbortSignal.any([required.signal, controller.signal]) : controller.signal;
    const expired = new Error('Capability deadline');
    const failure = () => localFailure({ code: signal.reason === expired ? 'expired' : 'cancelled', message: 'Capability deadline or cancellation' });
    if (signal.aborted) return failure();
    let onAbort: () => void = () => {};
    const cancelled = new Promise<Outcome<unknown>>(resolve => { onAbort = () => resolve(failure()); signal.addEventListener('abort', onAbort, { once: true }); });
    try {
        const deadline = required.dependencies.wait({ milliseconds: 30000 }, { signal: timer.signal }).then(result => {
            if (!result.ok) return result;
            controller.abort(expired);
            return failure();
        });
        return await Promise.race([capabilityCall({ ...required, signal, capabilityId: required.contribution.capability!.capabilityId as CallableCapabilityId | ActivationCapability | 'campaign.halt-stop.v1' | 'organic.publish.v1' | AudienceCapability }), cancelled, deadline]);
    }
    finally { signal.removeEventListener('abort', onAbort); timer.abort(); controller.abort(); }
}

// Keys the host owns or reads itself.
const hostOwned = new Set(['loginAccountId', 'admitted', 'enabled', 'version', 'capabilities', 'credentialCards', 'credentialAssets', 'servers', 'provides',
    'campaignFixture', 'mailAdapters', 'modelProvider', 'browserDrivers']);

/** Share opaque install options across tool and mail contexts; host declarations stay private.
 * @complexity O(k) metadata keys, no I/O or credentials. */
export function installSettings(required: { state: AgentPluginState }): Record<string, unknown> {
    return Object.fromEntries(Object.entries(required.state.metadata).filter(([key]) => !hostOwned.has(key)));
}

/** Build the host envelope for capabilities and tools, allowing account discovery without an account.
 * @returns Schema-validated install settings and binding, or a typed boundary failure.
 * @complexity O(k) metadata keys; no credentials or I/O.
 */
function pluginConfiguration(required: Execution & { loginAccountId?: string }) {
    const schema = required.contribution.connectionOnly === true && required.input.accountId === null ? pluginConnectionConfigurationSchema : pluginConfigurationSchema;
    return parseBoundary<PluginConfiguration | PluginConnectionConfiguration>({ schema, input: { scope: required.context.scope, connectionId: required.input.connectionId,
        accountId: required.input.accountId, pluginDigest: required.state.revision,
        settings: { ...installSettings(required), ...(required.loginAccountId === undefined ? {} : { loginAccountId: required.loginAccountId }) } } });
}

/** The saved link names the manager account to sign in through; install metadata never can.
 * @complexity One indexed binding read, none for connection-only calls. */
async function linkedLoginAccount(required: Execution): Promise<Outcome<string | undefined>> {
    const { context, pluginId, input } = required;
    if (input.accountId === null) return { ok: true, value: undefined };
    const found = await required.dependencies.accounts.find({ context: ownerLookup({ context }), pluginId, externalAccountId: input.accountId }, { signal: required.signal });
    if (!found.ok) return found;
    return { ok: true, value: found.value?.connectionId === input.connectionId ? found.value.loginAccountId : undefined };
}

/** Resolve one declared default through Jini's registry; no provider or credential is cached.
 * Only the already-contained entry module is supported. Unsupported declarations fail closed.
 * @complexity One module load; <=16 descriptors and <=8 credential keys. */
async function mailProvider(required: { dependencies: Dependencies; context: CallContext; pluginId: string }): Promise<Outcome<{ state: AgentPluginState; provider: MailProviderModule }>> {
    const loaded = await required.dependencies.state({ context: required.context, pluginId: required.pluginId });
    if (!loaded) return localFailure({ code: 'not_implemented', message: 'Mail provider not bound' });
    if (!(loaded.enabled && loaded.entryUrl)) return localFailure({ code: 'forbidden', message: 'Mail provider unavailable' });
    const state = { ...structuredClone(loaded), revision: await executableRevision({ ...required, state: loaded }) };
    const metadata = mailManifestExtensionSchema.safeParse(state.metadata);
    if (!metadata.success) return localFailure({ code: 'not_implemented', message: 'Mail provider declaration unavailable' });
    const moduleUrl = new URL(pluginModuleUrl({ state }));
    moduleUrl.searchParams.set('revision', state.revision);
    const module = await required.dependencies.loadModule({ moduleUrl: moduleUrl.href }) as { default?: MailProviderModule };
    const provider = module.default;
    if (!provider) return localFailure({ code: 'not_implemented', message: 'Mail provider module unavailable' });
    const descriptor = metadata.data.mailAdapters?.find(row => row.id === provider.id);
    if (!descriptor || !state.entryUrl!.endsWith('/' + descriptor.module)) return localFailure({ code: 'not_implemented', message: 'Mail provider module mismatch' });
    const registry = createMailProviderRegistry();
    if (!registry.contribute({ definition: { id: descriptor.id, provider, label: descriptor.label }, pluginId: required.pluginId })) return localFailure({ code: 'not_implemented', message: 'Mail provider registration refused' });
    if (descriptor.feedback !== provider.capabilities.feedback || JSON.stringify(descriptor.credentialKeys) !== JSON.stringify(provider.credentialKeys)) return localFailure({ code: 'not_implemented', message: 'Mail provider declaration mismatch' });
    return { ok: true, value: { state, provider: registry.get({ id: descriptor.id })!.provider } };
}

export type BrowserDriverModule = { revision: string; descriptor: BrowserDriverDescriptor; create: (required: Record<string, unknown>, optional?: Record<string, unknown>) => unknown;
    probe?: (required: Record<string, never>) => unknown };
/** Resolve the plugin's first browser backend declaration like mailProvider: lifecycle, executable revision, contained module.
 * The plugin is never registered for MCP federation; its factory receives only host ports.
 * @complexity One module load; <=4 descriptors. */
async function browserDriverModule(required: { dependencies: Dependencies; context: CallContext; pluginId: string }): Promise<Outcome<BrowserDriverModule>> {
    const loaded = await required.dependencies.state({ context: required.context, pluginId: required.pluginId });
    if (!loaded?.enabled || !loaded.entryUrl) return localFailure({ code: 'unavailable', message: 'browser.no_backend: the browser plugin is not enabled' });
    const metadata = browserManifestExtensionSchema.safeParse(loaded.metadata);
    const descriptor = metadata.success ? metadata.data.browserDrivers?.[0] : undefined;
    if (!descriptor || !loaded.entryUrl.endsWith('/' + descriptor.module)) return localFailure({ code: 'not_implemented', message: 'Browser backend declaration unavailable' });
    const revision = await executableRevision({ ...required, state: loaded });
    const moduleUrl = new URL(pluginModuleUrl({ state: loaded }));
    moduleUrl.searchParams.set('revision', revision);
    const module = await required.dependencies.loadModule({ moduleUrl: moduleUrl.href }) as Record<string, unknown>;
    const create = module[descriptor.export];
    if (typeof create !== 'function') return localFailure({ code: 'not_implemented', message: 'Browser backend module unavailable' });
    return { ok: true, value: { revision, descriptor, create: create as BrowserDriverModule['create'],
        probe: declaredCompanionProbe({ module, descriptor }) } };
}

function declaredCompanionProbe({ module, descriptor }: { module: Record<string, unknown>; descriptor: BrowserDriverDescriptor }): BrowserDriverModule['probe'] {
    const probe = descriptor.companionProbe && Object.hasOwn(module, descriptor.companionProbe) ? module[descriptor.companionProbe] : undefined;
    return typeof probe === 'function' ? probe as BrowserDriverModule['probe'] : undefined;
}

/** Use the existing enabled/admitted module loader, but never construct a browser driver to check installation. */
async function readCompanionInstallation(required: { dependencies: Dependencies; context: CallContext; pluginId: string }): Promise<BrowserCompanionInstallation> {
    try {
        const driver = await browserDriverModule(required);
        const raw = driver.ok ? await driver.value.probe?.({}) : undefined;
        return browserCompanionInstallationSchema.safeParse(raw).data ?? 'unavailable';
    } catch { return 'unavailable'; }
}

/** Studio's backend picker: first declaration per installed plugin. */
async function browserDriverList(required: { dependencies: Dependencies; context: CallContext }): Promise<Outcome<BrowserBackendList>> {
    const discovery = backendDiscovery(required, { metadataOnly: true });
    const backends = await mapEnabledAgentPlugins({ discovery, read: async ({ pluginId }) => {
        const state = await discovery.state({ pluginId });
        const metadata = state?.enabled ? browserManifestExtensionSchema.safeParse(state.metadata) : undefined;
        const descriptor = metadata?.success ? metadata.data.browserDrivers?.[0] : undefined;
        if (!descriptor) return undefined;
        const installation = descriptor.companionProbe && required.context.principal.kind === 'owner'
            ? await readCompanionInstallation({ ...required, pluginId }) : undefined;
        return { pluginId, label: descriptor.label, ...(installation && { installation,
            ...(descriptor.installUrl && { installUrl: descriptor.installUrl }),
            ...(descriptor.companionName && { companionName: descriptor.companionName }) }) };
    } });
    return backends.ok ? { ok: true, value: { items: backends.value.filter(item => item !== undefined) } } : backends;
}

/** One-shot foreign HTTP ABI: recheck lifecycle, caller consent/cap, then lifecycle again.
 * Throws only inside the provider boundary; mail() translates pre-egress failures to refusals.
 * @complexity One <=10s fetch/read, <=1MiB response, no redirects or retries. */
function mailHttpClient(required: MailInvocation & { dependencies: Dependencies; state: AgentPluginState; attempt: MailAttempt }): Parameters<MailProviderModule['create']>[0]['kit']['httpClient'] {
    let used = false;
    return { async send({ request }) {
        if (used) throw new Error('Mail attempt already used');
        used = true;
        required.attempt.refused = true;
        if (!await current(required)) throw new Error('Mail provider unavailable');
        const reserved = await required.request.reserve();
        if (!reserved.ok || reserved.value !== 'reserved') throw new Error('Mail reservation refused');
        if (!await current(required)) throw new Error('Mail provider changed');
        required.attempt.refused = false;
        const { response, text } = await fetchTextWithTimeout({ url: request.url, timeoutMs: Math.min(request.timeoutMs ?? 10000, 10000),
            init: { method: request.method, headers: request.headers, body: request.body as BodyInit | undefined, redirect: 'error' } }, {
            maxResponseBytes: 1048576,
            // Foreign fetch ABI: mark egress at the native call, after timeout validation.
            fetch: (url, init) => { required.attempt.egressed = true; return required.dependencies.fetch(url, init); },
        });
        const headers: Record<string, string> = {};
        // Native Headers callback supplies scalar value/key arguments.
        response.headers.forEach((value, key) => { headers[key] = value; });
        return { status: response.status, headers, bodyText: text };
    } };
}

/** Call-local credentials/settings/time and a guarded HTTP attempt, with fixed failure messages.
 * A denial before native fetch has no unknown flag; submitted failures retain uncertainty.
 * @complexity One module/credential resolution and bounded send; no jobs, retries or token cache. */
async function mail(required: MailInvocation & { dependencies: Dependencies }): Promise<MailerSendResult> {
    if (required.dependencies.mode === 'read_only') return { ok: false, retryable: false, errorCode: 'forbidden', message: 'Local vendor account mode is read-only' };
    const attempt: MailAttempt = { egressed: false, refused: false };
    try {
        const loaded = await mailProvider(required);
        if (!loaded.ok) return { ok: false, retryable: false, errorCode: loaded.error.code, message: 'Mail provider unavailable' };
        const { state, provider } = loaded.value;
        const credential = await required.dependencies.integrations.access({ context: { ...required.context, principal: { kind: 'service', serviceId: pluginBackendCredentialServiceId } },
            pluginId: required.pluginId, connectionId: required.request.connectionId });
        if (!credential.ok) return { ok: false, retryable: false, errorCode: 'forbidden', message: 'Mail credential unavailable' };
        if (!await current({ ...required, state })) return { ok: false, retryable: false, errorCode: 'forbidden', message: 'Mail provider changed' };
        const httpClient = mailHttpClient({ ...required, state, attempt });
        const ctx = createMailAdapterContext({ credential: { token: credential.value.accessToken }, kit: { httpClient } }, {
            now: () => new Date(required.dependencies.clock.now({})), settings: installSettings({ state }),
        });
        const result = await provider.create(ctx).send({ workspaceId: required.request.message.workspaceId, idempotencyKey: required.request.idempotencyKey,
            sourceContext: { module: 'om.mail' }, message: required.request.message });
        return mailOutcome({ result, attempt });
    } catch {
        return { ok: false, retryable: false, errorCode: 'unavailable', message: 'Mail delivery unavailable', ...(attempt.egressed ? { unknown: true } : {}) };
    }
}

/** Normalize provider results against the guarded attempt; success requires native egress.
 * Returns fixed refusals before egress and preserves uncertainty/back-pressure afterwards.
 * @complexity O(1) time/space; pure, with no I/O. */
export function mailOutcome(required: { result: MailerSendResult; attempt: MailAttempt }): MailerSendResult {
    const { result, attempt } = required;
    if (!attempt.egressed && !attempt.refused && !result.ok && (result.errorCode === 'not_configured' || result.errorCode === 'invalid_sender'))
        return { ok: false, retryable: false, errorCode: 'not_configured', message: 'Mail provider setup is missing or invalid' };
    if (!attempt.egressed) return { ok: false, retryable: false, errorCode: attempt.refused ? 'forbidden' : 'unavailable', message: 'Mail refused before egress' };
    if (result.ok) return result;
    return { ok: false, retryable: result.retryable, errorCode: 'unavailable', message: 'Mail delivery failed', unknown: result.unknown, retryAfterMs: result.retryAfterMs };
}

const conversionPluginOutcomeSchema = z.strictObject({ status: z.enum(['delivered', 'unknown']), receiptId: idSchema.optional(),
    diagnostics: conversionDiagnosticsSchema.optional() });
const conversionResultSchema = z.discriminatedUnion('ok', [z.strictObject({ ok: z.literal(true), value: conversionPluginOutcomeSchema }), z.strictObject({ ok: z.literal(false), error: z.object({ code: appErrorSchema.shape.code }) })])
    .catch({ ok: false, error: { code: 'unavailable' } });
/** Only the server's native-fetch handoff proves an attempted send. Plugin claims
 * of success without egress are protocol errors; readback cannot reclassify a send.
 * @complexity O(1), bounded evidence validation, no I/O or vendor text retained. */
export function conversionOutcome(required: { result: unknown; attempt: MailAttempt; action: 'deliver' | 'reconcile' }): Outcome<ConversionDeliveryOutcome> {
    const result = conversionResultSchema.parse(required.result);
    if (required.action === 'reconcile' || required.attempt.egressed) {
        if (!result?.ok) return { ok: true, value: { status: 'unknown' } };
        const { receiptId, ...outcome } = result.value;
        return { ok: true, value: outcome.status === 'delivered' ? { status: 'delivered', receiptId, diagnostics: outcome.diagnostics } : { status: 'unknown', diagnostics: outcome.diagnostics } };
    }
    if (required.attempt.refused) return { ok: true, value: { status: 'not_sent', reason: 'forbidden' } };
    if (result?.ok) return { ok: true, value: { status: 'not_sent', reason: result.value.status === 'delivered' ? 'protocol_mismatch' : 'unavailable' } };
    return { ok: true, value: { status: 'not_sent', reason: result?.error.code ?? 'unavailable' } };
}

export function egressKey(required: Pick<Execution, 'context' | 'pluginId' | 'input'>): string {
    const { scope } = required.context;
    return JSON.stringify([scope.ownerId, scope.workspaceId, required.pluginId, required.input.accountId ?? required.input.connectionId]);
}

/** Build one call's standard effects after validating its configuration.
 * @returns Typed configuration failure before any credentials or egress.
 * @complexity O(k) metadata keys; construction performs no I/O and retains no tokens.
 */
function pluginDependencies<C extends PluginConfiguration | PluginConnectionConfiguration = PluginConfiguration>(required: Execution): Promise<Outcome<PluginCapabilityDependencies<C>>>;
async function pluginDependencies(required: Execution): Promise<Outcome<PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>>> {
    const login = await linkedLoginAccount(required);
    if (!login.ok) return login;
    const configuration = pluginConfiguration({ ...required, loginAccountId: login.value });
    if (!configuration.ok) return configuration;
    const key = egressKey(required);
    const lane = required.dependencies.egressLane;
    const effect = toolPolicy({ effects: required.contribution.effects }) === 'read' ? 'read' : 'write';
    // Fetch is a foreign ABI. Preserve typed admission refusals even when a plugin catches the throw.
    async function pacedRequest<T>(input: { url: Parameters<typeof fetch>[0]; init?: RequestInit; admit?(required: Record<string, never>): Outcome<void>; classify(input: { response: Response }): Promise<T> }): Promise<T>;
    async function pacedRequest(input: { url: Parameters<typeof fetch>[0]; init?: RequestInit }): Promise<Response>;
    async function pacedRequest<T>(input: { url: Parameters<typeof fetch>[0]; init?: RequestInit; admit?(required: Record<string, never>): Outcome<void>; classify?(input: { response: Response }): Promise<T> }): Promise<Response | T> {
        const { url, init: options, classify } = input;
        const signals = [required.signal, options?.signal].filter((signal): signal is AbortSignal => Boolean(signal));
        const signal = AbortSignal.any(signals);
        let admission: Outcome<void> | undefined;
        const admit = input.admit;
        const result = await lane.run<Response | T>({ key, effect, attempt: required.egress,
          ...(admit ? { admit: () => (admission = admit({})) } : {}), async work({ markStarted, observeResponse }) {
            const wire = { ...required, url, options, signal, markStarted };
            const reply = await (required.activation ? guardedActivationFetch(wire) : guardedFetch(wire));
            if (!reply.ok || !classify) return reply;
            observeResponse({ response: reply.value });
            return { ok: true, value: await classify({ response: reply.value }) };
        } }, { signal });
        if (result.ok) return result.value;
        if (result !== admission) required.egressFailure = result;
        return requireEgress({ allowed: false, message: result.error.message });
    }
    return { ok: true, value: { configuration: configuration.value, fetch: (url, init) => pacedRequest({ url, init }), credentials: credentials(required),
        pace: { fetch: pacedRequest, defer: ({ untilMs }) => lane.defer({ key, untilMs, attempt: required.egress }),
            reserveQuota: input => lane.reserveQuota({ ...input, key: JSON.stringify([required.pluginId, input.key]) }) },
        clock: required.dependencies.clock, observer: required.dependencies.observer, wait: required.dependencies.wait } };
}

/** Preserve host admission failures and report the deadline held by the host's outbound lane.
 * Work errors still propagate when native egress failed. No result is retried here. */
async function pluginEgressOutcome<T extends Outcome<unknown>>(required: { execution: Execution; work(): Promise<T> }): Promise<T | Extract<Outcome<never>, { ok: false }>> {
    const { context, dependencies: { trace } } = required.execution;
    const run = () => settlePluginEgress(required);
    return trace ? trace({ context, name: 'server.plugin.call', run }) : run();
}

async function settlePluginEgress<T extends Outcome<unknown>>(required: { execution: Execution; work(): Promise<T> }): Promise<T | Extract<Outcome<never>, { ok: false }>> {
    try {
        const result = await required.work();
        if (required.execution.egressFailure) return required.execution.egressFailure;
        if (!result.ok && result.error.code === 'limit_exceeded') {
            const { egress, dependencies } = required.execution;
            if (egress?.cooldownUntil !== undefined) return cooldownRefusal({ untilMs: egress.cooldownUntil, now: dependencies.clock.now({}) });
            if (egress?.throttled) return { ok: false, error: { ...result.error, retryable: true } };
        }
        return result;
    }
    catch (error) { if (required.execution.egressFailure) return required.execution.egressFailure; throw error; }
}

/** Resolve the installed bytes and bound account for one backend entry; credentials stay call-local. */
async function pluginExecution(required: { dependencies: Dependencies; context: CallContext; pluginId: string;
    connection: { connectionId: string; accountId: string }; effects: readonly string[]; capabilityId?: string }, optional?: CallOptions): Promise<Execution | undefined> {
    const loaded = await required.dependencies.state({ context: required.context, pluginId: required.pluginId });
    if (!loaded?.enabled) return undefined;
    const state = { ...loaded, packageRevision: loaded.revision, revision: await executableRevision({ ...required, state: loaded }) };
    const execution: Execution = { ...required, state, module: {}, signal: optional?.signal,
        input: { operationId: 'backend', ...required.connection, arguments: {} },
        contribution: { name: required.capabilityId ?? 'backend', description: 'Server backend entry', effects: required.effects, inputSchema: {}, parse: () => ({ ok: true, value: {} }) } };
    return await bindingCurrent(execution) ? execution : undefined;
}

/** Open only the two private campaign capabilities against one admitted, current executable. */
async function openActivation(required: { dependencies: Dependencies; context: CallContext; pluginId: string;
    connection: { connectionId: string; accountId: string }; billingProof: string }, options?: CallOptions): Promise<Outcome<ActivationBinding>> {
    const execution = await pluginExecution({ ...required, effects: ['read'] }, options);
    if (!execution) return localFailure({ message: 'Activation provider binding unavailable' });
    const { state, pluginId } = execution;
    const module: Namespace = { ...await required.dependencies.loadModule({ moduleUrl: pluginModuleUrl({ state }) + '?revision=' + state.revision }) };
    const declarations = activationDeclarations(execution);
    if (!declarations || typeof module.createCampaignActivationCapabilities !== 'function' || typeof module.decodeActivationMutation !== 'function')
        return localFailure({ message: 'Guarded campaign activation capabilities unavailable' });
    const createActivation = module.createCampaignActivationCapabilities as
        (input: { dependencies: PluginCapabilityDependencies; billingProof: string }) => ReturnType<PluginCapabilitiesFactory>;
    const createCapabilities: PluginCapabilitiesFactory = dependencies => createActivation({ dependencies, billingProof: required.billingProof });
    return { ok: true, value: { pluginDigest: state.revision, schemaFingerprint: canonicalDigest({ value: declarations }),
        async invoke(input) {
            const effects = capabilityCatalog[input.capabilityId].requiredEffects;
            return executeCapability({ ...execution, module, signal: input.signal, authorization: input.authorization, dispatchPermit: input.permit,
                activation: { createCapabilities, guard: input.guard },
                contribution: { ...execution.contribution, name: input.capabilityId, effects, capability: declarations[input.capabilityId] },
                input: { ...execution.input, operationId: input.authorization?.envelope.operationId ?? 'activation-evidence', arguments: z.record(z.string(), boundedJsonSchema).parse(input.arguments) } });
        } } };
}
function activationDeclarations(required: Pick<Execution, 'state' | 'pluginId'>) {
    const ids = ['campaign.activation-evidence.v1', 'campaign.activate-exact.v1'] as const;
    const declarations = {} as Record<ActivationCapability, CapabilityEnvelope>;
    const entries = z.array(z.union([idSchema, z.record(z.string(), z.unknown())])).max(100).parse(required.state.capabilities ?? []);
    for (const capabilityId of ids) {
        const rows = entries.filter(row => typeof row !== 'string' && row.capabilityId === capabilityId);
        if (rows.length !== 1) return;
        const row = rows[0] as Record<string, unknown>;
        const packageRevision = required.state.packageRevision ?? required.state.revision;
        const envelope = capabilityEnvelopeSchema.safeParse({ ...row, pluginDigest: row.pluginDigest ?? packageRevision });
        if (!envelope.success || envelope.data.pluginId !== required.pluginId) return;
        const effects = capabilityCatalog[capabilityId].requiredEffects;
        if (!nativeCapabilityMatches({ envelope: envelope.data, packageRevision, effects })) return;
        declarations[capabilityId] = envelope.data;
    }
    return declarations;
}

/** Fence lifecycle, binding and fresh credentials before loading the generic callback export.
 * Returns events only; public ingress owns validation and durable suppression. No queue or egress.
 * @example backends.ingestWebhook({ context, pluginId, connection, rawBody, headers, path });
 * @complexity One bounded module load and call-local broker accesses; no token cache or retries. */
async function ingestWebhook(required: WebhookInvocation & { dependencies: Dependencies }, optional?: CallOptions): Promise<Outcome<{ events: readonly unknown[] }>> {
    const unavailable = () => localFailure<never>({ code: 'not_implemented', message: 'Webhook unavailable' });
    try {
        const execution = await pluginExecution({ ...required, effects: ['read'] }, optional);
        if (!execution) return unavailable();
        const moduleUrl = new URL(pluginModuleUrl({ state: execution.state }));
        moduleUrl.searchParams.set('revision', execution.state.revision);
        execution.module = { ...await required.dependencies.loadModule({ moduleUrl: moduleUrl.href }) };
        if (typeof execution.module.ingestWebhook !== 'function') return unavailable();
        const credential = await credentials(execution).access({}, optional);
        if (!credential.ok) return unavailable();
        const dependencies = await pluginDependencies(execution);
        if (!dependencies.ok || !await bindingCurrent(execution)) return unavailable();
        const result = await exported<WebhookEntry>({ module: execution.module, name: 'ingestWebhook' })({
            dependencies: dependencies.value, rawBody: required.rawBody, headers: required.headers, path: required.path }, optional);
        return await bindingCurrent(execution) ? result : unavailable();
    } catch { return unavailable(); }
}

/** Call-scoped factory and catalog validation; no token/adapter registry survives a call.
 * Missing exports return not_implemented; malformed input/output returns a typed boundary failure.
 * @complexity One factory/capability call; O(n) output validation, reporting bounded to 5000 rows.
 */
async function capabilityCall(required: Execution & { capabilityId: CallableCapabilityId | ActivationCapability | 'campaign.halt-stop.v1' | 'organic.publish.v1' | 'campaign.cut.v1' | AudienceCapability }): Promise<Outcome<unknown>> {
    const { capabilityId } = required;
    const parsed = parseBoundary<CapabilityInput<typeof capabilityId>>({ schema: capabilityCatalog[capabilityId].input, input: required.input.arguments });
    if (!parsed.ok) return parsed;
    if (capabilityId === 'tracking.tag.v1') {
        const key = capabilityCatalog['tracking.tag.v1'].input.parse(parsed.value).campaignKey;
        if (key.pluginId !== required.pluginId || key.accountId !== required.input.accountId) return localFailure({ code: 'forbidden', message: 'Tracking campaign outside binding' });
    }
    const dependencies = await pluginDependencies(required);
    if (!dependencies.ok) return dependencies;
    const factory = required.activation?.createCapabilities ?? required.module.createCapabilities;
    if (typeof factory !== 'function') return localFailure({ code: 'not_implemented', message: 'Plugin has no ' + capabilityId + ' capability' });
    const handlers = z.record(z.string(), z.unknown()).parse((factory as PluginCapabilitiesFactory)(dependencies.value));
    if (typeof handlers[capabilityId] !== 'function') return localFailure({ code: 'not_implemented', message: 'Plugin has no ' + capabilityId + ' capability' });
    const handler = handlers[capabilityId] as PluginCapability<typeof capabilityId>;
    const result = await pluginEgressOutcome({ execution: required, work: () => handler({ context: required.context, connection: { connectionId: required.input.connectionId, accountId: required.input.accountId! }, input: parsed.value }, { signal: required.signal }) });
    const outcome = parseBoundary({ schema: z.discriminatedUnion('ok', [z.strictObject({ ok: z.literal(true), value: capabilityCatalog[capabilityId].output }), z.strictObject({ ok: z.literal(false), error: appErrorSchema })]), input: result });
    if (!outcome.ok) return outcome;
    if (!outcome.value.ok) return outcome.value;
    return capabilityOutputScope({ execution: required, capabilityId, output: outcome.value.value });
}

/** Schema-valid data must also belong to the requested identity/window, not another account. */
function capabilityOutputScope(required: { execution: Execution; capabilityId: CallableCapabilityId | ActivationCapability | 'campaign.halt-stop.v1' | 'organic.publish.v1' | 'campaign.cut.v1' | AudienceCapability; output: unknown }): Outcome<unknown> {
    const { execution } = required;
    if (required.capabilityId === 'report.metrics.v1') return reportingOutputScope(required);
    if (required.capabilityId === 'campaign.status.v1') {
        const result = capabilityCatalog['campaign.status.v1'].output.parse(required.output);
        const input = capabilityCatalog['campaign.status.v1'].input.parse(execution.input.arguments);
        if (result.campaigns.some(row => !input.vendorCampaignIds.includes(row.vendorCampaignId))) return localFailure({ code: 'forbidden', message: 'Status outside requested campaigns' });
    }
    return { ok: true, value: required.output };
}

/** Validate reporting identity and the exact requested half-open window after catalog parsing. */
function reportingOutputScope(required: { execution: Execution; output: unknown }): Outcome<unknown> {
    const { execution } = required;
    const batch = capabilityCatalog['report.metrics.v1'].output.parse(required.output);
    const input = capabilityCatalog['report.metrics.v1'].input.parse(execution.input.arguments);
    if (batch.pluginId !== execution.pluginId || batch.connectionId !== execution.input.connectionId || batch.accountId !== execution.input.accountId
        || batch.grain !== input.grain || batch.days.start !== input.days.start || batch.days.end !== input.days.end) return localFailure({ code: 'forbidden', message: 'Reporting identity or window mismatch' });
    return { ok: true, value: required.output };
}

/** Names the first fence a deployment target failed, with no secrets, so the agent and owner can act on it. @complexity Fixed port reads. */
async function destinationRefusal(required: { dependencies: Dependencies; context: CallContext; target: NeutralCampaignLaunch['targets'][number] }, optional?: CallOptions): Promise<string> {
    const { dependencies, context, target } = required;
    const prefix = 'Paused deployment refused for ' + target.pluginId + ': ';
    if (optional?.signal?.aborted) return prefix + 'the request was cancelled';
    const state = await dependencies.state({ context, pluginId: target.pluginId });
    if (!state) return prefix + 'plugin state unavailable';
    if (!state.enabled) return prefix + 'plugin is turned off';
    const found = await dependencies.accounts.find({ context: ownerLookup({ context }), pluginId: target.pluginId, externalAccountId: target.accountId }, optional);
    if (!found.ok) return prefix + 'account link lookup failed (' + found.error.code + ')';
    if (!found.value) return prefix + 'account is not linked to this workspace';
    if (found.value.connectionId !== target.connectionId) return prefix + 'account is linked through a different connection';
    return prefix + 'plugin changed during the check; try again';
}

/** Why this plugin cannot translate the target, or undefined when it can. */
function translatorRefusal({ module, target }: { module: Namespace; target: NeutralCampaignLaunch['targets'][number] }): Outcome<never> | undefined {
    if (typeof module.translateCampaign !== 'function') return localFailure({ code: 'not_implemented', message: 'NEEDS: live campaign translator' });
    // A translator that does not declare support would read a lifetime draft as having no budget at all.
    if (target.lifetimeBudget && module.lifetimeBudgets !== true)
        return localFailure({ code: 'invalid_input', message: `${target.pluginId} supports daily budgets only. Use dailyBudget for this destination.` });
    return undefined;
}

/** One reviewed constituent per target; translators receive call-local read-only effects and cancellation.
 * @complexity Bounded bundle/catalog reads plus the translator's bounded preparation reads; metadata <=64 KiB. */
async function prepareDestination(required: { dependencies: Dependencies; context: CallContext; campaign: NeutralCampaignLaunch; operationId: string; target: NeutralCampaignLaunch['targets'][number] }, optional?: CallOptions): Promise<Outcome<{ constituent: CampaignConstituent; evidence: CampaignValidationEvidence; review: DestinationReview | null }>> {
    const { dependencies, context, target } = required;
    const checked = await pausedCampaignExecution(required, optional);
    if (!checked.ok) return checked === zeroHandoffCampaignHalt
        ? localFailure({ code: 'forbidden', message: 'Campaign account halted or halt pending' }) : checked;
    const execution = checked.value;
    const { state } = execution;
    const resolved = campaignMetadata({ dependencies, context, target, state });
    if (!resolved.ok) return resolved;
    const definitions = await pluginDefinitions({ dependencies, context, pluginId: target.pluginId });
    const definition = definitions.find(tool => tool.name.endsWith('_' + deploymentName));
    if (!definition || definition.unavailableReason) return unsentRefusal({ result: localFailure({ message: 'Campaign deployment unavailable' }) });
    const module: Namespace = { ...await dependencies.loadModule({ moduleUrl: pluginModuleUrl({ state }) + '?revision=' + definition.revision }) };
    const configured = await pluginDependencies(execution);
    if (!configured.ok) return configured;
    const unsupported = translatorRefusal({ module, target });
    if (unsupported) return unsupported;
    const translated = await pluginEgressOutcome({ execution, work: async () => exported<(input: Record<string, unknown>, options?: CallOptions) => (Outcome<unknown> & { review?: unknown }) | Promise<Outcome<unknown> & { review?: unknown }>>({ module, name: 'translateCampaign' })({
        campaign: required.campaign, target, resolved: resolved.value, context, dependencies: configured.value, assets: campaignAssets(execution) }, { signal: optional?.signal }) });
    if (!translated.ok) return translated;
    const args = { tool: definition.name, input: { operationId: hash({ value: [required.operationId, target] }), connectionId: target.connectionId, accountId: target.accountId,
        arguments: { plan: translated.value } } };
    return validatedDestination({ context, target, campaign: required.campaign, definitions, definition, args,
        review: 'review' in translated ? translated.review : null, requiresReview: dependencies.mode !== 'sandbox' });
}

/** Establish local deployment eligibility without resolving credentials or contacting the vendor. */
async function pausedCampaignExecution(required: { dependencies: Dependencies; context: CallContext; target: NeutralCampaignLaunch['targets'][number] }, optional?: CallOptions): Promise<Outcome<Execution>> {
    const { dependencies, context, target } = required;
    const execution = await pluginExecution({ dependencies, context, pluginId: target.pluginId,
        connection: { connectionId: target.connectionId, accountId: target.accountId }, effects: ['read'], capabilityId: 'campaign.create-paused.v1' }, optional);
    if (!execution) return unsentRefusal({ result: localFailure({ message: await destinationRefusal({ dependencies, context, target }, optional) }) });
    if (!await campaignDestinationOpen({ dependencies, context, accountId: target.accountId }, optional)) return zeroHandoffCampaignHalt;
    return { ok: true, value: execution };
}

/** Check the durable halt, then the same scoped barrier used at the write handoff. */
async function campaignDestinationOpen(required: { dependencies: Dependencies; context: CallContext; accountId: string }, options?: CallOptions): Promise<boolean> {
    const { dependencies, context, accountId } = required;
    return !await accountHalted(required, options) && !dependencies.accountLocks.hasPendingHalt({ context, accountId });
}

/** Live preparation skips fixture metadata; sandbox fixtures remain scoped to the connection. */
function campaignMetadata(required: { dependencies: Dependencies; context: CallContext; target: NeutralCampaignLaunch['targets'][number]; state: AgentPluginState }): Outcome<unknown> {
    if (required.dependencies.mode !== 'sandbox') return { ok: true, value: null };
    const fixture = z.object({ scope: scopeSchema, connectionId: idSchema, resolved: boundedJsonSchema }).safeParse(required.state.metadata.campaignFixture);
    if (!fixture.success) return localFailure({ code: 'not_implemented', message: 'NEEDS: scoped campaign account, creative and declaration metadata' });
    if (fixture.data.scope.ownerId !== required.context.scope.ownerId || fixture.data.scope.workspaceId !== required.context.scope.workspaceId || fixture.data.connectionId !== required.target.connectionId) return localFailure({ code: 'forbidden', message: 'Campaign metadata outside scope' });
    return { ok: true, value: fixture.data.resolved };
}

// Mirrors the campaign contract's specialCategory values.
const neutralSpecialCategory = z.enum(['housing', 'employment', 'financial_services', 'politics']).optional();
const destinationReviewSchema = z.strictObject({ state: z.enum(['paused', 'draft']), dailyBudget: moneySchema.optional(), lifetimeBudget: moneySchema.optional(),
    window: timeWindowSchema, ages: z.strictObject({ min: z.int().positive(), max: z.int().positive() }).refine(ages => ages.min <= ages.max).optional(),
    gender: z.enum(['female', 'male']).optional(), interests: z.array(z.string().min(1).max(200)).min(1).max(10).optional(),
    specialCategory: neutralSpecialCategory, geography: z.string().min(1).max(1400) });
export type DestinationReview = z.infer<typeof destinationReviewSchema>;

/** A destination must echo each requested audience filter in its review; a plugin that drops one is refused, never silently widened. */
function unmetTargeting(required: { audience: NeutralCampaignLaunch['audience']; specialCategory: NeutralCampaignLaunch['specialCategory']; review: DestinationReview | null }): string | undefined {
    const { ageRange, gender, interests } = required.audience;
    const review = required.review;
    if (required.specialCategory && review?.specialCategory !== required.specialCategory)
        return 'Destination cannot declare a special ad category. Choose an ad platform that can, or create this campaign on that platform';
    if (ageRange && canonicalDigest({ value: review?.ages ?? null }) !== canonicalDigest({ value: ageRange })) return 'Destination cannot honor the requested age range';
    if (gender && review?.gender !== gender) return 'Destination cannot target by gender';
    if (interests && canonicalDigest({ value: interestKeys({ names: review?.interests }) }) !== canonicalDigest({ value: interestKeys({ names: interests }) }))
        return 'Destination cannot target by interests';
    return undefined;
}
function interestKeys({ names = [] }: { names?: readonly string[] }): string[] {
    return names.map(name => name.toLowerCase()).sort();
}

/** Bind prepared review facts to the draft and compute the nominal elapsed-flight exposure in minor units. */
export function checkDestinationReview(required: { campaign: NeutralCampaignLaunch; target: NeutralCampaignLaunch['targets'][number]; review: DestinationReview | null }): Outcome<void> {
    const { campaign, target, review } = required;
    const { window } = campaign.schedule;
    const reviewed = review && [review.dailyBudget ?? null, review.lifetimeBudget ?? null, review.window];
    if (reviewed && canonicalDigest({ value: reviewed }) !== canonicalDigest({ value: [target.dailyBudget ?? null, target.lifetimeBudget ?? null, window] }))
        return localFailure({ code: 'conflict', message: 'Prepared budget, currency or flight differs from the draft' });
    const unmet = unmetTargeting({ audience: campaign.audience, specialCategory: campaign.specialCategory, review });
    if (unmet) return localFailure({ code: 'invalid_input', message: unmet });
    return exposureMatches({ target, window });
}

/** A lifetime budget is itself the exposure; a daily budget is counted over every elapsed flight day. */
function exposureMatches({ target, window }: { target: NeutralCampaignLaunch['targets'][number]; window: { start: number; end: number } }): Outcome<void> {
    const { currency } = target.expectedExposure;
    const days = BigInt(Math.ceil((window.end - window.start) / 86400000));
    const nominal = target.lifetimeBudget ? BigInt(target.lifetimeBudget.minorUnits) : BigInt(target.dailyBudget!.minorUnits) * days;
    if (nominal > BigInt(Number.MAX_SAFE_INTEGER)) return localFailure({ code: 'limit_exceeded', message: `Nominal flight estimate ${nominal} minor units ${currency} exceeds the supported range` });
    if (nominal !== BigInt(target.expectedExposure.minorUnits)) return localFailure({ code: 'invalid_input', message: `Set expected exposure for ${target.pluginId} account ${target.accountId} to ${nominal} minor units ${currency}` });
    return { ok: true, value: undefined };
}

/** Parse and dry-run the exact constituent arguments through the existing guarded read tool.
 * A declared unavailable/failing validator prevents the write; absent validators are explicit.
 * @complexity One bounded definition scan and at most one 30s capability invocation per target. */
/** A platform's definite refusal of the check leaves nothing created and the draft unchanged, so the launch is
 * reported as failed with the platform's reason. Any other failure stays unmarked, and so stays unknown.
 * @example return validationFailure({ error: result.error });
 */
function validationFailure<T>(required: { error: AppError }): Outcome<T> {
    const { error } = required;
    if (error.reason !== 'platform_refused') return { ok: false, error };
    const message = `${toolFailureDetails.platform_refused} ${error.message}`.replace(/\s+/g, ' ').trim().slice(0, 1024);
    return unsentRefusal({ result: localFailure({ code: 'invalid_input', message }) });
}

async function validatedDestination(required: { context: CallContext; target: NeutralCampaignLaunch['targets'][number]; campaign: NeutralCampaignLaunch;
    definitions: readonly OmToolDefinition[]; definition: OmToolDefinition; review: unknown; requiresReview: boolean;
    args: { tool: string; input: { operationId: string; connectionId: string; accountId: string; arguments: { plan: unknown } } } }): Promise<Outcome<{ constituent: CampaignConstituent; evidence: CampaignValidationEvidence; review: DestinationReview | null }>> {
    const { context, definition, args } = required;
    const valid = definition.parse({ input: args.input });
    if (!valid.ok) return valid;
    const review = destinationReviewSchema.nullable().safeParse(required.review ?? null);
    if (!review.success) return localFailure({ code: 'protocol_mismatch', message: 'Invalid prepared campaign review' });
    if (review.data === null && required.requiresReview) return localFailure({ code: 'not_implemented', message: 'Destination cannot verify the prepared budget, schedule and targeting' });
    const checked = checkDestinationReview({ ...required, review: review.data });
    if (!checked.ok) return checked;
    const pluginDigest = definition.revision, schemaFingerprint = canonicalDigest({ value: definition.inputSchema }), argumentsDigest = canonicalDigest({ value: args });
    const validator = required.definitions.find(tool => tool.name === capabilityToolName({ pluginId: required.target.pluginId, capabilityId: 'campaign.validate.v1' }));
    let status: CampaignValidationEvidence['status'] = 'unsupported';
    if (validator) {
        if (validator.unavailableReason || !validator.effects.every(effect => effect === 'read')) return localFailure({ code: 'forbidden', message: 'Campaign validation unavailable' });
        const result = await validator.invoke({ context, input: { operationId: hash({ value: ['validate', args.input.operationId] }),
            connectionId: args.input.connectionId, accountId: args.input.accountId, arguments: { operationId: args.input.operationId, plan: args.input.arguments.plan } } });
        if (!result.ok) return validationFailure({ error: result.error });
        status = evidenceStatus({ output: result.value });
    }
    const evidence = { pluginDigest, schemaFingerprint, argumentsDigest, status,
        evidenceDigest: canonicalDigest({ value: { pluginDigest, schemaFingerprint, argumentsDigest, status } }) };
    const constituent: CampaignConstituent = { arguments: boundedJsonSchema.parse(args) as CampaignConstituent['arguments'], pluginDigest, schemaFingerprint,
        envelope: { operationId: args.input.operationId, connectionId: args.input.connectionId, accountId: args.input.accountId, effects: ['write'], argumentsDigest, moneyExposure: null, requiredLimit: null } };
    return { ok: true, value: { constituent, evidence, review: review.data } };
}
/** The card says vendor-validated only when no level was left unchecked. */
function evidenceStatus(required: { output: unknown }): CampaignValidationEvidence['status'] {
    const output = campaignValidateOutputSchema.safeParse(required.output);
    return output.success && output.data.status === 'validated' && !output.data.notValidated?.length ? 'validated' : 'unsupported';
}
/** Shared catalog name derivation for direct reads and campaign dry runs; no I/O. */
export function capabilityToolName(required: { pluginId: string; capabilityId: string }): string {
    return 'vendor_' + required.pluginId.replaceAll('-', '_') + '_' + required.capabilityId.replaceAll('.', '_');
}
function canonicalDigest(required: { value: unknown }): string { const result = digestArguments({ arguments: required.value }); if (!result.ok) throw new Error('Invalid campaign digest'); return result.value; }

/** Discover deployment by its fixed exports and reuse the plugin's closed plan schema.
 * @complexity Schema conversion is bounded by the installed bundle; no factory or I/O.
 */
function deploymentContribution(required: { module: Namespace }): Contribution[] {
    const schema = required.module.campaignDeploymentPlanSchema as z.ZodType | undefined;
    if (typeof schema?.safeParse !== 'function' || typeof required.module.deployCampaignPaused !== 'function'
        || typeof required.module.readCampaignDeployment !== 'function') return [];
    const plan = z.toJSONSchema(schema, { io: 'input' });
    if (plan.not && Object.keys(plan.not).length === 0) return []; // A reject-all placeholder is not a deployment command.
    return [{ name: deploymentName, description: 'Create a PAUSED/DRAFT campaign after exact owner approval', effects: ['write'],
        inputSchema: { type: 'object', properties: { plan }, required: ['plan'], additionalProperties: false },
        parse: input => { const parsed = z.strictObject({ plan: boundedJsonSchema }).safeParse(input.input);
            if (!parsed.success) return localFailure({ code: 'invalid_input', message: 'Invalid deployment plan' });
            return parseBoundary({ schema, input: parsed.data.plan }); } }];
}
/** Resolve the exact acknowledged parent using the existing bounded deployment journal. */
async function activationDeployment(required: { context: CallContext; operationId: string; jobs: Dependencies['jobs'] }) {
    const saved = await required.jobs.history(required);
    if (!saved.ok) return saved;
    const { request } = campaignJobPayloadSchema.parse(saved.value.payload).payload.input.arguments;
    const [call] = request.pausedCampaignCalls ?? [];
    if (!call || request.pausedCampaignCalls!.length !== 1) return localFailure<never>({ message: 'Activation requires one deployed destination' });
    const receipt = latestDeploymentReceipt({ evidence: saved.value.evidence.filter(item => item.operationId === call.envelope.operationId) });
    const campaignId = deploymentReferencesSchema.safeParse(receipt?.references);
    if (receipt?.status !== 'acknowledged' || receipt.state !== 'paused' || !campaignId.success || !campaignId.data.campaign)
        return localFailure<never>({ message: 'Activation requires an acknowledged paused hierarchy' });
    return { ok: true as const, value: { call, request, campaignId: campaignId.data.campaign, entityIds: receipt.entityIds } };
}

type CampaignExecution = { context: CallContext; call: CampaignConstituent; checkpoint: DeploymentCheckpoint; evidence?: Record<string, unknown>[]; signal?: AbortSignal };
/** Closed paused writes use the existing host account barrier. Recovery can only read. */
async function executeCampaign(required: CampaignExecution & { dependencies: Dependencies }): Promise<Outcome<unknown>> {
    const authority = campaignExecutionAuthority(required);
    if (!authority.ok) return authority;
    const args = z.object({ tool: idSchema, input: selectionSchema }).parse(required.call.arguments);
    const pluginId = await campaignPluginId({ ...required, tool: args.tool });
    if (!pluginId) return localFailure({ code: 'forbidden', message: 'Invalid campaign executable' });
    const state = await required.dependencies.state({ context: required.context, pluginId });
    if (!state?.enabled || !state.entryUrl) return localFailure({ message: 'Campaign plugin unavailable' });
    const revision = await executableRevision({ ...required, pluginId, state });
    if (revision !== required.call.pluginDigest) return localFailure({ code: 'conflict', message: 'Campaign executable changed' });
    const module = { ...await required.dependencies.loadModule({ moduleUrl: pluginModuleUrl({ state }) + '?revision=' + revision }) };
    const contribution = deploymentContribution({ module })[0]!;
    if (required.evidence) contribution.effects = ['read'];
    const execution: Execution = { ...required, state: { ...state, revision }, module, pluginId, contribution, input: args.input,
        campaignHandoff: required.evidence === undefined ? { writeStarted: false } : undefined };
    if (canonicalDigest({ value: definition(execution).inputSchema }) !== required.call.schemaFingerprint) return localFailure({ code: 'conflict', message: 'Campaign schema changed' });
    if (!await bindingCurrent(execution)) return localFailure({ code: 'forbidden', message: 'Campaign authority changed' });
    return required.evidence ? deployment(execution) : writeWithBarrier({ execution, execute: () => dispatchPausedCampaign(execution) });
}
async function dispatchPausedCampaign(execution: Execution): Promise<Outcome<unknown>> {
    const { accountId } = execution.input;
    if (accountId === null || !await campaignDestinationOpen({ ...execution, accountId }, { signal: execution.signal })) return zeroHandoffCampaignHalt;
    return deployment(execution);
}
/** Only the closed owning campaign workflow reaches this host port for writes. */
function campaignExecutionAuthority(required: CampaignExecution & { dependencies: Dependencies }): Outcome<void> {
    if (required.evidence) return { ok: true, value: undefined };
    if (required.dependencies.mode === 'read_only') return localFailure({ code: 'forbidden', message: 'Local vendor account mode is read-only' });
    const { envelope } = required.call;
    if (!envelope.accountId || envelope.effects.join() !== 'write' || envelope.moneyExposure !== null || envelope.requiredLimit !== null) return localFailure({ code: 'forbidden', message: 'Only non-serving campaign writes are allowed' });
    if (canonicalDigest({ value: required.call.arguments }) !== envelope.argumentsDigest) return localFailure({ code: 'conflict', message: 'Campaign arguments changed' });
    return { ok: true, value: undefined };
}

/** Recovery loads only scoped immutable intent and saved IDs/markers. Never dispatches creation.
 * @complexity <=4 destinations, <=528 bounded journal records; vendor reads use plugin timeouts. */
function campaignReconciliation(required: { dependencies: Dependencies; activationReadback?: ActivationReadback }): OmToolDefinition {
    const hint = 'Pass the operation ID returned by paused deployment or activation.';
    const schema = z.strictObject({ operationId: idSchema.describe('ID of the paused deployment or exact activation operation.') });
    return { name: 'om_campaign_reconcile_deployment', capability: 'Campaign deployment read-only reconciliation',
        description: `Check the platform state of a deployed campaign and record the evidence.
Use when: You need to recover the result of a paused deployment or activation, especially if the receipt was lost.
Don't use when: You want to inspect the saved local campaign without a platform check — use om_campaigns_get instead.
Arguments: ` + hint + ` If needed, find deploymentOperationId with om_campaigns_get or om_campaigns_list.
Returns: Deployment completeness, entities and per-account outcomes, or the recorded activation readback. Check complete before assuming every account is current.
Side effects: Reads provider state and appends local observations. It never recreates or activates ads.
Fails when: The deployment operation cannot be found in scope (forbidden).`,
        search: { keywords: ['verify platform deployment', 'campaign readback', 'recover deployment result', 'check creation status'],
            queries: ['Did the ad accounts receive the paused draft?', 'Read back the remote hierarchy for that deployment.'] },
        effects: ['read'], policy: 'read', revision: '1', inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(schema)), parse: input => parseBoundary({ schema, input: input.input }),
        invoke: input => pluginJobBoundary({ ...required.dependencies, context: input.context, execute: async () => {
            const key = schema.parse(input.input);
            const read = required.activationReadback ?? required.dependencies.activationReadback;
            const activation = await required.dependencies.jobs.activation.reconcile({ context: input.context, ...key, signal: input.signal }, read && { read });
            if (activation) return activation;
            const saved = await required.dependencies.jobs.history({ context: input.context, ...key });
            if (!saved.ok) return saved.error.code === 'forbidden' ? { ok: false, error: { ...saved.error, message: hint } } : saved;
            const calls = campaignJobPayloadSchema.parse(saved.value.payload).payload.input.arguments.request.pausedCampaignCalls ?? [];
            for (const call of calls) {
                const evidence = saved.value.evidence.filter(item => item.operationId === call.envelope.operationId);
                if (saved.value.state === 'denied' || !evidence.some(item => item.status !== 'not_attempted')) continue;
                const result = await executeCampaign({ ...required, context: input.context, call, evidence, signal: input.signal,
                    checkpoint: item => required.dependencies.jobs.checkpoint({ context: input.context, jobId: saved.value.jobId, event: 'campaign_observation', evidence: { ...item, operationId: call.envelope.operationId } }) });
                const observation = reconciliationObservation({ result, evidence });
                const appended = await required.dependencies.jobs.checkpoint({ context: input.context, jobId: saved.value.jobId, event: 'campaign_result', evidence: { operationId: call.envelope.operationId, result: observation } });
                if (!appended.ok) return appended;
            }
            return campaignEvidence({ ...required, context: input.context, ...key });
        } }) };
}
const deploymentReferencesSchema = z.record(idSchema, idSchema).refine(refs => Object.keys(refs).length <= 500);
const campaignJobPayloadSchema = z.object({ operationId: idSchema,
    payload: z.object({ pluginId: z.literal('om-campaigns'), input: z.object({ operationId: idSchema,
        arguments: z.object({ intent: z.literal('deploy-paused'), request: effectRequestSchema.passthrough() }) }) }) })
    .refine(job => job.operationId === job.payload.input.operationId && job.operationId === job.payload.input.arguments.request.envelope.operationId);
/** Exactly one stop scope: the halted ad account or the saved campaign paused by hand. */
const stopTargetKey = z.union([z.strictObject({ accountId: idSchema, campaignId: z.undefined() }), z.strictObject({ accountId: z.undefined(), campaignId: idSchema })]);
const campaignPageKeysSchema = z.array(z.strictObject({ campaignId: idSchema, draftOperationId: idSchema })).max(100);
export type CampaignDeploymentSummary = { campaignId: string; operationId: string; status: 'paused' | 'draft' | 'partial' | 'denied' | 'unknown'; references: string[] };
/** One remote campaign a saved deployment names, with the vendor connection and ad account it lives in. */
export type CampaignStopTarget = { readonly connectionId: string; readonly accountId: string; readonly campaignId: string };
/** Select a receipt, never its Outcome wrapper or malformed later evidence.
 * @complexity O(n*b) time, O(n+b) space; <=528 entries of <=64 KiB each, no I/O. */
export function latestDeploymentReceipt(required: { evidence: Record<string, unknown>[] }): z.infer<typeof campaignDeploymentReceiptSchema> | undefined {
    for (const entry of required.evidence.slice().reverse()) {
        const receipt = campaignDeploymentReceiptSchema.safeParse(entry.result);
        if (receipt.success) return receipt.data;
    }
    return undefined;
}
/** A saved receipt names the remote campaign a stop may target. An unknown (lost) deployment may
 * still be serving, so its reconciled campaign reference is a target too; a stop only reduces spend
 * and the plugin status read re-verifies ownership before any permit. */
function stopCampaignId({ receipt }: { receipt?: CampaignDeploymentReceipt }): string | undefined {
    if (!receipt) return undefined;
    const references = z.record(idSchema, idSchema).safeParse(receipt.references);
    if (references.success) return references.data.campaign;
    return receipt.status === 'acknowledged' ? receipt.entityIds[0] : undefined;
}
/** One saved deployment contributes the remote campaign IDs its receipts name, optionally for one account. */
async function jobStopTargets(required: { session: SqlSession; tenantId: string; jobId: string; payload: unknown; accountId?: string }): Promise<Outcome<readonly CampaignStopTarget[]>> {
    const payload = boundedJsonSchema.safeParse(required.payload);
    const job = payload.success ? campaignJobPayloadSchema.safeParse(payload.data) : undefined;
    if (!job?.success) return { ok: true, value: [] };
    const targets: CampaignStopTarget[] = [];
    for (const call of job.data.payload.input.arguments.request.pausedCampaignCalls ?? []) {
        const accountId = call.envelope.accountId;
        if (!accountId || (required.accountId !== undefined && accountId !== required.accountId)) continue;
        const journal = await jobEvidence({ session: required.session, tenantId: required.tenantId, jobId: required.jobId });
        if (!journal.ok) return journal;
        const campaignId = stopCampaignId({ receipt: latestDeploymentReceipt({ evidence: journal.value.filter(item => item.operationId === call.envelope.operationId) }) });
        if (campaignId) targets.push({ connectionId: call.envelope.connectionId, accountId, campaignId });
    }
    return { ok: true, value: targets };
}
/** A failed read cannot erase validated references or claim they are current. O(n) bounded history. */
export function reconciliationObservation(required: { result: Outcome<unknown>; evidence: Record<string, unknown>[] }): unknown {
    if (required.result.ok) return required.result.value;
    return { ...latestDeploymentReceipt(required), status: 'unknown' };
}
/** Summarize saved verified receipts; incomplete/missing references never establish success. */
async function campaignEvidence(required: { dependencies: Dependencies; context: CallContext; operationId: string }): Promise<Outcome<unknown>> {
    const saved = await required.dependencies.jobs.history(required);
    if (!saved.ok) return saved;
    const { request } = campaignJobPayloadSchema.parse(saved.value.payload).payload.input.arguments;
    const { complete, entities, outcomes } = savedCampaignEvidence({ request, evidence: saved.value.evidence });
    return { ok: true, value: { complete, entities, outcomes } };
}
/** Project both reconciliation and list summaries from the same bounded, ordered journal. */
function savedCampaignEvidence(required: { request: EffectRequest; evidence: Record<string, unknown>[] }) {
    const calls = required.request.pausedCampaignCalls ?? [];
    const references = new Set<string>();
    const outcomes = calls.map(call => {
        const entries = required.evidence.filter(item => item.operationId === call.envelope.operationId);
        const receipt = latestDeploymentReceipt({ evidence: entries });
        const explicit = Array.isArray(receipt?.references) ? receipt.references : [];
        for (const id of [...(receipt?.entityIds ?? []), ...explicit, ...Object.values(savedDeploymentReferences({ evidence: entries }))]) references.add(id);
        return { operationId: call.envelope.operationId, tool: String(call.arguments.tool), connectionId: call.envelope.connectionId, accountId: call.envelope.accountId,
            result: receipt ?? { status: entries.some(item => item.status !== 'not_attempted') ? 'unknown' : 'not_attempted' } };
    });
    const entities = outcomes.flatMap(item => {
        const receipt = campaignDeploymentReceiptSchema.safeParse(item.result);
        if (!receipt.success || receipt.data.status !== 'acknowledged') return [];
        return receipt.data.entityIds.map(entityId => ({ operationId: item.operationId, entityId, state: receipt.data.state }));
    });
    const complete = entities.length > 0 && entities.length <= 500
        && outcomes.every(item => z.object({ status: z.literal('acknowledged'), entityIds: z.array(idSchema).min(1) }).safeParse(item.result).success);
    const verified = entities.every(entity => entity.state === 'paused') ? 'paused' : 'draft';
    const partial = references.size ? 'partial' : null;
    const status: CampaignDeploymentSummary['status'] | null = complete ? verified : partial;
    return { complete, entities, outcomes, status, references: [...references].slice(0, 8) };
}

type ConversionAuthority = Pick<Parameters<typeof createConversionDispatcher>[0], 'policy' | 'grants' | 'audit'>;
/** Bind current evidence, grant and audit to this unit; final policy is always measure's bridge. */
type ConversionAuthorityFactory = (required: { unit: UnitOfWork }) => Omit<ConversionAuthority, 'policy'>
    & Pick<Parameters<typeof createMeasurementShareabilityAdapter>[0], 'loadEvidence'>;
const conversionClaimSchema = z.strictObject({ jobId: idSchema, leaseToken: idSchema });
type ConversionClaim = z.infer<typeof conversionClaimSchema>;
type ConversionDispatchInput = Parameters<ReturnType<typeof createConversionDispatcher>['dispatch']>[0] & { claim: ConversionClaim };
type ConversionReadbackInput = Parameters<NonNullable<ConversionDeliveryPort['reconcile']>>[0];
type ConversionCallInput = Omit<ConversionReadbackInput, 'deliveryId'> & { deliveryId?: string };
/** A real leased outbox intent must name these exact IDs; no enqueue or second beginDispatch here. */
async function conversionJob(required: { unit: UnitOfWork; dependencies: Dependencies; input: ConversionDispatchInput }): Promise<Outcome<{ outbox: ManagedOutboxStore; fence: LeaseFence; context: CallContext }>> {
    const { serviceId, ...trace } = required.input.context;
    const context: CallContext = { ...trace, principal: { kind: 'service', serviceId } };
    const outbox = createSqlOutboxStore({ database: required.unit });
    const claim = parseBoundary({ schema: conversionClaimSchema, input: required.input.claim });
    if (!claim.ok) return claim;
    const fence = { id: claim.value.jobId, tenantId: jobTenant({ context }), token: claim.value.leaseToken, now: required.dependencies.clock.now({}) };
    const job = await outbox.get({ tenantId: fence.tenantId, id: fence.id });
    if (!job || job.state !== 'leased' || job.leaseToken !== fence.token || job.leaseExpiresAt! <= fence.now) return localFailure({ code: 'conflict', message: 'Conversion claim unavailable or expired' });
    if (job.context?.scope.ownerId !== context.scope.ownerId || job.context.scope.workspaceId !== context.scope.workspaceId) return localFailure({ code: 'forbidden', message: 'Conversion job outside scope' });
    const saved = z.object({ operationId: idSchema, handler: idSchema, idempotencyKey: idSchema, argumentsDigest: idSchema, payload: z.object({ subjectId: idSchema, eventId: idSchema, deliveryId: idSchema }) }).parse(JSON.parse(job.payload));
    if (saved.idempotencyKey !== job.idempotencyKey || saved.argumentsDigest !== job.requestDigest) return localFailure({ code: 'conflict', message: 'Conversion job envelope mismatch' });
    if (saved.handler !== job.operation || saved.operationId !== required.input.deliveryId || saved.payload.subjectId !== required.input.event.subjectId
        || saved.payload.eventId !== required.input.event.eventId || saved.payload.deliveryId !== required.input.deliveryId) return localFailure({ code: 'conflict', message: 'Conversion job identity mismatch' });
    return { ok: true, value: { outbox, fence, context } };
}
/** Commit final state and redacted evidence together; an earlier committed denial is preserved. */
async function finishConversion(required: { unit: UnitOfWork; bindAuthority: ConversionAuthorityFactory; context: CallContext; input: ConversionDispatchInput; fence: LeaseFence; result: Outcome<ConversionDeliveryOutcome> }): Promise<Outcome<boolean>> {
    return required.unit.transaction({ work: async ({ session }): Promise<Outcome<boolean>> => {
        const outbox = createSqlOutboxStore({ database: session });
        const job = await outbox.get({ tenantId: required.fence.tenantId, id: required.fence.id });
        if (job?.state === 'denied') return { ok: true, value: false };
        const result = required.result;
        const state = conversionJobState({ result, leased: job?.state === 'leased' });
        if (!await outbox.complete(required.fence, { state })) return localFailure({ code: 'conflict', message: 'Conversion completion lost its lease; reconcile' });
        const saved = await required.bindAuthority({ unit: session }).audit.record({ context: required.context, operationId: required.input.deliveryId, outcome: 'outbox_' + state });
        return saved.ok ? { ok: true, value: state !== 'denied' } : saved;
    } });
}
/** Choose durable outbox state from transport evidence, never from vendor messages.
 * @complexity O(1), pure; definite refusals do not enter reconciliation. */
export function conversionJobState(required: { result: Outcome<ConversionDeliveryOutcome>; leased: boolean }): 'succeeded' | 'denied' | 'failed' | 'reconcile' {
    const result = required.result;
    if (!result.ok) return result.error.code === 'forbidden' && required.leased ? 'denied' : 'reconcile';
    if (result.value.status === 'delivered') return 'succeeded';
    if (result.value.status === 'not_sent') return result.value.reason === 'forbidden' ? 'denied' : 'failed';
    return 'reconcile';
}
/** Hold the subject family through measure's evidence append and outbox completion, with no open SQLite. */
async function dispatchConversion(required: { dependencies: Dependencies; dispatcher: Omit<Parameters<typeof createConversionDispatcher>[0], 'delivery'> & { authority: ConversionAuthorityFactory }; input: ConversionDispatchInput }, options?: CallOptions): Promise<Outcome<ConversionDeliveryOutcome>> {
    const { dependencies } = required;
    const input = structuredClone(required.input);
    if (dependencies.mode !== 'production') return localFailure({ code: 'forbidden', message: 'Conversion storage unavailable' });
    const { serviceId, ...trace } = input.context;
    const context: CallContext = { ...trace, principal: { kind: 'service', serviceId } };
    return pluginJobBoundary({ ...dependencies, context, execute: () => dependencies.subjectLane.run({ context, subjectIds: [input.event.subjectId], work: async (): Promise<Outcome<ConversionDeliveryOutcome>> => {
        const checked = await conversionJob({ dependencies, input, unit: dependencies.unit });
        if (!checked.ok) return checked;
        const delivery = conversionDelivery({ dependencies, authority: required.dispatcher, bindAuthority: required.dispatcher.authority, claim: input.claim });
        const dispatcher = createConversionDispatcher({ ...required.dispatcher, delivery }, { observer: dependencies.observer });
        const { claim: _claim, ...request } = input;
        const result = await dispatcher.dispatch(request, options);
        const finished = await finishConversion({ unit: dependencies.unit, bindAuthority: required.dispatcher.authority, context, input,
            fence: { ...checked.value.fence, now: dependencies.clock.now({}) }, result });
        if (!finished.ok) return finished;
        if (!finished.value && !result.ok) return localFailure({ code: 'forbidden', message: 'Conversion dispatch denied' });
        return result;
    } }, options) });
}
/** Explicit diagnostic refresh has no subject lane, send claim or outbox effects.
 * @complexity One observed dispatcher call; bounded readback uses saved receipt only. */
async function reconcileConversion(required: { dependencies: Dependencies; dispatcher: Omit<Parameters<typeof createConversionDispatcher>[0], 'delivery'> & { authority: ConversionAuthorityFactory }; input: Parameters<ReturnType<typeof createConversionDispatcher>['reconcile']>[0] }, options?: CallOptions): Promise<Outcome<ConversionDeliveryOutcome>> {
    const { serviceId, ...trace } = required.input.context;
    const context: CallContext = { ...trace, principal: { kind: 'service', serviceId } };
    return pluginJobBoundary({ ...required.dependencies, context, execute: () => {
        const delivery = conversionDelivery({ dependencies: required.dependencies, authority: required.dispatcher, bindAuthority: required.dispatcher.authority, claim: undefined });
        return createConversionDispatcher({ ...required.dispatcher, delivery }, { observer: required.dependencies.observer }).reconcile(required.input, options);
    } });
}
/** The grant destination selects the plugin's fixed conversion-delivery factory.
 * Plugins own install mappings and codecs; measure retains its open definition contract.
 * Recheck grant/consent after the plugin resolves credentials and immediately before its fetch.
 * Final authorization and egress share haltAccount's injected account barrier.
 * @complexity One bundle load and bounded measure/plugin gates; no token cache or retries. */
function conversionDelivery(required: { dependencies: Dependencies; authority: ConversionAuthority; bindAuthority: ConversionAuthorityFactory; claim?: ConversionClaim }): ConversionDeliveryPort {
    return { deliver: (input, options) => conversionCall({ ...required, input, action: 'deliver', signal: options?.signal }),
        reconcile: (input, options) => conversionCall({ ...required, input, action: 'reconcile', signal: options?.signal }) };
}
/** Bind one plugin call; its foreign fetch ABI holds the shared halt barrier through egress.
 * Gate failures throw only inside the plugin's typed transport boundary.
 * @complexity O(b) bounded bundle hashing time/space; one send, no retries. */
async function conversionCall(required: { dependencies: Dependencies; authority: ConversionAuthority; bindAuthority: ConversionAuthorityFactory; claim?: ConversionClaim; signal?: AbortSignal } & ({ input: Parameters<ConversionDeliveryPort['deliver']>[0]; action: 'deliver' } | { input: ConversionReadbackInput; action: 'reconcile' })): Promise<Outcome<ConversionDeliveryOutcome>> {
    const attempt: MailAttempt = { egressed: false, refused: false };
    try {
        const { input, dependencies } = required;
        if (!input.deliveryId) return conversionOutcome({ attempt, action: required.action, result: localFailure({ code: 'invalid_input', message: 'Conversion delivery identity required' }) });
        if (dependencies.mode !== 'production') return conversionOutcome({ attempt, action: required.action, result: localFailure({ code: 'forbidden', message: 'Conversions denied in local sandbox' }) });
        const pluginId = input.grant.destination;
        const context: CallContext = { scope: input.context.scope, correlationId: input.context.correlationId, traceId: input.context.traceId,
            principal: { kind: 'service', serviceId: input.context.serviceId } };
        const loaded = await dependencies.state({ context, pluginId });
        if (!loaded?.enabled || !loaded.entryUrl) return conversionOutcome({ attempt, action: required.action, result: localFailure({ code: 'forbidden', message: 'Conversion plugin unavailable' }) });
        const state = { ...loaded, revision: await executableRevision({ dependencies, pluginId, state: loaded }) };
        const moduleUrl = new URL(pluginModuleUrl({ state }));
        moduleUrl.searchParams.set('revision', state.revision);
        const module: Namespace = { ...await dependencies.loadModule({ moduleUrl: moduleUrl.href }) };
        if (typeof module.createConversionDelivery !== 'function') return conversionOutcome({ attempt, action: required.action, result: localFailure({ message: 'Conversion destination unavailable' }) });
        const execution: Execution = { dependencies, state, module, pluginId, context, signal: required.signal,
            input: { operationId: input.deliveryId, connectionId: input.grant.connectionId, accountId: input.grant.accountId, arguments: {} },
            contribution: { name: 'conversion.signup-trial.v1', description: 'Typed conversion', effects: ['conversion'], inputSchema: {}, parse: () => ({ ok: true, value: input }) } };
        const wrapped: Execution = { ...execution, dependencies: { ...dependencies, fetch: async (url, options) => {
            // The earlier guardedFetch snapshot may predate a committed halt.
            const snapshot = await dependencies.safetyRepo.snapshot({ context, accountId: input.grant.accountId }, { signal: required.signal });
            if (!snapshot.ok || snapshot.value.halted) { attempt.refused = true; throw new Error('Account halted'); }
            const authorized = required.claim ? await admitConversion({ ...required, claim: required.claim, execution }) : getOnly({ url, options });
            if (!authorized.ok) { attempt.refused = true; throw new Error('Conversion authority withdrawn'); }
            if (!await bindingCurrent(execution) || required.signal?.aborted || options?.signal?.aborted) { attempt.refused = true; throw new Error('Conversion binding changed'); }
            attempt.egressed = true;
            return await dependencies.fetch(url, options);
        } } };
        const deps = await pluginDependencies(wrapped);
        if (!deps.ok) return conversionOutcome({ attempt, action: required.action, result: deps });
        const guarded = deps.value.fetch;
        const observed: typeof fetch = async (url, options) => {
            // Safety barrier precedes the egress lane; never acquire it while a lane is held.
            const lock = await dependencies.accountLocks.acquire({ purpose: 'dispatch', context, accountId: input.grant.accountId }, { signal: required.signal });
            if (!lock.ok) { attempt.refused = true; throw new Error('Conversion account barrier unavailable'); }
            try { return await guarded(url, options); }
            catch { if (!attempt.egressed) attempt.refused = true; throw new Error('Conversion transport unavailable'); }
            finally {
                const released = await dependencies.accountLocks.release({ lockId: lock.value.lockId });
                if (!released.ok) throw new Error('Conversion account barrier release failed');
            }
        };
        const backend = (module.createConversionDelivery as Factory<Required<ConversionDeliveryPort>>)({ ...deps.value, fetch: observed,
            authority: { async dispatch(call: { execute(input: { isCurrent(): boolean }): Promise<Outcome<ConversionDeliveryOutcome>> }) {
                const authorized = await conversionCurrent({ ...required, execution });
                return authorized.ok ? call.execute({ isCurrent: () => !required.signal?.aborted }) : authorized;
            } } });
        const result = required.action === 'reconcile' ? await backend.reconcile({ ...input, deliveryId: input.deliveryId }, { signal: required.signal }) : await backend.deliver(required.input, { signal: required.signal });
        return conversionOutcome({ result, attempt, action: required.action });
    } catch { return conversionOutcome({ result: undefined, attempt, action: required.action }); }
}
/** The foreign fetch ABI can carry a method on Request or RequestInit; refuse both
 * forms of writes on claim-less diagnostic reads. @complexity O(1), no I/O. */
function getOnly(required: { url: Parameters<typeof fetch>[0]; options?: RequestInit }): Outcome<void> {
    const method = required.options?.method ?? (required.url instanceof Request ? required.url.method : 'GET');
    return method.toUpperCase() === 'GET' ? { ok: true, value: undefined } : localFailure({ code: 'forbidden', message: 'Conversion readback requires GET' });
}
/** Join the current authority, single outbox dispatch-start and admission evidence in one writer.
 * Expected denial commits; infrastructure failures roll back. The caller retains the subject lane
 * after COMMIT through the provider attempt and durable outcomes.
 * @complexity Bounded policy/grant reads and one append; no transaction across network I/O. */
async function admitConversion(required: { dependencies: Dependencies; bindAuthority: ConversionAuthorityFactory; claim: ConversionClaim; input: ConversionCallInput; execution: Execution; signal?: AbortSignal }): Promise<Outcome<void>> {
    const { dependencies } = required;
    if (dependencies.mode !== 'production') return localFailure({ code: 'forbidden', message: 'Conversion storage unavailable' });
    const admitted = await dependencies.unit.transaction({ work: async ({ session }): Promise<Outcome<Outcome<void>>> => {
        const unit = session;
        const ports = required.bindAuthority({ unit });
        const authority: ConversionAuthority = { ...ports,
            policy: createMeasurementShareabilityAdapter({ clock: dependencies.clock, loadEvidence: ports.loadEvidence }, { observer: dependencies.observer }) };
        const claim = await conversionJob({ ...required, unit, input: { ...required.input, deliveryId: required.input.deliveryId!, claim: required.claim } });
        if (!claim.ok) return claim;
        const processing = await processingAllowed({ policy: dependencies.policyForTransaction({ unit }), context: required.execution.context, subjectId: required.input.event.subjectId });
        if (!processing.ok) return processing;
        const authorized = processing.value ? await conversionCurrent({ ...required, authority }) : localFailure<void>({ code: 'forbidden', message: 'Conversion subject blocked' });
        if (!authorized.ok && authorized.error.code !== 'forbidden') return authorized;
        // Policy reads can outlast the lease; fence the transition with the current injected time.
        const fence = { ...claim.value.fence, now: dependencies.clock.now({}) };
        const transitioned = authorized.ok ? await claim.value.outbox.beginDispatch(fence)
            : await claim.value.outbox.complete(fence, { state: 'denied' });
        if (!transitioned) return localFailure({ code: 'conflict', message: 'Conversion claim expired' });
        const audit = await authority.audit.record({ context: required.execution.context, operationId: required.input.deliveryId!, outcome: authorized.ok ? 'egress_admitted' : 'egress_denied' }, { signal: required.signal });
        return audit.ok ? { ok: true, value: authorized } : audit;
    } });
    return admitted.ok ? admitted.value : admitted;
}
/** Grant/consent checks use supplied ports only; lifecycle checks surround admission outside
 * the DB transaction so their root adapters never nest a transaction. @complexity Bounded reads. */
async function conversionCurrent(required: { authority: ConversionAuthority; input: ConversionCallInput; execution: Execution; signal?: AbortSignal }): Promise<Outcome<void>> {
    if (required.signal?.aborted) return localFailure({ code: 'forbidden', message: 'Conversion cancelled' });
    const grant = await required.authority.grants.current({ context: required.input.context, grantId: required.input.grant.grantId }, { signal: required.signal });
    if (!grant.ok) return grant;
    if (hash({ value: grant.value }) !== hash({ value: required.input.grant }) || grant.value.revoked
        || required.execution.dependencies.clock.now({}) >= grant.value.expiresAt) return localFailure({ code: 'forbidden', message: 'Conversion grant changed' });
    const { identifiers: _identifiers, ...event } = required.input.event;
    const consent = await required.authority.policy.assess({ context: required.execution.context, event }, { signal: required.signal });
    if (!consent.ok) return consent;
    if (!consent.value.allowed) return localFailure({ code: 'forbidden', message: 'Conversion consent withdrawn' });
    return { ok: true, value: undefined };
}

/** Isolate installed metadata, module evaluation and descriptor validation per plugin.
 * @complexity One module load and <=100 descriptors; failures expose no paths or raw errors.
 */
async function pluginDefinitions(required: { dependencies: Dependencies; context: CallContext; pluginId: string; egress?: EgressAttempt; privateCapability?: AudienceCapability }, options?: { discovery: AgentPluginDiscovery }): Promise<OmToolDefinition[]> {
    const { dependencies, context, pluginId } = required;
    try {
        const loaded = await (options ? options.discovery.state({ pluginId }) : dependencies.state({ context, pluginId }));
        if (!loaded?.enabled || !loaded.entryUrl) return [];
        const state = { ...structuredClone(loaded), packageRevision: loaded.revision, revision: await executableRevision({ dependencies, pluginId, state: loaded }) };
        const moduleUrl = new URL(pluginModuleUrl({ state }));
        moduleUrl.searchParams.set('revision', state.revision);
        const module = z.record(z.string(), z.unknown()).parse({ ...await dependencies.loadModule({ moduleUrl: moduleUrl.href }) });
        return [...capabilityContributions({ module, state, pluginId, pluginDigest: loaded.revision, privateCapability: required.privateCapability }), ...contributions({ module }), ...deploymentContribution({ module })].map(contribution => definition({ dependencies, context, pluginId, state, module, contribution, egress: required.egress }));
    } catch {
        const message = 'Agent-plugin unavailable; check installed metadata and runtime bundle';
        return [{ name: 'vendor_' + pluginId.replaceAll('-', '_') + '_unavailable', description: pluginId + ': ' + message,
            capability: pluginId, effects: ['write'], policy: 'write', revision: 'unavailable', inputSchema: { type: 'object' },
            unavailableReason: message, parse: () => localFailure({ message }), invoke: async () => localFailure({ message }) }];
    }
}

/** Foreign function ABI is checked before use; namespace values never cross the OM wire. */
function exported<T>(required: { module: Namespace; name: string }): T {
    const value = required.module[required.name];
    if (typeof value !== 'function') throw new Error('Agent-plugin export unavailable');
    return value as T;
}

/** Read bounded standard declarations and retain the plugin's own argument parser.
 * Missing tool exports leave capabilities available; invalid declarations fail discovery closed.
 * @complexity O(t) time/space for at most 100 declarations; no factory or I/O.
 */
function contributions(required: { module: Namespace }): Contribution[] {
    const { module } = required;
    if (!module.tools || typeof module.parseTool !== 'function' || typeof module.createTools !== 'function') return [];
    const tools = z.array(pluginToolSchema).max(100).parse(module.tools);
    const parse = exported<(required: { name: string; input: unknown }) => Outcome<unknown>>({ module, name: 'parseTool' });
    return tools.map(tool => ({ ...tool, parse: input => parse({ name: tool.name, input: input.input }) }));
}

const toolInputAnnotations = z.record(z.string(), z.unknown());
const argumentExampleAnnotation = z.object({ examples: z.array(boundedJsonSchema).max(4) });

/** Discovery annotations never change the published owner schema or the dispatcher fingerprint. */
function modelSelectionInput(required: { inputSchema: Record<string, unknown>; metadata: Record<string, unknown>; name: string }) {
    const { inputSchema, metadata, name } = required;
    const properties = inputSchema.properties as Record<string, Record<string, unknown>>;
    const schemas = toolInputAnnotations.safeParse(metadata.toolInputSchemas).data;
    const annotation = argumentExampleAnnotation.safeParse(schemas && Object.hasOwn(schemas, name) ? schemas[name] : undefined).data;
    return { ...inputSchema, properties: { ...properties,
        connectionId: { ...properties.connectionId, examples: ['connection_123'] },
        accountId: { ...properties.accountId, examples: ['account_123'] },
        arguments: { ...properties.arguments, ...annotation },
    } };
}

/** A descriptor's wrapper binds the connection/account and stable operation to the exact card.
 * Exposure is never estimated here: absence denies spend before presenting a card.
 */
function definition(required: Omit<Execution, 'input' | 'signal'>): OmToolDefinition {
    const { contribution, state, dependencies, pluginId } = required;
    const effects = addonToolEffectsSchema.parse(contribution.effects);
    const policy = toolPolicy({ effects });
    const inputSchema: Record<string, unknown> = z.toJSONSchema(selectionSchema, { io: 'input' });
    const properties = inputSchema.properties as Record<string, unknown>;
    properties.arguments = contribution.inputSchema;
    // Preserve shallow descriptors' fingerprints. Hoist only plans too deep to fingerprint: digests stop at
    // depth 16, while a descriptor allows 64, so the descriptor check cannot decide this.
    if (contribution.name === deploymentName && !digestArguments({ arguments: inputSchema }).ok) {
        const args = contribution.inputSchema.properties as { plan: Record<string, unknown> };
        const { $schema: _dialect, ...deploymentPlan } = args.plan;
        inputSchema.$defs = { deploymentPlan };
        properties.arguments = { ...contribution.inputSchema, properties: { plan: { $ref: '#/$defs/deploymentPlan' } } };
    }
    const name = 'vendor_' + pluginId.replaceAll('-', '_') + '_' + contribution.name.replaceAll('.', '_');
    const unavailableReason = contribution.unavailableReason ?? unavailable({ dependencies, policy });
    return { name, description: contribution.description, sourcePackage: { id: pluginId, name: toolDisplayNameSchema.safeParse(state.displayName).data ?? pluginId },
        capability: pluginId + ': ' + contribution.name,
        effects, policy, revision: state.revision, bindOperationId: true, inputSchema: toolDescriptorSchema.shape.inputSchema.parse(inputSchema), unavailableReason,
        modelInputSchema: toolDescriptorSchema.shape.inputSchema.safeParse(modelSelectionInput({ inputSchema, metadata: state.metadata, name: contribution.name })).data,
        ...(contribution.name === deploymentName ? { exactApproval: true as const } : {}),
        safety: dependencies.safety, ownerOnly: contribution.ownerOnly, connectionOnly: contribution.connectionOnly, typedCapability: contribution.capability?.capabilityId,
        parse: input => parseSelection({ contribution, input: input.input }),
        prepareEffect: async input => {
            const parsed = parseSelection({ contribution, input: input.call.input });
            if (!parsed.ok) return parsed;
            if (parsed.value.operationId !== input.call.operationId) return localFailure({ code: 'conflict', message: 'Spend operation IDs differ' });
            if (!parsed.value.moneyExposure || !parsed.value.requiredLimit) return localFailure({ message: 'Spend requires plugin request moneyExposure and requiredLimit; no inferred amount' });
            const args = { tool: name, input: input.call.input };
            const digest = digestArguments({ arguments: args });
            if (!digest.ok) return digest;
            return { ok: true, value: { arguments: args, pluginDigest: state.revision, schemaFingerprint: hash({ value: inputSchema }), operationScope: name,
                envelope: { operationId: input.call.operationId, connectionId: parsed.value.connectionId, accountId: parsed.value.accountId,
                    effects, argumentsDigest: digest.value, moneyExposure: parsed.value.moneyExposure, requiredLimit: parsed.value.requiredLimit } } };
        },
        invoke: input => invoke({ ...required, invocation: input }),
    };
}
function unavailable(required: { dependencies: Dependencies; policy: string }): string | undefined {
    if (required.policy !== 'read' && required.dependencies.mode === 'read_only') return 'Local vendor account mode is read-only';
    return undefined;
}
/** Explicit native mappings must carry every declared effect and every known catalog floor. */
export function nativeCapabilityMatches(required: { envelope: CapabilityEnvelope; packageRevision: string; effects: readonly string[] }): boolean {
    if (required.envelope.pluginDigest !== required.packageRevision) return false;
    const id = capabilityIdSchema.safeParse(required.envelope.capabilityId);
    const effective = id.success ? effectiveCapabilityEffects({ capabilityId: id.data, declaredEffects: required.envelope.effects })
        : { ok: true as const, value: required.envelope.effects };
    return effective.ok && new Set(required.effects).size === new Set(effective.value).size && effective.value.every(effect => required.effects.includes(effect));
}
function parseSelection(required: { contribution: Contribution; input: unknown }): Outcome<Selection> {
    const bounded = parseBoundary({ schema: boundedJsonSchema, input: required.input });
    if (!bounded.ok) return bounded;
    const parsed = parseBoundary({ schema: selectionSchema, input: bounded.value });
    if (!parsed.ok) return parsed;
    const valid = required.contribution.parse({ input: parsed.value.arguments });
    return valid.ok ? parsed : valid;
}

/** Recheck installed state after every awaited credential/claim. Only call-scoped tokens reach plugins. */
async function current(required: { dependencies: Dependencies; context: CallContext; pluginId: string; state: AgentPluginState; contribution?: Contribution; signal?: AbortSignal }): Promise<boolean> {
    if (required.signal?.aborted) return false;
    const state = await required.dependencies.state({ context: required.context, pluginId: required.pluginId });
    if (!state?.enabled || !state.entryUrl) return false;
    return await executableRevision({ ...required, state }) === required.state.revision;
}
function pluginModuleUrl(required: { state: AgentPluginState }): string {
    return z.url({ protocol: /^file$/ }).parse(required.state.entryUrl);
}
/** Fence both installed metadata and executed bytes. A rebuild changes cards and native import URLs;
 * every credential/egress fence rehashes the bounded bundle, so an old definition cannot send.
 * @complexity O(b) bytes per fence, b bounded by the injected file reader (8 MiB in serve). */
async function executableRevision(required: { dependencies: Dependencies; pluginId: string; state: AgentPluginState }): Promise<string> {
    const digest = z.string().regex(/^[a-f0-9]{64}$/).parse(await required.dependencies.moduleDigest({ moduleUrl: pluginModuleUrl({ state: required.state }) }));
    return hash({ value: [required.state.revision, digest, required.state.entryUrl, required.state.capabilities ?? null] });
}
/** The binding fence is a server read in the run's own scope. Agent runs reach it too, and approval still gates every write. */
function ownerLookup(required: { context: CallContext }): CallContext {
    return { ...required.context, principal: { kind: 'owner', ownerId: required.context.scope.ownerId } };
}
async function bindingCurrent(required: Execution): Promise<boolean> {
    if (!await current(required)) return false;
    if (required.input.accountId === null) return required.contribution.connectionOnly === true;
    return boundAccount({ ...required, connectionId: required.input.connectionId, accountId: required.input.accountId }, { signal: required.signal });
}
/** One plugin-qualified binding must match the selected connection and workspace. */
async function boundAccount(required: { dependencies: Dependencies; context: CallContext; pluginId: string; accountId: string; connectionId: string }, options?: CallOptions): Promise<boolean> {
    const found = await required.dependencies.accounts.find({ context: ownerLookup(required), pluginId: required.pluginId, externalAccountId: required.accountId }, options);
    if (!found.ok || !found.value) return false;
    const binding = found.value;
    return binding.connectionId === required.connectionId && binding.externalAccountId === required.accountId
        && binding.scope.ownerId === required.context.scope.ownerId && binding.scope.workspaceId === required.context.scope.workspaceId;
}

/** A failed snapshot cannot grant write authority. */
async function accountHalted(required: { dependencies: Dependencies; context: CallContext; accountId: string }, options?: CallOptions): Promise<boolean> {
    const { dependencies, context, accountId } = required;
    const snapshot = await dependencies.safetyRepo.snapshot({ context, accountId }, options);
    return !snapshot.ok || snapshot.value.halted;
}

/** Mark pre-fetch refusals so plugin transports can distinguish them from uncertain network failures. */
function requireEgress(required: { allowed: false; message: string }): never;
function requireEgress(required: { allowed: boolean; message: string }): void;
function requireEgress(required: { allowed: boolean; message: string }): void {
    if (!required.allowed) throw Object.assign(new Error(required.message), { refusedBeforeEgress: true as const });
}
/** Foreign fetch ABI: the last admitted gate follows fresh credentials and halt/account checks.
 * Refusal throws only inside the plugin's typed transport boundary; zero native fetches occur.
 */
async function guardedFetch(required: Execution & { url: Parameters<typeof fetch>[0]; options?: RequestInit; markStarted(required: Record<string, never>): Outcome<void> }): Promise<Outcome<Response>> {
    const { url, options, signal } = required;
    requireEgress({ allowed: await bindingCurrent(required) && await current(required) && !signal?.aborted, message: 'Plugin unavailable' });
    requireEgress({ allowed: !required.stopPermit || required.dependencies.clock.now({}) < required.stopPermit.expiresAt, message: 'Stop permit expired' });
    const { accountId } = required.input;
    const method = options?.method ?? (url instanceof Request ? url.method : 'GET');
    const checkHalt = !required.stopPermit && toolPolicy({ effects: required.contribution.effects }) !== 'read' && accountId !== null;
    requireEgress({ allowed: !checkHalt || !await accountHalted({ ...required, accountId }, { signal }), message: 'Account halted' });
    requireEgress({ allowed: await campaignAuthorityCurrent(required), message: 'Campaign authority expired or revoked' });
    requireEgress({ allowed: !signal?.aborted, message: 'Plugin cancelled' });
    const init = { ...options, signal };
    const campaignWrite = method.toUpperCase() !== 'GET' && required.campaignHandoff;
    const haltPending = campaignWrite && accountId !== null && required.dependencies.accountLocks.hasPendingHalt({ context: required.context, accountId });
    if (haltPending && !campaignWrite.writeStarted) return zeroHandoffCampaignHalt;
    requireEgress({ allowed: !haltPending, message: 'Account halt pending' });
    requireEgress({ allowed: activationStillLive({ ...required, method }), message: 'Activation permit expired or halt pending' });
    const started = required.markStarted({});
    if (!started.ok) return started;
    if (campaignWrite) campaignWrite.writeStarted = true;
    return { ok: true, value: await required.dependencies.fetch(url, init) };
}
function activationStillLive(required: Execution & { method: string }): boolean {
    if (!required.activation || required.method === 'GET') return true;
    const { dispatchPermit, dependencies, context, input } = required;
    return !!dispatchPermit && dispatchPermit.expiresAt > dependencies.clock.now({}) && input.accountId !== null
        && !dependencies.accountLocks.hasPendingHalt({ context, accountId: input.accountId });
}

/** Activation reads can only GET. Each reviewed mutation crosses the durable guard at native fetch. */
async function guardedActivationFetch(input: Parameters<typeof guardedFetch>[0]): Promise<Outcome<Response>> {
    const { url, options, activation, authorization, dispatchPermit, signal } = input;
    const method = options?.method ?? (url instanceof Request ? url.method : 'GET');
    if (method === 'GET') return guardedFetch(input);
    if (!options || !activation?.guard || !authorization || !dispatchPermit)
        return localFailure({ code: 'forbidden', message: 'Activation mutation requires an exact permit and handoff' });
    const decode = exported<(input: { url: typeof url; init: RequestInit }) => unknown>({ module: input.module, name: 'decodeActivationMutation' });
    const action = z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('activate'), entityId: idSchema }),
        z.strictObject({ action: z.literal('raise_daily_budget'), entityId: idSchema, dailyBudgetMinor: z.int().positive() }),
    ]).safeParse(decode({ url, init: options }));
    if (!action.success || !await bindingCurrent(input) || signal?.aborted)
        return localFailure({ code: 'forbidden', message: 'Activation mutation differs from the reviewed action' });
    return activation.guard({ ...action.data, operationId: authorization.envelope.operationId, send: () => guardedFetch(input) });
}
/** A campaign child keeps its owning exact approval through awaited credential resolution.
 * The caller already holds safety's halt barrier. @complexity One scoped confirmation lookup. */
async function campaignAuthorityCurrent(required: Execution): Promise<boolean> {
    const { authorization } = required;
    if (!authorization?.campaignApproval && !authorization?.activation) return true;
    if (!required.dependencies.confirmations || !required.dispatchPermit) return false;
    const authority = await required.dependencies.confirmations.verify({ context: required.context, request: authorization,
        classification: authorization.activation ? 'spend' : 'write' });
    return authority.ok && required.dispatchPermit.expiresAt > required.dependencies.clock.now({});
}
/** Forward fresh credentials and declared secrets for the bound plugin only; cache/log nothing. */
function credentials(required: Execution) {
    return { async access(input: { connectionId?: string; accountId?: string | null } = {}, optional?: CallOptions): ReturnType<Integrations['access']> {
        if (input.connectionId !== undefined && input.connectionId !== required.input.connectionId) return localFailure({ code: 'forbidden', message: 'Plugin credential connection mismatch' });
        if (input.accountId != null && input.accountId !== required.input.accountId) return localFailure({ code: 'forbidden', message: 'Plugin credential account mismatch' });
        const signal = optional?.signal ? AbortSignal.any([optional.signal, ...required.signal ? [required.signal] : []]) : required.signal;
        if (!await bindingCurrent({ ...required, signal })) return localFailure({ message: 'Plugin unavailable before credential access' });
        return required.dependencies.integrations.access({ context: { ...required.context, principal: { kind: 'service', serviceId: pluginBackendCredentialServiceId } },
            pluginId: required.pluginId, connectionId: required.input.connectionId }, { signal });
    } };
}

function financialApprovalMissing({ policy, permit, reviewed, safety }: Pick<Invocation, 'permit' | 'reviewed'> & {
    policy: OmToolDefinition['policy']; safety: Dependencies['safety'];
}): boolean {
    return (policy === 'spend' || policy === 'generation') && !permit && (!!safety || !reviewed);
}

/** The operation a plugin call names, before the call is validated. */
function claimedOperation({ input }: { input: unknown }): string | undefined {
    const named = z.looseObject({ operationId: idSchema }).safeParse(input);
    return named.success ? named.data.operationId : undefined;
}

/** A read reports its failure as it is. A write stopped before its job exists says it was not sent. */
function stoppedEarly({ result, invocation, dependencies }: { result: Extract<Outcome<unknown>, { ok: false }>; invocation: Invocation; dependencies: Dependencies },
    { read }: { read: boolean }): Promise<Outcome<never>> {
    if (read) return Promise.resolve(result);
    return refusedBeforeJob({ result, history: dependencies.jobs.history }, { context: invocation.context, operationId: claimedOperation(invocation) });
}

/** One existing outbox claim surrounds the complete tool workflow (including plugin subcalls).
 * The dispatcher already owns financial withDispatch; gateways never nest that lock or show a card.
 */
async function invoke(required: Omit<Execution, 'input' | 'signal'> & { invocation: Invocation }): Promise<Outcome<unknown>> {
    const policy = toolPolicy({ effects: required.contribution.effects });
    const read = policy === 'read';
    const stopped = (result: Extract<Outcome<unknown>, { ok: false }>) => stoppedEarly({ ...required, result }, { read });
    const parsed = parseSelection({ contribution: required.contribution, input: required.invocation.input });
    if (!parsed.ok) return stopped(parsed);
    if (financialApprovalMissing({ ...required.invocation, policy, safety: required.dependencies.safety }))
        return stopped(localFailure({ code: 'forbidden', message: 'Spend approval is required' }));
    const egress = required.egress ?? (read ? { reachedWire: false, refused: false } : undefined);
    const execution: Execution = { ...required, egress, context: required.invocation.context, input: parsed.value, signal: required.invocation.signal, authorization: required.invocation.authorization, dispatchPermit: required.invocation.permit };
    try {
        const ready = await readyToInvoke({ execution, invocation: required.invocation });
        if (!ready.ok) return stopped(ready);
        if (read) return await executePlugin(execution);
        return await dispatchPluginWrite({ execution, invocation: required.invocation });
    } catch { return localFailure({ message: 'Plugin binding failed; reconcile any submitted operation' }); }
}

/** Host checks that run before any job or plugin call. Their refusals are definite, so they are marked unsent. */
async function readyToInvoke({ execution, invocation }: { execution: Execution; invocation: Invocation }): Promise<Outcome<unknown>> {
    if (!await bindingCurrent(execution)) return unsentRefusal({ result: localFailure({ message: 'Plugin disabled or account binding unavailable' }) });
    const allowed = invocationAllowed(execution);
    if (!allowed.ok) return unsentRefusal({ result: allowed });
    if (execution.contribution.name === deploymentName && !invocation.reviewed)
        return localFailure({ code: 'forbidden', message: 'Campaign deployment requires exact approval' });
    return allowed;
}

async function dispatchPluginWrite({ execution, invocation }: { execution: Execution; invocation: Invocation }): Promise<Outcome<unknown>> {
    if (invocation.permit && invocation.authorization?.campaignApproval) return executePlugin(execution);
    const { context, pluginId, input, dependencies, contribution } = execution;
    let handedOver = false;
    const dispatch = () => {
        handedOver = true;
        return dependencies.jobs.dispatch({ context, pluginId, input,
            execute: ({ jobId }) => contribution.name === deploymentName
                ? dispatchReviewedDeployment({ execution, jobId, reviewed: invocation.reviewed }) : executePlugin(execution) });
    };
    const result = await writeWithBarrier({ execution, execute: dispatch });
    // The account barrier refused before the job was claimed.
    if (result.ok || handedOver) return result;
    return stoppedEarly({ result, invocation, dependencies }, { read: false });
}

function dispatchReviewedDeployment({ execution, jobId, reviewed }: { execution: Execution; jobId: string; reviewed: Invocation['reviewed'] }): Promise<Outcome<unknown>> {
    if (!reviewed) return Promise.resolve(localFailure({ code: 'forbidden', message: 'Campaign deployment requires exact approval' }));
    const { context, dependencies, input } = execution;
    return dispatchPausedCampaign({ ...execution, campaignHandoff: { writeStarted: false },
        checkpoint: evidence => dependencies.jobs.checkpoint({ context, jobId, event: 'campaign_step.' + input.operationId + '.' + evidence.step,
            evidence: { ...evidence, operationId: input.operationId } }) });
}

/** Pure execution eligibility; stop/conversion authority never comes from a generic tool. */
function invocationAllowed(required: Execution): Outcome<void> {
    const policy = toolPolicy({ effects: required.contribution.effects });
    if (policy === 'internal') return localFailure({ code: 'forbidden', message: 'Capability authority unavailable' });
    const reason = required.contribution.unavailableReason ?? unavailable({ ...required, policy });
    if (reason) return localFailure({ message: reason });
    return { ok: true, value: undefined };
}
/** Financial calls already hold withDispatch. Ordinary writes share halt's barrier through egress. */
async function writeWithBarrier(required: { execution: Execution; execute(): Promise<Outcome<unknown>> }): Promise<Outcome<unknown>> {
    const { execution } = required;
    const locks = execution.dependencies.accountLocks;
    if (execution.dispatchPermit && toolPolicy({ effects: execution.contribution.effects }) === 'spend') return required.execute();
    const acquired = await locks.acquire({ purpose: 'dispatch', context: execution.context, accountId: execution.input.accountId ?? 'connection:' + execution.input.connectionId }, { signal: execution.signal });
    if (!acquired.ok) return acquired;
    try { return await required.execute(); }
    finally {
        const released = await locks.release({ lockId: acquired.value.lockId });
        if (!released.ok) throw new Error('Plugin account barrier release failed');
    }
}

/** Backend-only permit route. The worker owns authorization and the shared lock; plugins own
 * closed pause/stop mappings through the catalog capability. No cards or second outbox.
 * @complexity <=1 bundle load; plugin mappings bound IDs to 100, with no blind retries. */
async function haltStop(required: { dependencies: Dependencies; context: CallContext; pluginId: string; permit: HaltStopPermit }): Promise<Outcome<unknown>> {
    // A stop only reduces serving, so sandbox and paused-campaign modes may still pause remote ads.
    if (required.dependencies.mode === 'read_only') return localFailure({ code: 'forbidden', message: 'Stop authority unavailable in read-only mode' });
    try {
        const parsed = parseBoundary({ schema: haltStopRequestSchema, input: required.permit.request });
        if (!parsed.ok) return parsed;
        const request = parsed.value;
        const loaded = await required.dependencies.state({ context: required.context, pluginId: required.pluginId });
        if (!loaded?.enabled || !loaded.entryUrl) return localFailure({ message: 'Stop plugin unavailable' });
        const state = { ...loaded, packageRevision: loaded.revision, revision: await executableRevision({ ...required, state: loaded }) };
        if (request.pluginDigest !== state.revision) return localFailure({ code: 'conflict', message: 'Stop executable revision changed' });
        const moduleUrl = new URL(pluginModuleUrl({ state }));
        moduleUrl.searchParams.set('revision', state.revision);
        const module = { ...await required.dependencies.loadModule({ moduleUrl: moduleUrl.href }) };
        const execution: Execution = { ...required, state, module, stopPermit: required.permit,
            input: { operationId: request.operationId, connectionId: request.connectionId, accountId: request.adAccountId, arguments: request },
            contribution: { name: 'campaign.stop-only.v1', description: 'Typed backend stop', effects: ['halt_stop'], inputSchema: {}, parse: () => ({ ok: true, value: request }) } };
        if (!await bindingCurrent(execution)) return localFailure({ message: 'Stop account binding unavailable' });
        return await capabilityCall({ ...execution, capabilityId: 'campaign.halt-stop.v1' });
    } catch { return localFailure({ message: 'Stop result unknown; reconcile before retrying' }); }
}
/** Pause one remote campaign through the plugin's campaign.cut.v1 control. Only the spend-reducing
 * "pause" action exists here; the owning OM tool shows the exact card first and every egress still
 * rechecks the binding and halt. The plugin readback decides the outcome; an unknown cut is never retried.
 * @complexity One state/module load and one plugin call (one write plus bounded reads).
 */
async function pauseCampaign(required: { dependencies: Dependencies; context: CallContext; pluginId: string;
    connection: { connectionId: string; accountId: string }; entityId: string; operationId: string }, optional?: CallOptions): Promise<Outcome<unknown>> {
    if (required.dependencies.mode === 'read_only') return localFailure({ code: 'forbidden', message: 'Local vendor account mode is read-only' });
    try {
        const loaded = await required.dependencies.state({ context: required.context, pluginId: required.pluginId });
        if (!loaded?.enabled || !loaded.entryUrl)
            return localFailure({ code: 'forbidden', message: 'This ad platform cannot pause campaigns here' });
        const state = { ...loaded, packageRevision: loaded.revision, revision: await executableRevision({ ...required, state: loaded }) };
        const moduleUrl = new URL(pluginModuleUrl({ state }));
        moduleUrl.searchParams.set('revision', state.revision);
        const module = { ...await required.dependencies.loadModule({ moduleUrl: moduleUrl.href }) };
        const args = { operationId: required.operationId, entityId: required.entityId, action: 'pause' as const };
        const execution: Execution = { dependencies: required.dependencies, context: required.context, pluginId: required.pluginId, state, module, signal: optional?.signal,
            input: { operationId: required.operationId, ...required.connection, arguments: args },
            contribution: { name: 'campaign.cut.v1', description: 'Typed campaign pause', effects: ['write'], inputSchema: {}, parse: () => ({ ok: true, value: args }) } };
        if (!await bindingCurrent(execution)) return localFailure({ code: 'forbidden', message: 'Pause account binding unavailable' });
        return await capabilityCall({ ...execution, capabilityId: 'campaign.cut.v1' });
    } catch { return localFailure({ message: 'Pause result unknown; read the campaign status before trying again' }); }
}
/** Invoke the fixed tool factory with call-local dependencies and the reviewed input.
 * @complexity One factory/invocation; existing binding/egress fences own all external I/O.
 */
async function executePlugin(required: Execution): Promise<Outcome<unknown>> {
    if (required.contribution.capability?.capabilityId === 'report.metrics.v1') {
        return required.dependencies.egressLane.runReport({ key: egressKey(required), attempt: required.egress, work: () => executeCapability(required) });
    }
    if (required.contribution.capability) return executeCapability(required);
    const dependencies = await pluginDependencies<PluginConfiguration | PluginConnectionConfiguration>(required);
    if (!dependencies.ok) return dependencies;
    const input = required.input;
    return pluginEgressOutcome({ execution: required, work: () => exported<(required: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>) => ReturnType<PluginToolsFactory>>({ module: required.module, name: 'createTools' })(dependencies.value).invoke({
        context: required.context, connection: { connectionId: input.connectionId, accountId: input.accountId },
        name: required.contribution.name, operationId: input.operationId, input: input.arguments,
        moneyExposure: input.moneyExposure ?? null, requiredLimit: input.requiredLimit ?? null }, { signal: required.signal }) });
}
/** Call fixed deploy/read exports with standard dependencies and the owning job's saved evidence.
 * Invalid receipts fail at this boundary; no replay, extra job or lock is introduced.
 * @complexity O(n) bounded evidence selection (<=528 entries); plugin owns its finite I/O sequence.
 */
async function deployment(required: Execution): Promise<Outcome<unknown>> {
    const dependencies = await pluginDependencies(required);
    if (!dependencies.ok) return dependencies;
    if (!required.checkpoint) return localFailure({ message: 'Campaign checkpoint unavailable' });
    const input: CampaignDeploymentRequired = { context: required.context, operationId: required.input.operationId, plan: required.input.arguments.plan,
        connectionId: required.input.connectionId, accountId: dependencies.value.configuration.accountId, dependencies: dependencies.value, assets: campaignAssets(required),
        checkpoint: required.checkpoint, saved: { references: savedDeploymentReferences({ evidence: required.evidence ?? [] }),
            record: required.evidence?.filter(entry => entry.record).at(-1)?.record ?? null } };
    const result = await exported<(input: CampaignDeploymentRequired, optional?: CallOptions) => Promise<Outcome<unknown>>>({
        module: required.module, name: required.evidence !== undefined ? 'readCampaignDeployment' : 'deployCampaignPaused' })(input, { signal: required.signal });
    if (required.egressFailure === zeroHandoffCampaignHalt && required.campaignHandoff?.writeStarted === false) return zeroHandoffCampaignHalt;
    return result.ok ? parseBoundary({ schema: campaignDeploymentReceiptSchema, input: result.value }) : result;
}
/** Bind image reads to the authenticated campaign scope; bytes stay outside reviewed JSON. */
function campaignAssets(required: Execution): CampaignDeploymentRequired['assets'] {
    const media = required.dependencies.media;
    return media ? { readImage: (input, optional) => media.readImage({ ...input, context: required.context }, optional) } : undefined;
}
/** Recover an ID whose acknowledgement checkpoint failed but whose receipt was saved.
 * Receipt references supplement the latest valid checkpoint; duplicate vendor IDs occur once.
 * @complexity O(n*b+r) time, O(n+b+r) space; <=528 bounded entries, <=1000 merged references, no I/O. */
export function savedDeploymentReferences(required: { evidence: Record<string, unknown>[] }): Record<string, string> {
    let checkpoint: Record<string, string> = {};
    for (const entry of required.evidence) {
        const parsed = deploymentReferencesSchema.safeParse(entry.references);
        if (parsed.success) checkpoint = parsed.data;
    }
    const receipt = deploymentReferencesSchema.safeParse(latestDeploymentReceipt(required)?.references);
    const references = new Map(Object.entries(checkpoint));
    for (const [step, id] of Object.entries(receipt.success ? receipt.data : {})) {
        references.delete(step);
        references.set(step, id);
    }
    const byVendorId = new Map([...references].map(([step, id]) => [id, [step, id]] as const));
    return Object.fromEntries(byVendorId.values());
}
function hash(required: { value: unknown }): string { return createHash('sha256').update(JSON.stringify(required.value)).digest('hex'); }

/** Inline lease in the ONE jobs outbox; duplicate/expired work never sends again. Outcomes append,
 * and uncertain failures stay reconciliation-only. No retry or independent worker is introduced.
 * @example const jobs = bindAgentPluginJobs({ unit, clock, ids, observer });
 * @complexity Fixed indexed queries per write; immutable payload <=64 KiB, no token persistence.
 */
export function bindAgentPluginJobs(required: { unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort }) {
    const database = required.unit;
    const repo = createSqlJobRepo({ database, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy });
    async function dispatch(input: { context: CallContext; pluginId: string; input: Selection; execute(required: { jobId: string }): Promise<Outcome<unknown>> }): Promise<Outcome<unknown>> {
        const digest = digestArguments({ arguments: { pluginId: input.pluginId, input: input.input } });
        if (!digest.ok) return digest;
        const claim = await enqueueInlineJob({ database, clock: required.clock, ids: required.ids, context: input.context, leaseMs: 300000,
            job: { operationId: input.input.operationId, handler: 'agent-plugin.invoke', idempotencyKey: pluginOperationKey({ operationId: input.input.operationId }),
                argumentsDigest: digest.value, payload: { pluginId: input.pluginId, input: input.input } } });
        if (!claim.ok) return claim;
        if (claim.value.kind !== 'inserted') return localFailure({ code: 'conflict', message: 'Plugin operation already claimed; reconcile before retrying' });
        const job = claim.value.job;
        const fence = { id: job.id, tenantId: job.tenantId, token: job.leaseToken!, now: required.clock.now({}) };
        if (!await repo.outbox.beginDispatch(fence) || required.clock.now({}) >= job.leaseExpiresAt!) return localFailure({ code: 'conflict', message: 'Plugin claim expired' });
        let result: Outcome<unknown>;
        try { result = await input.execute({ jobId: job.id }); } catch { result = localFailure({ message: 'Plugin result unknown; reconcile' }); }
        const checked = result.ok ? parseBoundary({ schema: boundedJsonSchema, input: result.value }) : result;
        const completion = jobCompletion({ result: checked });
        const finished = await repo.outbox.complete({ ...fence, now: required.clock.now({}) }, completion);
        if (!finished) return localFailure({ code: 'conflict', message: 'Plugin completion lost its lease; reconcile' });
        return checked;
    }
    /** Scoped immutable intent plus bounded append history for read-only recovery. No claim/replay. */
    async function history(input: { context: CallContext; operationId: string }): Promise<Outcome<{ jobId: string; state: string; payload: unknown; evidence: Record<string, unknown>[] }>> {
        return database.transaction({ work: async ({ session }) => {
            const found = await session.query({ text: "SELECT id,payload,state FROM job WHERE tenant_id=$1 AND idempotency_key=$2 AND operation='agent-plugin.invoke'", values: [jobTenant(input), pluginOperationKey(input)] });
            if (!found.rows[0]) return localFailure({ code: 'forbidden', message: 'Campaign job unavailable in scope' });
            const row = found.rows[0], jobId = String(row.id);
            const journal = await jobEvidence({ session, jobId, tenantId: jobTenant(input) });
            if (!journal.ok) return journal;
            return { ok: true, value: { jobId, state: String(row.state), payload: boundedJsonSchema.parse(JSON.parse(String(row.payload))), evidence: journal.value } };
        } });
    }
    /** One scoped lookup for at most 100 draft keys, then bounded journal reads for matching jobs.
     * Only stored evidence is used. Reading each journal in turn avoids buffering an entire page's attempts. */
    async function campaignDeployments(input: { context: CallContext; drafts: readonly { campaignId: string; draftOperationId: string }[] }, optional?: CallOptions): Promise<Outcome<CampaignDeploymentSummary[]>> {
        const page = parseBoundary({ schema: campaignPageKeysSchema, input: input.drafts });
        if (!page.ok) return page;
        if (optional?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Campaign list cancelled' });
        if (!page.value.length) return { ok: true, value: [] };
        const tenantId = jobTenant(input);
        return database.transaction({ work: async ({ session }) => {
            const rows = await session.query({ text: `WITH page AS (
                SELECT json_extract(value, '$.campaignId') AS campaign_id, json_extract(value, '$.draftOperationId') AS draft_operation_id FROM json_each($1)
            ), ranked AS (
                SELECT j.id, j.payload, j.state, j.idempotency_key, p.campaign_id,
                    row_number() OVER (PARTITION BY p.campaign_id ORDER BY j.created_at DESC, j.id DESC) AS rank
                FROM job j JOIN page p
                    ON json_extract(j.payload, '$.payload.input.arguments.request.arguments.input.campaignId') = p.campaign_id
                    AND json_extract(j.payload, '$.payload.input.arguments.request.arguments.campaign.operationId') = p.draft_operation_id
                WHERE j.tenant_id=$2 AND j.operation='agent-plugin.invoke'
                    AND json_extract(j.payload, '$.payload.pluginId')='om-campaigns'
                    AND json_extract(j.payload, '$.payload.input.arguments.intent')='deploy-paused'
            ) SELECT id, payload, state, idempotency_key, campaign_id FROM ranked WHERE rank=1 LIMIT 100`, values: [JSON.stringify(page.value), tenantId] });
            const summaries: CampaignDeploymentSummary[] = [];
            for (const row of rows.rows) {
                const job = campaignJobPayloadSchema.parse(boundedJsonSchema.parse(JSON.parse(String(row.payload))));
                const { request } = job.payload.input.arguments;
                const operationId = request.envelope.operationId;
                if (row.idempotency_key !== pluginOperationKey({ operationId }))
                    return localFailure({ code: 'conflict', message: 'Saved deployment operation mismatch' });
                const journal = await jobEvidence({ session, tenantId, jobId: String(row.id) });
                if (!journal.ok) return journal;
                const { references, status } = savedCampaignEvidence({ request, evidence: journal.value });
                const unresolved = row.state === 'denied' ? 'denied' : 'unknown';
                summaries.push({ campaignId: String(row.campaign_id), operationId, status: status ?? unresolved, references });
            }
            return { ok: true, value: summaries };
        } });
    }
    /** Remote campaign IDs named by saved deployment receipts (acknowledged or lost) for one ad
     * account (halt) or one saved campaign (hand pause). Reads only the existing immutable job
     * journal: no vendor call, new table or authority.
     * @complexity <=100 deployment jobs and <=528 evidence entries each, sequential.
     */
    async function campaignStopTargets(input: { context: CallContext; accountId?: string; campaignId?: string }, optional?: CallOptions): Promise<Outcome<readonly CampaignStopTarget[]>> {
        if (!stopTargetKey.safeParse({ accountId: input.accountId, campaignId: input.campaignId }).success) return localFailure({ code: 'invalid_input', message: 'Invalid stop account or campaign' });
        if (optional?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Stop target read cancelled' });
        const tenantId = jobTenant(input);
        return database.transaction({ work: async ({ session }) => {
            const rows = await session.query({ text: `SELECT id, payload FROM job
                WHERE tenant_id=$1 AND operation='agent-plugin.invoke'
                    AND json_extract(payload, '$.payload.pluginId')='om-campaigns'
                    AND json_extract(payload, '$.payload.input.arguments.intent')='deploy-paused'
                    AND ($2 IS NULL OR json_extract(payload, '$.payload.input.arguments.request.arguments.input.campaignId')=$2)
                ORDER BY created_at DESC, id DESC LIMIT 100`, values: [tenantId, input.campaignId ?? null] });
            const targets = new Map<string, CampaignStopTarget>();
            for (const row of rows.rows) {
                const found = await jobStopTargets({ session, tenantId, jobId: String(row.id), payload: JSON.parse(String(row.payload)), accountId: input.accountId });
                if (!found.ok) return found;
                for (const target of found.value) targets.set(target.connectionId + ':' + target.accountId + ':' + target.campaignId, target);
            }
            return { ok: true, value: [...targets.values()] };
        } });
    }
    const activation = bindCampaignActivationJobs({ ...required, audit: bindCatalogAudit(required), parent: history, validateParent: activationParent });
    return { activation, dispatch: (input: Parameters<typeof dispatch>[0]) => pluginJobBoundary({ ...required, context: input.context, execute: () => dispatch(input) }),
        checkpoint: (input: { context: CallContext; jobId: string; event: string; evidence: Record<string, unknown> }) => pluginJobBoundary({ ...required, context: input.context, execute: () => appendJobEvidence({ database, clock: required.clock, ...input }) }),
        history: (input: Parameters<typeof history>[0]) => pluginJobBoundary({ ...required, context: input.context, execute: () => history(input) }),
        campaignDeployments: (input: Parameters<typeof campaignDeployments>[0], optional?: CallOptions) =>
            pluginJobBoundary({ ...required, context: input.context, execute: () => campaignDeployments(input, optional) }),
        campaignStopTargets: (input: Parameters<typeof campaignStopTargets>[0], optional?: CallOptions) =>
            pluginJobBoundary({ ...required, context: input.context, execute: () => campaignStopTargets(input, optional) }) };
}
/** The child may claim only an acknowledged paused destination from its scoped parent. */
async function activationParent(input: { session: SqlSession; context: CallContext; job: JobRequest; intent: ActivationIntent }): Promise<boolean> {
    const parent = campaignJobPayloadSchema.safeParse(input.job);
    const { selection, request, parentId } = input.intent;
    if (!parent.success || input.job.handler !== 'agent-plugin.invoke' || parent.data.operationId !== selection.deploymentOperationId) return false;
    const { accountId, connectionId } = request.envelope;
    const calls = parent.data.payload.input.arguments.request.pausedCampaignCalls ?? [];
    const call = calls.find(item => item.envelope.connectionId === connectionId && item.envelope.accountId === accountId
        && item.arguments.tool === 'vendor_' + selection.pluginId.replaceAll('-', '_') + '_' + deploymentName);
    if (!call || accountId === null) return false;
    const journal = await jobEvidence({ ...input, jobId: parentId, tenantId: jobTenant(input) });
    if (!journal.ok) return false;
    const receipt = latestDeploymentReceipt({ evidence: journal.value.filter(item => item.operationId === call.envelope.operationId) });
    return receipt?.status === 'acknowledged' && receipt.state === 'paused' && receipt.entityIds.length === selection.entityIds.length
        && selection.entityIds.every(id => receipt.entityIds.includes(id));
}
// Four launch targets can each contribute 128 records. Keep room for reconciliation observations.
const campaignJournalLimit = 528;
/** Bounded per-job journal shared by reconciliation and the list projection. */
async function jobEvidence(required: { session: SqlSession; jobId: string; tenantId: string }): Promise<Outcome<Record<string, unknown>[]>> {
    const rows = await required.session.query({ text: "SELECT evidence_id FROM job_attempt WHERE job_id=$1 AND tenant_id=$2 AND event_type NOT IN ('inline_claim','inline_release') AND evidence_id IS NOT NULL ORDER BY sequence LIMIT $3", values: [required.jobId, required.tenantId, campaignJournalLimit + 1] });
    if (rows.rows.length > campaignJournalLimit) return localFailure({ code: 'limit_exceeded', message: 'Campaign history exceeds recovery bound' });
    return { ok: true, value: rows.rows.map(row => z.record(z.string(), boundedJsonSchema).parse(JSON.parse(String(row.evidence_id)))) };
}
/** Check the durable outbox, including reconciliation-only outcomes and nested deployments.
     * O(n+b), <=1000 rows and <=64 KiB each; oversized/unresolved linkage refuses cleanup.
     * Generation/conversion jobs currently lack a durable plugin pin: they conservatively block
     * cleanup rather than being mistaken for zero activity. No second activity registry is kept.
     */
export async function countAddonJobs(required: { unit: UnitOfWork; observer: ObserverPort; context: CallContext; kind: AddonKind; id: string }): Promise<Outcome<number>> {
    return pluginJobBoundary({ ...required, execute: () => required.unit.transaction({ work: async ({ session }) => {
            const rows = await session.query({ text: "SELECT operation,CASE WHEN length(CAST(payload AS BLOB)) <= 65536 THEN payload ELSE NULL END AS payload FROM job WHERE tenant_id=$1 AND state IN ('pending','leased','dispatching','retry','reconcile') ORDER BY id LIMIT 1001", values: [jobTenant(required)] });
            if (rows.rows.length > 1000) return localFailure({ code: 'limit_exceeded', message: 'Plugin activity exceeds cleanup bound' });
            let count = 0;
            for (const row of rows.rows) {
                const active = jobUsesAddon({ ...required, operation: z.string().parse(row.operation), raw: row.payload });
                if (!active.ok) return active;
                if (active.value) count++;
            }
            return { ok: true, value: count };
    } }) });
}

/** Parse every relevant intent before interpreting identity; an unresolved reference denies. */
function jobUsesAddon(required: { kind: AddonKind; id: string; operation: string; raw: unknown }): Outcome<boolean> {
    if (['forms.accept', 'alerts.evaluate', 'alerts.email', 'alerts.weekly_report', 'alerts.new_lead'].includes(required.operation)) return { ok: true, value: false };
    const raw = z.string().max(65536).parse(required.raw);
    const job = z.object({ handler: idSchema, payload: z.record(z.string(), boundedJsonSchema) }).parse(JSON.parse(raw));
    if (job.handler !== required.operation) throw new Error('Job handler mismatch');
    if (required.operation !== 'agent-plugin.invoke' && required.operation !== 'agent-plugin.halt-stop') {
        return localFailure({ code: 'unavailable', message: 'Outstanding external work has unresolved plugin linkage; finish or reconcile it before cleanup' });
    }
    const pluginId = idSchema.parse(job.payload.pluginId);
    if (required.kind !== 'agent-plugin') return { ok: true, value: true };
    if (pluginId !== 'om-campaigns') return { ok: true, value: pluginId === required.id };
    const deployment = z.object({ input: z.object({ arguments: z.object({ request: effectRequestSchema.passthrough() }) }) }).parse(job.payload);
    const calls = deployment.input.arguments.request.pausedCampaignCalls;
    if (!calls?.length) throw new Error('Unresolved campaign constituents');
    const names = calls.map(call => z.object({ tool: z.string().regex(/^vendor_[a-z0-9_]+_campaign_deploy_paused$/) }).parse(call.arguments).tool);
    return { ok: true, value: names.includes('vendor_' + required.id.replaceAll('-', '_') + '_campaign_deploy_paused') };
}

/** An absent/invalid acknowledgement cannot turn a durable claim into observed success. */
export const zeroHandoffCampaignHalt: Extract<Outcome<never>, { ok: false }> = Object.freeze({ ok: false, error: Object.freeze({ code: 'forbidden', message: 'Campaign account halted before any write was sent', retryable: false }) });
export function jobCompletion(required: { result: Outcome<unknown> }): { state: 'reconcile' | 'failed' | 'succeeded' | 'denied' } {
    if (required.result === zeroHandoffCampaignHalt) return { state: 'denied' };
    if (!required.result.ok) return { state: 'reconcile' };
    if (z.object({ status: z.literal('unknown') }).safeParse(required.result.value).success) return { state: 'reconcile' };
    if (z.object({ status: z.literal('failed') }).safeParse(required.result.value).success) return { state: 'failed' };
    return { state: 'succeeded' };
}
/** Storage exceptions are explicit failures; diagnostics contain only outcome and trace identity. */
async function pluginJobBoundary<T>(required: { context: CallContext; observer: ObserverPort; execute(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
    let result: Outcome<T>;
    try { result = await required.execute(); }
    catch { result = localFailure({ message: 'Plugin outbox unavailable; reconcile any submitted operation' }); }
    try { required.observer.observe({ operation: 'server.agent-plugin.jobs', outcome: result.ok ? 'ok' : result.error.code,
        correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId }); } catch { /* Diagnostics do not grant retries. */ }
    return result;
}
