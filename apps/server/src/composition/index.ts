import { connectorGrantsPath } from '@open-marketing/contracts';
import { crashFilesIn, createAgentCrashRecorder, recordStopBy, type ProcessCrashes } from './crash-channel.js';
import { bindAgentUsage } from './agent-usage.js';
import type { AgentUsage } from '../observability/process-samples.js';
import { databaseBackupPath, diagnosticRetentionPath } from '@open-marketing/contracts';
import { newerDatabaseMessage } from './database-startup.js';
import { isNewerDatabase } from '../platform/jini-compat/db/src/index.js';
import type { createDiagnosticRetention } from './diagnostic-retention.js';
import type { createDatabaseBackup } from './database-backup.js';
import { privateCause } from '../failure-detail.js';
import { composeBootConnectors, migrateBootConnectorDatabase } from './boot-connectors.js';
import type { RegistryFetch } from '@jini-ai/connectors/ports';
import { bindAssistantEventReads } from '../assistant-event-reads.js';
import { createKernelSqliteEventLog } from './assistant-event-log.js';
import { safetyCalendar } from './local-calendar.js';
import { appErrorSchema, localAccessPath, localAccessStatusSchema } from '@open-marketing/contracts';
import { projectToolCatalog } from './tool-catalog-evidence.js';
import { readSqlAddonChoices } from '../storage/bundled-addon-choice-store.js';
import { matchesRoute } from '../inbound/route-match.js';
import { composeStudioContributions } from './studio-contributions.js';
import { browserToolDefinitions, isBrowserControl } from '../browser-tools.js';
import { buildUiToolDefinitions, targetsAssistantUi } from '../ui-tools.js';
import { credentialTools } from '../credential-inventory.js';
import { browserCredentialTool } from '../browser-credential-tool.js';
import { createEgressLane } from './egress-lane.js';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createIntegrationConnectionCard, createTokenPaste } from '../integration-connection-card.js';
import { createCliProviderKeyDeleteTool, createCliProviderKeyTool, handleCliKeySave, handleSavedCliKeys } from '../cli-provider-keys.js';
import { declaredCliRuntimeIds } from '../cli-runtimes.js';
import { savedCliKeysPath } from '@open-marketing/contracts';
import { digestArguments } from '@open-marketing/safety';
import { bindSandboxCreative } from './creative.js';
import { createFederationGenerationHost, type FederationGenerationHost } from './addon-federation-generation.js';
import type { SandboxImageRenderer } from './creative-sandbox.js';
import { bindAccountTool } from './account-binding.js';
import { adChoicesTool } from './ad-choices.js';
import { bindResultsProviders } from './results-providers.js';
import { setupCheckTool } from './setup-check.js';
import { createWorkTrace } from './work-trace.js';
import { withOptionalTools } from './optional-tools.js';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { serverFailureSecrets } from '../failure-detail.js';
import { bindSqliteTrace, traceConfiguration } from './sqlite-trace.js';
import { bindObservability, type Observability } from './observability.js';
import { createBootPhases, createTiming, type TimeBootStep } from '../observability/timing.js';
import { timeDatabase } from '../observability/database-timing.js';
import type { OutboundTiming } from '../observability/outbound.js';
import { createRecentEvents } from '../recent-events.js';
import { assistantRunUsage, trackRecentEvent, withApprovalUsage, withConnectionUsage, withInstallUsage, withToolUsage } from '../product-usage/capture.js';
import { providerSources } from './connected-providers.js';
import { bindDiagnosticServices, type DiagnosticServices } from './diagnostic-services.js';
import { bindProductUsage, type ProductUsageHost } from './product-analytics.js';
import { keepError, keepPageError } from '../observability/errors.js';
import { bindSandboxCampaigns, bindPausedCampaignDeployment, campaignEffectResolver, pausedCampaignPolicy, recordCampaignDeploymentCancel } from './campaigns.js';
import { servingCampaignActivationHost } from './campaign-activation.js';
import { bindMediaSharing, provisionMediaShareClients, type ShareRuntime } from './media-sharing.js';
import { bindCatalogAudit, catalogAuditPort, bindCatalogScope, bindCatalogMeasure, bindCatalogMedia, createCatalogMediaEffects, sandboxPlatformReports, type CatalogMediaHttpPorts } from './catalog.js';
import type { OmFeatureServices } from '../om-tools.js';
import { bindServerAddons, type AddonEffects, type SyncAddonOAuth } from './addons.js';
import { readAddonCatalog } from '../addon-tools.js';
import type { Addons } from '../addons.js';
import { bindActivityTools } from '../storage/activity-tools.js';
import { createSqlToolOperationStore } from '../tool-operations.js';
import type { WebReader } from './web-reader.js';
import { buildOmToolDefinitions, createOmTools, runCancelDefinition, runCancelToolName, savedResultsDefinition, savedResultsToolName } from '../om-tools.js';
import { withProjectionInvalidation } from '../om-tools/projection-invalidation.js';
import { runOmSiteGuide, siteGuideDefinition } from '../site-guide.js';
import { readSiteGuideReferences } from '../site-guide-references.js';
import type { OmTools } from '../om-tools.js';
import type { YamlReaderPort } from '@jini-ai/agentic/skills/install';
import type { ExternalMcpSessions } from '../external-mcp.js';
import { bindAddonFederationSessions } from './addon-federation.js';
import { bindAgentPluginBackends, bindAgentPluginJobs, countAddonJobs } from './agent-plugin-backends.js';
import type { AgentPluginEffects } from './agent-plugin-backends.js';
import type { AddonFederationEffects } from './addon-federation.js';
/** Sole server resource composition. Imports and factories are inert; boot is explicitly effectful. */
import { createSqliteChatStore } from '@jini-ai/chat/store/sqlite';
import { createChatMaintenanceForKernel, createChatRunLedger, createDurableRunStore } from '@jini-ai/chat/store/runtime';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { createAssistantRuns, type AssistantDatabase, type AssistantRuns, type WorkspaceDocumentReader } from '../runs.js';
import { readSqlContactEmails } from '@open-marketing/contacts';
import { bindAudienceEmails } from './audience-emails.js';
import { compactChatHistoryOnStartup, createConversations, readAudienceEmailVisibility, warmCliDiscovery } from '../conversations.js';
import { bindLocalAccessSettings, localAccessSealFile, type LocalAccessSettings } from './local-access-settings.js';
import { bindOwnerLanguage } from '../owner-language.js';
import { provisionProfileOwner } from './profile-database.js';
import { openDurableSqlite } from '../storage/durable-sqlite.js';
import { bindBrowser } from './browser.js';
import type { DesktopChannel } from './desktop-bridge.js';
import { desktopReminderNotices } from './desktop-notices.js';
import { modelProviderSchema } from '@open-marketing/contracts';
import { probeModelCredential, createModelDirectory, jiniModelLookup, type ModelDirectory, type ModelLookup } from '../model-catalog.js';
import { readModelProviders, retainSelection, selectedModel } from '../model-providers.js';
import { handleModelRequest, type ModelCredentials, type ModelUpstream } from '../inbound/model.js';
import { createSqlMeasureRepo, createSqlTrackedLink, type MeasureSqlDatabase } from '@open-marketing/measure';
import { handlePublicRequest } from '../inbound/public.js';
import { isSandboxProxyRequest, sandboxProxyResponse } from '../inbound/sandbox-proxy.js';
import { createConsentLimiter } from '../inbound/consent-limit.js';
import { createAesGcmSecretSealer, createCredentialBroker, createCredentialKeyring, createCredentialService,
    createMemoryCredentialLock, createSqlCredentialAudit, createSqlCredentialRepo, createJiniOAuthClient, createJiniCredentialRefresh } from '@open-marketing/credentials';
import type { KeyringConfiguration, OAuthClientPort, OAuthPendingConnections, CredentialBrokerPort } from '@open-marketing/credentials';
import { createPendingAuthorizationStore, type OAuthHttpPorts } from '@jini-ai/oauth';
import { oauthChallengeRules, oauthCallbackPath, oauthMetadataSchema, type IntegrationOAuthProvider } from '../integration-oauth-contracts.js';
import { createVendorOAuthBindings } from '../integration-oauth-vendors.js';
import { createIntegrations, modelBrokerServiceId, type Integrations, type IntegrationDependencies } from '../integrations.js';
import { assistantEventLimit, ownerQuestionMs } from '../run-limits.js';
import { handleIntegrationRequest, handleOAuthBrowserCallback } from '../inbound/integrations.js';
import { handleProviderSettingsRequest } from '../inbound/provider-settings.js';
import { resolveAlertSender } from '../alerts/index.js';
import type { AlertMailPort, ProviderReaders } from '../alerts/index.js';
import { bindManualLeads } from './manual-leads.js';
import { bindPostDrafts } from './post-drafts.js';
import { bindOrganicSchedules } from './organic-schedules.js';
import { createNoteStore, type NoteStoreFilesystemPort } from '@jini-ai/memory';
import { bindLocalImport } from './local-import.js';
import type { GuardedReaderFilesystem } from '@jini-ai/platform/fs/guarded-reader';
import { bindLeadImport } from './lead-import.js';
import { bindLeadForms } from './lead-forms.js';
import { bindLeadConversions } from './lead-conversions.js';
import { bindForms, seedSandboxForm } from './forms.js';
import { bindReporting } from './reporting.js';
import { bindSavedReports } from './saved-reports.js';
import { bindAudience } from './audience-segments.js';
import { bindAlerts } from './alerts.js';
import { startFailureNotices } from '../alerts/failure-notices.js';
import { bindBudgetPause } from './budget-pause.js';
import { handleBudgetAlertsRequest } from '../inbound/budget-alerts.js';
import { bindIdentity, createVisitTokens, localKey, observedCampaignMembership } from './identity.js';
import { bindTracking } from './tracking.js';
import { createSqlContactRepo } from '@open-marketing/contacts';
import { createSubjectLane } from './subject-lane.js';
import { bindPrivacy } from './privacy.js';
import { bindAgentPluginHaltJobs, createFormWorkers } from './workers.js';
import { bindAccountLabel } from './reporting-account.js';
import { buildHaltTargets, verifyHaltTarget, type HaltTargetPorts } from './halt-targets.js';
import { pauseSentCampaign } from './campaign-pause.js';
import { readByteLimit } from './host-limits.js';
import { listProcessUsage, sampleProcessPrivateMemory } from '@jini-ai/platform/process';
import { createMemoryMonitor } from '../diagnostics-memory.js';
import { createLocalAgent, createNodeAgentEffects, type AgentEffects } from './agent.js';
import { createFrontendSessions, type FrontendSessions } from '../inbound/frontend.js';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createConsentFileRecords, createNodeConsentFiles } from '@jini-ai/cookie-consent/node';
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import type Database from 'better-sqlite3';
import { openRoutines } from './routines.js';
import { createSchedulerPage, handleSchedulerPageRequest, type SchedulerPageReader } from '../inbound/scheduler-page.js';
import { schedulerPluginId } from './scheduler-package.js';
import type { SchedulerPlugin } from './scheduler.js';
import { bindCalendarTools, calendarPluginId, type CalendarPlugin } from './calendar.js';
import { createCalendarPage, handleCalendarPageRequest, type CalendarPageReader } from '../inbound/calendar-page.js';
import { bindOffice } from './office.js';
import { outsideMediaUses } from './media-use.js';
import { bindOfficeDocuments } from './office-docs.js';
import { officeDocumentTools, readOfficeDocument, readOfficeLibrary } from './office-doc-tools.js';
import { bindOfficePdfReads, officePdfTools } from './office-pdf.js';
import { bindOfficeSheets, officeSheetTools, readOfficeSheet } from './office-sheets.js';
import { bindOfficeDocumentFiles, bindOfficeFiles, bindOfficeLibrary, listOfficeLibrary, openChromeCapture } from './office-files.js';
import { officePluginId } from './office-package.js';
import { handleOfficePageRequest, officeAssetPrefix, officeEntryPath } from '../inbound/office-page.js';
import { createPluginPage, type PluginPageReader } from '../inbound/plugin-page.js';
import type { CallContext, CallOptions, ClockPort, IdPort, ObserverPort, Outcome, ServiceContext, UnitOfWork } from '@open-marketing/contracts';
import { z } from 'zod';
import { createSqlCampaignRepo, type CampaignSqlPort } from '@open-marketing/campaigns';
import { createMemoryAccountDispatchLock, createSqlConfirmationExchange, createSafetyService, createSqlSafetyRepo, type AccountDispatchLockPort, type ConfirmationExchangePort, type SafetySqlDatabase } from '@open-marketing/safety';
import { handleOwnerRequest, type OwnerServices } from '../inbound/owner.js';
import type { HttpRequest, HttpListenerPort, LifecyclePort, HttpResponse } from '../ports.js';
import { handleMcpRequest, handleOmRequest, type RunGrantVerifierPort } from '../inbound/om.js';
import { createNodeHttpListener, prepareStudioAssets, serveBuildIdentity, serveStudioAsset, type HttpEffects, type NodeHttpListener } from '../inbound/http.js';
import { bindServerDatabase } from './database.js';
import { provisionWorkspace } from '../storage/workspace-provisioning.js';
import { createSqliteDataSchemaReader } from '../storage/data-schema.js';
import { bindSwipeLibrary } from './swipe-library.js';
import { createSqlCollectionsHost } from '../collections/sql.js';
import type { StudioAssetSource } from './studio-dev.js';
import { withRouteFaults } from './route-faults.js';
import { createLocalAuth, crossSiteSignInLanding, localApprover, localFailure, ownerSignInRequired, parseLocalEnvironment, readLocalEndpoint, readLocalFile, writeLocalEndpoint, type LocalFilesystem } from './local-auth.js';

/** Retain the inert grant-authenticated shell; boot supplies its concrete HTTP dispatcher.
 * @example const app = createServerApp({ listener, handle }); await app.start({});
 * @complexity O(1); resource ownership remains with the explicit boot/stop pair.
 */
export function createServerApp(required: { listener: HttpListenerPort; grants: RunGrantVerifierPort; clock: ClockPort }
    | { listener: HttpListenerPort; handle: (required: HttpRequest) => Promise<HttpResponse> }): LifecyclePort {
    const handle = 'handle' in required ? required.handle
        : (request: HttpRequest) => handleOmRequest({ request, grants: required.grants, clock: required.clock });
    return { start: () => required.listener.start({ handle }), stop: () => required.listener.stop({}) };
}

/** Concrete Node I/O/configuration supplied once by serve.ts; tests replace paths and effects.
 * ready is the only OM_READY sink and is called after migrations, assets and listener are ready.
 */
