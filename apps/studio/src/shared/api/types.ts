import type { AssistantRunRequest, ConnectorGrant } from '@open-marketing/contracts';
import type { DiagnosticRetentionSettings, DiagnosticRetentionView } from '@open-marketing/contracts';
import type { DatabaseBackupSettings, DatabaseBackupView } from '@open-marketing/contracts';
import type { ConversationDisposition, ConversationMove } from '@open-marketing/contracts';
import type { ProductUsageSettings } from '@open-marketing/contracts';
import type { PushToTalkCapture, VoiceInputSource } from '@jini-ai/voice';
import type { CampaignDetail } from '@open-marketing/campaign-wire';
import type { LeadDisplay, LeadStageRequest, OAuthClientRequest, OAuthClientStatus, OAuthStatus } from "./lead-oauth.js";
import type { LocalAccess, Locale, ConversionSettingsStatus, A2uiSurfacePayload, SurfaceAcknowledgement, StudioContribution, StudioScreen, ToolCall, ToolResult, MailProviderSettings, SyncProblem } from '@open-marketing/contracts';
import type { AgentPluginsPayload, ChatAttachmentRef, MediaDetails, MediaItem, MediaPage, AssistantSettings, AssistantSettingsStatus, Conversation, ConversationList, ConversationSummary, ToolRequestedPayload, ToolResultPayload, ApprovalPayload, CancellationReceipt, ChatMessage, ConfirmationCard, NavigationResult, Outcome, ApprovalResponse, RunEvent, NavigationAction, Money, ClockPort, IdPort, CaptureEvent } from "@open-marketing/contracts";
import type { StudioPages } from "./snapshot-pages.js";
import type { BrowserBackendForm, BrowserBackendList, BrowserOwnerState, CalendarPage, OfficePage, OfficeReply, SchedulerPage } from '@open-marketing/contracts';
import type { ZodType } from 'zod';
import type { ProjectionRevisions } from './projections.js';
import type { SharedReads } from './shared-reads.js';
/** Owner browser commands mapped to catalog settings and handoff operations. */
export type BrowserCommand =
  | { kind: 'sites'; body: { url: string; mode: 'read' | 'block' | 'allow' } }
  | { kind: 'backend'; body: { backendPluginId: string | null; values?: Record<string, string> } }
  | { kind: 'handoff'; body: { tabId: string; op: 'take_over' } };

export type StudioRow = Readonly<Omit<CampaignDetail, 'channelIds'> & { channelIds?: readonly string[] }>;
export interface StudioMetric { readonly label: string; readonly value: string; readonly detail: string }
export interface StudioSnapshot {
  readonly workspace: string;
  readonly mode: "sample" | "connected" | "unavailable";
  readonly metrics: readonly StudioMetric[];
  readonly rows: Readonly<Record<string, readonly StudioRow[]>>;
  readonly messages: readonly ChatMessage[];
  readonly cards: readonly ConfirmationCard[];
  readonly allowance: { readonly daily: Money; readonly remaining: Money; readonly timezone: string };
  readonly contributions?: readonly StudioContribution[];
  /** Optional for shell-only adapters; absence never implies successful domain state. */
  readonly pages?: StudioPages;
}
/** A run receipt carries lifecycle metadata, never a vendor or bearer credential. */
export interface StudioRun { readonly runId: string; readonly status: "requested" | "pending"; readonly expiresAt: number; readonly conversationId?: string; readonly mode?: "sandbox" | "model" | "cli" }
/** A failed acknowledgement may still have a saved run. */
export type StudioStartResult<T = StudioRun> = Outcome<T> & { readonly acceptanceUnknown?: true };
export type StudioPayload = A2uiSurfacePayload
  | { readonly type: "message"; readonly message: ChatMessage }
  | { readonly type: "confirmation"; readonly card: ConfirmationCard }
  | { readonly type: "navigation"; readonly action: NavigationAction }
  | { readonly type: "status"; readonly text: string }
  | { readonly type: "text_delta"; readonly text: string }
  | AgentPluginsPayload | ToolRequestedPayload | ToolResultPayload | ApprovalPayload;
