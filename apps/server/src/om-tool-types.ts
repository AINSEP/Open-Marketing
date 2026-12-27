import type { CommandDefinition, CommandSurface, CommandSurfaceRequest } from '@jini-ai/mcp';
import type { DelegatedOperationReceipt } from '@jini-ai/protocol';
import { z } from 'zod';
import { idSchema, epochSchema, callContextSchema, toolCallSchema, toolOperationSchema, digestSchema,
    confirmationCardSchema, approvalChoiceSchema } from '@open-marketing/contracts';
import type { CreativeService } from '@open-marketing/creative';
import type { DispatchPermit, EffectRequest, FrozenDispatchRequest, SafetyService } from '@open-marketing/safety';
import { effectRequestSchema } from '@open-marketing/safety';
import type { routes } from './cli/http.js';
import type { ApproverRef, ApprovalResponse, CallContext, CallOptions, ConfirmationCard, ConnectorGrant, Outcome, ToolCall, ToolDescriptor, ToolOperation, ToolPage, ToolResult } from '@open-marketing/contracts';

export type ConnectorGrantTarget = { id: string; title: string };
export type ConnectorGrantInput = { context: CallContext; connectors: readonly ConnectorGrantTarget[] };
export interface ConnectorGrants {
    list(input: ConnectorGrantInput): Promise<Outcome<ConnectorGrant[]>>;
    revoke(input: ConnectorGrantInput & { operationId: string }): Promise<Outcome<{ revoked: true }>>;
}

/** Leaf dispatcher contract shared by owner ingress and the catalog implementation.
 * Unknown outcomes remain queryable for reconciliation and never authorize a retry.
 * @example const operation = await tools.operation({ context, operationId });
 */
export interface OmTools {
    connectorGrants?: ConnectorGrants;
    list(required: { context: CallContext; query?: string; limit: number; cursor?: string; names?: readonly string[] }): Promise<Outcome<ToolPage>>;
    model: {
        readonly tools: CommandSurface['tools'];
        call(required: CommandSurfaceRequest & { callContext: CallContext; operationId: string; authenticatedOwner?: boolean }): ReturnType<CommandSurface['call']>;
    };
    describe(required: { context: CallContext; name: string }): Promise<Outcome<ToolDescriptor>>;
    dispatch(required: { context: CallContext; call: ToolCall; signal?: AbortSignal; requireReadOnly?: true;
        /** Verified ingress evidence. Open local mode can admit ordinary calls without a credential. */
        authenticatedOwner?: boolean;
        onReceipt?(receipt: DelegatedOperationReceipt): void;
        /** Server-only, never parsed from a request: the owner already approved this exact write. */
        ownerApprovedRevision?: string }): Promise<Outcome<ToolResult>>;
    resumeWatch?(required: { context: CallContext; call: ToolCall; signal?: AbortSignal }): Promise<Outcome<ToolResult>>;
    operation(required: { context: CallContext; operationId: string }): Promise<Outcome<ToolOperation>>;
    card(required: { context: CallContext; operationId: string }): Promise<Outcome<ConfirmationCard | null>>;
    answer(required: { context: CallContext; response: ApprovalResponse; approver: ApproverRef }): Promise<Outcome<void>>;
    /** Boot-only owner recovery; no callbacks run and old agent authority is discarded. */
    restore(required: { context: CallContext }): Promise<Outcome<void>>;
    /** Rejects with a non-retryable boundary error if cancellation cannot be persisted/revoked. */
    cancel(required: { context: CallContext; runId: string }, optional?: { keepWaitingCards?: boolean }): Promise<void>;
    dispose(required: Record<string, never>): Promise<void>;
}

/** Stored data only; no credentials, callbacks or restored agent authority. */
/** Validate durable snapshots before the dispatcher can restore them. */
export const storedToolOperationSchema = z.strictObject({ context: callContextSchema, call: toolCallSchema,
    digest: digestSchema, revision: digestSchema, policy: z.enum(['read', 'write', 'destructive', 'spend', 'generation', 'internal']),
    expiresAt: epochSchema, card: confirmationCardSchema.optional(), approvalId: idSchema.optional(), grantChoice: approvalChoiceSchema.optional(),
    classification: confirmationCardSchema.shape.classification, state: toolOperationSchema, executing: z.boolean(),
    request: effectRequestSchema });
export type StoredToolOperation = Omit<z.infer<typeof storedToolOperationSchema>, 'request'> & { request: EffectRequest };

/** Local sandbox generation input; the server owns capability/configuration/pricing/digests.
 * A vendor binding must replace this explicitly labelled fixture before accepting vendor models. */
export const creativeToolInputSchema = z.strictObject({ prompt: z.string().min(1).max(32768).describe('Prompt for the test image.'), surface: z.enum(['image', 'video', 'audio']).describe('Output surface. The sandbox renderer only supports image.'),
    model: z.literal('sandbox').describe('Use the free local sandbox renderer.'), rightsEvidenceId: idSchema.describe('Existing rights evidence allowing the creative request.'), deadlineAt: epochSchema.describe('Operation deadline in Unix epoch milliseconds.') });
export type CreativeToolInput = z.infer<typeof creativeToolInputSchema>;
/** Application binding to the real creative lifecycle plus the one verified safety dispatcher. */
export interface CreativeToolBinding {
    service: CreativeService;
    safety: SafetyService;
    prepareEffect(required: { context: CallContext; call: ToolCall }, optional?: CallOptions): Promise<Outcome<EffectRequest>>;
    dispatchQueued(required: { context: CallContext; generationId: string; operationId: string; argumentsDigest: string }): Promise<Outcome<unknown>>;
    generate(required: { context: CallContext; input: CreativeToolInput; operationId: string }): Promise<Outcome<unknown>>;
}
export type OmToolPolicy = 'read' | 'write' | 'destructive' | 'spend' | 'generation' | 'internal';
export type ActivationTarget = { operationId: string; entityId: string } & (
    { action: 'activate' } | { action: 'raise_daily_budget'; dailyBudgetMinor: number });
