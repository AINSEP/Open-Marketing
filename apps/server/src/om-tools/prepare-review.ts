import type { CallContext, Outcome } from '@open-marketing/contracts';
import { parseBoundary, reviewCopySchema } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition, StoredToolOperation as Operation } from '../om-tool-types.js';
import { checkedDigest } from './dispatch-operation.js';

/** Add server-resolved targets to the card's digest before any external work. */
export async function prepareExactReview(input: { operation: Operation; definition: OmToolDefinition; context: CallContext;
    signal: AbortSignal; persist(input: { operation: Operation }): Promise<boolean> }): Promise<Outcome<void>> {
    const { operation, definition } = input;
    const prepared = await definition.prepareReview!({ context: input.context, input: operation.call.input, signal: input.signal })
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

/** Snapshot display copy after server-resolved and financial review have finished. */
export function freezeReviewCopy({ operation, definition }: { operation: Operation; definition: OmToolDefinition }): Outcome<void> {
    if (!definition.reviewCopy || operation.state.status !== 'pending') return { ok: true, value: undefined };
    try {
        const copy = definition.reviewCopy({ arguments: structuredClone(operation.request.arguments) });
        if (!copy) return { ok: true, value: undefined };
        const parsed = parseBoundary({ schema: reviewCopySchema, input: copy });
        if (!parsed.ok) return parsed;
        operation.request = { ...operation.request, ...parsed.value };
        return { ok: true, value: undefined };
    } catch { return localFailure({ code: 'unavailable', message: 'Tool review copy unavailable' }); }
}
