import type { CallContext, Outcome } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition, StoredToolOperation as Operation } from '../om-tool-types.js';
import { checkedDigest } from './dispatch-operation.js';

/** Add server-resolved targets to the card's digest before any external work. */
export async function prepareExactReview(input: { operation: Operation; definition: OmToolDefinition; context: CallContext;
    signal: AbortSignal; ownerAssistant?: boolean; persist(input: { operation: Operation }): Promise<boolean> }): Promise<Outcome<void>> {
    const { operation, definition } = input;
    const prepared = await definition.prepareReview!({ context: input.context, input: operation.call.input, signal: input.signal, ownerAssistant: input.ownerAssistant })
        .catch(() => localFailure<never>({ code: 'unavailable', message: 'Tool review unavailable' }));
    if (!prepared.ok) {
        if (operation.state.status === 'pending') operation.state = { status: 'failed', operationId: operation.call.operationId, error: prepared.error };
        await input.persist(input);
        return prepared;
    }
    const args = { ...prepared.value, ...operation.request.arguments };
    operation.request = { ...operation.request, arguments: args,
        envelope: { ...operation.request.envelope, argumentsDigest: checkedDigest({ value: args }) } };
    return { ok: true, value: undefined };
}
