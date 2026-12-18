import { parseBoundary, type CallContext, type Outcome } from '@open-marketing/contracts';
import { toolInputSchema } from '../om-tool-schema.js';
import type { z } from 'zod';
import type { routes } from '../cli/http.js';
import type { OmToolDefinition } from '../om-tool-types.js';

/** A small schema-bound call to an existing service. The owner identity is projected for named
 * reads only; writes receive the authenticated principal without substitution.
 * @complexity O(input bytes) validation; one injected service call, no dependency construction.
 */
export function serviceDefinition<T>(required: { name: string; capability: string; schema: z.ZodType<T>; policy: 'read' | 'write' | 'destructive';
    bindOperationId?: true; ownerRoute?: keyof typeof routes; ownerOnly?: true; delegatedOwnerApproval?: true; preservePrincipal?: true; outputSchema?: z.ZodType; sideEffects?: OmToolDefinition['sideEffects']; effects?: OmToolDefinition['effects']; searchKeywords?: readonly string[];
    prepareReview?(input: { context: CallContext; value: T; signal?: AbortSignal }): ReturnType<NonNullable<OmToolDefinition['prepareReview']>>;
    invoke(input: { context: CallContext; value: T; operationId?: string; signal?: AbortSignal }): Promise<Outcome<unknown>> }): OmToolDefinition {
    return { name: required.name, capability: required.capability, description: required.capability + '. Returns the scoped service result. Invalid inputs or missing authority fail explicitly.',
        effects: required.effects ?? [required.policy], policy: required.policy, revision: '1', ownerRoute: required.ownerRoute, bindOperationId: required.bindOperationId,
        ownerOnly: required.ownerOnly ?? required.delegatedOwnerApproval, delegatedOwnerApproval: required.delegatedOwnerApproval, sideEffects: required.sideEffects,
        ...(required.searchKeywords ? { searchKeywords: required.searchKeywords } : {}),
        inputSchema: toolInputSchema({ schema: required.schema }), parse: input => parseBoundary({ schema: required.schema, input: input.input }),
        ...(required.prepareReview ? { prepareReview: prepareServiceReview({ schema: required.schema, review: required.prepareReview }) } : {}),
        invoke: async input => {
            const parsed = parseBoundary({ schema: required.schema, input: input.input });
            if (!parsed.ok) return parsed;
            const context = required.policy === 'read' && !required.preservePrincipal ? scopedReadContext(input) : input.context;
            const result = await required.invoke({ context, value: parsed.value, operationId: input.operationId, signal: input.signal });
            return result.ok && required.outputSchema ? parseBoundary({ schema: required.outputSchema, input: result.value }) : result;
        } };
}
/** Fixed owner read projections share the already-authenticated workspace, retaining run/trace IDs. */
export function scopedReadContext(required: { context: CallContext }): CallContext {
    return { ...required.context, principal: { kind: 'owner', ownerId: required.context.scope.ownerId } };
}

function prepareServiceReview<T>({ schema, review }: { schema: z.ZodType<T>;
    review(input: { context: CallContext; value: T; signal?: AbortSignal }): ReturnType<NonNullable<OmToolDefinition['prepareReview']>>;
}): NonNullable<OmToolDefinition['prepareReview']> {
    return async ({ context, input, signal }) => {
        const parsed = parseBoundary({ schema, input });
        return parsed.ok ? review({ context, value: parsed.value, signal }) : parsed;
    };
}

/** These records belong to the authenticated workspace, with no separate external account. */
export function workspaceItemReview({ title, name, kind }: { title: string; name: string; kind: string }) {
    return { ok: true as const, value: { reviewTitle: title, reviewFacts: [
        { label: 'Name', value: name }, { label: 'Kind', value: kind }, { label: 'Account', value: 'Open Marketing workspace' },
    ] } };
}
