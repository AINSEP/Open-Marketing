import { z } from 'zod';
import { changeTagSchema, undoTagSchema, type LeadsService } from '@open-marketing/leads';
import { localFailure } from '../composition/local-auth.js';
import { leadInboxHref } from './lead-links.js';
import { serviceDefinition } from './service-definition.js';

const change = changeTagSchema.omit({ context: true, present: true }).partial({ changeId: true });
const undo = z.strictObject({ changeId: undoTagSchema.shape.undoes });
const missingId = () => localFailure<never>({ code: 'invalid_input', message: 'A lead tag operation ID is required.' });

function membership({ leads, present }: { leads: LeadsService; present: boolean }) {
    const search = present
        ? { keywords: ['label prospects', 'add lead tag', 'group leads'], queries: ['Label these prospects as VIP.', 'Can you tag these leads for follow-up?'] }
        : { keywords: ['remove lead label', 'untag', 'take tag off'], queries: ['Take the VIP label off these leads.', 'Can you untag these prospects?'] };
    return { ...serviceDefinition({ name: present ? 'om_leads_tag_add' : 'om_leads_tag_remove',
        capability: (present ? 'Label the selected leads' : 'Remove a label from the selected leads') + '. Use exact Lead IDs. Source, consent, attribution and stage stay as saved. Keep the changeId to undo the change',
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
        { ...serviceDefinition({ name: 'om_leads_tag_undo', capability: 'Undo the last matching lead tag change. Use the returned changeId. Conflicts if any affected tag was edited later',
            schema: undo, policy: 'write', sideEffects: 'local-record', invoke: ({ context, value, operationId, signal }) => operationId
                ? leads.undoTag({ context, changeId: operationId, undoes: value.changeId }, { signal }) : Promise.resolve(missingId()) }),
            search: { keywords: ['undo labels', 'revert tag', 'lead grouping'],
                queries: ['Undo that last change to the lead labels.', 'Can you reverse that tag removal?'] } },
    ];
}
