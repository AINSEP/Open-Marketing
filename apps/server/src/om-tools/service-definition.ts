import { parseBoundary, toolFailureDetailSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import { toolInputSchema } from '../om-tool-schema.js';
import { parseToolOutput } from './output-failure.js';
import type { z } from 'zod';
import type { routes } from '../cli/http.js';
import type { OmToolDefinition } from '../om-tool-types.js';

/** A small schema-bound call to an existing service. The owner identity is projected for named
 * reads only; writes receive the authenticated principal without substitution.
 * @complexity O(input bytes) validation; one injected service call, no dependency construction.
 */
export function serviceDefinition<T>(required: { name: string; capability: string; schema: z.ZodType<T>; policy: 'read' | 'write' | 'destructive';
    bindOperationId?: true; ownerRoute?: keyof typeof routes; ownerOnly?: true; delegatedOwnerApproval?: true; preservePrincipal?: true; outputSchema?: z.ZodType; sideEffects?: OmToolDefinition['sideEffects']; effects?: OmToolDefinition['effects'];
    prepareReview?(input: { context: CallContext; value: T; signal?: AbortSignal }): ReturnType<NonNullable<OmToolDefinition['prepareReview']>>;
    invoke(input: { context: CallContext; value: T; reviewedArguments?: Readonly<Record<string, unknown>>; operationId?: string; signal?: AbortSignal }): Promise<Outcome<unknown>> }): OmToolDefinition {
    const inputSchema = toolInputSchema({ schema: required.schema });
    return { name: required.name, capability: required.capability, description: required.capability + '.',
        effects: required.effects ?? [required.policy], policy: required.policy, revision: '1', ownerRoute: required.ownerRoute, bindOperationId: required.bindOperationId,
        ownerOnly: required.ownerOnly ?? required.delegatedOwnerApproval, delegatedOwnerApproval: required.delegatedOwnerApproval, sideEffects: required.sideEffects,
        inputSchema, parse: input => parseToolInput({ ...input, schema: required.schema, inputSchema }),
        ...(required.prepareReview ? { prepareReview: prepareServiceReview({ schema: required.schema, review: required.prepareReview }) } : {}),
        invoke: async input => {
            const parsed = parseToolInput({ ...input, schema: required.schema, inputSchema });
            if (!parsed.ok) return parsed;
            const context = required.policy === 'read' && !required.preservePrincipal ? scopedReadContext(input) : input.context;
            const result = await required.invoke({ context, value: parsed.value, operationId: input.operationId, signal: input.signal,
                ...(input.reviewed ? { reviewedArguments: input.reviewed.arguments } : {}) });
            return result.ok && required.outputSchema ? parseToolOutput({ schema: required.outputSchema, value: result.value }) : result;
        } };
}
/** Report declared fields and fixed reasons only. Zod messages and keys in arbitrary records may contain submitted data. */
export function parseToolInput<T>({ schema, inputSchema, input }: { schema: z.ZodType<T>; inputSchema: unknown; input: unknown }, options?: { showAcceptedValues?: true }): Outcome<T> {
    const parsed = schema.safeParse(input);
    if (parsed.success) return { ok: true, value: parsed.data };
    const issue = parsed.error.issues[0];
    const path = declaredPath({ schema: inputSchema, parts: issue.path });
    const reason = options?.showAcceptedValues ? acceptedValues({ issue }) : undefined;
    const detail = toolFailureDetailSchema.safeParse(path + ': ' + (reason ?? validationReason({ issue })));
    return { ok: false, error: { code: 'invalid_input', message: detail.data ?? 'Boundary validation failed', retryable: false } };
}

function acceptedValues({ issue }: { issue: z.core.$ZodIssue }): string | undefined {
    if (issue.code === 'invalid_value') return choiceDetail({ prefix: 'choose one of ', values: issue.values });
    if (issue.code === 'custom') return choiceDetail({ prefix: 'provide exactly one of ', values: issue.params?.requiredFields });
}

function choiceDetail({ prefix, values }: { prefix: string; values: unknown }): string | undefined {
    if (!Array.isArray(values) || !values.length || values.length > 12) return;
    if (!values.every(value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(value))) return;
    return prefix + values.join(', ');
}

function declaredPath({ schema, parts }: { schema: unknown; parts: readonly PropertyKey[] }): string {
    let current = schema;
    let path = '';
    for (const part of parts) {
        const node = schemaRecord({ value: current });
        if (typeof part === 'number' && node?.items) {
            current = node.items;
            path += '[' + part + ']';
            continue;
        }
        const properties = schemaRecord({ value: node?.properties });
        if (typeof part !== 'string' || !properties || !Object.hasOwn(properties, part)) return '';
        current = properties[part];
        path = path ? path + '.' + part : part;
    }
    return path;
}

function schemaRecord({ value }: { value: unknown }): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function validationReason({ issue }: { issue: z.core.$ZodIssue }): string {
    switch (issue.code) {
        case 'too_small': return issue.origin === 'string' && issue.minimum === 1 ? 'must not be empty' : 'is below the minimum';
        case 'too_big': return 'exceeds the maximum';
        case 'invalid_value': return 'use a supported value';
        case 'invalid_type': return 'has the wrong type or is missing';
        default: return 'has an invalid format';
    }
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
