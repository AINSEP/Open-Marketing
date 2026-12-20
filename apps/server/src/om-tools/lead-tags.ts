import { z } from 'zod';
import { changeTagSchema, undoTagSchema, type LeadsService } from '@open-marketing/leads';
import { localFailure } from '../composition/local-auth.js';
import { leadInboxHref } from './lead-links.js';
import { serviceDefinition } from './service-definition.js';

const change = changeTagSchema.omit({ context: true, present: true }).partial({ changeId: true });
const undo = z.strictObject({ changeId: undoTagSchema.shape.undoes.describe('Change ID from the previous tag receipt.') });
const missingId = () => localFailure<never>({ code: 'invalid_input', message: 'A lead tag operation ID is required.' });

function membership({ leads, present }: { leads: LeadsService; present: boolean }) {
    const search = present
        ? { keywords: ['label prospects', 'add lead tag', 'group leads'], queries: ['Label these prospects as VIP.', 'Can you tag these leads for follow-up?'] }
        : { keywords: ['remove lead label', 'untag', 'take tag off'], queries: ['Take the VIP label off these leads.', 'Can you untag these prospects?'] };
    return { ...serviceDefinition({ name: present ? 'om_leads_tag_add' : 'om_leads_tag_remove',
        capability: (present ? `Add a tag to selected leads.
Use when: You want to group existing prospects under a label such as VIP or follow-up.
Don't use when: You want to remove a label — use om_leads_tag_remove instead.
Arguments: Get exact lead IDs from om_leads_list. Pass one tag for the entire selection.
Returns: A change receipt with changeId and the inbox href. Keep changeId to undo the addition.
Side effects: Adds memberships for the specified tag. Source, consent, attribution and stage are unchanged.
Fails when: The change lacks an operation ID (invalid_input) or a requested lead is unavailable (unavailable)` : `Remove a tag from selected leads.
Use when: These prospects no longer belong in a labeled group.
Don't use when: You want to undo a whole previous tag change — use om_leads_tag_undo instead.
Arguments: Copy lead IDs from the inbox filtered by the exact tag you will remove.
Returns: A receipt with changeId for recovery and href for the tag's inbox view.
Side effects: Removes selected memberships. It retains the lead records and their source, consent, attribution and stage.
Fails when: The selection or operation ID is invalid (invalid_input) or the lead store cannot update the tag (unavailable)`),
        schema: change, policy: 'write', sideEffects: 'local-record', async invoke({ context, value, operationId, signal }) {
            const changeId = value.changeId ?? operationId;
            if (!changeId) return missingId();
            const result = await leads.changeTag({ ...value, context, changeId, present }, { signal });
            return result.ok ? { ok: true, value: { ...result.value, href: leadInboxHref({ tag: result.value.tag }) } } : result;
        } }), search };
}
export function leadTagDefinitions({ leads }: { leads: LeadsService }) {
    return [
        membership({ leads, present: true }),
        membership({ leads, present: false }),
        { ...serviceDefinition({ name: 'om_leads_tag_undo', capability: `Undo a previously recorded lead tag change.
Use when: You have a tag change receipt and want to reverse that change while it is still current.
Don't use when: You want to make a new tag assignment — use om_leads_tag_add instead.
Arguments: Pass the changeId returned when the tag was added or removed.
Returns: A tag change receipt for the reversal. Inspect the lead inbox to check membership.
Side effects: Reverses the affected memberships. Lead source, stage and consent are retained.
Fails when: A tag membership changed since the original action (conflict) or the requested operation has no ID (invalid_input)`,
            schema: undo, policy: 'write', sideEffects: 'local-record', invoke: ({ context, value, operationId, signal }) => operationId
                ? leads.undoTag({ context, changeId: operationId, undoes: value.changeId }, { signal }) : Promise.resolve(missingId()) }),
            search: { keywords: ['undo labels', 'revert tag', 'lead grouping'],
                queries: ['Undo that last change to the lead labels.', 'Can you reverse that tag removal?'] } },
    ];
}