export interface ServerBootIo extends HttpEffects {
    /** Times outbound requests once the trace store is open. */
    readonly outbound?: OutboundTiming;
    readonly fs: LocalFilesystem;
    readonly budgetNotificationFetch?: typeof fetch;
    readonly importFiles?: GuardedReaderFilesystem;
    readonly memoryFiles?: NoteStoreFilesystemPort;
    readonly projectRoot: string;
    readonly studioRoot: string;
    readonly databaseBackup?: typeof createDatabaseBackup;
    readonly diagnosticRetention?: typeof createDiagnosticRetention;
    readonly openSqlite: (required: { path: string; fileMustExist?: boolean }) => Database.Database;
    readonly randomToken: (required: Record<string, never>) => string;
    readonly ready: (required: { studioUrl: string }) => void;
    /** Fixture-only catalog evidence. Never mounted as an HTTP or MCP endpoint. */
    readonly catalogEvidence?: (required: Awaited<ReturnType<typeof projectToolCatalog>>) => Promise<void>;
    /** Fixture-only: lengthen the alert recurrence so a run cannot cross a slot boundary. */
    readonly alertEvaluationIntervalMs?: number;
    readonly agentEffects?: AgentEffects;
    readonly addonEffects?: (required: { clock: ClockPort; ids: IdPort }) => AddonEffects;
    readonly addonYaml?: YamlReaderPort;
    readonly addonFederation?: AddonFederationEffects;
    readonly connectorFederationExchange?: AddonFederationEffects['exchange'];
    readonly agentPlugins?: AgentPluginEffects;
    /** Imports verified first-party plugin code by URL; only serve.ts may implement it. */
    readonly loadPluginModule?: (required: { moduleUrl: string }) => Promise<Record<string, unknown>>;
    readonly modelUpstream?: ModelUpstream;
    readonly modelLookup?: ModelLookup;
    readonly credentialProbe?: Parameters<typeof credentialTools>[0]['probe'];
    readonly renderSandboxImage?: SandboxImageRenderer;
    readonly mediaHttpPorts?: CatalogMediaHttpPorts;
    readonly mediaSharePlugins?: (input: { env: Readonly<Record<string, string | undefined>> }) => Promise<ShareRuntime>;
    /** The Jini Calendar plugin's tools and SQLite store, and the html-fragment readers for its page.
     * serve.ts supplies it when the installed @jini-ai/agent-plugins ships the calendar. Trust is not
     * supplied here: tools and page both follow the add-on catalog's verdict for the bundled package. */
    readonly calendar?: { plugin: CalendarPlugin; page?: Omit<CalendarPageReader, 'findVerdict'> };
    /** The Jini Scheduler plugin; serve.ts supplies it when OM bundles it. */
    readonly routines?: { plugin: SchedulerPlugin; page?: Omit<SchedulerPageReader, 'findVerdict'> };
    /** Page readers for the bundled Jini Office plugin; `openCapture` replaces Google Chrome for slide export in tests. */
    readonly office?: BundledOffice;
    /** Public web search and page reading for assistant runs; serve.ts supplies it. */
    readonly web?: WebReader;
    readonly connectorRegistryFetch?: RegistryFetch;
    readonly oauth?: OAuthHttpPorts & { pluginExchangeGet?: OAuthHttpPorts['fetchFn'] };
    readonly loadCredentialMaster?: (required: { configuration: KeyringConfiguration; masterHex?: string }) => Promise<Outcome<Uint8Array>>;
    /** Development only (desktop:dev): serve Studio from Vite instead of studioRoot, behind the same owner auth. */
    readonly studioAsset?: StudioAssetSource;
}
/** Explicit owned lifecycle returned after successful boot. stop is idempotent and closes SQLite last. */
export interface BootedServer { readonly studioUrl: string;
    /** Where the starting process's own error reports go. */
    readonly observability: ObservabilityPort;
    /** Crash details stay in the local sink, even when timing is exported. */
    readonly localCrashPort?: ObservabilityPort;
    readonly crashes?: ProcessCrashes;
    /** For the process that started the server only. Never log or store the returned link. */
    renewSignInLink(required: Record<string, never>): string;
    stop(required: Record<string, never>): Promise<Outcome<void>> }
interface BootResources { stopFailureNotices?: () => Promise<void>; diagnosticRetention?: Awaited<ReturnType<typeof createDiagnosticRetention>>; databaseBackup?: ReturnType<typeof createDatabaseBackup>; stopHistoryCompaction?: () => Promise<void>; usage?: ProductUsageHost; services?: DiagnosticServices; routines?: Awaited<ReturnType<typeof openRoutines>>; trace?: Observability; recentEvents?: ReturnType<typeof createRecentEvents>; frontend?: FrontendSessions; tools?: OmTools; addons?: ReturnType<typeof bindBootAddons>; native?: Database.Database; app?: LifecyclePort; confirmations?: ConfirmationExchangePort; workers?: ReturnType<typeof createFormWorkers>; privacy?: ReturnType<typeof bindPrivacy>; agent?: ReturnType<typeof createLocalAgent>; browser?: ReturnType<typeof bindBrowser>; stopped?: Promise<Outcome<void>>; agentUsage?: AgentUsage }

/** Best-effort low-cardinality lifecycle diagnostics; no credential/token or raw exception details. */
function observeBoot(required: { observer: ObserverPort; context: CallContext; operation: string; outcome: string; cause?: { error: unknown } }): void {
    try { required.observer.observe({ operation: required.operation, outcome: required.outcome,
        correlationId: required.context.correlationId, traceId: required.context.traceId,
        ...(required.cause ? privateCause({ observer: required.observer, ...required.cause }) : {}) }); }
    catch { /* Observer failure cannot change committed work or readiness. */ }
}

function observeBootStorage(required: { observer: ObserverPort; context: CallContext; env: Readonly<Record<string, string | undefined>> }): void {
    observeBoot({ ...required, operation: 'server.boot.database', outcome: 'ready' });
    if (required.env.OM_TRACE === 'off') observeBoot({ ...required, operation: 'server.boot.trace', outcome: 'disabled_by_configuration' });
}

/** Recovery is best effort: retain pending evidence and let the bounded worker retry after readiness.
 * @complexity One recovery call; failed projection never closes otherwise healthy server resources.
 */
async function recoverBootCreative(required: { creative: OmFeatureServices['creative']; context: CallContext; observer: ObserverPort }): Promise<void> {
    if (!required.creative) return;
    try {
        const recovered = await required.creative.service.recover({ context: required.context });
        if (!recovered.ok) observeBoot({ ...required, operation: 'server.boot.creative', outcome: recovered.error.code });
    } catch (error) { observeBoot({ ...required, operation: 'server.boot.creative', outcome: 'unavailable', cause: { error } }); }
}

/** Use Jini's finished-row compactor and stop it before closing the borrowed database. */
async function bootHistoryCompaction(required: { kernel: KyselyKernel<AssistantDatabase>; context: CallContext; observer: ObserverPort;
    db: Parameters<typeof compactChatHistoryOnStartup>[0]['db'] }): Promise<BootResources['stopHistoryCompaction']> {
    const unavailable = ({ error }: { error: unknown }) =>
        observeBoot({ ...required, operation: 'server.boot.chat_history_compaction', outcome: 'unavailable', cause: { error } });
    try {
        const enabled = await compactChatHistoryOnStartup(required);
        if (!enabled.ok) { unavailable(enabled); return; }
        if (!enabled.value) return;
        const controller = new AbortController();
        const maintenance = createChatMaintenanceForKernel({ kernel: required.kernel });
        const pending = maintenance.compactFinishedRuns?.({}, { signal: controller.signal }).catch(error => unavailable({ error }));
        return async () => { controller.abort(); await pending; };
    } catch (error) { unavailable({ error }); }
}

/** Cleanup continues after an explicit/throwing port failure; no acquired service is skipped. */
async function stopService(required: { service?: Pick<LifecyclePort, 'stop'>; message: string }): Promise<Outcome<void>> {
    try { return required.service ? await required.service.stop({}) : { ok: true, value: undefined }; }
    catch { return localFailure({ message: required.message }); }
}

/** Both tool and frontend disposal reject on incomplete persistence; cleanup still continues. */
async function disposeService(required: { service?: Pick<OmTools, 'dispose'>; message: string }): Promise<Outcome<void>> {
    try { await required.service?.dispose({}); return { ok: true, value: undefined }; }
    catch { return localFailure({ message: required.message }); }
}

/** Close admission, revoke/reap the agent, stop workers, and close SQLite last. */
async function closeResources(required: { resources: BootResources }): Promise<Outcome<void>> {
    const stoppingAgent = stopService({ service: required.resources.agent, message: 'Sandbox agent cleanup failed' });
    // Stop scheduled work before closing the transport.
    const routines = await stopService({ service: required.resources.routines, message: 'Scheduler cleanup failed' });
    const tools = disposeService({ service: required.resources.tools, message: 'Tool cleanup failed' });
    const frontend = await disposeService({ service: required.resources.frontend, message: 'Frontend cleanup failed' });
    let result = await stopService({ service: required.resources.app, message: 'Server transport cleanup failed' });
    const agent = await stoppingAgent;
    const toolResult = await tools;
    if (!toolResult.ok) result = toolResult;
    if (!routines.ok) result = routines;
    if (!frontend.ok) result = frontend;
    if (!agent.ok) result = agent;
    const workers = await stopService({ service: required.resources.workers, message: 'Worker cleanup failed' });
    if (!workers.ok) result = workers;
    await required.resources.browser?.dispose().catch(() => { result = localFailure({ message: 'Browser cleanup failed' }); });
    try {
        const addons = await required.resources.addons?.dispose();
        if (addons && !addons.ok) result = addons;
    } catch { result = localFailure({ message: 'Add-on cleanup failed' }); }
    required.resources.privacy?.participants.dispose({});
    required.resources.recentEvents?.dispose({});
    await required.resources.usage?.dispose({});
    await required.resources.services?.dispose();
    await required.resources.stopHistoryCompaction?.();
    await required.resources.stopFailureNotices?.();
    await required.resources.trace?.dispose();
    await required.resources.databaseBackup?.stop();
    await required.resources.diagnosticRetention?.stop();
    try { if (required.resources.native?.open) required.resources.native.close(); }
    catch { return localFailure({ message: 'SQLite cleanup failed' }); }
    return result;
}

function stopResources(required: { resources: BootResources }): Promise<Outcome<void>> {
    return required.resources.stopped ??= recordStopBy({ trace: required.resources.trace, work: () => closeResources(required) });
}

type BootRequestInput = {
    keyStore: Parameters<typeof handleCliKeySave>[0]['dependencies'];
    connectorRoutes: ReturnType<typeof composeBootConnectors>['routes'];
    providerSettings?: ProviderReaders;
    request: HttpRequest; auth: ReturnType<typeof createLocalAuth>; localAccess: LocalAccessSettings; listener: NodeHttpListener;
    fs: LocalFilesystem; studioRoot: string; studioAsset?: StudioAssetSource; context: CallContext; services: OwnerServices; integrations: Integrations; ids: IdPort; agent: ReturnType<typeof createLocalAgent>; clock: ClockPort; observer: ObserverPort; model: { credentials: ModelCredentials; upstream: ModelUpstream; exactSecrets?: readonly string[]; usage?: Parameters<typeof handleModelRequest>[0]['usage'] }; publicServices: Omit<Parameters<typeof handlePublicRequest>[0], 'request' | 'context'>;
};

/** Visitor consent receipts: Jini's immutable file records over the published platform atomic writer. Inert until first write. */
function consentReceiptStore(required: { stateRoot: string }) {
    return createConsentFileRecords({ directory: join(required.stateRoot, 'consent-receipts'),
        files: createNodeConsentFiles({ atomicWrite: (input, options) => writeJsonFileAtomicAsync(input, options) }) });
}

/** Authenticate before bodies and derive owner scope locally. Studio configuration is supplied
 * in same-origin HTML; the owner cookie stays HttpOnly. Public ingress never uses owner auth.
 */
async function handleBootRequest(required: BootRequestInput): Promise<HttpResponse> {
    const origin = required.listener.origin({});
    if (!origin) return { status: 503, body: localFailure({ message: 'Server is stopping' }), unavailableReason: 'stopping' };
    if (required.request.headers?.upgrade !== undefined) return handleUpgrade({ ...required, origin });
    if (isSandboxProxyRequest({ request: required.request })) return sandboxProxyResponse({ origin });
    const connectorCallback = required.connectorRoutes.callback({ request: required.request, context: () => ownerContext(required) });
    if (connectorCallback) return connectorCallback;
    if (matchesRoute({ request: required.request, route: 'GET ' + oauthCallbackPath })) return handleOAuthBrowserCallback(required);
    const probe = localProbe(required);
    if (probe) return probe;
    if (isPublicPath(required.request)) {
        const trace = ownerContext({ request: required.request, context: required.context, ids: required.ids });
        return handlePublicRequest({ ...required.publicServices, request: required.request,
            context: { ...trace, principal: { kind: 'service', serviceId: 'public-ingress' } } });
    }
    const session = required.auth.sessionResponse({ request: required.request, origin });
    if (session) return session;
    if (required.request.path.startsWith('/api/agent/')) return handleAgentRequest(required);
    return handleAuthenticatedBootRequest({ ...required, origin });
}

/** Routes the assistant helper calls with its own bearers, never an owner session. */
function handleAgentRequest(required: BootRequestInput): Promise<HttpResponse> {
    if (required.request.path.startsWith('/api/agent/v1/model/')) return handleModelRequest({ request: required.request, grants: required.agent.grants, clock: required.clock, observer: required.observer, trace: required.agent.modelTrace, ...required.model });
    if (required.request.path === savedCliKeysPath) return handleSavedCliKeys({ request: required.request, authorized: required.agent.isHelperSavedKeyRead,
        integrations: required.integrations, context: ownerContext(required) });
    return handleOmRequest({ request: required.request, grants: required.agent.grants, callbacks: required.agent.callbacks, clock: required.clock, tools: required.services.tools, ids: required.ids });
}

/** Answers that need no sign-in: whether the server is up and which build it is. */
function localProbe(required: BootRequestInput): HttpResponse | Promise<HttpResponse> | undefined {
    if (matchesRoute({ request: required.request, route: 'GET /health' })) {
        return { status: 200, body: { ok: true, value: { ready: true, mode: 'local' } } };
    }
    if (matchesRoute({ request: required.request, route: 'GET /build-identity' })) return serveBuildIdentity(required);
    return undefined;
}

