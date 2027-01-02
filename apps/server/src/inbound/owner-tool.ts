import type { CallContext, Outcome, ToolCall, ToolResult } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import type { OmTools } from '../om-tool-types.js';
import type { HttpRequest } from '../ports.js';

/** An owner route that is another name for a catalog tool runs that tool: the same review, the same record and
 * the same receipt as a request from the chat. `completed` holds the tool's output; `pending` names its card.
 * @example dispatchOwnerTool({ tools, context, request, name: 'om_media_purge', input: { assetId } }); */
export async function dispatchOwnerTool(required: { tools?: Pick<OmTools, 'dispatch'> | undefined; context: CallContext; request: HttpRequest;
    name: string; input: ToolCall['input'] }, optional: { operationId?: string | undefined } = {}): Promise<Outcome<ToolResult>> {
    if (!required.tools) return localFailure({ message: 'This action is unavailable on this server' });
    const operationId = optional.operationId ?? required.request.headers?.['idempotency-key'] ?? required.context.correlationId;
    return required.tools.dispatch({ context: required.context, signal: required.request.signal,
        call: { name: required.name, input: required.input, operationId } });
}