type ActivationMutation<T> = ActivationTarget & { send(): Promise<Outcome<T>> };
export type ActivationGuard = <T>(input: ActivationMutation<T> & { permit: DispatchPermit }) => Promise<Outcome<T>>;

/** Known irreversible effects win over unknown declarations, which always contribute write.
 * @complexity O(e) time/space, e <=10 after wire validation; no authority is inferred here.
 */
export function toolPolicy(required: { effects: readonly string[] }): OmToolPolicy {
    if (required.effects.includes('conversion') || required.effects.includes('halt_stop')) return 'internal';
    if (required.effects.includes('ad_spend')) return 'spend';
    if (required.effects.includes('destructive')) return 'destructive';
    if (required.effects.includes('generation')) return 'generation';
    return required.effects.length > 0 && required.effects.every(effect => effect === 'read') ? 'read' : 'write';
}

export interface OmToolDefinition extends ToolDescriptor {
    /** Bind a legacy top-level operation argument from the trusted host for model calls. */
    readonly bindOperationId?: true;
    readonly inputExample?: CommandDefinition['example'];
    /** Discovery annotations only. The dispatcher retains the original schema and fingerprint. */
    readonly modelInputSchema?: ToolDescriptor['inputSchema'];
    readonly search?: { keywords: readonly string[]; queries: readonly string[] };
    readonly displayName?: string;
    readonly sourcePackage?: { readonly id: string; readonly name: string };
    /** Host-owned text included in the exact card and its argument digest. */
    readonly review?: string;
    readonly exactApproval?: true;
    /** Server-owned policy for a definition with both immediate and reviewed mutations. */
    requiresExactApproval?(required: { input: unknown }): boolean;
    /** True when this one call needs its own card: allow once or cancel, never a reused grant. */
    requiresOwnerCard?(required: { context: CallContext; input: unknown }): boolean | Promise<boolean>;
    /** For one tool that is a delete with some arguments and a plain write with others. */
    argumentPolicy?(required: { input: unknown }): OmToolPolicy;
    prepareReview?(input: { context: CallContext; input: unknown; signal?: AbortSignal; ownerAssistant?: boolean }): Promise<Outcome<EffectRequest['arguments']>>;
    readonly revision: string;
    readonly policy: OmToolPolicy;
    readonly sideEffects?: 'none' | 'local' | 'local-preference' | 'local-record' | 'external-stop' | 'external';
    readonly capability: string;
    readonly ownerRoute?: keyof typeof routes;
    /** Only server bindings provide verified financial requests; plugin metadata cannot do so. */
    readonly safety?: SafetyService;
    /** Private activation binding starts its durable lease outside the shared Safety barrier. */
    activationDispatch?(input: { context: CallContext; request: FrozenDispatchRequest; signal?: AbortSignal;
        dispatch(input: { activationGuard?: ActivationGuard }): Promise<Outcome<unknown>> }): Promise<Outcome<unknown>>;
    prepareEffect?(required: { context: CallContext; call: ToolCall }, optional?: CallOptions): Promise<Outcome<EffectRequest>>;
    readonly unavailableReason?: string;
    readonly connectionOnly?: true;
    readonly typedCapability?: string;
    readonly ownerOnly?: true;
    /** An owner action outside chat, or the exact action explicitly named in a live owner turn. */
    requiresOwnerIntent?: true | ((input: { input: unknown }) => boolean);
    /** A non-owner must obtain an exact owner continuation before invoking this write. */
    readonly delegatedOwnerApproval?: true;
    /** An attended, authenticated owner-assistant run can make this ordinary write without a card. */
    ownerAssistantWrite?: true | ((input: { context: CallContext; input: unknown }) => boolean | Promise<boolean>);
    /** Server-owned human form performs its own exact submission; never plugin metadata. */
    readonly humanInteraction?: true;
    parse(required: { input: unknown }): Outcome<unknown>;
    /** Read current metadata without calling credentials, vendor endpoints or the outbox. */
    preflight?(required: { context: CallContext; input: unknown; signal?: AbortSignal }): Promise<Outcome<void>>;
    invoke(required: { context: CallContext; input: unknown; operationId?: string; signal?: AbortSignal; authorization?: FrozenDispatchRequest; permit?: DispatchPermit; reviewed?: EffectRequest; prepared?: EffectRequest; ownerAssistantWrite?: boolean;
        activationGuard?<T>(input: ActivationMutation<T>): Promise<Outcome<T>> }): Promise<Outcome<unknown>>;
}

/** The signed-in owner's own direct action. A call carrying a run came from a chat or a
 * model-drawn surface button, whose content the owner may not have seen. */
export function isOwnerClick({ context }: { context: CallContext }): boolean {
    return context.principal.kind === 'owner' && !context.runId;
}

/** Catalog effects that always require an exact owner review. Other mutations use caller authority. */
export function toolNeedsExactApproval({ effects }: { effects: readonly string[] }): boolean {
    return effects.some(effect => ['post', 'publish', 'send', 'destructive', 'ad_spend'].includes(effect));
}

export function toolSideEffects({ definition }: { definition: OmToolDefinition }): NonNullable<OmToolDefinition['sideEffects']> {
    if (definition.policy === 'read') return definition.sideEffects ?? 'none';
    if (definition.policy === 'generation' || toolNeedsExactApproval(definition)) return 'external';
    return definition.sideEffects ?? 'local-record';
}