function isPublicPath({ path }: Pick<BootRequestInput['request'], 'path'>): boolean {
    return path.startsWith('/f/') || path === '/c' || path === '/web-events.js' || path.startsWith('/consent') || path.startsWith('/hooks/agent-plugins/');
}

function signedOwnerWrite({ request }: Pick<BootRequestInput, 'request'>): boolean {
    return request.method === 'POST' && (
        ['/api/cli-provider-keys/save', databaseBackupPath, diagnosticRetentionPath].includes(request.path)
        || /^\/api\/safety\/approvals\/[^/]+\/answer$/.test(request.path)
    );
}

/** Owner APIs and assets require the same origin-bound authentication before dispatch. */
async function handleAuthenticatedBootRequest(required: BootRequestInput & { origin: string }): Promise<HttpResponse> {
    const { origin } = required;
    const bearerOnly = required.request.path === '/api/mcp' ? true : undefined;
    const requireCredentials = required.request.path === connectorGrantsPath || signedOwnerWrite({ request: required.request });
    const authenticated = required.auth.verify({ request: required.request, origin, bearerOnly, requireCredentials });
    if (!authenticated.ok) return authenticated.error.code === 'forbidden' ? { status: 403, body: authenticated }
        : crossSiteSignInLanding(required) ?? ownerSignInRequired({ request: required.request, message: authenticated.error.message });
    if (matchesRoute({ request: required.request, route: 'GET ' + localAccessPath })
        || matchesRoute({ request: required.request, route: 'POST ' + localAccessPath })) return handleLocalAccessRequest(required);
    if (bearerOnly) return handleExternalMcp(required);
    if (!required.request.path.startsWith('/api/')) return configuredStudioAsset(required);
    const context = ownerContext({ request: required.request, context: required.context, ids: required.ids });
    if (matchesRoute({ request: required.request, route: 'POST /api/cli-provider-keys/save' }))
        return handleCliKeySave({ request: required.request, context, dependencies: required.keyStore });
    return required.connectorRoutes.action({ request: required.request, context, tools: required.services.tools })
        ?? handleOwnerApi({ request: required.request, context, services: required.services, integrations: required.integrations, providerSettings: required.providerSettings,
            authenticatedOwner: required.auth.verifyStudio({ request: required.request, origin }) });
}

function handleExternalMcp(required: Pick<BootRequestInput, 'request' | 'services' | 'context' | 'ids'>): Promise<HttpResponse> {
    if (matchesRoute({ request: required.request, route: 'POST /api/mcp' }) && required.services.tools) {
        const context = ownerContext(required);
        return handleMcpRequest({ ...required, context, tools: required.services.tools });
    }
    return Promise.resolve({ status: 405, headers: { allow: 'POST' }, body: localFailure({ code: 'invalid_input', message: 'MCP requires POST' }) });
}

/** Jini's listener has no WebSocket protocol handler. Upgrade requests arrive at HTTP
 * admission, where they are checked before being refused without ordinary route dispatch. */
function handleUpgrade({ request, auth, origin }: Pick<BootRequestInput, 'request' | 'auth'> & { origin: string }): HttpResponse {
    const result = auth.verify({ request, origin, bearerOnly: request.path === '/api/mcp' ? true : undefined });
    if (!result.ok) return { status: result.error.code === 'forbidden' ? 403 : 401, body: result };
    return { status: 426, headers: { connection: 'close' }, body: localFailure({ code: 'not_implemented', message: 'WebSocket transport unavailable' }) };
}

async function handleLocalAccessRequest({ request, localAccess, auth, origin }: Pick<BootRequestInput, 'request' | 'localAccess' | 'auth'> & { origin: string }): Promise<HttpResponse> {
    if (request.method === 'GET') return { status: 200, body: { ok: true, value: { localAccess: localAccess.mode() } } };
    const body = await request.readBody?.({});
    const input = localAccessStatusSchema.safeParse(body?.ok ? body.value : undefined);
    if (!input.success) return { status: 400, body: localFailure({ code: 'invalid_input', message: 'Invalid local access setting' }) };
    if (input.data.localAccess === 'open') return { status: 403, body: localFailure({ code: 'forbidden', message: 'Use the Local access tool to open access' }) };
    const saved = await localAccess.set({ localAccess: 'locked' });
    if (!saved.ok) return { status: saved.error.code === 'conflict' ? 409 : 503, body: saved };
    return auth.verifyStudio({ request, origin }) ? auth.lockResponse({ origin }) : { status: 200, body: saved };
}

/** Dispatch only after boot authentication, retaining the existing owner routes unchanged. */
function handleOwnerApi(required: {
    request: HttpRequest; context: CallContext; services: OwnerServices; integrations: Integrations; providerSettings?: ProviderReaders;
    authenticatedOwner: boolean;
}): Promise<HttpResponse> {
    if (required.request.path.startsWith('/api/addons/v1/provider-settings')) {
        if (!required.providerSettings) return Promise.resolve({ status: 503, body: localFailure({ message: 'Provider settings unavailable' }) });
        return handleProviderSettingsRequest({ ...required.providerSettings, request: required.request, context: required.context });
    }
    if (required.request.path.startsWith('/api/addons/v1/budget-alerts'))
        return handleBudgetAlertsRequest({ request: required.request, context: required.context, settings: required.services.budgetAlerts });
    if (required.request.path.startsWith('/api/addons/v1/integrations')) return handleIntegrationRequest(required);
    return handleOwnerRequest(required);
}

