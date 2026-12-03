import type { LeadDisplay, LeadStageRequest, OAuthClientRequest, OAuthClientStatus, OAuthStatus } from "./lead-oauth.js";
import type { Locale, ConversionSettingsStatus, SetConversionSettings, A2uiSurfacePayload, SurfaceAcknowledgement, ToolCall, ToolResult, MailProviderSelection, MailProviderSettings } from '@open-marketing/contracts';
import type { AgentPluginsPayload, ChatAttachmentRef, MediaDetails, MediaItem, MediaPage, AssistantSettings, AssistantSettingsStatus, Conversation, ConversationList, ConversationSummary, ToolRequestedPayload, ToolResultPayload, ApprovalPayload, CancellationReceipt, ChatMessage, ConfirmationCard, NavigationResult, Outcome, ApprovalResponse, RunEvent, NavigationAction, Money, ClockPort, IdPort, CaptureEvent } from "@open-marketing/contracts";
import type { StudioPages } from "./snapshot-pages.js";
import type { BrowserBackendForm, BrowserBackendList, BrowserOwnerState } from '@open-marketing/contracts';
/** Owner browser commands; each maps to POST /api/browser/<kind>. */
export type BrowserCommand = { kind: 'stop' } | { kind: 'resume' }
  | { kind: 'sites'; body: { url: string; mode: 'read' | 'block' | 'allow' } }
  | { kind: 'backend'; body: { backendPluginId: string | null; values?: Record<string, string> } }
  | { kind: 'handoff'; body: { tabId: string; op: 'take_over' | 'resume' } };

