import type { McpUiSurfaceFrame } from "@open-marketing/contracts";
import type { ChatTransport } from "@jini-ai/chat";
import { type ChatSurface } from './a2ui-slot.js';
import type { ChatFailure, AssistantSettings, AssistantSettingsStatus, ConversationSummary, ChatMessage, ConfirmationCard, NavigationAction, NavigationResult, ObserverPort, Outcome } from "@open-marketing/contracts";
import type { StudioApiPort, StudioRun } from "../../../shared/api/index.js";
import type { StudioScreen } from "@open-marketing/contracts";
import type { StudioRuntime } from "../../../shared/api/index.js";
import { type ReattachFrontend } from './frontend-start.js';
import { type ConversationNavigation } from './conversation-navigation.js';
import type { AssistantProvider } from '@open-marketing/contracts';

export interface ChatState {
  /** Changes only on history/reset/hydration, never on run acceptance or stream updates. */
  readonly transcriptVersion: number;
  readonly surfaces: readonly ChatSurface[];
  /** Runs whose saved charts did not fit when this chat was reopened. */
  readonly omittedChartRunIds?: readonly string[];
  readonly mcpSurfaces?: readonly McpUiSurfaceFrame[];
  readonly messages: readonly ChatMessage[];
  readonly cards: readonly ConfirmationCard[];
  readonly status: "idle" | "starting" | "running" | "cancelling" | "cancelled" | "expired" | "complete" | "unavailable";
  readonly notice: string;
  readonly waitingForProgress?: boolean;
  readonly cancellationNotice?: string;
  /** The last turn ended with no assistant output or a runtime error, so the dock can explain and offer another AI. */
  readonly turnOutcome?: { readonly kind: 'empty' | 'failed'; readonly service?: import('@open-marketing/contracts').ServiceFailure };
  /** The notice Jini already shows in the transcript, so other surfaces do not repeat it. */
  readonly transcriptNotice?: string;
  readonly unconfirmedMessage?: ChatMessage;
  readonly secureNotice?: string;
  readonly secureNoticeVars?: Record<string, string>;
  /** The notice is a refusal: the message was not sent and the draft stays. */
  readonly secureRefused?: boolean;
  readonly navigation: NavigationResult | null;
  readonly conversationId: string | null;
  readonly activeConversation: ConversationSummary | null;
  readonly conversations: readonly ConversationSummary[];
  readonly historyStatus: 'loading' | 'ready' | 'failed';
  readonly settings: AssistantSettingsStatus | null;
  readonly settingsPending: boolean;
  readonly mode: 'sandbox' | 'model' | 'cli' | null;
  readonly tools: readonly { operationId: string; name: string; status: 'running' | 'completed' | 'pending' | 'cancelled' | 'failed' | 'unknown' }[];
}
export interface ChatSession {
  /** Published Jini transport over this session; detach never requests remote cancellation. */
  readonly transport: ChatTransport;
  currentRun(): { runId: string; expiresAt: number; frontendSessionId?: string } | null;
  cardDelivered(required: { runId: string }): void;
  receiveSurface(required: { input: unknown }): void;
  receiveFrontendBinding(required: { runId: string; expiresAt: number; frontendSessionId: string }): void;
  voidFrontendRun(required: { runId: string; status: 'cancelled' | 'interrupted'; failure?: ChatFailure }): void;
  addSurfaceApproval(required: { runId: string; card: ConfirmationCard }): void;
  getSnapshot(): ChatState;
  subscribe(required: { listener: () => void }): () => void;
  hydrate(required: { input: unknown }): void;
  refresh(required?: { rescan?: boolean }): Promise<void>;
  refreshHistory(): Promise<void>;
  refreshRuntime(required?: { rescan?: boolean }): Promise<AssistantSettingsStatus | null>;
  selectConversation(required: { conversationId: string }): Promise<void>;
  bindConversationPane(required: { canSwitch(): boolean }): () => void;
  newConversation(): Promise<void>;
  searchConversations(required: { query: string }): Promise<ChatState['conversations']>;
  renameConversation(required: { conversationId: string; title: string }): Promise<void>;
  forkConversation(required: { title: string; summary: string }): Promise<void>;
  deleteConversation(required: { conversationId: string }): Promise<boolean>;
  archiveConversation(required: { conversationId: string }): Promise<boolean>;
  selectRuntime(required: RuntimeSelection, optional?: { ifUnset?: boolean }): Promise<boolean>;
  secureMessage(required: { text: string }): Promise<Outcome<{ text: string; saved: boolean }>>;
  /** Tell the owner a send did not happen. The message must be non-secret text. */
  refuseSend(required: { message: string }): void;
  send(required: { text: string }): Promise<void>;
  cancel(): Promise<void>;
  dispose(): void;
}
export type ProviderSelection = { provider: AssistantProvider; model: string; effort?: string };
export type RuntimeSelection = ProviderSelection
  | { provider?: never; model?: never; effort: string }
  | { provider?: never; model?: never; cliPermissions: Pick<AssistantSettings, 'fullCliAccess' | 'cliCapabilities'> }
  | { provider?: never; model?: never; chatBehavior: NonNullable<AssistantSettings['chatBehavior']> }
  | { provider?: never; model?: never; nativeBrowserExtension: { runtimeId: string; enabled: boolean } }
  | { provider?: never; model?: never; cliProviderKey: { runtimeId: string; provider: string; shared: boolean } };
export interface ActiveRun { pendingCards?: number; readonly frontendSessionId?: string; readonly receipt: StudioRun; readonly controller: AbortController; readonly timer: unknown; sequence: number; count: number; bytes: number; correlationId?: string; traceId?: string; readonly cardIds: Set<string>; readonly seen: Map<string, string>; navigation?: ConversationNavigation; navigated?: boolean }
export interface Dependencies { watchTurn?(required: { text: string }): { watch: boolean; screen?: StudioScreen } | undefined; frontendSessionId?: () => string | undefined; frontendBindToken?: () => string | undefined; reattachFrontend?: ReattachFrontend; observer?: ObserverPort; api: StudioApiPort; runtime: StudioRuntime; navigate: (required: { action: NavigationAction }) => Promise<NavigationResult> }
export function isActive(required: { status: ChatState["status"] }): boolean { return ["starting", "running", "cancelling"].includes(required.status); }

export function waitingForCard({ state }: { state: ChatState }): boolean {
  return state.status === 'running' && !!state.conversationId && !!state.mcpSurfaces?.length;
}

export interface SessionStore {
  readonly state: ChatState;
  readonly disposed: boolean;
  update(patch: Partial<ChatState>): void;
}
