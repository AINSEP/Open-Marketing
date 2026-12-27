import type { AgentPluginUsageItem, AssistantContext, ToolDescriptor, ToolCall, ToolResult, ToolOperation, ConfirmationCard, Outcome, StartRunRequest, CancelRunRequest, RunReceipt, CancellationReceipt, EventSubscription, RunEvent } from "@open-marketing/contracts";
/** Host-owned resources. Construction/import is inert; start/stop are explicit. */
export interface LifecyclePort { start(required: Record<string, never>): Promise<Outcome<void>>; stop(required: Record<string, never>): Promise<Outcome<void>> }
export interface HttpRequest { readonly path: string; readonly method: "GET" | "POST"; readonly authorization?: string; readonly body?: unknown; readonly query?: unknown }
export interface HttpResponse { readonly status: number; readonly body: unknown }
export interface HttpListenerPort { start(required: { handle: (required: HttpRequest) => Promise<HttpResponse> }): Promise<Outcome<void>>; stop(required: Record<string, never>): Promise<Outcome<void>> }
export interface JiniRuntimePort {
 closeLiveChat?(required: { chatId: string; principalId: string }): Promise<Outcome<{ closed: true }>>;
 inventory?(required: { refresh?: boolean; providerEnv?: Record<string, string[]>; preferredRuntimeId?: string }): Promise<Outcome<import('@open-marketing/contracts').CliInventory>>;
 startRun(required: StartRunRequest): Promise<Outcome<RunReceipt>>;
 cancelRun(required: CancelRunRequest): Promise<Outcome<CancellationReceipt>>;
 events(required: EventSubscription): Promise<Outcome<readonly RunEvent[]>>;
}

export type RunDocument = { name: string; bytes: Uint8Array };
/** Caller-owned OM transport. No provider key or direct vendor tool belongs here.
 * Injected adapters carry transport effects; the client supplies cancellable run deadlines.
 */
export type ModelToolReply = Outcome<ToolResult> & {
    toolPlugin?: AgentPluginUsageItem;
    modelContent?: string;
    unknownOutcome?: true;
    failureStage?: 'invalid_command_arguments' | 'invalid_envelope';
};
export interface ModelClient {
    readonly brokerBaseUrl: string;
    readonly system: string;
    readonly tools: readonly ToolDescriptor[];
    load(required: { run: StartRunRequest; signal: AbortSignal }): Promise<Outcome<AssistantContext & { documents?: readonly RunDocument[] }>>;
    publish(required: { run: StartRunRequest; event: RunEvent; signal: AbortSignal }): Promise<Outcome<void>>;
    executeTool(required: { run: StartRunRequest; call: ToolCall; signal: AbortSignal }): Promise<ModelToolReply>;
    toolDisplayName?(required: { run: StartRunRequest; name: string; operationId: string; signal: AbortSignal }): Promise<string | undefined>;
    loadTools?(required: { run: StartRunRequest; signal: AbortSignal }): Promise<Outcome<readonly ToolDescriptor[]>>;
    operation?(required: { run: StartRunRequest; operationId: string; signal: AbortSignal }): Promise<Outcome<ToolOperation>>;
    readCard?(required: { run: StartRunRequest; operationId: string; signal: AbortSignal }): Promise<Outcome<ConfirmationCard | null>>;
    wait?(required: { signal: AbortSignal; intervalMs: number }): Promise<void>;
    deadline(required: { timeoutMs: number }): { signal: AbortSignal; dispose(): void };
}
