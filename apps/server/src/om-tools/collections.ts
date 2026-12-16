import { boundedJsonSchema, parseBoundary, toolDescriptorSchema, type CallContext } from '@open-marketing/contracts';
import type { CollectionsHost } from '../collections/types.js';
import { collectionEntryDeleteInputSchema } from '../collections/host.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { workspaceItemReview } from './service-definition.js';

/** Jini's Collections catalog as OM tools. Absent composition advertises nothing.
 * Destructive entries (tombstone, entry delete) keep their approval card through the dispatcher.
 * @complexity O(c) descriptors for c catalog entries; inputs and outputs stay bounded.
 */
export function collectionsDefinitions(required: { collections?: CollectionsHost }): OmToolDefinition[] {
    const collections = required.collections;
    if (!collections) return [];
    return collections.tools.map(tool => {
        const schema = tool.name === 'collections_entry_delete' ? collectionEntryDeleteInputSchema : boundedJsonSchema;
        const review = tool.review;
        const prepareReview = review ? async ({ context, input, signal }: { context: CallContext; input: unknown; signal?: AbortSignal }) => {
            const parsed = parseBoundary({ schema: collectionEntryDeleteInputSchema, input });
            if (!parsed.ok) return parsed;
            const prepared = await review({ context, input: parsed.value, signal });
            if (!prepared.ok) return prepared;
            return workspaceItemReview({ title: prepared.value.title, name: prepared.value.name, kind: prepared.value.kind });
        } : undefined;
        return {
            name: tool.name,
            capability: tool.description,
            description: tool.description,
            effects: [tool.effects],
            policy: tool.effects,
            revision: '1',
            inputSchema: toolDescriptorSchema.shape.inputSchema.parse(tool.inputSchema),
            parse: input => parseBoundary({ schema, input: input.input ?? {} }),
            ...(prepareReview ? { prepareReview } : {}),
            async invoke({ context, input, operationId, signal }) {
                const parsed = parseBoundary({ schema, input });
                if (!parsed.ok) return parsed;
                return tool.invoke({ context, input: parsed.value, operationId, signal });
            },
        };
    });
}
