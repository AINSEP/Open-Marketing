import { z } from 'zod';
import { changeTagSchema, undoTagSchema, type LeadsService } from '@open-marketing/leads';
import { localFailure } from '../composition/local-auth.js';
import { leadInboxHref } from './lead-links.js';
import { serviceDefinition } from './service-definition.js';

const change = changeTagSchema.omit({ context: true, present: true }).partial({ changeId: true });
const undo = z.strictObject({ changeId: undoTagSchema.shape.undoes });
const missingId = () => localFailure<never>({ code: 'invalid_input', message: 'A lead tag operation ID is required.' });

function membership({ leads, present }: { leads: LeadsService; present: boolean }) {
    return serviceDefinition({ name: present ? 'om_leads_tag_add' : 'om_leads_tag_remove',
        capability: (present ? 'Add' : 'Remove') + ' one local tag on exact Lead IDs. Does not change Source, consent, attribution, or stage. Save the returned changeId for exact undo',
        schema: change, policy: 'write', sideEffects: 'local-record', async invoke({ context, value, operationId, signal }) {
            const changeId = value.changeId ?? operationId;
            if (!changeId) return missingId();
            const result = await leads.changeTag({ ...value, context, changeId, present }, { signal });
            return result.ok ? { ok: true, value: { ...result.value, href: leadInboxHref({ tag: result.value.tag }) } } : result;
        } });
}
export function leadTagDefinitions({ leads }: { leads: LeadsService }) {
    return [
        membership({ leads, present: true }),
        membership({ leads, present: false }),
        serviceDefinition({ name: 'om_leads_tag_undo', capability: 'Undo exactly one prior Lead tag add or removal by its returned changeId. Conflicts if any affected lead tag was edited later',
            schema: undo, policy: 'write', sideEffects: 'local-record', invoke: ({ context, value, operationId, signal }) => operationId
                ? leads.undoTag({ context, changeId: operationId, undoes: value.changeId }, { signal }) : Promise.resolve(missingId()) }),
    ];
}
