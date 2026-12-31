import { z } from 'zod';
import { digestSchema, idSchema, parseBoundary, toolDescriptorSchema, type ContactSyncCall, type Outcome } from '@open-marketing/contracts';
import type { OmToolDefinition } from '../om-tool-types.js';

const bindingSchema = z.strictObject({ pluginId: idSchema, connectionId: idSchema, accountId: idSchema });
const reference = z.strictObject({ subjectId: idSchema.optional(), remoteId: idSchema.optional() });
const change = reference.extend({ action: z.enum(['import', 'export', 'link']), fields: z.array(z.enum(['email', 'phone'])).max(2) });
const count = z.int().min(0).max(25);
const reviewSchema = bindingSchema.extend({ imports: count, exports: count, changes: z.array(change).max(25), conflicts: z.array(reference).max(25),
    skipped: count, more: z.boolean(), planDigest: digestSchema, operationId: idSchema });

export function contactSyncDefinitions({ run }: { run(call: ContactSyncCall): Promise<Outcome<unknown>> }): OmToolDefinition[] {
    return [{
        name: 'om_crm_sync_preview', capability: 'Preview contact sync', effects: ['read'], policy: 'read', revision: '1',
        description: 'Compare one CRM or audience page by email and phone. Review proposed changes and conflicts. Pass the entire result to om_crm_sync_apply. Repeat while more is true. No consent grants or deletes.',
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(bindingSchema)),
        parse: ({ input }) => parseBoundary({ schema: bindingSchema, input }),
        async invoke({ context, signal, input }) {
            const parsed = parseBoundary({ schema: bindingSchema, input });
            return parsed.ok ? run({ context, signal, binding: parsed.value }) : parsed;
        },
    }, {
        name: 'om_crm_sync_apply', capability: 'Apply reviewed contact sync page', effects: ['write'], policy: 'write', revision: '1',
        ownerOnly: true, exactApproval: true, bindOperationId: true,
        description: 'Apply the exact om_crm_sync_preview page after approval. Conflicts are never written. Continue with another preview if more is true.',
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(reviewSchema)),
        parse: ({ input }) => parseBoundary({ schema: reviewSchema, input }),
        async invoke({ context, signal, input }) {
            const parsed = parseBoundary({ schema: reviewSchema, input });
            if (!parsed.ok) return parsed;
            const { operationId: _operation, ...review } = parsed.value;
            return run({ context, signal, binding: bindingSchema.strip().parse(review), review });
        },
    }];
}
