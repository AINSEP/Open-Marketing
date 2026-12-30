export { canonicalJson } from "@jini-ai/core/records";
/** Pure OM protocol/value public API. */
export { studioContributionsSchema, type StudioContribution } from './studio-contributions.js';
export { voiceAvailabilityPath, voiceTranscribePath, voiceMaxSeconds, voiceMaxSamplesBase64, voiceMaxBodyBytes, voiceFailureKindSchema, voiceAvailabilityQuerySchema, voiceAvailabilitySchema, voiceTranscribeSchema, voiceTranscriptSchema } from './voice/index.js';
export type { VoiceFailureKind, VoiceAvailability, VoiceTranscript } from './voice/index.js';
export { memoryPath, memoryMetricSchema, memoryMetricsSchema, memoryProcessSchema, memoryGroupSchema, memorySnapshotSchema } from './diagnostics/index.js';
export type { MemoryMetrics, MemoryProcess, MemoryGroup, MemorySnapshot } from './diagnostics/index.js';
export { captureEventSchema, recentEventsSchema } from './telemetry/index.js';
export type { CaptureEvent, RecentEvents } from './telemetry/index.js';
export { productEventRules, productUsageSettingsSchema, usageSharingPath } from './telemetry/product-events.js';
export type { AssistantRunSurface, ProductEventName, ProductUsageEvent, ProductUsageSettings } from './telemetry/product-events.js';
export { runGrantMetadataSchema, startRunSchema, cancelRunSchema, eventCursorSchema, runEventSchema, eventSubscriptionSchema, watchCapability, watchMessageSchema } from "./agent/index.js";
export { agentActionApprovalName, agentActionApprovalSchema } from "./agent/index.js";
export type { AgentActionApproval } from "./agent/index.js";
export type { RunGrantMetadata, ServiceControlCredential, StartRunRequest, CancelRunRequest, RunEvent, EventSubscription, RunReceipt, CancellationReceipt, WatchMessage } from "./agent/index.js";
export { navigationTargetSchema, studioPageToolIds, navigationActionSchema, navigationResultSchema, approvalChoiceSchema, approvalReviewCopySchema, confirmationCardSchema, approvalResponseSchema, mcpRequestSchema, chatToolStepSchema, chatMessageSchema, chatFailureSchema } from "./api/index.js";
export type { NavigationTarget, NavigationAction, NavigationResult, ConfirmationCard, ApprovalResponse, ChatMessage, ChatToolStep, ChatFailure } from "./api/index.js";
export { effectCategorySchema, moneyExposureSchema, dailyLimitRequirementSchema, effectEnvelopeSchema, capabilityEnvelopeSchema, generationCostQuoteSchema, generationAllowanceSettingsSchema, paidSendingAllowanceSchema, DEFAULT_GENERATION_ALLOWANCE, generationApprovalRequirementSchema, haltStopRequestSchema, measurementGrantSchema } from "./capabilities/index.js";
export type { EffectCategory, MoneyExposure, DailyLimitRequirement, EffectEnvelope, CapabilityEnvelope, GenerationCostQuote, GenerationAllowanceSettings, PaidSendingAllowance, GenerationApprovalRequirement, HaltStopRequest, HaltStopPermit, MeasurementGrant } from "./capabilities/index.js";
export { idSchema, epochSchema, digestSchema, moneySchema, timeWindowSchema, validTimezone, scopeSchema, principalSchema, appErrorSchema, callContextSchema, pageQuerySchema, notImplemented, parseBoundary } from "./values/index.js";
export { failedWithCause, failureCause } from "./values/index.js";
export type { AppError, Outcome, Scope, Principal, Money, TimeWindow, OperationId, CallContext, ServiceContext, CallOptions, ClockPort, IdPort, ObserverEvent, ObserverPort, PageQuery, Page } from "./values/index.js";
export { assistantRunFieldMessage, assistantRunRequestError } from './api/run-request-error.js';
export { localeSchema, OM_LOCALES, supportedLocales, workspaceLanguagePath, workspaceLanguageSchema, type Locale } from "./values/index.js";
export { addonNavigationTargetSchema, marketplaceNavigationTargetSchema, plannedNavigationTargetSchema, calendarPageSchema, schedulerPageSchema, officePageSchema, officeCommandSchema, officeReplySchema, chatAttachmentSchema, studioNavigationTargetSchema, studioScreenSchema, replyLengthSchema, boundedJsonSchema, assistantSettingsSchema, assistantSettingsStatusSchema, assistantRunRequestSchema, excludedAgentPluginIdsSchema, excludedAgentPluginLimit, conversationSummarySchema, conversationCursorSchema, conversationListSchema, conversationSchema, conversationReadSchema, assistantContextSchema, toolDescriptorSchema, toolSchemaDocumentSchema, toolSearchSchema, toolPageSchema, toolCallSchema, toolResultSchema, toolOperationSchema, toolResultOutputSchema, fileToolOutputMaxBytes } from "./api/index.js";
export { officePayloadMaxBytes } from "./api/index.js";
export type { AddonNavigationTarget, MarketplaceNavigationTarget, PlannedNavigationTarget, CalendarPage, SchedulerPage, OfficePage, OfficeCommand, OfficeReply, ChatAttachmentRef, StudioNavigationTarget, StudioScreen, AssistantSettings, AssistantSettingsStatus, AssistantRunRequest, ConversationSummary, ConversationList, Conversation, AssistantContext, ToolDescriptor, ToolSearch, ToolPage, ToolCall, ToolResult, ToolOperation } from "./api/index.js";
export { audienceEmailQuerySchema, audienceEmailRowsSchema, audienceEmailsSchema, type AudienceEmails } from './api/index.js';
export { toolImageOutputSchema, type ToolImageOutput } from "./api/index.js";
export { conversationNavigationSchema, chatDisplayActionHandle, chatDisplaySchema, chatWatchPreferenceHandle, watchPreferenceSchema } from "./api/index.js";
export { agentPluginsPayloadSchema, agentPluginUsageItemSchema, agentPluginUsageLimit, toolDisplayNameSchema, toolRequestedPayloadSchema, toolFailureReasons, phoneValidationReason, studioToolFailureText, mediaContentUrlPattern, toolFailureDetails, browserDownloadMessage, localImportFailureText, unsentRequestDetail, schedulerRefusalDetail, calendarRefusalDetail, toolFailureDetailSchema, toolResultPayloadSchema, approvalPayloadSchema, operationPollSchema, frontendInvocationSchema, frontendResultSchema, a2uiSurfacePayloadSchema, surfaceAcknowledgementSchema } from "./agent/index.js";
export type { AgentPluginsPayload, AgentPluginUsageItem, ToolRequestedPayload, ToolResultPayload, ApprovalPayload, A2uiSurfacePayload, SurfaceAcknowledgement } from "./agent/index.js";
export { addonKindSchema, addonSummarySchema, addonListRequestSchema, addonListSchema, setAddonEnabledSchema, uninstallAddonSchema, addonUninstallReceiptSchema, addonUploadSchema, installAddonSchema, installAddonToolSchema, addonAttachmentRefSchema, addonFolderJsonMaxBytes, addonToolEffectsSchema, addonToolSourceSchema, integrationSummarySchema, integrationListSchema, connectIntegrationTokenSchema, disconnectIntegrationSchema, chartProviderDescriptorSchema, chartProviderListSchema } from "./addons/index.js";
export { chartProviderCursorSchema, chartProviderPageSchema } from './addons/index.js';
export type { AddonKind, AddonSummary, AddonListRequest, AddonList, SetAddonEnabled, UninstallAddon, AddonUninstallReceipt, AddonUpload, InstallAddon, AddonToolSource, IntegrationSummary, IntegrationList, ConnectIntegrationToken, DisconnectIntegration, ChartProviderDescriptor, ChartProviderList } from "./addons/index.js";
export { oauthClientStatusSchema, oauthStatusSchema, oauthChallengeSchema } from "./addons/index.js";
export { pluginSecretQuerySchema, pluginSecretSetSchema, pluginSecretSaveSchema, pluginSecretStatusSchema, cardSchema, credentialCardSchema, credentialPluginStatusSchema, credentialSetupUrlSchema, credentialSaveKindSchema } from "./addons/index.js";
export type { PluginSecretSet, PluginSecretSave, PluginSecretStatus, CredentialCard, CredentialSaveKind } from "./addons/index.js";
export { publicReviewReplyCapability, publicReviewReplyInputSchema, publicReviewSchema, reviewLocationSchema, reviewReplyStatusSchema } from "./addons/reviews.js";
export { pluginToolSchema, definePluginTools } from "./addons/index.js";
export { accountDiscoveryInputSchema, accountDiscoveryTool, discoveryConfiguration, accountDiscoveryResult, adChoicesResult } from "./addons/account-discovery.js";
export type { AccountDiscoveryInput, AccountDiscovery, ListedRow } from "./addons/account-discovery.js";
export type { PluginTool, PluginToolInvocation, PluginToolsFactory } from "./addons/index.js";
export { mailAdapterDescriptorSchema, mailManifestExtensionSchema, mailProviderSelectionSchema, mailProviderSettingsSchema } from "./addons/index.js";
export type { MailProviderSelection, MailProviderSettings } from "./addons/index.js";
export { conversionSettingsDeclarationSchema, conversionSettingsValuesSchema, setConversionSettingsSchema, conversionSettingsStatusSchema } from "./addons/index.js";
export type { ConversionSettingsDeclaration, ConversionSettingsValues, ConversionSettingsStatus } from "./addons/index.js";