/** Same-origin API selection is presentation configuration; credentials stay in the HttpOnly cookie. */
async function configuredStudioAsset(required: { request: HttpRequest; fs: LocalFilesystem; studioRoot: string; studioAsset?: StudioAssetSource }): Promise<HttpResponse> {
    if (!matchesRoute({ request: required.request, route: 'GET /:studioAsset' }, { path: /^\// }))
        return { status: 405, body: localFailure({ code: 'invalid_input', message: 'Static assets require GET' }) };
    const asset = required.studioAsset ? await required.studioAsset({ request: required.request }) : await serveStudioAsset(required);
    if (asset.status === 200 && asset.contentType?.startsWith('text/html')) {
        const html = Buffer.isBuffer(asset.body) ? asset.body.toString('utf8') : String(asset.body);
        return { ...asset, body: html.replace(/(<head\b[^>]*>)/i, '$1<meta name="om-server-url" content="/">') };
    }
    return asset;
}

/** Client tracing cannot override trusted identity. Invalid/missing IDs receive injected IDs. */
export function ownerContext(required: { request: HttpRequest; context: CallContext; ids: IdPort }): CallContext {
    const schema = z.string().min(1).max(256).regex(/^[A-Za-z0-9._:-]+$/);
    const correlation = schema.safeParse(required.request.headers?.['x-correlation-id']);
    const trace = schema.safeParse(required.request.headers?.['x-trace-id']);
    return { ...required.context, correlationId: correlation.success ? correlation.data : required.ids.next({}),
        traceId: trace.success ? trace.data : required.ids.next({}) };
}

/** Owner authority comes only from authenticated ingress, still restricted to this boot scope. */
function scopedOwnerAuthority(required: { context: CallContext; expected: CallContext }): Outcome<void> {
    const principal = required.context.principal;
    if (principal.kind !== 'owner' || principal.ownerId !== required.expected.scope.ownerId
        || required.context.scope.ownerId !== required.expected.scope.ownerId || required.context.scope.workspaceId !== required.expected.scope.workspaceId)
        return localFailure({ code: 'forbidden', message: 'Owner tool scope unavailable' });
    return { ok: true, value: undefined };
}

/** A missing or invalid budget grants no test spending. An unset switch grants no test approvals. */
function readTestSpendBudget({ env }: { env: Readonly<Record<string, string | undefined>> }): number | undefined {
    if (env.OM_TEST_SELF_APPROVAL !== '1') return undefined;
    const budget = Number(env.OM_TEST_SPEND_BUDGET_USD_CENTS ?? '0');
    return Number.isSafeInteger(budget) && budget >= 0 ? budget : 0;
}

/** Boot one explicitly owned local database: validate config, provision owner, prepare assets,
 * migrate on one checked kernel, persist workspace, bind HTTP, then publish discovery/readiness.
 * Every failed step closes acquired resources. The forms worker and fixed sandbox child start here.
 * A configured development or test trace supplies the tracker. Other boots may inject a tracker.
 * @example await bootServer({ env, io, clock, ids, observer }, { tracker });
 * @returns A loopback bootstrap URL and stop handle, or a stable typed startup failure.
 * @complexity Bounded migration batch; no unbounded work or scheduling queue.
 */
export async function bootServer(required: {
    env: Readonly<Record<string, string | undefined>>; io: ServerBootIo; clock: ClockPort; ids: IdPort; observer: ObserverPort;
}, optional: { tracker?: Tracker; desktop?: DesktopChannel } = {}): Promise<Outcome<BootedServer>> {
    const config = parseBootEnvironment({ env: required.env });
    if (!config.ok) return config;
    const { appDb, toolFaults, trace } = config.value;
    const resources: BootResources = {};
    let context: CallContext | undefined;
    const phases = createBootPhases();
    const recordFailure = async () => {
        const rows = phases.finish();
        const last = rows.pop();
        if (!last) return;
        const input = { phases: [...rows, { ...last, failed: true }], steps: phases.steps() };
        if (resources.trace) return resources.trace.timing.boot(input);
        await recordEarlyBoot({ ...required, ...required.io, config: trace, appDb, input });
    };
    let phase = phases.enter({ name: 'local credentials' });
    try {
        const credentials = await provisionProfileOwner({ fs: required.io.fs, appDb, stateRoot: config.value.stateRoot, ids: required.ids, randomToken: required.io.randomToken });
        if (!credentials.ok) { await recordFailure(); return credentials; }
        context = { scope: { ownerId: credentials.value.ownerId, workspaceId: credentials.value.workspaceId },
            principal: { kind: 'owner', ownerId: credentials.value.ownerId }, correlationId: required.ids.next({}), traceId: required.ids.next({}) };
        phase = phases.enter({ name: 'studio assets' });
        const assets = await prepareStudioAssets({ fs: required.io.fs, studioRoot: required.io.studioRoot });
        if (!assets.ok) { await recordFailure(); return assets; }
        phase = phases.enter({ name: 'SQLite migrations' });
        resources.native = openDurableSqlite({ filePath: appDb,
            open: ({ filePath }) => required.io.openSqlite({ path: filePath, fileMustExist: credentials.databaseMustExist }) });
        timeDatabase({ reporter: { record(input) { resources.trace?.reporter.record(input); } }, native: resources.native, sink: input => resources.trace?.timing.query(input) });
        const database = bindServerDatabase({ native: resources.native, context, observer: required.observer });
        await migrateBootConnectorDatabase({ database, clock: required.clock,
            readSql: async ({ path }) => (await readLocalFile({ fs: required.io.fs,
                path: join(required.io.projectRoot, path), maxBytes: 1048576 })).toString('utf8') });
        await provisionWorkspace({ database: database.workspace, scope: context.scope });
        // Add-ons and connections are bound later; the host reads them when it refreshes.
        const usage = resources.usage = await bindProductUsage({ db: database.workspace, context, ids: required.ids, env: required.env,
            loadModule: required.io.loadPluginModule, trace, sources: () => providerSources({ addons: resources.addons, integrations }) });
        observeBootStorage({ observer: required.observer, context, env: required.env });
        phase = phases.enter({ name: 'local access settings' });
        const sealFile = localAccessSealFile({ fs: required.io.fs, stateRoot: config.value.stateRoot, randomToken: required.io.randomToken,
            write: input => writeJsonFileAtomicAsync(input, { mode: 0o600, refuseSymlink: true, verifyOwnerOnly: true }) });
        const localAccess = await bindLocalAccessSettings({ db: database.workspace, scope: context.scope, ownerKey: credentials.value.token, sealFile });
        phase = phases.enter({ name: 'local authentication and confirmations' });
        const preferredPort = await previousHttpPort({ ...config.value, fs: required.io.fs });
        const listener = createNodeHttpListener({ ...config.value, preferredPort, effects: required.io, ids: required.ids, observer: required.observer });
        const bootstrapToken = required.io.randomToken({});
        const studioToken = required.io.randomToken({});
        const mcpToken = required.io.randomToken({});
        const auth = createLocalAuth({ mode: localAccess.mode, clock: required.clock, bootstrapToken, studioToken, mcpToken });
        const safetyDb: SafetySqlDatabase = database.unit;
        const testSpendBudget = readTestSpendBudget(required);
        const testSelfApproval = testSpendBudget !== undefined;
        resources.confirmations = createSqlConfirmationExchange({ db: safetyDb, clock: required.clock, ids: required.ids,
            testSpendBudget,
            recordAnswer: async ({ session, context, answer }) => {
                const audit = bindCatalogAudit({ ...required, unit: session });
                const recorded = await audit.record({ context, entry: { kind: 'approval', operationId: answer.response.operationId,
                    argumentsDigest: answer.response.argumentsDigest, references: [answer.response.cardId],
                    approval: { response: answer.response, approver: answer.approver } } });
                return recorded.ok ? recordCampaignDeploymentCancel({ session, context, answer }) : recorded;
            } });
        resources.confirmations = withApprovalUsage({ confirmations: resources.confirmations, track: usage.track });
        phase = phases.enter({ name: 'SQLite trace provider' });
        resources.diagnosticRetention = await required.io.diagnosticRetention?.({ stateRoot: config.value.stateRoot, now: () => required.clock.now({}), schedule: required.io.schedule,
            records: { context, unit: database.unit, confirmations: resources.confirmations } });
        let exportCredentials: Pick<Integrations, 'hostSecret' | 'setHostSecret'> | undefined;
        resources.trace = await bindObservability({ config: trace, traceMaxAgeMs: resources.diagnosticRetention?.traceMaxAgeMs, outbound: required.io.outbound, appDb, ownerToken: credentials.value.token, sessionTokens: [bootstrapToken, studioToken, mcpToken],
            openSqlite: required.io.openSqlite, readProductUsage: usage.read, clearProductUsage: usage.clear, agentUsage: () => resources.agentUsage?.() ?? Promise.resolve(undefined), crashFiles: crashFilesIn({ stateRoot: config.value.stateRoot }), loadModule: required.io.loadPluginModule, projectRoot: required.io.projectRoot, clock: required.clock, env: required.env,
            exportSettings: { context, db: database.workspace, stateRoot: config.value.stateRoot, integrations: () => exportCredentials },
            connected: resources.services = bindDiagnosticServices({ context, loadModule: required.io.loadPluginModule, env: required.env, ownerToken: credentials.value.token,
                sessionTokens: [bootstrapToken, studioToken, mcpToken], sources: () => providerSources({ addons: resources.addons, integrations }) }) }, { tracker: optional.tracker });
        phase = phases.enter({ name: 'service composition' });
        const campaignDb: CampaignSqlPort = database.workspace;
        const providers: OAuthProviderRegistry = Object.assign(new Map<string, IntegrationOAuthProvider>(), { generation: 0 });
        const addonsChanged = (input: { context: CallContext; pluginId?: string }) => {
            if (input.pluginId) resources.addons?.federation?.invalidateCatalog({ pluginId: input.pluginId });
            resources.frontend?.addonsChanged(input);
            void resources.usage?.refresh({});
            void resources.services?.refresh();
        };
        const syncProvider: SyncAddonOAuth = input => syncOAuthProvider({ ...input, providers, addons: resources.addons, observer: required.observer });
        const credentialRepo = createSqlCredentialRepo({ db: campaignDb, clock: required.clock });
        const integrations = withConnectionUsage({ track: usage.track, integrations: bindServerIntegrations({ credentialRepo, db: campaignDb, clock: required.clock, ids: required.ids,
            observer: required.observer, io: required.io, stateRoot: config.value.stateRoot, masterHex: required.env.OM_CREDENTIAL_KEY,
            providers,
            connected: input => enableConnectedPlugin({ ...input, addons: resources.addons?.addons }), connectionChanged: input => { directory.invalidate(input); addonsChanged(input); },
            agentPluginState: async input => resources.addons?.agentPluginState(input) ?? null,
            readCredentialCards: async (input, options) => resources.addons?.readCredentialCards(input, options) ?? localFailure({ message: 'Connection cards unavailable' }),
            readCredentialAsset: async input => resources.addons?.readCredentialAsset(input) ?? localFailure({ message: 'Connection asset unavailable' }),
            redirectUri: () => { const origin = listener.origin({}); return origin ? origin + oauthCallbackPath : null; } }) });
        const modelClock = { now: () => required.clock.now({}) };
        const directory = createModelDirectory({ reporter: resources.trace.reporter, ...modelClock, integrations, lookup: required.io.modelLookup ?? jiniModelLookup(modelClock) });
        exportCredentials = integrations;
        const { tracker, timing } = resources.trace;
        resources.agentUsage = bindAgentUsage({ agentPid: () => resources.agent?.pid({}) ?? null, appPid: desktopPid({ env: required.env }) });
        const services: OwnerServices & OmFeatureServices = {
            contributions: composeStudioContributions(),
            usage,
            diagnosticRetention: resources.diagnosticRetention,
            databaseBackup: resources.databaseBackup = required.io.databaseBackup?.({ appDb, native: resources.native, now: () => required.clock.now({}), schedule: required.io.schedule }),
            recentEvents: resources.recentEvents = createRecentEvents({}, { captured: ({ event }) => {
                const saved = keepPageError({ port: resources.trace!.pagePort, local: resources.trace!.localPort, event });
                try { trackRecentEvent({ event, track: usage.track }); }
                catch { /* A sink failure must not change the result after recording the event. */ }
                return saved;
            } }),
            memory: createMemoryMonitor({ ports: { appPid: desktopPid({ env: required.env }), serverPid: process.pid, agentPid: () => resources.agent?.pid({}) ?? null,
                platform: process.platform, now: () => Date.now(),
                listUsage: () => listProcessUsage({}), samplePrivateMemory: input => sampleProcessPrivateMemory({ pids: input.pids, platform: process.platform }) } }),
            campaigns: createSqlCampaignRepo({ db: campaignDb }, { observer: required.observer }),
            campaignDeployments: bindAgentPluginJobs({ ...required, unit: database.unit }).campaignDeployments,
            safety: createSqlSafetyRepo({ db: safetyDb, clock: required.clock, ids: required.ids, ownerTimezone: config.value.timezone, calendar: safetyCalendar, observer: required.observer }),
            confirmations: resources.confirmations, integrations, approver: localApprover({ credentials: credentials.value }),
        };
        const sharePlugins = await required.io.mediaSharePlugins?.({ env: required.env });
        // Media and audit are bound after addons; the priced-generation host joins once they exist.
        let federationGeneration: FederationGenerationHost | undefined;
        let connectorFederation: ReturnType<typeof composeBootConnectors>['federation'];
        let readWorkspaceDocument: WorkspaceDocumentReader | undefined;
        resources.addons = bindBootAddons({ ...required, generation: () => federationGeneration, hosted: () => connectorFederation, readWorkspaceDocument: async (input, options) => readWorkspaceDocument?.(input, options), oauthOverlay: sharePlugins?.oauth, context, db: campaignDb, unit: database.unit, stateRoot: config.value.stateRoot, integrations, syncOAuthProvider: syncProvider, changed: addonsChanged, timeStep: phases.step });
        services.addons = withInstallUsage({ addons: resources.addons?.addons, track: usage.track });
        services.handleChartRequest = resources.addons?.handleChartRequest;
        const calendar = bootCalendar({ calendar: required.io.calendar, addons: resources.addons, native: resources.native, unit: database.unit, timeZone: config.value.timezone, observer: required.observer });
        services.handleCalendarRequest = calendar?.handleRequest;
        const visits = createVisitTokens({ key: localKey({ ownerToken: credentials.value.token, domain: 'visits' }), clock: required.clock, ids: required.ids });
        const digestKey = localKey({ ownerToken: credentials.value.token, domain: 'contacts' });
        const subjectLane = createSubjectLane({ resolveSubject: createSqlContactRepo({ uow: database.reads }).get });
        const identity = bindIdentity({ unit: database.unit, clock: required.clock, ids: required.ids, observer: required.observer, digestKey, tokens: visits.tokens, subjectLane }, { observedCampaigns: { observed: (i, o) => membership.observed(i, o) } });
        const forms = bindForms({ database, clock: required.clock, ids: required.ids, observer: required.observer, digestKey, tokens: visits.tokens, subjectLane });
        await seedSandboxForm({ binding: forms, context, clock: required.clock, ids: required.ids });
        const measureDb: MeasureSqlDatabase = database.workspace;
        const measure = createSqlMeasureRepo({ database: measureDb, jobs: { async enqueue() { return localFailure({ code: 'forbidden', message: 'Conversions denied in local sandbox' }); } } }, { observer: required.observer });
        resources.privacy = bindPrivacy({ unit: database.unit, identity, subjects: forms.subjects, measure, clock: required.clock, ids: required.ids, observer: required.observer, subjectLane },
            // The scheduler opens later in boot; erasure asks for it when it runs.
            { schedules: async input => await resources.routines?.erase(input) ?? { left: 0, waiting: false } });
        const publicServices: BootRequestInput['publicServices'] = { forms, identity, visits, clock: required.clock, observer: required.observer, campaigns: services.campaigns, publicOrigin: config.value.publicOrigin,
            consent: { store: consentReceiptStore({ stateRoot: config.value.stateRoot }), ids: () => required.ids.next({}),
                limiter: createConsentLimiter({ clock: required.clock }) },
            links: createSqlTrackedLink({ database: measureDb, ids: required.ids, baseUrl: 'https://sandbox.example.test/l/', allowedOrigins: ['https://sandbox.example.test'] }, { observer: required.observer }) };
        services.formSubjects = forms.subjects;
        const audit = bindCatalogAudit({ unit: database.unit, clock: required.clock, ids: required.ids, observer: required.observer });
        const media = bindCatalogMedia({ db: campaignDb, context, clock: required.clock, ids: required.ids, observer: required.observer, audit,
            effects: createCatalogMediaEffects({ stateRoot: config.value.stateRoot, clock: required.clock }, { httpPorts: required.io.mediaHttpPorts }),
            uses: outsideMediaUses({ stateRoot: config.value.stateRoot, filesystem: required.io.memoryFiles,
                routines: () => resources.routines, routinesExpected: Boolean(required.io.routines) }) });
        const office = bootOffice({ office: required.io.office, addons: resources.addons, native: resources.native, database, ids: required.ids, clock: required.clock, media, observer: required.observer });
        services.handleOfficeRequest = office?.handleRequest;
        const sharing = bindMediaSharing({ ...required, plugins: sharePlugins, db: campaignDb, unit: database.unit, media, integrations, addons: resources.addons });
        federationGeneration = createFederationGenerationHost({ safetyRepo: services.safety, confirmations: resources.confirmations, clock: required.clock, ids: required.ids,
            audit: catalogAuditPort({ audit }), media: sharing.media, observer: required.observer });
        const catalogScope = bindCatalogScope({ database, safetyDb, clock: required.clock, ids: required.ids, observer: required.observer, timezone: config.value.timezone });
        const collections = createSqlCollectionsHost({ kernel: database.kernel, workspaceId: context!.scope.workspaceId, clock: required.clock, ids: required.ids });
        Object.assign(services, catalogScope, {
            collections,
            swipeLibrary: bindSwipeLibrary({ db: resources.native, unit: database.unit, observer: required.observer }),
            media: sharing.media, mediaLibrary: sharing.media, mediaSharing: sharing.sharing,
            creative: bindSandboxCreative({ unit: database.unit, media, safetyRepo: services.safety, confirmations: resources.confirmations,
                clock: required.clock, ids: required.ids, observer: required.observer, audit, render: required.io.renderSandboxImage }),
            campaignWorkflow: bindSandboxCampaigns({ unit: database.unit, repo: services.campaigns, safety: services.safety, clock: required.clock, ids: required.ids, observer: required.observer, audit, media }),
            formSettings: { forms: forms.forms, publications: forms.publications, clock: required.clock, ids: required.ids, publicOrigin: config.value.publicOrigin },
            audit, dataSchema: createSqliteDataSchemaReader({ reads: database.reads, collections }), contacts: identity.contacts, forms: forms.forms, leads: forms.leads, leadAddresses: identity.contactsRepo, webEvents: identity.webEvents, privacy: resources.privacy.privacy, textErasure: resources.privacy.textErasure,
            measure: bindCatalogMeasure({ repo: measure, links: publicServices.links, reports: sandboxPlatformReports(required), clock: required.clock, observer: required.observer }),
        });
        // The assistant migrations supply these table types on the existing kernel; this assertion opens no second kernel.
        const chatKernel = database.kernel as unknown as KyselyKernel<AssistantDatabase>;
        const eventReads = bindAssistantEventReads({ kernel: chatKernel });
        const conversations = createConversations({ directory, historyBytes: readByteLimit({ value: required.env.OM_CHAT_HISTORY_MAX_BYTES }), eventReads, storedCharts: { chartOperations: eventReads.chartOperations, clock: required.clock, ids: required.ids }, db: campaignDb, kernel: chatKernel, ids: required.ids, observer: required.observer, integrations, addons: resources.addons, cliInventory: input => agentCliInventory({ ...input, agent: resources.agent }), helperState: () => resources.agent?.state({}),
            closeLiveChat: input => resources.agent?.closeLiveChat(input) ?? Promise.resolve({ ok: true, value: undefined }),
            stores: ({ scope }) => createSqliteChatStore({ kernel: chatKernel, scope, clock: { nowMs: () => required.clock.now({}) } }) });
        const exactSecrets = serverFailureSecrets({ env: required.env, ownerToken: credentials.value.token, sessionTokens: [bootstrapToken, studioToken, mcpToken] });
        const eventLog = await createKernelSqliteEventLog({ kernel: chatKernel, clock: { nowMs: () => required.clock.now({}) } },
            { schemaSetup: 'host', maxEntriesPerRun: assistantEventLimit });
        const workspaceClock = { clock: { nowMs: () => required.clock.now({}) }, timeZone: config.value.timezone };
        const persistence = createAssistantRuns({ reportDeadline: resources.trace.assistant?.deadline, observeRun: assistantRunUsage({ track: usage.track }), workspaceClock, eventReads, eventLog, kernel: chatKernel, conversations, media, exactSecrets, clock: required.clock, ids: required.ids, observer: required.observer,
            durable: createDurableRunStore({ kernel: chatKernel, isDaemonRunId: () => true }),
            ledger: createChatRunLedger({ kernel: chatKernel, isDaemonRunId: () => true }, { now: () => required.clock.now({}) }) });
        readWorkspaceDocument = persistence.readWorkspaceDocument;
        bindWorkspaceFileServices({ ...required, services, stateRoot: config.value.stateRoot, runScope: persistence.localImportScope });
        services.localImportMaxBytes = readByteLimit({ value: required.env.OM_LOCAL_IMPORT_MAX_BYTES });
        services.ownerLanguage = bindOwnerLanguage({ reporter: resources.trace.reporter, db: campaignDb });
        services.observability = resources.trace.service;
        const manualLeads = bindManualLeads({ ...required, language: services.ownerLanguage, unit: database.unit, reads: database.reads, digestKey, tokens: visits.tokens, subjectLane });
        services.leadEntry = { ...manualLeads, ...bindLeadImport({ manual: manualLeads, read: media.readPublishedAttachment, readLocalImport: services.readLocalImport, canRead: persistence.hasLeadAttachment, resolveName: persistence.leadAttachmentIdByName }) };
        phase = phases.enter({ name: 'assistant recovery' });
        const interrupted = await persistence.initialize({ context });
        if (!interrupted.ok) throw new Error('Assistant recovery unavailable');
        services.conversations = conversations;
        services.audienceEmails = bindAudienceEmails({
            visible: input => readAudienceEmailVisibility({ ...input, db: campaignDb }),
            read: (input, options) => readSqlContactEmails({ ...input, uow: database.unit }, options),
        });
        resources.stopHistoryCompaction = await bootHistoryCompaction({ kernel: chatKernel, context, observer: required.observer, db: campaignDb });
        const model = { exactSecrets, usage: { db: campaignDb, ids: required.ids }, credentials: bindModelCredentials({ directory, integrations, persistence, addons: resources.addons }), upstream: required.io.modelUpstream ?? createModelUpstream({ fetch: required.io.outbound?.wrap({ fetch }) ?? fetch }) };
        const surfaceExchanges = createSurfaceExchangeStore({ scheduler: { schedule: required.io.schedule },
            clock: { nowMs: () => required.clock.now({}) }, idGenerator: { newId: () => required.ids.next({}) }, defaultChannel: 'mcp-ui' }, { idleTtlMs: ownerQuestionMs, maxLifetimeMs: ownerQuestionMs });
        resources.frontend = createFrontendSessions({ surfaceExchanges, storedCharts: eventReads, observer: required.observer, clock: required.clock, ids: required.ids, schedule: required.io.schedule, randomToken: required.io.randomToken,
            authorize: input => input.context.principal.kind === 'owner' ? scopedOwnerAuthority({ context: input.context, expected: context! })
                : resources.agent?.authorize(input) ?? localFailure({ message: 'Agent authority unavailable' }),
            // A reload or closed tab is not an answer. Stop and revocation still cancel cards through onRevoked below.
            disconnected: async input => { await resources.tools?.cancel(input, { keepWaitingCards: true }); } });
        services.ui = { runtime: { clock: required.clock, ids: required.ids }, frontend: resources.frontend.frontend, sessions: resources.frontend };
        resources.agent = createLocalAgent({ effects: required.io.agentEffects ?? createNodeAgentEffects({ reporter: resources.trace.reporter, observer: required.observer, projectRoot: required.io.projectRoot,
            stateRoot: config.value.stateRoot, ids: required.ids, hostEnvironment: required.env,
            recordCrash: createAgentCrashRecorder({ stateRoot: config.value.stateRoot, clock: required.clock, local: resources.trace.localPort, crashes: resources.trace.crashes }) }),
            clock: required.clock, ids: required.ids, observer: required.observer, randomToken: required.io.randomToken, persistence,
            scheduleRestart: ({ delayMs, run }) => required.io.schedule({ delayMs, callback: () => { void run(); } }),
            frontend: resources.frontend, trace: resources.trace?.assistant, exactSecrets, onRevoked: async input => { await resources.frontend?.endRun(input); await resources.tools?.cancel(input); } });
        const traceWork = createWorkTrace({ tracker, scope: resources.agent.traceScope });
        services.runs = resources.agent.owner;
        services.assistantHelper = resources.agent;
        services.isAuthenticatedOwnerRun = resources.agent.isAuthenticatedOwnerRun;
        const accountLocks = createMemoryAccountDispatchLock({ ids: required.ids });
        const pluginBackends = bindBootPluginBackends({ readOnly: required.env.OM_VENDOR_READ_ONLY === '1', desktop: optional.desktop, trace: traceWork, io: required.io, addons: resources.addons, services, integrations, accountLocks, confirmations: resources.confirmations, subjectLane,
            publicOrigin: config.value.publicOrigin, accountList: catalogScope.accountBindings,
            policyForTransaction: ({ unit }) => bindIdentity({ unit, clock: required.clock, ids: required.ids, observer: required.observer, digestKey, tokens: visits.tokens, subjectLane }).policy,
            unit: database.unit, clock: required.clock, ids: required.ids, observer: required.observer });
        const conversions = bindLeadConversions({ ...required, database: database.workspace, identity, leads: forms.leads,
            connections: integrations, links: publicServices.links, reports: sandboxPlatformReports(required), host: pluginBackends,
            readOnly: required.env.OM_VENDOR_READ_ONLY === '1' });
        services.leads = conversions.leads;
        services.leadConversions = conversions.settings;
        publicServices.webhooks = (input, options) => pluginBackends?.ingestWebhook(input, options)
            ?? Promise.resolve(localFailure({ code: 'not_implemented', message: 'Webhook unavailable' }));
        resources.browser = bindBrowser({ db: database.workspace, audit, media, ids: required.ids, clock: required.clock, stateRoot: config.value.stateRoot, env: required.env,
            plugins: pluginBackends, desktop: optional.desktop, agentTask: resources.agent.toolConversation, async nativeBrowser(input) {
                if (!resources.agent?.authorize(input).ok) return false;
                const launches = await conversations.cliLaunches?.(input);
                return launches?.ok === true && launches.value.findLast(item => item.runId === input.context.runId)?.argv.includes('--chrome') === true;
            } });
        services.browser = resources.browser.tools;
        if (resources.addons) services.browser.credentialTool = browserCredentialTool({
            service: services.browser.service, readCredentialCards: resources.addons.readCredentialCards,
            custody: { ids: required.ids, integrations, addons: resources.addons.addons },
        });
        services.handleBrowserRequest = resources.browser.handleRequest;
        const reporting = bindReporting({ database: measureDb, unit: database.unit, host: pluginBackends, clock: required.clock, ids: required.ids, observer: required.observer, schedule: required.io.schedule }, { leads: forms.leads, accounts: { bindings: catalogScope.accountBindings, host: pluginBackends }, connections: campaignDb });
        services.reporting = reporting;
        services.savedReports = bindSavedReports({ library: bindOfficeLibrary({ media }), unit: database.unit, clock: required.clock, results: reporting.results });
        services.audience = bindAudience({ unit: database.unit, clock: required.clock, leads: forms.leads, contacts: identity.contacts, subjectLane,
            upload: bindAudienceUpload({ pluginBackends }) });
        const membership = observedCampaignMembership({ metrics: reporting.repo, accounts: services.accountBindings!, state: i => resources.addons?.agentPluginState(i) ?? Promise.resolve(null) });
        const halt = bindBootHalt({ ...required, unit: database.unit, services, audit, accountLocks, confirmations: resources.confirmations, integrations, pluginBackends });
        const campaignUnavailable = async () => localFailure<never>({ code: 'not_implemented', message: 'Campaign plugin host unavailable' });
        services.campaignDeployment = bindPausedCampaignDeployment({ ...required, unit: database.unit, repo: services.campaigns,
            inspect: (input, optional) => pluginBackends?.inspectCampaign(input, optional) ?? campaignUnavailable(),
            prepare: (input, optional) => pluginBackends?.prepareCampaign(input, optional) ?? campaignUnavailable(),
            definitions: input => pluginBackends?.definitions(input) ?? campaignUnavailable(),
            execute: input => pluginBackends?.executeCampaign(input) ?? campaignUnavailable(), read: input => pluginBackends?.readCampaign(input) ?? campaignUnavailable() });
        Object.assign(services, { safety: { ...services.safety, halt: halt.halt, resume: halt.safety.resumeAccount },
            accountLabel: bindAccountLabel({ bindings: catalogScope.accountBindings, host: pluginBackends, ids: required.ids }), campaignPause: halt.pause });
        const ownerSettings = bootOwnerSettings({ addons: resources.addons, unit: database.unit, timezone: config.value.timezone, ownerEmail: config.value.ownerEmail, pluginBackends });
        const alertDependencies = { unit: database.unit, clock: required.clock, ids: required.ids, confirmations: resources.confirmations, approver: services.approver!,
            accountBindings: catalogScope.accountBindings, db: campaignDb, reporting, host: pluginBackends, schedule: required.io.schedule, observer: required.observer,
            weeklyCap: { repo: services.safety, timezone: config.value.timezone }, intervalMs: required.io.alertEvaluationIntervalMs };
        const alerts = bindAlerts(alertDependencies);
        services.alerts = alerts;
        const budgetPause = bindBudgetPause({ ...alertDependencies, integrations, campaigns: services.campaigns, deployedCampaign: halt.stopTargets,
            pause: pluginBackends?.pauseCampaign, notificationFetch: required.io.budgetNotificationFetch });
        services.budgetAlerts = budgetPause;
        const organicSchedules = bindOrganicSchedules({ ...required, unit: database.unit, owner: context, media,
            definitions: input => pluginBackends?.definitions(input) ?? Promise.resolve({ ok: true as const, value: [] }),
            dispatch: input => resources.tools!.dispatch(input), operation: input => resources.tools!.operation(input) });
        services.organicSchedules = organicSchedules;
        services.postDrafts = bindPostDrafts({ unit: database.unit, clock: required.clock });
        resources.workers = createFormWorkers({ reporter: resources.trace.reporter, conversions: conversions.worker, privacy: resources.privacy.privacy, textErasure: resources.privacy.textErasure, collectMediaBlobs: media.collectMediaBlobs, organicSchedules, budgetPause, alerts, reporting, alertEmail: ownerSettings.alertEmail, unit: database.unit, forms, creative: services.creative, halt, clock: required.clock, ids: required.ids, observer: required.observer, context, schedule: required.io.schedule, jobSpan: timing.job });
        phase = phases.enter({ name: 'alert seeding' });
        await alerts.seed({ context });
        const authorize: Parameters<typeof createOmTools>[0]['authorize'] = input => input.context.principal.kind === 'owner'
                ? scopedOwnerAuthority({ context: input.context, expected: context! })
                : resources.agent!.authorize(input);
        const siteGuide = siteGuideDefinition({ invoke: input => runOmSiteGuide({ ...input, readCatalog: ({ topic }) => readSiteGuideReferences({ topic,
            unreadable: ({ id }) => required.observer.observe({ operation: 'server.site-guide.reference.' + id, outcome: 'unavailable', correlationId: context!.correlationId, traceId: context!.traceId }),
            read: async ({ path }) => (await readLocalFile({ fs: required.io.fs, path: join(required.io.projectRoot, path), maxBytes: 8192 })).toString('utf8') }),
            tools: resources.tools!, ids: required.ids, definitions, authorize }, { signal: input.signal }) });
        const connectors = composeBootConnectors({ kernel: database.kernel, context, clock: required.clock, ids: required.ids,
            observer: required.observer, origin: () => listener.origin({}) ?? null, randomToken: () => required.io.randomToken({}),
            stateRoot: config.value.stateRoot, masterHex: required.env.OM_CREDENTIAL_KEY, http: required.io.oauth,
            loadCredentialMaster: required.io.loadCredentialMaster, registryFetch: required.io.connectorRegistryFetch,
            connectorsDirectory: join(required.io.projectRoot, 'content', 'connector-servers'),
            federation: resources.addons?.federation, deliverAuthUrl: resources.frontend.connectorSignIn });
        services.connectorGrantInstaller = connectors.grantInstaller;
        connectorFederation = connectors.federation;
        resources.routines = await openBootRoutines({ reporter: resources.trace.reporter, bundled: required.io.routines, stateRoot: config.value.stateRoot,
            desktop: optional.desktop,
            fs: required.io.fs, openSqlite: required.io.openSqlite, context, unit: database.unit, runs: resources.agent.owner, clock: required.clock, ids: required.ids, observer: required.observer, timeZone: config.value.timezone, jobSpan: timing.job });
        const routines = bootRoutines({ routines: resources.routines, addons: resources.addons, reader: required.io.routines?.page, observer: required.observer });
        services.handleSchedulerRequest = routines?.handleRequest;
        const definitions: Parameters<typeof createOmTools>[0]['definitions'] = async input => {
                const connector = connectors.definitions.find(tool => tool.name === input.name);
                if (connector) return { ok: true, value: [connector] };
                if (targetsAssistantUi(input))
                    return { ok: true, value: buildUiToolDefinitions({ runtime: services.ui?.runtime ?? null, frontend: services.ui?.frontend }) };
                // Saved results require only persisted reporting data, even while discovery is in flight.
                if (input.name === savedResultsToolName) return { ok: true, value: [savedResultsDefinition({ reporting })] };
                // Stop stays available while plugin and federation discovery are in flight.
                if (input.name === runCancelToolName) return { ok: true, value: [runCancelDefinition({ ...input, services })] };
                if (services.browser && isBrowserControl(input))
                    return { ok: true, value: await browserToolDefinitions({ ...input, browser: services.browser }) };
                const base = await buildOmToolDefinitions({ ...input, workspaceClock, services: { ...services, localAccess }, siteGuide, readRunAttachmentFile: persistence.readAttachmentFile,
                    providerSettings: ownerSettings.providerSettings,
                    chartProviders: resources.addons?.listChartProviders,
                    addons: services.addons ? { addons: services.addons, integrations, observer: required.observer, verifyOAuth: resources.addons?.federation?.verifyOAuth,
                        packageFiles: services.addons.packageFiles, packages: media.packageAttachment, hasRunPackage: persistence.hasRunPackage } : undefined });
                if (!base.ok) return base;
                const value = [...base.value, ...connectors.definitions, bindAccountTool({ ...required, context: context!, repo: catalogScope.accountBindings, plugins: pluginBackends }),
                    adChoicesTool({ context: context!, ids: required.ids, plugins: pluginBackends }),
                    setupCheckTool({ repo: catalogScope.accountBindings, plugins: pluginBackends })];
                if (resources.addons) value.push(createIntegrationConnectionCard({ ids: required.ids, integrations, addons: resources.addons.addons,
                    readCredentialCards: resources.addons.readCredentialCards, frontend: resources.frontend!, surfaceExchanges }));
                if (resources.addons) {
                    const keys: Parameters<typeof createCliProviderKeyTool>[0] = { integrations, frontend: resources.frontend!, surfaceExchanges,
                        runtimeIds: input => declaredCliRuntimeIds({ ...input, addons: resources.addons }), inventory: input => resources.agent!.inventory(input) };
                    value.push(createCliProviderKeyTool(keys), createCliProviderKeyDeleteTool(keys),
                        ...credentialTools({ keys, integrations, repo: credentialRepo, probe: required.io.credentialProbe ?? probeModelCredential,
                            async provider({ context, pluginId }) {
                                const providers = await readModelProviders({ context, addons: resources.addons });
                                return providers.ok ? providers.value.find(entry => entry.id === pluginId)?.declaration : undefined;
                            } }));
                }
                return withOptionalTools({ host: value, input, observer: required.observer, trace: traceWork,
                    refreshConnectors: async () => connectorFederation?.refresh({}),
                    shipped: [
                        { operation: 'tool.catalog.calendar', source: calendar },
                        { operation: 'tool.catalog.office', source: office },
                        { operation: 'tool.catalog.routines', source: routines },
                    ],
                    installed: [
                        { operation: 'tool.catalog.backends', source: pluginBackends },
                        { operation: 'tool.catalog.federation', source: resources.addons?.federation },
                    ] });
            };
        services.tracking = bindTracking({ host: pluginBackends, accounts: services.accountBindings!, webEvents: identity.webEvents, forms: forms.forms, publicOrigin: config.value.publicOrigin });
        services.resultsProviders = bindResultsProviders({ plugins: pluginBackends, accounts: catalogScope.accountBindings });
        services.leadForms = bindLeadForms({ host: pluginBackends, manual: services.leadEntry! });
        resources.tools = createOmTools({ store: withToolUsage({ track: usage.track, store: withProjectionInvalidation({ store: createSqlToolOperationStore({ unit: database.unit, clock: required.clock }), changed: resources.frontend.projectionChanged }) }), clock: required.clock, observer: required.observer,
            confirmations: resources.confirmations, testSelfApproval, isScheduledRun: input => !!resources.routines?.isScheduledRun(input), authorize, definitions, toolFaults, trace: traceWork, watch: resources.frontend.watch, isAuthenticatedOwnerRun: resources.agent.isAuthenticatedOwnerRun });
        phase = phases.enter({ name: 'tool recovery' });
        await restoreTools({ tools: resources.tools, context });
        phase = phases.enter({ name: 'HTTP listener' });
        services.tools = resources.tools;
        services.readActivityTools = bindActivityTools({ unit: database.unit });
        if (resources.addons) services.tokenPaste = createTokenPaste({ ids: required.ids, integrations, addons: resources.addons.addons, readCredentialCards: resources.addons.readCredentialCards });
        const agent = resources.agent;
        const bootContext = context;
        const serve = withRouteFaults({ faults: toolFaults, handle: request => handleBootRequest({ request, auth, listener,
            keyStore: { integrations, runtimeIds: input => declaredCliRuntimeIds({ ...input, addons: resources.addons }), inventory: input => agent.inventory(input) }, localAccess, connectorRoutes: connectors.routes, providerSettings: ownerSettings.providerSettings, fs: required.io.fs,
            studioRoot: assets.value, studioAsset: required.io.studioAsset, context: bootContext, services, integrations, ids: required.ids, publicServices, agent, model, clock: required.clock, observer: required.observer }) });
        resources.app = createServerApp({ listener, handle: request => timing.request({ request, run: async () => serve(request) }) });
        const runtime = await startBootRuntime({ app: resources.app, listener, agent, resources, setPhase: input => { phase = phases.enter({ name: input.phase }); },
            warmCliDiscovery: () => warmCliDiscovery({ context: bootContext, db: campaignDb, cliInventory: input => agent.inventory(input) }) });
        if (!runtime.ok) { await recordFailure(); await stopResources({ resources }); return runtime; }
        const origin = runtime.value;
        // Connected analytics services load after start-up, so a slow one never delays it.
        void usage.refresh({}).then(() => usage.track({ name: 'app_started' }));
        void resources.services?.refresh();
        await syncInstalledOAuthProviders({ context, addons: resources.addons, observer: required.observer }, { providers });
        await provisionMediaShareClients({ context, integrations, clients: sharePlugins?.clients });
        phase = phases.enter({ name: 'creative recovery' });
        await recoverBootCreative({ creative: services.creative, context, observer: required.observer });
        const workersStarted = resources.workers.start({});
        if (!workersStarted.ok) { await recordFailure(); await stopResources({ resources }); return workersStarted; }
        resources.routines?.start();
        phase = phases.enter({ name: 'readiness' });
        await writeLocalEndpoint({ fs: required.io.fs, stateRoot: config.value.stateRoot, serverUrl: origin });
        if (required.io.catalogEvidence) await required.io.catalogEvidence(await projectToolCatalog({ context, definitions }));
        const studioUrl = auth.studioUrl({ origin });
        await resources.diagnosticRetention?.prepareCache();
        required.io.ready({ studioUrl });
        resources.diagnosticRetention?.start();
        resources.stopFailureNotices = bindBootFailureNotices({ ...alertDependencies, context, resources });
        resources.databaseBackup?.start();
        timing.boot({ phases: phases.finish(), steps: phases.steps() });
        observeBoot({ ...required, context, operation: 'server.boot', outcome: 'ready' });
        return { ok: true, value: { studioUrl, observability: resources.trace.port, localCrashPort: resources.trace.localPort, crashes: resources.trace.crashes, renewSignInLink: () => auth.renewLink({ origin, token: required.io.randomToken({}) }),
            stop: () => stopResources({ resources }) } };
    } catch (error) {
        await recordFailure();
        return failedBoot({ resources, context, observer: required.observer, phase, cause: error });
    }
}

function bindBootFailureNotices({ resources, ...required }: Omit<Parameters<typeof startFailureNotices>[0], 'countFailures' | 'enabled'> & {
    resources: Pick<BootResources, 'trace' | 'diagnosticRetention'>;
}) {
    const countFailures = resources.trace?.failureCounts;
    if (!countFailures) return undefined;
    return startFailureNotices({ ...required, countFailures, enabled: async () => await resources.diagnosticRetention?.failureNoticesEnabled() ?? true });
}

/** An automatically selected port can be reused when the same workspace restarts. */
function bindWorkspaceFileServices(required: { io: Pick<ServerBootIo, 'memoryFiles' | 'importFiles' | 'web'>; stateRoot: string;
    clock: ClockPort; ids: IdPort; services: OmFeatureServices; runScope: Parameters<typeof bindLocalImport>[0]['runScope'] }): void {
    const { io, stateRoot, services, runScope } = required;
    if (io.memoryFiles) services.workspaceMemory = { stateRoot, notes: createNoteStore({ validTypes: ['fact'], defaultType: 'fact' },
        { filesystem: io.memoryFiles, now: () => required.clock.now({}), ids: () => required.ids.next({}) }) };
    services.web = io.web;
    if (io.importFiles) services.readLocalImport = bindLocalImport({ stateRoot, filesystem: io.importFiles, runScope });
}

async function previousHttpPort(required: { port: number; stateRoot: string; fs: LocalFilesystem }): Promise<number | undefined> {
    if (required.port !== 0) return undefined;
    const endpoint = await readLocalEndpoint(required);
    return endpoint.ok ? Number(new URL(endpoint.value).port) : undefined;
}

/** Bind HTTP before starting runtime integrations, retaining the failure phase for diagnostics. The agent
 * process and the add-ons do not wait on each other, so they start together.
 */
export async function startBootRuntime(required: { app: LifecyclePort; listener: Pick<NodeHttpListener, 'origin'>; agent: Pick<ReturnType<typeof createLocalAgent>, 'start'>; resources: Pick<BootResources, 'addons'>; setPhase: (input: { phase: string }) => void; warmCliDiscovery?: () => Promise<unknown> }): Promise<Outcome<string>> {
    const started = await required.app.start({});
    if (!started.ok) return started;
    const origin = required.listener.origin({});
    if (!origin) return localFailure({ message: 'Local server address unavailable' });
    required.setPhase({ phase: 'add-ons' });
    // Both settle before a failure returns, so stopping never races a start still in progress.
    const [agent, addons] = await Promise.allSettled([startBootAgent({ ...required, serverUrl: origin }), startBootAddons({ resources: required.resources })]);
    if (agent.status === 'rejected') {
        required.setPhase({ phase: 'sandbox agent' });
        throw agent.reason;
    }
    if (!agent.value.ok) {
        required.setPhase({ phase: 'sandbox agent' });
        return agent.value;
    }
    if (addons.status === 'rejected') throw addons.reason;
    return addons.value.ok ? { ok: true, value: origin } : addons.value;
}

/** A CLI probe needs only the agent. It runs beside the rest of boot and never fails it. */
async function startBootAgent(required: Pick<Parameters<typeof startBootRuntime>[0], 'agent' | 'warmCliDiscovery'> & { serverUrl: string }) {
    const started = await required.agent.start({ serverUrl: required.serverUrl });
    if (started.ok) void required.warmCliDiscovery?.().catch(() => /* A user request can retry discovery after a failed warmup. */ undefined);
    return started;
}

const toolFaultSchema = z.string().max(16_384)
    .transform(value => value.split(',').map(entry => entry.trim().split(':')))
    .pipe(z.array(z.tuple([z.string().min(1).max(256).regex(/^[a-zA-Z0-9_.-]+$/), appErrorSchema.shape.code])).max(64));

function parseToolFaults({ env }: { env: Readonly<Record<string, string | undefined>> }) {
    const value = env.NODE_ENV === 'development' || env.NODE_ENV === 'test' ? env.OM_FAULT : undefined;
    if (!value) return { ok: true as const, value: undefined };
    const parsed = toolFaultSchema.safeParse(value);
    return parsed.success ? { ok: true as const, value: new Map(parsed.data) }
        : localFailure<never>({ code: 'invalid_input', message: 'OM_FAULT must use toolName:code pairs separated by commas.' });
}

/** Local environment, optional recipient and HTTPS public origin, validated before resources; never echoed. */
export function parseBootEnvironment(required: { env: Readonly<Record<string, string | undefined>> }) {
    const config = parseLocalEnvironment(required);
    if (!config.ok) return config;
    const ownerEmail = z.email().max(254).optional().safeParse(required.env.OM_OWNER_EMAIL);
    const publicOrigin = z.url({ protocol: /^https$/ }).max(2048).refine(value => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
    }).transform(value => new URL(value).origin).optional().safeParse(required.env.OM_PUBLIC_ORIGIN);
    if (!publicOrigin.success) return localFailure<never>({ code: 'invalid_input', message: 'Invalid OM_PUBLIC_ORIGIN' });
    if (!ownerEmail.success) return localFailure<never>({ code: 'invalid_input', message: 'Invalid OM_OWNER_EMAIL' });
    const faults = parseToolFaults(required);
    if (!faults.ok) return faults;
    const appDb = join(config.value.stateRoot, 'om.sqlite');
    const trace = traceConfiguration({ env: required.env, appDb });
    return trace.ok
        ? { ok: true as const, value: { ...config.value, ownerEmail: ownerEmail.data, publicOrigin: publicOrigin.data, appDb, trace: trace.value, ...(faults.value ? { toolFaults: faults.value } : {}) } }
        : trace;
}

/** Add-on-backed mail settings and alert email; mail.send rechecks the selected sender inside reserve. */
export function bootOwnerSettings(required: { addons: BootResources['addons']; unit: ProviderReaders['unit']; timezone: string; ownerEmail?: string; pluginBackends?: ReturnType<typeof bindAgentPluginBackends> }) {
    if (!required.addons) return { providerSettings: undefined, alertEmail: undefined };
    const { addons, agentPluginState, discoverAgentPlugins } = required.addons;
    return { providerSettings: { unit: required.unit, addons, agentPluginState, discoverAgentPlugins },
        alertEmail: { agentPluginState, timezone: required.timezone, ownerEmail: required.ownerEmail,
            mail: { send: ({ context, pluginId, connectionId, idempotencyKey, message, reserve }: Parameters<AlertMailPort['send']>[0]) => required.pluginBackends
                ? required.pluginBackends.mail({ context, pluginId, request: { connectionId, idempotencyKey, message,
                    reserve: async () => {
                        const sender = await resolveAlertSender({ context, unit: required.unit, agentPluginState });
                        return sender.ok && sender.value?.pluginId === pluginId && sender.value.connectionId === connectionId
                            ? reserve() : localFailure<never>({ code: 'forbidden', message: 'Alert sender changed' });
                    } } })
                : Promise.resolve({ ok: false as const, retryable: false, errorCode: 'not_implemented', message: 'Alert email sender not bound' }) } } };
}

/** Boot admission stays closed until all operation recovery transitions have persisted. */
async function restoreTools(required: { tools: OmTools; context: CallContext }): Promise<void> {
    const restored = await required.tools.restore({ context: required.context });
    if (!restored.ok) throw new Error('Tool operation recovery unavailable');
}

/** Add-ons are optional when the boot IO supplies no add-on effects. */
async function startBootAddons(required: { resources: BootResources }): Promise<Outcome<unknown>> {
    return (await required.resources.addons?.start({ deferSessions: true })) ?? { ok: true, value: undefined };
}

/** Before ordinary sinks exist, save only fixed phase names and times in the local store. */
async function recordEarlyBoot(required: Omit<Parameters<typeof bindSqliteTrace>[0], 'ownerToken' | 'sessionTokens'> & {
    observer: ObserverPort; ids: IdPort; input: Parameters<ReturnType<typeof createTiming>['boot']>[0];
}): Promise<void> {
    try {
        const id = required.ids.next({});
        required.observer.observe({ operation: 'server.boot', outcome: 'failed', correlationId: id, traceId: id,
            vendorMessage: required.input.phases.at(-1)?.name });
    } catch { /* Failure reporting cannot replace the boot failure. */ }
    try {
        const trace = await bindSqliteTrace({ ...required, ownerToken: '', sessionTokens: [] });
        if (!trace) return;
        try { createTiming({ ...trace, port: trace.local.port }).boot(required.input); }
        finally { await trace.dispose(); }
    } catch { /* The trace store can be the failed phase; this must not replace the boot failure. */ }
}

async function failedBoot(required: { resources: BootResources; context?: CallContext; observer: ObserverPort; phase: string; cause?: unknown }): Promise<Outcome<never>> {
    const { trace } = required.resources;
    // Before the stop below, which closes the store and writes what is queued.
    if (trace) keepError({ port: trace.port, operation: 'server.boot', error: required.cause }, { label: required.phase });
    await stopResources(required);
    if (required.context) observeBoot({ observer: required.observer, context: required.context, operation: 'server.boot', outcome: 'failed' });
    if (isNewerDatabase({ cause: required.cause })) return localFailure({ message: newerDatabaseMessage });
    const cause = required.cause === undefined ? '' : ` (${bootFailureCause({ cause: required.cause })})`;
    return localFailure({ message: `Local server startup failed during ${required.phase}${cause}` });
}

/** The thrown error folded onto one line, so a boot that fails on another machine says why, not only where.
 * Folding, not the first line: a ZodError's message is a multi-line JSON issue list whose first line is only "[". */
export function bootFailureCause(required: { cause: unknown }): string {
    const text = required.cause instanceof Error ? `${required.cause.name}: ${required.cause.message}` : String(required.cause);
    return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Sole composition binding for credential storage, crypto, locks and operations on the owned SQLite handle.
 * OAuth adapters are lazy until the listener has its exact loopback redirect. Key reads are injected;
 * Custom exchanges recheck server plugin admission for each request; missing lifecycle state denies egress.
 * importing/constructing integrations opens no file, listener, database or vendor connection.
 * @example const integrations = bindServerIntegrations({ db, clock, ids, observer, io, stateRoot });
 * @complexity O(1) construction; bounded repository/crypto work belongs to the supplied adapters.
 */
export function bindServerIntegrations(required: {
    db: CampaignSqlPort; clock: ClockPort; ids: IdPort; observer: ObserverPort; io: ServerBootIo; stateRoot: string; masterHex?: string;
    credentialRepo?: IntegrationDependencies['repo'];
    connected?: IntegrationDependencies['connected'];
    connectionChanged?: IntegrationDependencies['connectionChanged'];
    providers?: ReadonlyMap<string, IntegrationOAuthProvider> & Partial<Pick<OAuthProviderRegistry, 'generation' | 'syncing'>>; redirectUri?: () => string | null;
    agentPluginState?: NonNullable<ReturnType<typeof bindBootAddons>>['agentPluginState'];
    readCredentialCards?: IntegrationDependencies['readCredentialCards']; readCredentialAsset?: IntegrationDependencies['readCredentialAsset'];
}): Integrations {
    const configuration: KeyringConfiguration = { hkdfSalt: 'io.github.ainsep.openmarketing.credentials.v1',
        envVarName: 'OM_CREDENTIAL_KEY', keyFilePath: join(required.stateRoot, 'credentials.key') };
    const keyring = createCredentialKeyring({ loadMaster: async input => {
        if (!required.io.loadCredentialMaster) return localFailure({ message: 'Credential key loader unavailable' });
        return required.io.loadCredentialMaster({ ...input, masterHex: required.masterHex });
    } });
    const sealer = createAesGcmSecretSealer({ keyring, configuration, randomBytes: ({ size }) => {
        const hex = z.string().regex(/^[a-f0-9]{64}$/).parse(required.io.randomToken({}));
        return new Uint8Array(Buffer.from(hex, 'hex').subarray(0, size));
    } });
    const locks = createMemoryCredentialLock({});
    const repo = required.credentialRepo ?? createSqlCredentialRepo({ db: required.db, clock: required.clock });
    const audit = createSqlCredentialAudit({ db: required.db, ids: required.ids, clock: required.clock });
    const providers: NonNullable<typeof required.providers> = required.providers ?? new Map<string, IntegrationOAuthProvider>();
    const randomBytesFn = ({ byteLength }: { byteLength: number }) => new Uint8Array(Buffer.from(z.string().regex(/^[a-f0-9]{64}$/).parse(required.io.randomToken({})), 'hex').subarray(0, byteLength));
    const boundConnections: OAuthPendingConnections = { entries: new Map(), inFlight: 0 };
    const pending = Object.assign(createPendingAuthorizationStore({ clock: { nowMs: () => required.clock.now({}) }, randomBytesFn }),
        { boundConnections });
    const http = required.io.oauth;
    const dependencies = http ? { ...http, providers, clock: required.clock, sealer, observer: required.observer } : undefined;
    const broker: CredentialBrokerPort = createCredentialBroker({ repo, sealer, locks, audit, refresh: dependencies ? { refresh: (input, options) =>
        createJiniCredentialRefresh({ ...dependencies, refreshStorage: { repo, leases: locks }, clientCredentials: { repo, broker } }).refresh(input, options) } : undefined });
    let oauth: { generation: number; client: OAuthClientPort } | undefined;
    const service = createCredentialService({ repo, sealer, keyring, locks, audit, clock: required.clock,
        challengeRules: ({ pluginId }) => {
            const metadata = providers.get(pluginId);
            if (!metadata || !('exchange' in metadata)) return undefined;
            return oauthChallengeRules({ providers: new Map([[pluginId, metadata]]) }).get(pluginId);
        },
        oauth: {
            async begin(input, options) {
                const redirect = required.redirectUri?.();
                if (!dependencies || !redirect || !providers.has(input.request.pluginId)) return localFailure({ message: 'OAuth configuration unavailable' });
                const generation = providers.generation ?? 0;
                if (oauth?.generation !== generation) oauth = { generation, client: buildClient({ dependencies, redirect }) };
                return oauth.client.begin(input, options);
            },
            async complete(input, options) { return oauth ? oauth.client.complete(input, options) : localFailure({ code: 'expired', message: 'Sign-in expired' }); },
        } });
    return createIntegrations({ connected: required.connected, connectionChanged: required.connectionChanged, repo, sealer, locks, audit, broker, service, db: required.db, observer: required.observer, redirectUri: required.redirectUri, oauthProviders: providers,
        readCredentialCards: required.readCredentialCards, readCredentialAsset: required.readCredentialAsset });

    function buildClient(input: { dependencies: NonNullable<typeof dependencies>; redirect: string }): OAuthClientPort {
        // Keep the descriptor identities for this generation, including in-flight starts.
        const snapshot = new Map(providers);
        return createJiniOAuthClient({ ...input.dependencies, providers: snapshot, clientCredentials: { repo, broker }, pending,
            randomBytesFn, ids: required.ids, allowedReturnUris: [input.redirect], challengeRules: oauthChallengeRules({ providers: snapshot }),
            allowedAuthorizationOrigins: [...snapshot.values()].map(value => new URL(value.provider.authorizationEndpoint).origin),
            bindings: ({ standard }) => {
                const bindings = createVendorOAuthBindings({ locks, standard, providers: snapshot, repo, broker, sealer, readCredentialCards: required.readCredentialCards,
                    pending, randomBytesFn, clock: required.clock, http: input.dependencies, observer: required.observer,
                    agentPluginState: required.agentPluginState, loadModule: required.io.agentPlugins?.loadModule, moduleDigest: required.io.agentPlugins?.moduleDigest,
                    deadline: { create({ timeoutMs }) {
                        const controller = new AbortController();
                        const dispose = required.io.schedule({ callback: () => controller.abort(), delayMs: timeoutMs });
                        return { signal: controller.signal, dispose };
                    } } });
                return { ...bindings, async exchange(grant, options) {
                    while (providers.syncing) await providers.syncing;
                    const { pluginId } = grant.request;
                    if (providers.get(pluginId) !== snapshot.get(pluginId)) return localFailure({ code: 'expired', message: 'Sign-in expired' });
                    return bindings.exchange(grant, options);
                } };
            },
            clientDisplayName: 'Open Marketing', softwareId: 'io.github.ainsep.openmarketing' });
    }
}

type OAuthProviderRegistry = Map<string, IntegrationOAuthProvider> & { generation: number; syncing?: Promise<void> };
type OAuthAddonReader = { addons: Pick<Addons, 'list'>; readOAuthMetadata: ReturnType<typeof bindServerAddons>['readOAuthMetadata'] };

/** Reconcile one committed catalog change. Preserve identity while its OAuth descriptor is equal. */
function syncOAuthProvider(required: Parameters<SyncAddonOAuth>[0] & {
    providers: OAuthProviderRegistry; addons?: OAuthAddonReader; observer: ObserverPort;
}): Promise<void> {
    const { providers, pluginId, addons } = required;
    // A callback arriving during the installed-file read waits for reconciliation before exchange.
    const syncing = Promise.resolve(providers.syncing).then(async () => {
        const provider = addons && !required.removed ? await readOAuthProvider({ ...required, addons }) : undefined;
        if (isDeepStrictEqual(providers.get(pluginId), provider)) return;
        if (provider) providers.set(pluginId, provider);
        else providers.delete(pluginId);
        providers.generation++;
    });
    providers.syncing = syncing;
    return syncing.finally(() => { if (providers.syncing === syncing) delete providers.syncing; });
}

/** Walk installed catalog rows at boot, using the same reconciliation as add-on mutations.
 * @complexity <=1000 rows; each reader walks installed packages, O(rows × installed) boot work.
 * Metadata is bounded to 16 KiB per row; retained space is O(valid providers), no vendor calls.
 */
async function syncInstalledOAuthProviders(required: { context: CallContext; observer: ObserverPort; addons?: OAuthAddonReader },
    optional?: { providers: OAuthProviderRegistry }): Promise<ReadonlyMap<string, IntegrationOAuthProvider>> {
    const providers = optional?.providers ?? Object.assign(new Map<string, IntegrationOAuthProvider>(), { generation: 0 });
    const addons = required.addons;
    if (!addons) return providers;
    const catalog = await readAddonCatalog({ context: required.context, addons: addons.addons, kind: 'agent-plugin' });
    if (!catalog.ok) {
        observeBoot({ ...required, operation: 'server.boot.oauth', outcome: 'invalid' });
        return providers;
    }
    for (const row of catalog.value) await syncOAuthProvider({ ...required, providers, pluginId: row.id });
    return providers;
}

// Keep the isolated discovery fixture's existing import.
export { syncInstalledOAuthProviders as loadOAuthProviders };

/** Isolate tainted metadata/read failures to one installed package; never log its file text.
 * @complexity One bounded installed read and <=16 KiB JSON parse; absent metadata skips quietly.
 */
async function readOAuthProvider(required: { context: CallContext; observer: ObserverPort; pluginId: string;
    addons: OAuthAddonReader;
}): Promise<IntegrationOAuthProvider | undefined> {
    try {
        const raw = await required.addons.readOAuthMetadata({ context: required.context, pluginId: required.pluginId });
        if (!raw.ok) throw new Error('OAuth metadata unavailable');
        if (raw.value === null) return undefined;
        const parsed = oauthMetadataSchema.safeParse(JSON.parse(raw.value));
        if (!parsed.success || parsed.data.provider.providerId !== required.pluginId) throw new Error('Invalid OAuth metadata');
        return parsed.data;
    } catch (error) {
        observeBoot({ ...required, operation: 'server.boot.oauth', outcome: 'invalid', cause: { error } });
        return undefined;
    }
}

/** Bind the selected run's settings to the server-only sealed connection resolver.
 * @example bindModelCredentials({ integrations, persistence, addons });
 * @complexity One scoped context read, one selected-plugin read, a scoped catalog lookup and credential access.
 */
export function bindModelCredentials(required: { directory?: ModelDirectory; integrations: Pick<Integrations, 'access'>; persistence: Pick<AssistantRuns, 'context'>; addons?: Parameters<typeof readModelProviders>[0]['addons'] }): ModelCredentials {
 return { async resolveProviderKey({ grant, signal }) {
  const current = await required.persistence.context({ grant });
  if (!current.ok) return current;
  if (!('settings' in current.value) || current.value.settings.mode !== 'model') return localFailure({ code: 'forbidden', message: 'Model configuration unavailable' });
  const settings = current.value.settings;
  const context: CallContext = { scope: grant.scope, principal: { kind: 'service', serviceId: modelBrokerServiceId }, runId: grant.runId, correlationId: grant.grantId, traceId: grant.grantId };
  if (!settings.connectionId || !settings.provider) return localFailure({ code: 'forbidden', message: 'Run credential was not frozen' });
  const provider = settings.provider;
  const state = await required.addons?.agentPluginState({ context, pluginId: provider });
  if (!state?.enabled) return localFailure({ code: 'forbidden', message: 'Model provider unavailable' });
  const declaration = modelProviderSchema.safeParse(state.metadata.modelProvider);
  if (!declaration.success) return localFailure({ code: 'forbidden', message: 'Model declaration unavailable' });
  const resolved = declaration.data;
  if (!resolved.models.length) {
   const models = await required.directory?.read({ context, pluginId: provider, connectionId: settings.connectionId, declaration: resolved });
   resolved.models = retainSelection({ declaration: { ...resolved, models: models ?? [] }, saved: settings }).models;
  }
  const selection = selectedModel({ settings, providers: [{ id: provider, declaration: resolved }] });
  if (!selection.ok) return selection;
  const secret = await required.integrations.access({ context, pluginId: provider, connectionId: settings.connectionId }, { signal });
  if (!secret.ok) return secret;
  return { ok: true, value: { apiKey: secret.value.accessToken, settings, declaration: declaration.data, requireReconnect: secret.value.requireReconnect } };
 } };
}
/** Host-only provider I/O. Broker fixes the URL and rechecks run authority before every request. */
function createModelUpstream(required: { fetch: typeof fetch }): ModelUpstream {
 return { send: input => required.fetch(input.url, { method: 'POST', headers: input.headers, body: input.body, signal: input.signal, redirect: input.redirect }),
  deadline({ timeoutMs }) { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
   return { signal: controller.signal, dispose: () => clearTimeout(timer) }; } };
}

function bindAudienceUpload({ pluginBackends }: { pluginBackends?: ReturnType<typeof bindAgentPluginBackends> }) {
    return pluginBackends && { addMember: pluginBackends.addAudienceMember };
}

/** Local boot supports production plugin capabilities under dispatcher policy.
 * Missing host effects leave vendor definitions absent, without constructing services. */
function bindBootPluginBackends(required: { readOnly: boolean; desktop?: DesktopChannel; io: ServerBootIo; addons: ReturnType<typeof bindBootAddons>; services: OwnerServices & OmFeatureServices;
    policyForTransaction: NonNullable<Parameters<typeof bindAgentPluginBackends>[0]['policyForTransaction']>;
    integrations: Integrations; unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort; accountLocks: AccountDispatchLockPort; confirmations: ConfirmationExchangePort; subjectLane: ReturnType<typeof createSubjectLane> }
    & Pick<Parameters<typeof bindAgentPluginBackends>[0], 'publicOrigin' | 'accountList' | 'trace'>): ReturnType<typeof bindAgentPluginBackends> | undefined {
    if (!required.io.agentPlugins || !required.addons || !required.services.accountBindings) return undefined;
    const egressLane = createEgressLane({ clock: required.clock, wait: required.io.agentPlugins.wait });
    const activationHost = servingCampaignActivationHost({ mode: required.desktop ? 'desktop' : 'self_hosted', drafts: required.services.campaigns, repo: required.services.safety,
        accounts: required.services.accountBindings, ids: required.ids, audit: catalogAuditPort({ audit: bindCatalogAudit(required) }) });
    return bindAgentPluginBackends({ crmContacts: required.services.contacts, trace: required.trace, audience: () => required.services.audience, egressLane, ...required.io.agentPlugins, projectRoot: required.io.projectRoot, clock: required.clock, observer: required.observer,
        unit: required.unit, policyForTransaction: required.policyForTransaction, subjectLane: required.subjectLane, publicOrigin: required.publicOrigin, accountList: required.accountList,
        addons: required.addons.addons, state: required.addons.agentPluginState, discoverAgentPlugins: required.addons.discoverAgentPlugins,
        integrations: required.integrations, accounts: required.services.accountBindings, safetyRepo: required.services.safety,
        jobs: bindAgentPluginJobs(required), media: required.services.media, mode: required.readOnly ? 'read_only' : 'production', activationHost,
        messaging: required.services.contacts && required.services.paidSending ? { contacts: required.services.contacts,
            policy: required.policyForTransaction({ unit: required.unit }), paidSending: required.services.paidSending } : undefined, accountLocks: required.accountLocks, confirmations: required.confirmations });
}

/** The local host commits halt through SafetyService under the same vendor-write barrier.
 * Deployed campaign evidence names the exact remote campaigns; an installed stop capability
 * pauses them, and the plugin read must confirm each entity before its permit. */
function bindBootHalt(required: { services: OwnerServices; audit: Parameters<typeof catalogAuditPort>[0]['audit'];
    unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort; accountLocks: AccountDispatchLockPort;
    confirmations: ConfirmationExchangePort; integrations: Integrations; pluginBackends?: ReturnType<typeof bindAgentPluginBackends> }) {
    const unavailable = async () => localFailure<never>({ code: 'forbidden', message: 'Verified vendor authority is unavailable in local mode' });
    const resolve = campaignEffectResolver({ definitions: input => required.pluginBackends?.definitions(input) ?? unavailable() });
    const ports = haltTargetPorts(required);
    const safety = createSafetyService({ repo: required.services.safety, confirmations: required.confirmations,
        accountLocks: required.accountLocks, clock: required.clock, ids: required.ids, audit: catalogAuditPort(required),
        policy: pausedCampaignPolicy, effects: { resolve, verifyGenerationQuote: unavailable,
            verifyHaltStop: input => required.pluginBackends
                ? verifyHaltTarget({ ...ports, context: haltCallContext({ context: input.context }), request: input.request })
                : unavailable() },
        platformLimits: { get: unavailable } }, { observer: required.observer, haltServiceId: 'om-halt-worker', permitTtlMs: 120000 });
    const jobs = bindAgentPluginJobs(required);
    return { ...bindAgentPluginHaltJobs({ ...required, safety,
        targets: input => required.pluginBackends ? buildHaltTargets({ ...ports, ...input }) : Promise.resolve({ ok: true, value: [] }),
        stop: input => required.pluginBackends?.haltStop(input) ?? unavailable() }), safety, stopTargets: jobs.campaignStopTargets,
        // A hand pause reuses the same deployment evidence and connection list as the halt targets.
        pause: (input: { context: CallContext; campaignId: string; operationId: string }, optional?: CallOptions) => pauseSentCampaign({ ...input,
            listConnections: ports.listConnections, deployedCampaign: (read, options) => jobs.campaignStopTargets({ context: read.context, campaignId: read.campaignId }, options),
            pause: (call, options) => required.pluginBackends?.pauseCampaign(call, options) ?? unavailable() }, optional) };
}

/** Bind existing services to the halt-target ports; no new store or vendor call is introduced. */
function haltTargetPorts(required: { services: OwnerServices; unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort;
    integrations: Integrations; pluginBackends?: ReturnType<typeof bindAgentPluginBackends> }): HaltTargetPorts {
    const jobs = bindAgentPluginJobs(required);
    const unavailable = async () => localFailure<never>({ code: 'forbidden', message: 'Verified vendor authority is unavailable in local mode' });
    return {
        async listConnections({ context }) {
            const items: { connectionId: string; pluginId: string }[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < 10; page++) {
                const listed = await required.integrations.list({ context, query: { limit: 100, ...(cursor ? { cursor } : {}) } });
                if (!listed.ok) return listed;
                items.push(...listed.value.items.map(row => ({ connectionId: row.connectionId, pluginId: row.pluginId })));
                if (!listed.value.cursor) return { ok: true, value: items };
                cursor = listed.value.cursor;
            }
            return localFailure({ code: 'limit_exceeded', message: 'Connection list exceeds the stop bound' });
        },
        definitions: input => required.pluginBackends?.definitions(input) ?? Promise.resolve({ ok: true, value: [] }),
        deployedCampaigns: input => jobs.campaignStopTargets(input),
        readCampaigns: ({ context, pluginId, connection, campaignIds }) => required.pluginBackends?.invokeCapability({ context, pluginId,
            capabilityId: 'campaign.status.v1', connection, input: { vendorCampaignIds: [...campaignIds] } })
            ?? unavailable(),
        ids: required.ids,
    };
}

/** The worker authenticates as a service; target ports still receive ordinary trace propagation. */
function haltCallContext({ context }: { context: ServiceContext }): CallContext {
    return { scope: context.scope, principal: { kind: 'service', serviceId: context.serviceId },
        correlationId: context.correlationId, traceId: context.traceId };
}

/** Hosts without native federation I/O fail explicitly; no fake session activation. */
function unavailableAddonSessions(): ExternalMcpSessions {
    return { async reload() { throw new Error('Federation binding unavailable'); }, async close() { /* No session was acquired. */ } };
}

/** Bind D2 only when executable composition supplies native effects and safe YAML.
 * Test/server shell hosts without these adapters retain explicit unavailable owner routes.
 * @complexity O(1) construction; start/dispose remain owned by bootResources.
 */
function bindBootAddons(required: { env: Readonly<Record<string, string | undefined>>; io: ServerBootIo; context: CallContext; db: CampaignSqlPort; unit: UnitOfWork; stateRoot: string; clock: ClockPort; ids: IdPort;
    observer: ObserverPort; integrations: Integrations; oauthOverlay?: ReadonlyMap<string, unknown>; syncOAuthProvider: SyncAddonOAuth;
    readWorkspaceDocument?: WorkspaceDocumentReader; generation?(): FederationGenerationHost | undefined; hosted?(): ReturnType<typeof composeBootConnectors>['federation']; changed(input: { context: CallContext; pluginId: string }): void; timeStep: TimeBootStep }): (ReturnType<typeof bindServerAddons> & { federation?: ReturnType<typeof bindAddonFederationSessions> }) | undefined {
    if (!required.io.addonEffects || !required.io.addonYaml) return undefined;
    let binding: ReturnType<typeof bindServerAddons>;
    const federation = required.io.addonFederation
        ? bindAddonFederationSessions({ context: required.context, effects: required.io.addonFederation, integrations: required.integrations, observer: required.observer,
            pluginState: input => binding.agentPluginState(input), generation: required.generation, hosted: required.hosted, hostedExchange: required.io.connectorFederationExchange, readWorkspaceDocument: required.readWorkspaceDocument,
            jobs: bindAgentPluginJobs({ unit: required.unit, clock: required.clock, ids: required.ids, observer: required.observer }) }) : undefined;
    const audit = bindCatalogAudit(required);
    binding = bindServerAddons({ ...required,
        spreadsheetSqlEngine: required.env.SPREADSHEET_SQL_ENGINE === 'duckdb' ? 'duckdb' : undefined,
        projectRoot: required.io.projectRoot,
        readChoices: readSqlAddonChoices(required),
        effects: required.io.addonEffects({ clock: required.clock, ids: required.ids }), yamlReader: required.io.addonYaml,
        sessions: federation ?? unavailableAddonSessions(), federationCatalogFailed: federation?.catalogFailed,
        audit: { async record(input) {
            const digest = digestArguments({ arguments: { operation: input.operation, pluginId: input.pluginId } });
            if (!digest.ok) return digest;
            const recorded = await audit.record({ context: input.context, entry: { operationId: input.operationId,
                kind: input.operation.endsWith('.requested') ? 'intent' : 'outcome', argumentsDigest: digest.value, references: [input.pluginId] } });
            return recorded.ok ? { ok: true, value: undefined } : recorded;
        } },
        runningJobs: input => countAddonJobs({ ...required, ...input }) });
    return { ...binding, federation };
}

/** Lazy agent binding avoids a construction cycle between conversation persistence and supervision. */
function agentCliInventory(required: { agent?: ReturnType<typeof createLocalAgent>; refresh?: boolean; providerEnv?: Record<string, string[]>; preferredRuntimeId?: string }): Promise<import('@open-marketing/contracts').Outcome<import('@open-marketing/contracts').CliInventory>> {
 const { refresh, providerEnv, preferredRuntimeId } = required;
 return required.agent?.inventory({ refresh, providerEnv, preferredRuntimeId }) ?? Promise.resolve(localFailure({ message: 'Local CLI inventory unavailable.' }));
}

/** Activate through the existing lifecycle, which reloads all of this plugin's MCP bindings. */
async function enableConnectedPlugin(required: { context: CallContext; pluginId: string; addons?: NonNullable<ReturnType<typeof bindBootAddons>>['addons'] }): Promise<Outcome<unknown>> {
    if (!required.addons) return localFailure({ message: 'Add-ons unavailable' });
    return required.addons.setEnabled({ context: required.context, request: { kind: 'agent-plugin', id: required.pluginId, enabled: true } });
}

/** The Electron main pid the desktop host passes to the server it spawns; absent in web mode. */
export function desktopPid({ env }: { env: Readonly<Record<string, string | undefined>> }): number | null {
    const pid = Number(env.OM_DESKTOP_PID);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
}

interface BundledOffice { readonly page: Omit<PluginPageReader, 'findVerdict'>; readonly openCapture?: ReturnType<typeof openChromeCapture> }
/** Bind Jini Office when serve.ts supplies it. Like the Calendar, its tools, page and commands appear
 * only while the add-on is on and the add-on catalog trusts the bundled package.
 * @complexity O(slide tools) once at boot; one trusted-package lookup per catalog or page request. */
function bootOffice(required: { office?: BundledOffice; addons: BootResources['addons']; native: Database.Database; database: ReturnType<typeof bindServerDatabase>; ids: IdPort; clock: ClockPort; media: ReturnType<typeof bindCatalogMedia>; observer: ObserverPort }) {
    const { addons, office: bundled } = required;
    if (!bundled || !addons) return undefined;
    const openCapture = bundled.openCapture ?? openChromeCapture({ env: process.env, platform: process.platform });
    const office = bindOffice({ db: required.native, unit: required.database.unit, ids: required.ids, files: bindOfficeFiles({ media: required.media, openCapture }) });
    const documents = bindOfficeDocuments({ ...required.database, ids: required.ids }, { clock: required.clock });
    const documentTools = officeDocumentTools({ documents, files: bindOfficeDocumentFiles({ media: required.media, env: process.env, platform: process.platform }) });
    const library = bindOfficeLibrary(required);
    const sheets = bindOfficeSheets(required.database, { clock: required.clock });
    const sheetTools = officeSheetTools({ sheets, library, ids: required.ids });
    const listLibrary = listOfficeLibrary(required);
    const pdfLibrary = { ...library, listPdfs: (input: { context: CallContext; cursor?: string }) => listLibrary({ ...input, pattern: /\.pdf$/iu }) };
    const pdfTools = officePdfTools({ library: pdfLibrary });
    const pdfReads = bindOfficePdfReads({ library: pdfLibrary });
    const findVerdict = (input: { context: CallContext }) => addons.findTrustedPage({ context: input.context, pluginId: officePluginId });
    const page = createPluginPage({ reader: { ...bundled.page, findVerdict }, entryPath: officeEntryPath, assetPrefix: officeAssetPrefix });
    return {
        definitions: async (input: { context: CallContext }) => ({ ok: true as const, value: await findVerdict(input)
            ? [...office.definitions, ...documentTools, ...sheetTools, ...pdfTools] : [] }),
        handleRequest: (input: { request: HttpRequest; context: CallContext }) => handleOfficePageRequest({ ...input, page, findVerdict, run: command => runOfficeCommand({ command, office, documents, sheets, pdfReads, listLibrary }), observer: required.observer }),
    };
}

/** No scheduler unless serve.ts supplies the bundled plugin. */
async function openBootRoutines({ bundled, desktop, ...input }: Omit<Parameters<typeof openRoutines>[0], 'plugin' | 'notify'> & { bundled: ServerBootIo['routines']; desktop?: DesktopChannel }) {
    return bundled && openRoutines({ ...input, plugin: bundled.plugin, notify: desktop && desktopReminderNotices({ channel: desktop }) });
}

/** The scheduler's tools and page show only while the add-on catalog trusts the bundled package; saved schedules still fire.
 * @complexity Page and catalog requests reuse one trusted-package lookup until a package changes. */
function bootRoutines(required: { routines: BootResources['routines']; addons: BootResources['addons']; reader: Omit<SchedulerPageReader, 'findVerdict'> | undefined; observer: ObserverPort }) {
    const { routines, addons, reader } = required;
    if (!routines || !addons) return undefined;
    const pluginId = schedulerPluginId;
    if (!routines.tools.ok) addons.checkCatalog({ pluginId, ready: () => false });
    const findVerdict = (input: { context: CallContext }) => addons.findTrustedPage({ context: input.context, pluginId });
    const page = reader && createSchedulerPage({ reader: { ...reader, findVerdict } });
    return {
        definitions: async (input: { context: CallContext }) => await findVerdict(input) ? routines.tools : { ok: true as const, value: [] },
        handleRequest: page ? (input: { request: HttpRequest; context: CallContext }) => handleSchedulerPageRequest({ ...input, page, observer: required.observer }) : undefined,
    };
}

/** Bind the Jini Calendar when serve.ts supplies it: its tools join the catalog as an extra definition
 * source with its own failure status.
 * Tools and page appear only while the add-on catalog trusts the bundled Calendar package (switched on,
 * active, shipped digest), so turning the add-on off removes both on the next request.
 * @complexity O(calendar tools) once at boot; page and catalog requests reuse one trusted-package lookup. */
function bootCalendar(required: { calendar: ServerBootIo['calendar']; addons: BootResources['addons']; native: Database.Database; unit: UnitOfWork; timeZone: string; observer: ObserverPort }) {
    const addons = required.addons;
    if (!required.calendar || !addons) return undefined;
    const bind = () => bindCalendarTools({ plugin: required.calendar!.plugin, db: required.native, unit: required.unit, timeZone: required.timeZone });
    let tools = bind();
    const readTools = () => {
        if (!tools.ok) tools = bind();
        return tools;
    };
    const pluginId = calendarPluginId;
    addons.checkCatalog({ pluginId, ready: () => readTools().ok });
    const findVerdict = (input: { context: CallContext }) => addons.findTrustedPage({ context: input.context, pluginId });
    const reader = required.calendar.page;
    const page = reader ? createCalendarPage({ reader: { ...reader, findVerdict }, timeZone: required.timeZone }) : undefined;
    return {
        definitions: async (input: { context: CallContext }) => await findVerdict(input) ? readTools() : { ok: true as const, value: [] },
        handleRequest: page ? (input: { request: HttpRequest; context: CallContext }) => handleCalendarPageRequest({ ...input, calendar: page, observer: required.observer }) : undefined,
    };
}

function runOfficeCommand({ command, office, documents, sheets, pdfReads, listLibrary }: { command: Parameters<ReturnType<typeof bindOffice>['run']>[0];
    office: ReturnType<typeof bindOffice>; documents: ReturnType<typeof bindOfficeDocuments>; sheets: ReturnType<typeof bindOfficeSheets>; pdfReads: ReturnType<typeof bindOfficePdfReads>; listLibrary: ReturnType<typeof listOfficeLibrary> }) {
    if (command.id.startsWith('doc.')) return readOfficeDocument({ documents, command });
    if (command.id.startsWith('sheet.')) return readOfficeSheet({ sheets, command });
    if (command.id.startsWith('pdf.')) return pdfReads(command);
    if (command.id === 'office.library') return readOfficeLibrary({ context: command.context, value: command.value, listLibrary });
    return office.run(command);
}