export interface StudioRow { readonly id: string; readonly title: string; readonly detail: string; readonly status: string }
export interface StudioMetric { readonly label: string; readonly value: string; readonly detail: string }
export interface StudioSnapshot {
  readonly workspace: string;
  readonly mode: "sample" | "connected" | "unavailable";
  readonly metrics: readonly StudioMetric[];
  readonly rows: Readonly<Record<string, readonly StudioRow[]>>;
  readonly messages: readonly ChatMessage[];
  readonly cards: readonly ConfirmationCard[];
  readonly allowance: { readonly daily: Money; readonly remaining: Money; readonly timezone: string };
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
/** Fixture and future HTTP adapters implement this boundary. Writes are never implicitly retried. */
export interface StudioApiPort {
  tokenPaste?(required: { request: import('@open-marketing/contracts').TokenPasteRequest; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').TokenPasteResult>>;
  /** Direct authenticated owner change; conflicts require rereading the inbox. */
  setLeadStage?(required: { request: LeadStageRequest; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<LeadDisplay>>;
  captureEvent?(required: { event: BrowserEvent; signal?: AbortSignal }): Promise<Outcome<{ status: 'recorded' }>>;
  /** Browser page (owner routes). Commands reply loosely; the page re-reads state after each one. */
  browserState?(required: { signal?: AbortSignal }): Promise<Outcome<BrowserOwnerState>>;
  browserBackends?(required: { signal?: AbortSignal }): Promise<Outcome<BrowserBackendList>>;
  browserBackend?(required: { pluginId: string; signal?: AbortSignal }): Promise<Outcome<BrowserBackendForm>>;
  browserCommand?(required: { command: BrowserCommand; signal?: AbortSignal }): Promise<Outcome<null>>;
  recentEvents?(required: { signal?: AbortSignal }): Promise<Outcome<{ items: CaptureEvent[] }>>;
  tool?(required: { call: ToolCall; signal?: AbortSignal; trace?: StudioTrace; runId?: string; frontendSessionId?: string }): Promise<Outcome<ToolResult>>;
  operation?(required: { operationId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import("@open-marketing/contracts").ToolOperation>>;
  approvalCard?(required: { cardId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<ConfirmationCard>>;
  /** Direct owner acknowledgement; the server supplies approver identity. */
  acknowledgeAlert?(required: { noticeId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ status: 'acknowledged' }>>;
  acknowledgeSurface?(required: { result: SurfaceAcknowledgement; trace?: StudioTrace }): Promise<Outcome<{ status: 'recorded' }>>;

  /** Owner upload/connection forms use this surface; plaintext never enters chat. */
  readonly addons?: {
    conversionSettings(required: { pluginId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<ConversionSettingsStatus>>;
    setConversionSettings(required: { request: SetConversionSettings; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<ConversionSettingsStatus>>;
    mailProviderSettings(required: { signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<MailProviderSettings>>;
    setMailProviderSettings(required: { request: MailProviderSelection; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<MailProviderSelection>>;
    setOAuthClient(required: { request: OAuthClientRequest; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<OAuthClientStatus>>;
    oauthStatus(required: { query: { pluginId: string } | { transactionId: string }; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<OAuthStatus>>;
    setPluginSecret(required: { request: import('@open-marketing/contracts').PluginSecretSet; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').PluginSecretStatus>>;
    pluginSecretStatus(required: { pluginId: string; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').PluginSecretStatus>>;
    packageFiles?(required: { query: { kind: import('@open-marketing/contracts').AddonKind; id: string }; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').AddonPackageFiles>>;
    list(required: { query: import('@open-marketing/contracts').AddonListRequest; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').AddonList>>;
    install(required: { request: import('@open-marketing/contracts').InstallAddon; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').AddonSummary>>;
    setEnabled(required: { request: import('@open-marketing/contracts').SetAddonEnabled; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').AddonSummary>>;
    uninstall(required: { request: import('@open-marketing/contracts').UninstallAddon; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').AddonUninstallReceipt>>;
    integrations(required: { query: { limit: number; cursor?: string }; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').IntegrationList>>;
    connect(required: { request: import('@open-marketing/contracts').ConnectIntegrationToken; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').IntegrationSummary>>;
    disconnect(required: { request: import('@open-marketing/contracts').DisconnectIntegration; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<import('@open-marketing/contracts').IntegrationSummary>>;
  };
  renameConversation?(required: { conversationId: string; title: string }): Promise<Outcome<Conversation['conversation']>>;
  deleteConversation?(required: { conversationId: string }): Promise<Outcome<{ deleted: true }>>;
  conversations?(required: { signal?: AbortSignal; trace?: StudioTrace; cursor?: string; query?: string }): Promise<Outcome<ConversationList>>;
  conversation?(required: { conversationId: string; signal?: AbortSignal; trace?: StudioTrace; cursor?: string }): Promise<Outcome<Conversation>>;
  settings?(required: { refresh?: boolean; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<AssistantSettingsStatus>>;
  setSettings?(required: { settings: AssistantSettings; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<AssistantSettingsStatus>>;
  workspaceLanguage?(required: { signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ locale: Locale }>>;
  setWorkspaceLanguage?(required: { locale: Locale; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ locale: Locale }>>;
  snapshot(required: { signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<StudioSnapshot>>;
  attachments?: {
    upload(required: { file: File; signal: AbortSignal; trace?: StudioTrace; batchId?: string }): Promise<Outcome<ChatAttachmentRef>>;
    rollback?(required: { batchId: string; signal?: AbortSignal }): Promise<Outcome<{ rolledBack: true }>>;
  };
  /** Owner media browser. Sample mode has no pictures to show, so it omits this. */
  media?: {
    list(required: { status: MediaItem['status']; cursor?: string; signal?: AbortSignal }): Promise<Outcome<MediaPage>>;
    contentUrl(required: { id: string }): string;
    saveDetails(required: { id: string; details: MediaDetails }): Promise<Outcome<MediaItem>>;
    trash(required: { id: string }): Promise<Outcome<MediaItem>>;
    restore(required: { id: string }): Promise<Outcome<MediaItem>>;
    purge(required: { id: string }): Promise<Outcome<{ purged: true }>>;
  };
  start(required: { message: ChatMessage; attachments?: ChatAttachmentRef[]; signal: AbortSignal; trace?: StudioTrace; conversationId?: string; frontendSessionId?: string; frontendBindToken?: string; excludedAgentPluginIds?: string[] }): Promise<StudioStartResult>;
  /** Validated cursor scan of the existing endpoint; no run is started. */
  runStatus?(required: { runId: string; after?: number; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<{ runId: string; status: 'running' | 'completed' | 'cancelled' | 'interrupted'; usage?: import('@open-marketing/contracts').AssistantUsage }>>;
  events(required: { runId: string; after: number; signal: AbortSignal; trace?: StudioTrace }): AsyncIterable<RunEventDelivery>;
  cancel(required: { runId: string; reason: "owner" | "expired"; trace?: StudioTrace }): Promise<Outcome<CancellationReceipt>>;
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
export interface StudioRuntime { readonly clock: ClockPort; readonly ids: IdPort; readonly timers: TimerPort; readonly abort: () => AbortController; readonly track?: StudioTrack }