/** One explicit transaction owner. Root work rolls back on a throw or returned {ok:false}.
 * Pass its session to every participating repository; session transactions join the root.
 * Callers must await all work and stop using the session when root work returns.
 * @example await pool.transaction({ work: ({ session }) => session.query({ text: 'SELECT 1' }) });
 */
export interface UnitOfWork {
  transaction<T>(required: { work: (required: { session: SqlSession }) => Promise<T> }): Promise<T>;
}
/** Request-bound SQL access; implementations reject use after the root transaction ends. */
export interface SqlSession extends UnitOfWork {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(required: {
    text: string;
    values?: unknown[];
  }): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export { mediaStatusSchema, mediaItemSchema, mediaPageSchema, mediaDetailsSchema } from './api/index.js';
export { assistantContextMaxBytes, assistantHistoryBytes, assistantHistoryMessages, addonPackageMaxBytes, addonZipExtension, chatAttachmentsSchema, chatDocumentExtension, chatDocumentMaxBytes, uploadRequestMaxMs, chatImageMaxBytes, chatImagesMaxBytes, chatMaxAttachments, chatMaxAttachmentBytes, chatMaxImages, chatUploadKind, modelBrokerMaxBytes } from './api/index.js';
export type { MediaItem, MediaPage, MediaDetails } from './api/index.js';
export { assistantCliSelectionSchema, assistantUsageSchema, assistantProviderSchema, modelProtocolSchema } from './api/index.js';
export type { AssistantProvider, AssistantUsage, ModelProtocol } from './api/index.js';
export { cliSessionRefSchema, cliSessionSchema, type CliSession } from './api/index.js';
export { modelProviderSchema } from './addons/index.js';
export type { ModelProvider } from './addons/index.js';
export { metricGrainSchema, metricValuesSchema, metricMappingSchema, metricBatchSchema, ratioResultSchema, deriveMetricRatios, decimalToMicros, syncProblemSchema, syncProblemListSchema } from './metrics/index.js';
export type { MetricGrain, MetricValues, MetricMapping, MetricBatch, RatioResult, MetricRatios, SyncProblem } from './metrics/index.js';
export { resultsProviderSchema, setupCheckInputSchema, setupCheckOutputSchema, setupCheckTargetsSchema, adChoicesInputSchema, adChoicesOutputSchema, leadSubmissionsInputSchema, leadFormsListOutputSchema, leadSubmissionsOutputSchema, campaignValidateInputSchema, campaignValidateOutputSchema, campaignValidationEvidenceSchema, capabilityIdSchema, capabilityCatalog, reportMetricsInputSchema, campaignStatusInputSchema, campaignStatusOutputSchema, trackingDestinationUrlSchema, trackingTagInputSchema, trackingTagOutputSchema, effectiveCapabilityEffects, pluginConfigurationSchema, pluginConnectionConfigurationSchema } from './capabilities/index.js';
export type { ResultsProvider, CampaignValidateOutput, CampaignValidationEvidence, CapabilityId, CallableCapabilityId, CapabilityInput, CapabilityOutput, PluginCapability, PluginCapabilityDependencies, PluginCapabilities, PluginCapabilitiesFactory, PluginConfiguration, PluginConnectionConfiguration, ReportMetricsInput, CampaignStatusOutput, TrackingTagInput, TrackingTagOutput } from './capabilities/index.js';
export { campaignKeySchema, encodeCampaignKey, parseCampaignKey, approverRefSchema, dispatchDecisionSchema, serviceContextSchema, parseExactIntegerJson, canonicalizeArguments, secretFieldName } from './values/index.js';
export type { CampaignKey, ApproverRef, DispatchDecision } from './values/index.js';
export { holdsOpaqueToken, mayHoldToken, oneWordLineRuns, redactKeepingSafeIds, wrappedWordRuns } from './values/chat-secret-shape.js';
export type { ChatTextRedaction, ChatTextRedactor } from './values/chat-secret-shape.js';
export { savedAudienceExclusionSchema, adCallToActionSchema, adCopySchema, nativeLeadFormSchema, neutralCampaignLaunchFields, neutralCampaignLaunchSchema, neutralCampaignRecordSchema, saveNeutralCampaignSchema } from './launch/index.js';
export type { AdCallToAction, NeutralCampaignLaunch, NeutralCampaignRecord } from './launch/index.js';
export { campaignDeploymentReceiptSchema, campaignActivationInputSchema, campaignActivationReviewSchema, campaignActivationName } from './launch/index.js';
export type { CampaignDeploymentReceipt, CampaignDeploymentRequired, CampaignExclusionMembers, SavedAudienceExclusion } from './launch/index.js';

export { cliRuntimeSchema, cliInventorySchema, cliLaunchSchema, cliLaunchAuditSchema, cliProviderEnvAllowed, cliProviderEnvValue, cliProviderEnvQuery, parseCliProviderEnvQuery, cliProviderEnvNameSchema, cliProviderIdSchema } from './api/index.js';
export type { CliRuntime, CliInventory, CliLaunch, CliLaunchAudit } from './api/index.js';
export { cliDeclarationSchema } from './addons/index.js';
export type { CliDeclaration } from './addons/index.js';
export { assistantFailureDetailMaxChars, assistantFailureDetailSchema, cliFailureSchema, modelFailureSchema, reportedUsageSchema, serviceFailureSchema } from './agent/index.js';
export type { ServiceFailure } from './agent/index.js';
export type { CliFailure } from './agent/index.js';
export { cliRunSchema } from './agent/index.js';
export type { CliRunReport, ReportedUsage } from './agent/index.js';

export { cliHostEnvironmentSchema } from './agent/index.js';
export type { CliHostEnvironment } from './agent/index.js';

export { mcpUiSurfaceFrameSchema } from './agent/index.js';
export type { McpUiSurfaceFrame } from './agent/index.js';

export { tokenPasteSchema } from "./addons/index.js";
export type { TokenPasteRequest, TokenPasteResult } from "./addons/index.js";

export { addonPackageFilesSchema, addonPackageFilesQuerySchema } from "./addons/index.js";
export type { AddonPackageFiles } from "./addons/index.js";

export { browserRefSchema, browserTabIdSchema, browserMandatorySchema, browserCapabilitiesSchema, browserTabSchema, browserRecentSiteLimit, browserRecentSitesSchema, browserTabsRequestSchema, browserConditionSchema, browserLookRequestSchema, browserElementSchema, browserSnapshotSchema, browserActionSchema, browserCommitSchema, browserActReceiptSchema, browserHandoffRequestSchema, browserHandoffStateSchema, browserRefusalSchema, browserRefusal, browserLogCause, browserDriverSettingFieldSchema, browserDriverDescriptorSchema, browserManifestExtensionSchema, browserSiteModeWireSchema, browserOwnerStateSchema, browserBackendListSchema, browserBackendFormSchema, browserCompanionInstallationSchema } from "./browser/index.js";
export type { BrowserCredentialElement } from "./browser/index.js";
export { postGuardName, postGuardSchema, postingAccountSchema } from "./browser/index.js";
export type { PostGuardRequest, PostingAccount } from "./browser/index.js";
export type { BrowserCapabilities, BrowserTab, BrowserRecentSite, BrowserTabsRequest, BrowserTabsResult, BrowserCondition, BrowserLookRequest, BrowserElement, BrowserSnapshot, BrowserLookResult, BrowserAction, BrowserCommit, BrowserActReceipt, BrowserHandoffRequest, BrowserHandoffState, BrowserDriver, BrowserRefusal, BrowserDriverSettingField, BrowserDriverDescriptor, BrowserOwnerState, BrowserBackendList, BrowserBackendForm, BrowserCompanionInstallation } from "./browser/index.js";
export { mediaShareExpirySchema, mediaShareInputSchema, mediaShareUrlSchema, mediaShareLinkSchema,
  mediaShareRecordSchema, mediaShareStatusSchema, mediaShareRevokeSchema } from './api/media-share.js';
export { declaredLeadConsentSchema, manualLeadAddSchema, manualLeadProfileSchema, type ManualLeadAdd } from "./api/manual-lead.js";
export { budgetAlertSettingsSchema, budgetAlertSwitchSchema, budgetAlertLinkSchema, type BudgetAlertSettings, type BudgetAlertLink } from "./api/budget-alerts.js";
export { teamRoleSchema, teamMemberSchema, teamInviteSchema, approverContextSchema, mayAnswerCard } from "./team/index.js";
export type { TeamRole, TeamMember, TeamInvite, ApproverContext, ApprovalCardClass } from "./team/index.js";
export { localAccessPath, localAccessStatusSchema, localAccessLockSchema, localAccessGetTool, localAccessSetTool, type LocalAccess } from "./values/index.js";

export { conversationDispositionSchema, conversationMoveSchema, conversationSeedSchema } from './api/index.js';
export type { ConversationDisposition, ConversationMove } from './api/index.js';

export { themePackActionSchema, themePackCapability, themePackIdSchema, themePackJsonLimit } from './api/theme-packs.js';
export { campaignMissingItemSchema } from "./launch/index.js";
export { connectorGrantsPath, connectorGrantRequestSchema, connectorGrantListSchema, connectorGrantRevokedSchema,
    type ConnectorGrant } from './api/connector-grants.js';
export * from './observability/index.js';
export { databaseBackupPath, databaseBackupSettingsSchema, databaseBackupViewSchema } from './api/database-backup.js';
export type { DatabaseBackupSettings, DatabaseBackupView } from './api/database-backup.js';
export { diagnosticRetentionPath, diagnosticRetentionSettingsSchema, diagnosticRetentionViewSchema, retentionTableSchema, storageTableSchema, recordStorageViewSchema, defaultRecordTableLimitMb, defaultRecordTotalLimitMb } from './api/diagnostic-retention.js';
export type { DiagnosticRetentionSettings, DiagnosticRetentionView, RecordStorageView, RetentionTable } from './api/diagnostic-retention.js';

export { assistantHelperStatusSchema, type AssistantHelperStatus } from "./api/index.js";
