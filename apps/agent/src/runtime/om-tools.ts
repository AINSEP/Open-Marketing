/** Shared OM tool and approval continuation for provider turns and native CLI MCP calls. */
import { z } from 'zod';
import { boundedJsonSchema, idSchema, agentPluginUsageItemSchema, addonSummarySchema, confirmationCardSchema, operationPollSchema, parseBoundary, postGuardName, toolFailureDetailSchema, toolFailureDetails, toolFailureReasons, toolDisplayNameSchema, toolCallSchema, toolImageOutputSchema, toolOperationSchema, toolResultSchema } from '@open-marketing/contracts';
import type { AgentPluginUsageItem, AppError, ClockPort, ConfirmationCard, IdPort, RunEvent, StartRunRequest, ToolCall, ToolDescriptor, ToolOperation, ToolResult, ToolResultPayload } from '@open-marketing/contracts';
import type { ProviderToolCall, ProviderToolResult } from '@jini-ai/agent-runtime/providers/tool-turn';
import { META_TOOLS } from '@jini-ai/mcp';
import type { ModelClient, ModelToolReply } from '../ports.js';
type CompletedResult = Extract<ToolResult, { status: 'completed' }>;
interface ToolState { request: StartRunRequest; signal: AbortSignal; tools: readonly ToolDescriptor[] }
interface ToolDependencies { client: ModelClient; clock: ClockPort; ids: IdPort }
interface ToolExecution {
 state: ToolState; deps: ToolDependencies;
 isActive(required: Record<string, never>): boolean;
 pluginUsed?(required: AgentPluginUsageItem): void;
 emit(required: { kind: RunEvent['kind']; payload: RunEvent['payload'] }): void;
}
/** Validate before invoking OM and after its result. Jini's callback stays open during approval.
 * @example await executeOmTool({ call, state, deps, isActive, emit });
 * @complexity O(b) validation with shared 64 KiB/depth bounds; bounded one-second polling.
 */
export async function executeOmTool(required: ToolExecution & { call: ProviderToolCall }): Promise<ProviderToolResult> {
    if (!required.isActive({})) throw new Error('Model run cancelled');
    const call = admittedToolCall(required);
    const target = targetCall({ call: call.value });
    await publishToolRequest({ ...required, target, delegated: target !== call.value });
    const result = await required.deps.client.executeTool({ run: required.state.request, call: call.value, signal: required.state.signal });
    if (!required.isActive({})) throw new Error('Model tool unavailable');
    if (!result.ok) {
        if (result.unknownOutcome) {
            publishToolFailure({ emit: required.emit, operationId: target.operationId, status: 'unknown', code: result.error.code });
            throw new Error('Tool outcome unknown');
        }
        const reason = publicFailureDetail({ error: result.error });
        return publishToolFailure({ emit: required.emit, operationId: target.operationId, status: 'failed', code: result.error.code, failureStage: result.failureStage, reason });
    }
    const parsed = parseBoundary({ schema: toolResultSchema, input: result.value });
    if (!parsed.ok) throw new Error('Model tool result unavailable');
    checkPendingIdentity({ result: parsed.value, operationId: target.operationId });
    if (result.toolPlugin) required.pluginUsed?.(result.toolPlugin);
    const completed = parsed.value.status === 'pending'
        ? await awaitOperation({ ...required, pending: parsed.value, postReview: target.name === postGuardName }) : parsed.value;
    if ('isError' in completed) return completed;
    if (completed.status !== 'completed') return notApproved({ status: completed.status, name: target.name });
    return deliverResult({ ...required, target: target, completed, direct: parsed.value.status === 'completed' });
}

async function publishToolRequest(required: ToolExecution & { target: ToolCall; delegated: boolean }): Promise<void> {
    const { state, target, deps } = required;
    const label = required.delegated ? await deps.client.toolDisplayName?.({
        run: state.request, name: target.name, operationId: target.operationId, signal: state.signal,
    }).catch(() => { /* The display label is optional. The tool event still identifies the call. */ return undefined; }) : undefined;
    if (!required.isActive({})) throw new Error('Model run cancelled');
    const displayName = toolDisplayNameSchema.safeParse(label).data;
    required.emit({ kind: 'tool_requested', payload: { type: 'tool_requested', call: target, ...(displayName ? { displayName } : {}) } });
}

function notApproved({ status, name }: { status: 'interrupted' | 'cancelled'; name: string }): ProviderToolResult {
    if (status === 'interrupted') return { isError: true, content: postReviewInterrupted };
    if (name === postGuardName) return { content: JSON.stringify({ status: 'declined' }) };
    return { isError: true, content: 'You canceled this approval request. Do not retry unless the user asks.' };
}