/** Diagnostic context is supplied by the composition decorator, never used as authority. */
export interface StudioTrace { readonly correlationId: string; readonly traceId: string }
type BrowserEvent = Exclude<CaptureEvent, { kind: 'trace' }>;
/** Bound track({ name }, { properties }) callback, mirroring Jini tracker capture(required, optional); injected per application instance. */
export type StudioTrack = <N extends BrowserEvent['name']>(required: { name: N }, optional: { properties: Omit<Extract<BrowserEvent, { name: N }>, 'kind' | 'name' | 'at' | 'correlationId' | 'traceId'> }) => void;
/** `more` says further events of this page follow at once, so a consumer may hold rendering until the last. */
export type RunEventDelivery = Outcome<RunEvent> & { readonly more?: boolean };
/** The operation runner uses only the catalog call and its scoped reads. */
export interface StudioToolOperationInput<T> {
  readonly settleUnknown?: true;
  api: Pick<StudioApiPort, 'tool' | 'operation' | 'approvalCard'>;
  runtime: StudioRuntime;
  name: string;
  input: unknown;
  schema: ZodType<T>;
  target?: string;
  signal?: AbortSignal;
  trace?: StudioTrace;
}
export interface StudioToolOperations {
  run<T>(required: StudioToolOperationInput<T>): Promise<Outcome<T>>;
  getSnapshot(): { card: ConfirmationCard | null; unconfirmedId: string | null };
  subscribe(required: { listener: () => void }): () => void;
  dispose(): void;
}
export type ApprovalQueueItem = Pick<ConfirmationCard, 'cardId' | 'reviewTitle' | 'expiresAt' | 'decision'>;
/** Fixture and future HTTP adapters implement this boundary. Writes are never implicitly retried. */
export interface StudioApiPort {
  readonly toolOperations?: StudioToolOperations;
  audienceEmails?(required: { subjectIds: string[]; signal: AbortSignal }): Promise<Outcome<import('@open-marketing/contracts').AudienceEmails>>;
  readonly projections?: ProjectionRevisions;
  /** Cleared when the server says something changed, so nobody joins a request that started before it. */
  readonly sharedReads?: Pick<SharedReads, 'clear'>;
  readonly campaigns?: {
    list(required: { signal: AbortSignal }): Promise<Outcome<readonly StudioRow[]>>;
    get(required: { id: string; signal?: AbortSignal }): Promise<Outcome<StudioRow>>;
  };
  tokenPaste?(required: { request: import('@open-marketing/contracts').TokenPasteRequest; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').TokenPasteResult>>;
  /** Direct authenticated owner change; conflicts require rereading the inbox. */
  setLeadStage?(required: { request: LeadStageRequest; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<LeadDisplay>>;
  captureEvent?(required: { event: BrowserEvent; signal?: AbortSignal }): Promise<Outcome<{ status: 'recorded' }>>;
  /** Hold-to-talk recognition on the local server. A failure's message starts with its fixed word. */
  voice?: {
    availability(required: { language?: string }): Promise<Outcome<import('@open-marketing/contracts').VoiceAvailability>>;
    transcribe(required: { language?: string; sampleRate: number; samples: string }): Promise<Outcome<import('@open-marketing/contracts').VoiceTranscript>>;
  };
  /** Browser page (owner routes). Commands reply loosely; the page re-reads state after each one. */
  browserState?(required: { signal?: AbortSignal }): Promise<Outcome<BrowserOwnerState>>;
  /** The Calendar agent plugin's trusted fragment; a failure means it is not installed, not switched on, or unreachable. */
  calendarPage?(required: { signal?: AbortSignal }): Promise<Outcome<CalendarPage>>;
  /** The Scheduler agent plugin's trusted fragment; failures mean the same as for the Calendar page. */
  schedulerPage?(required: { signal?: AbortSignal }): Promise<Outcome<SchedulerPage>>;
  /** The Office agent plugin's trusted fragment; failures mean the same as for the Calendar page. */
  officePage?(required: { signal?: AbortSignal }): Promise<Outcome<OfficePage>>;
  /** One read of the Slides page, run as the signed-in user. Edits run the om_deck_* tools. */
  officeCommand?(required: { name: string; input: unknown; signal?: AbortSignal }): Promise<Outcome<OfficeReply>>;
  browserBackends?(required: { signal?: AbortSignal }): Promise<Outcome<BrowserBackendList>>;
  browserBackend?(required: { pluginId: string; signal?: AbortSignal }): Promise<Outcome<BrowserBackendForm>>;
  browserCommand?(required: { command: BrowserCommand; signal?: AbortSignal }): Promise<Outcome<null>>;
  recentEvents?(required: { signal?: AbortSignal }): Promise<Outcome<{ items: CaptureEvent[] }>>;
  /** OM's own memory and CPU; absent when the connected server cannot report it. */
  memory?(required: { panelOpen: boolean; signal?: AbortSignal }): Promise<Outcome<import('@open-marketing/contracts').MemorySnapshot>>;
  /** Connected accounts whose results cannot be fetched. */
  syncProblems?(required: { signal?: AbortSignal }): Promise<Outcome<{ problems: SyncProblem[] }>>;
  tool?(required: { call: ToolCall; signal?: AbortSignal; trace?: StudioTrace; runId?: string; frontendSessionId?: string; watchToken?: string }): Promise<Outcome<ToolResult>>;
  operation?(required: { operationId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import("@open-marketing/contracts").ToolOperation>>;
  connectorGrants?: {
    list(input: { signal?: AbortSignal }): Promise<Outcome<ConnectorGrant[]>>;
    revoke(input: { operationId: string; signal?: AbortSignal }): Promise<Outcome<{ revoked: true }>>;
  };
  approvalQueue?(required: { cursor?: string; signal?: AbortSignal }): Promise<Outcome<{ items: ApprovalQueueItem[]; cursor: string | null }>>;
  approvalCard?(required: { cardId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<ConfirmationCard>>;
  /** Owner acknowledgement; the server supplies approver identity. */
  acknowledgeAlert?(required: { noticeId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ status: 'acknowledged' }>>;
  acknowledgeSurface?(required: { result: SurfaceAcknowledgement; trace?: StudioTrace }): Promise<Outcome<{ status: 'recorded' }>>;

  /** Owner budget-alert settings; the notification link is write-only. */
  readonly budgetAlerts?: {
    read(required: { signal?: AbortSignal }): Promise<Outcome<import('@open-marketing/contracts').BudgetAlertSettings>>;
    setSwitch(required: { request: { pauseOnAlert: boolean }; signal?: AbortSignal }): Promise<Outcome<import('@open-marketing/contracts').BudgetAlertSettings>>;
    setLink(required: { request: import('@open-marketing/contracts').BudgetAlertLink; signal?: AbortSignal }): Promise<Outcome<import('@open-marketing/contracts').BudgetAlertSettings>>;
  };
  readonly diagnosticExport?: {
    read(input: { signal?: AbortSignal }): Promise<Outcome<import('@open-marketing/contracts').DiagnosticExportView>>;
    write(input: import('@open-marketing/contracts').DiagnosticExportSettings): Promise<Outcome<import('@open-marketing/contracts').DiagnosticExportView>>;
    storeCredential(input: import('@open-marketing/contracts').DiagnosticExportCredential): Promise<Outcome<{ stored: boolean }>>;
  };
  readonly diagnostics?: import('@jini-ai/core/contracts/observability-module').ObservabilityPageData;
  /** Read-only timings recorded on this computer. */
  readonly observability?: {
    summary(required: import('@open-marketing/contracts').ObservabilitySummaryQuery & { signal?: AbortSignal }): Promise<Outcome<import('@open-marketing/contracts').ObservabilitySummary>>;
    trace(required: { traceId: string; signal?: AbortSignal }): Promise<Outcome<import('@open-marketing/contracts').TraceDetail>>;
  };
  /** Owner upload/connection forms use this surface; plaintext never enters chat. */
  readonly addons?: {
    conversionSettings(required: { pluginId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<ConversionSettingsStatus>>;
    mailProviderSettings(required: { signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<MailProviderSettings>>;
    setOAuthClient(required: { request: OAuthClientRequest; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<OAuthClientStatus>>;
    oauthStatus(required: { query: { pluginId: string } | { transactionId: string }; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<OAuthStatus>>;
    setPluginSecret(required: { request: import('@open-marketing/contracts').PluginSecretSave; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').PluginSecretStatus>>;
    pluginSecretStatus(required: { pluginId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').PluginSecretStatus>>;
    packageFiles?(required: { query: { kind: import('@open-marketing/contracts').AddonKind; id: string }; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').AddonPackageFiles>>;
    list(required: { query: import('@open-marketing/contracts').AddonListRequest; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').AddonList>>;
    integrations(required: { query: { limit: number; cursor?: string }; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').IntegrationList>>;
    connect(required: { request: import('@open-marketing/contracts').ConnectIntegrationToken; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').IntegrationSummary>>;
  };
  /** A new chat seeded with excerpts of an earlier one. */
  forkConversation?(required: { title: string; summary: string }): Promise<Outcome<Conversation['conversation']>>;
  renameConversation?(required: { conversationId: string; title: string }): Promise<Outcome<Conversation['conversation']>>;
  deleteConversation?(required: { conversationId: string }): Promise<Outcome<{ deleted: true }>>;
  moveConversation?(required: ConversationMove & { trace?: StudioTrace }): Promise<Outcome<{ moved: true }>>;
  conversations?(required: { disposition?: ConversationDisposition; signal?: AbortSignal; trace?: StudioTrace; cursor?: string; query?: string }): Promise<Outcome<ConversationList>>;
  conversation?(required: { conversationId: string; signal?: AbortSignal; trace?: StudioTrace; cursor?: string }): Promise<Outcome<Conversation>>;
  settings?(required: { refresh?: boolean; prefer?: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<AssistantSettingsStatus>>;
  setSettings?(required: { settings: AssistantSettings; behaviorOnly?: boolean; ifUnset?: boolean; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<AssistantSettingsStatus>>;
  readonly localAccess?: {
    read(required: { signal: AbortSignal }): Promise<Outcome<{ localAccess: LocalAccess }>>;
    lock(required: Record<string, never>): Promise<Outcome<{ localAccess: 'locked'; mcpToken: string }>>;
    requestOpen(required: Record<string, never>): Promise<Outcome<{ localAccess: LocalAccess }>>;
  };
  readonly diagnosticRetention?: {
    read(input: { signal: AbortSignal }): Promise<Outcome<DiagnosticRetentionView>>;
    write(input: DiagnosticRetentionSettings): Promise<Outcome<DiagnosticRetentionView>>;
  };
  readonly databaseBackup?: {
    read(input: { signal: AbortSignal }): Promise<Outcome<DatabaseBackupView>>;
    write(input: DatabaseBackupSettings): Promise<Outcome<DatabaseBackupView>>;
  };
  readonly usageSharing?: {
    read(required: { signal: AbortSignal }): Promise<Outcome<ProductUsageSettings>>;
    write(required: ProductUsageSettings): Promise<Outcome<ProductUsageSettings>>;
  };
  workspaceLanguage?(required: { signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ locale: Locale }>>;
  setWorkspaceLanguage?(required: { locale: Locale; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ locale: Locale }>>;
  snapshot(required: { signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<StudioSnapshot>>;
  attachments?: {
    upload(required: { file: File; signal: AbortSignal; trace?: StudioTrace; batchId?: string }): Promise<Outcome<ChatAttachmentRef>>;
    uploadFolder?(required: { name: string; upload: Extract<import('@open-marketing/contracts').AddonUpload, { kind: 'files' }>; signal?: AbortSignal }): Promise<Outcome<{ id: string; name: string }>>;
    rollback?(required: { batchId: string; signal?: AbortSignal }): Promise<Outcome<{ rolledBack: true }>>;
  };
  /** Owner media browser. Sample mode has no pictures to show, so it omits this. */
  media?: {
    upload?(required: { filename: string; dataBase64: string; alt?: string; signal?: AbortSignal }): Promise<Outcome<MediaItem>>;
    list(required: { status: MediaItem['status']; cursor?: string; signal?: AbortSignal }): Promise<Outcome<MediaPage>>;
    contentUrl(required: { id: string }): string;
    content?(required: { id: string; signal?: AbortSignal }): Promise<Outcome<ArrayBuffer>>;
    saveDetails(required: { id: string; details: MediaDetails }): Promise<Outcome<MediaItem>>;
    restore(required: { id: string }): Promise<Outcome<MediaItem>>;
    purge(required: { id: string }): Promise<Outcome<{ purged: true }>>;
  };
  start(required: { message: ChatMessage; typed?: string; attachments?: ChatAttachmentRef[]; signal: AbortSignal; trace?: StudioTrace; conversationId?: string; frontendSessionId?: string; frontendBindToken?: string; excludedAgentPluginIds?: string[]; watch?: boolean; screen?: StudioScreen; replyLength?: AssistantRunRequest['replyLength'] }): Promise<StudioStartResult>;
  /** Validated cursor scan of the existing endpoint; no run is started. */
  runStatus?(required: { runId: string; after?: number; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ runId: string; status: 'running' | 'completed' | 'cancelled' | 'interrupted'; usage?: import('@open-marketing/contracts').AssistantUsage }>>;
  events(required: { runId: string; after: number; signal: AbortSignal; trace?: StudioTrace }): AsyncIterable<RunEventDelivery>;
  cancel(required: { runId: string; reason: "owner" | "expired"; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<CancellationReceipt>>;
  approvalSession?(required: { signal: AbortSignal }): Promise<Outcome<{ signedIn: boolean }>>;
  approve(required: { response: ApprovalResponse; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ status: "recorded" }>>;
  acknowledgeNavigation(required: { result: NavigationResult; trace?: StudioTrace }): Promise<Outcome<{ status: "recorded" }>>;
}


/** Host-owned timers; doubles advance every deadline deterministically. */
export interface TimerPort {
  schedule(required: { delayMs: number; callback: () => void }): unknown;
  cancel(required: { handle: unknown }): void;
  wait(required: { delayMs: number; signal?: AbortSignal }): Promise<void>;
}
/** Browser mounting injects these once; modules never read time or construct runtime dependencies. */
/** Shows the words heard so far during a hold. `clear` removes them before the final transcript is inserted. */
export interface VoicePreview { show(required: { text: string }): void; clear(): void }
export type StudioVoiceInput = VoiceInputSource & { createCapture(preview?: VoicePreview): PushToTalkCapture };
export interface StudioRuntime { readonly clock: ClockPort; readonly ids: IdPort; readonly timers: TimerPort; readonly abort: () => AbortController; readonly track?: StudioTrack; readonly voiceInput?: StudioVoiceInput; readonly draftStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> }
