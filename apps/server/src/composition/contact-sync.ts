import { z } from 'zod';
import { digestSchema, idSchema, parseBoundary, toolDescriptorSchema, type ContactSyncCall, type Outcome } from '@open-marketing/contracts';
import type { OmToolDefinition } from '../om-tool-types.js';

const bindingSchema = z.strictObject({
    pluginId: idSchema.describe('Plugin providing the contact directory.'),
    connectionId: idSchema.describe('Saved connection to the directory.'),
    accountId: idSchema.describe('Account containing the contacts to compare.'),
});
const reference = z.strictObject({
    subjectId: idSchema.optional().describe('Local contact ID when known.'),
    remoteId: idSchema.optional().describe('Directory contact ID when known.'),
});
const change = reference.extend({
    action: z.enum(['import', 'export', 'link']).describe('Proposed direction or link between matching contacts.'),
    fields: z.array(z.enum(['email', 'phone'])).max(2).describe('Contact fields that differ between the records.'),
});
const count = z.int().min(0).max(25);
const reviewSchema = bindingSchema.extend({
    imports: count.describe('Number of proposed imports.'), exports: count.describe('Number of proposed exports.'),
    changes: z.array(change).max(25).describe('Exact changes from the preview.'),
    conflicts: z.array(reference).max(25).describe('Conflicting contacts excluded from writes.'),
    skipped: count.describe('Number of skipped records.'), more: z.boolean().describe('Whether another page remains.'),
    planDigest: digestSchema.describe('Digest of the reviewed page.'), operationId: idSchema,
});

export function contactSyncDefinitions({ run }: { run(call: ContactSyncCall): Promise<Outcome<unknown>> }): OmToolDefinition[] {
    return [{
        name: 'om_crm_sync_preview', capability: 'Preview contact sync', effects: ['read'], policy: 'read', revision: '1',
        description: `Compare one page of contacts by email and phone.
Use when: Review changes before syncing a connected directory. No consent grants or deletions.
Returns: Proposed changes, conflicts, counts and a digest. Pass the entire result to om_crm_sync_apply.
Fails when: The directory or saved contact page cannot be read.`,
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(bindingSchema)),
        parse: ({ input }) => parseBoundary({ schema: bindingSchema, input }),
        async invoke({ context, signal, input }) {
            const parsed = parseBoundary({ schema: bindingSchema, input });
            return parsed.ok ? run({ context, signal, binding: parsed.value }) : parsed;
        },
    }, {
        name: 'om_crm_sync_apply', capability: 'Apply reviewed contact sync page', effects: ['write'], policy: 'write', revision: '1',
        ownerOnly: true, exactApproval: true, bindOperationId: true,
        description: `Apply one reviewed contact sync page after approval.
Use when: Submit the exact om_crm_sync_preview result. Conflicting records are skipped.
Returns: Changes, conflicts and counts. Preview another page if more is true.
Fails when: The page changed or sync stopped. Check uncertain writes before previewing again.`,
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