const guidanceSourceSchema = z.object({
    source: addonSummarySchema.pick({ id: true, name: true }).extend({ kind: z.literal('agent-plugin') }),
    instructions: z.string().refine(text => text.trim().length > 0),
});

/** Recognize guidance only from the reserved instruction source. */
function deliveredSource(required: { call: ProviderToolCall; target: ToolCall; direct: boolean; output: unknown }) {
    if (!required.direct || !isDelegated({ name: required.call.name }) || !/^addon_agent_plugin_[a-z0-9_]+$/.test(required.target.name)) return;
    return guidanceSourceSchema.safeParse(required.output).data?.source;
}

/** Show a picture to the model as an image. The saved conversation keeps only its text, because the picture would fill the history. */
function modelContent({ completed }: { completed: CompletedResult }): { content: ProviderToolResult['content']; result: CompletedResult } {
    const picture = toolImageOutputSchema.safeParse(completed.output).data;
    if (!picture) return { content: JSON.stringify(completed.output), result: completed };
    const { image, text } = picture;
    return { content: [{ type: 'text', text }, { type: 'image', ...image }], result: { ...completed, output: { text } } };
}

function deliverResult(required: ToolExecution & { call: ProviderToolCall; target: ToolCall; direct: boolean; completed: CompletedResult }): ProviderToolResult {
    if (!required.isActive({})) throw new Error('Model tool unavailable');
    const source = deliveredSource({ ...required, output: required.completed.output });
    if (source && required.state.request.excludedAgentPluginIds?.includes(source.id)) {
        return publishToolFailure({ emit: required.emit, operationId: required.target.operationId, status: 'failed', code: 'forbidden', reason: 'Plugin guidance is excluded in this conversation.' });
    }
    const { content, result } = modelContent({ completed: required.completed });
    required.emit({ kind: 'tool_result', payload: { type: 'tool_result', operationId: required.target.operationId, result } });
    const plugin = source && agentPluginUsageItemSchema.safeParse({ id: source.id, name: source.name }).data;
    if (plugin) required.pluginUsed?.(plugin);
    return { content };
}
function publicFailureDetail({ error }: { error: AppError }) {
    const { reason, message } = error;
    return reason && reason !== 'frontend_attachment_stale' ? toolFailureDetails[reason] : toolFailureDetailSchema.safeParse(message).data;
}
/** Use the same public code and reason in the run transcript and the model tool reply. */
function publishToolFailure(required: Pick<ToolExecution, 'emit'> & { operationId: string; status: 'failed' | 'unknown'; code: AppError['code']; failureStage?: ModelToolReply['failureStage']; reason?: z.infer<typeof toolFailureDetailSchema> | 'Plugin guidance is excluded in this conversation.' }): ProviderToolResult & { isError: true } {
    const { code, status, operationId } = required;
    const result: ToolResultPayload['result'] = status === 'unknown'
        ? { status, error: { code, message: 'OM could not verify the outcome. Reconcile before retrying.' } }
        : { status, error: { code, message: required.reason ?? toolFailureMessage({ code, stage: required.failureStage }) } };
    const payload: ToolResultPayload = { type: 'tool_result', operationId, result };
    required.emit({ kind: 'tool_result', payload });
    return { content: JSON.stringify(result.error), isError: true };
}
function toolFailureMessage({ code, stage }: { code: AppError['code']; stage?: ModelToolReply['failureStage'] }) {
    if (stage === 'invalid_command_arguments') return 'The tool arguments need correction.';
    if (stage === 'invalid_envelope') return 'The tool request is not in the expected format.';
    return toolFailureReasons[code];
}
function admittedToolCall(required: ToolExecution & { call: ProviderToolCall }): { ok: true; value: ToolCall } {
    const parsed = parseBoundary({ schema: toolCallSchema, input: { name: required.call.name, input: required.call.input, operationId: required.deps.ids.next({}) } });
    if (!parsed.ok || !required.state.tools.some(tool => tool.name === required.call.name)) throw new Error('Model tool unavailable');
    return parsed;
}
function checkPendingIdentity(required: { result: ToolResult; operationId: string }): void {
    if (required.result.status === 'pending' && required.result.operationId !== required.operationId) throw new Error('Pending tool identity differs');
}

/** Agent mints the target identity once per invocation; model input cannot borrow a prior approval. */
const targetEnvelope = z.object({ toolId: idSchema, input: boundedJsonSchema.optional() });

function targetCall({ call }: { call: ToolCall }): ToolCall {
    if (!isDelegated({ name: call.name })) return call;
    const target = targetEnvelope.safeParse(call.input);
    return target.success ? { name: target.data.toolId, input: target.data.input ?? {}, operationId: call.operationId } : call;
}

function isDelegated({ name }: { name: string }): boolean {
    return name === META_TOOLS.execute || name === META_TOOLS.executeReadonly;
}

/** Overall deadline is exactly the run deadline, capped by its grant. Cancellation wins late polls.
 * Pending cards are authoritative server values; an approved result is fed to the active Jini loop.
 * @complexity At most one poll/sec until the run deadline; constant polling storage.
 */
async function awaitOperation(required: ToolExecution & { pending: Extract<ToolResult, { status: 'pending' }>; postReview: boolean }): Promise<Extract<ToolResult, { status: 'completed' }> | { status: 'cancelled' } | { status: 'interrupted' } | (ProviderToolResult & { isError: true })> {
    const { state, deps, pending } = required;
    const poll = operationPollSchema.parse({ operationId: pending.operationId, intervalMs: 1000,
        deadlineAt: Math.min(state.request.deadlineAt ?? state.request.grant.expiresAt, state.request.grant.expiresAt) });
    if (!deps.client.operation || !deps.client.wait) throw new Error('Approval continuation unavailable');
    required.emit({ kind: 'tool_result', payload: { type: 'tool_result', operationId: poll.operationId, result: pending } });
    const card = await publishCard({ ...required, operationId: poll.operationId });
    while (pollActive({ ...required, deadlineAt: poll.deadlineAt })) {
        await deps.client.wait({ signal: state.signal, intervalMs: poll.intervalMs });
        if (!pollActive({ ...required, deadlineAt: poll.deadlineAt })) throw new Error('Approval wait expired');
        const operation = await readOperation({ ...required, operationId: poll.operationId });
        if (operation.status === 'pending') continue;
        resolveCard({ ...required, card, operation });
        switch (operation.status) {
            case 'completed': return { status: 'completed', output: operation.output };
            case 'cancelled': return { status: 'cancelled' };
            case 'failed':
                return publishToolFailure({ emit: required.emit, operationId: poll.operationId, status: operation.status,
                    code: operation.error.code, reason: publicFailureDetail({ error: operation.error }) });
            case 'unknown':
                publishToolFailure({ emit: required.emit, operationId: poll.operationId, status: operation.status, code: operation.error.code });
                throw new Error('Approval outcome unknown');
            case 'interrupted': return interruptedApproval(required);
        }
    }
    throw new Error('Approval wait interrupted');
}
const postReviewInterrupted = 'The approval was interrupted. Nothing was posted. Ask to try again for a new approval card.';

function interruptedApproval(required: ToolExecution & { postReview: boolean }): { status: 'interrupted' } {
    if (!required.postReview) throw new Error('Approval operation interrupted');
    required.emit({ kind: 'delta', payload: { text: '\n\n' + postReviewInterrupted } });
    return { status: 'interrupted' };
}

function pollActive(required: ToolExecution & { deadlineAt: number }): boolean {
    return required.isActive({}) && required.deps.clock.now({}) < required.deadlineAt;
}
/** One authoritative, identity-bound poll. The run signal also bounds its transport deadline. */
async function readOperation(required: ToolExecution & { operationId: string }): Promise<ToolOperation> {
    const result = await required.deps.client.operation!({ run: required.state.request, operationId: required.operationId, signal: required.state.signal });
    if (!required.isActive({}) || !result.ok) throw new Error('Approval operation unavailable');
    const parsed = parseBoundary({ schema: toolOperationSchema, input: result.value });
    if (!parsed.ok || parsed.value.operationId !== required.operationId) throw new Error('Approval operation identity differs');
    return parsed.value;
}
async function publishCard(required: ToolExecution & { operationId: string }): Promise<ConfirmationCard | null> {
    if (!required.deps.client.readCard) return null;
    const result = await required.deps.client.readCard({ run: required.state.request, operationId: required.operationId, signal: required.state.signal });
    if (!result.ok || !required.isActive({})) throw new Error('Approval card unavailable');
    if (!result.value) return null; // Owner may have answered before this read.
    const parsed = parseBoundary({ schema: confirmationCardSchema, input: result.value });
    if (!parsed.ok || parsed.value.operationId !== required.operationId) throw new Error('Approval card identity differs');
    required.emit({ kind: 'tool_requested', payload: { type: 'confirmation', card: parsed.value } });
    return parsed.value;
}
function resolveCard(required: ToolExecution & { card: ConfirmationCard | null; operation: ToolOperation }): void {
    if (!required.card) return;
    const { status: operationStatus } = required.operation;
    const status = operationStatus === 'failed' || operationStatus === 'pending' ? 'interrupted' : operationStatus;
    required.emit({ kind: 'tool_result', payload: { type: 'confirmation_resolved', cardId: required.card.cardId,
        operationId: required.operation.operationId, status } });
}

