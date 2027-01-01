import { unsentRefusal } from './unsent-refusal.js';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { ContactRepoPort } from '@open-marketing/contacts';
import { getSchema, renameSchema, type Lead, type LeadsService } from '@open-marketing/leads';
import { localFailure } from '../composition/local-auth.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

/** Stored addresses, read only to name the person on the owner's delete card. */
export type LeadAddresses = Pick<ContactRepoPort, 'identifiersFor'>;
type Lookup = { leads: LeadsService; context: CallContext; leadId: string };

async function presentLead({ leads, context, leadId }: Lookup, { signal }: { signal?: AbortSignal }): Promise<Outcome<Lead>> {
    const found = await leads.get({ context, leadId }, { signal });
    if (!found.ok) return found;
    return found.value && !found.value.erased ? { ok: true, value: found.value } : localFailure({ message: 'This lead no longer exists.' });
}

/** Whose record the card names: the typed name and the contact's addresses, else when it arrived. */
async function whose({ lead, context }: { lead: Lead; context: CallContext }, { addresses }: { addresses?: LeadAddresses }): Promise<Outcome<string>> {
    const stored = lead.subjectId && addresses ? await addresses.identifiersFor({ context, subjectId: lead.subjectId }) : undefined;
    if (stored && !stored.ok) return stored;
    const reachable = (stored?.value ?? []).filter(item => item.kind === 'email' || item.kind === 'phone').map(item => item.normalizedValue);
    const named = [...(lead.manual ? [lead.manual.name] : []), ...reachable].join(', ').slice(0, 500);
    return { ok: true, value: named || `${lead.source.kind} enquiry from ${new Date(lead.occurredAt).toISOString().slice(0, 10)}` };
}

/** Correcting and deleting one lead. Delete writes what contact erasure writes to a lead, for this lead only. */
export function leadEditDefinitions({ leads }: { leads: LeadsService }, { addresses }: { addresses?: LeadAddresses }) {
    return [
        { ...serviceDefinition({ name: 'om_leads_rename', capability: `Correct the name saved on one lead.
Use when: A lead that was typed in, imported, or recorded from a call or booking has the wrong name.
Don't use when: You want to change its stage or tags — use om_leads_set_stage or om_leads_tag_add and om_leads_tag_remove instead.
Arguments: Use leadId from om_leads_list. name is the corrected full name, up to 160 characters.
Returns: The updated lead record.
Side effects: Changes only the saved name. Recorded consent, source and stage, and the contact's email and phone, are unchanged. This tool cannot change an email or phone.
Fails when: The name is empty or too long (invalid_input), the lead came from a form and has no saved name (invalid_input), or it was deleted or cannot be found (unavailable)`,
            schema: renameSchema.omit({ context: true }), policy: 'write',
            async invoke({ context, value, signal }) {
                const found = await presentLead({ leads, context, leadId: value.leadId }, { signal });
                if (!found.ok) return unsentRefusal({ result: found });
                if (!found.value.manual) return unsentRefusal({ result: localFailure({ code: 'invalid_input', message: 'This lead came from a form, so it has no saved name to change.' }) });
                return leads.rename({ context, ...value }, { signal });
            } }),
            search: { keywords: ['correct lead name', 'rename prospect', 'misspelled name'],
                queries: ['That lead’s name is spelled wrong, fix it.', 'Rename this prospect.'] } },
        { ...serviceDefinition({ name: 'om_leads_delete', capability: `Delete one lead from the inbox.
Use when: One enquiry was added by mistake or the owner wants that lead removed.
Don't use when: A person asked for their data to be erased — use om_privacy_request_erasure, which removes the whole contact. For a junk enquiry, om_leads_set_stage with spam keeps its record.
Arguments: Use leadId from om_leads_list. The owner approves on a card that shows whose lead it is.
Returns: An object with leadId and deleted. Check deleted before reporting success.
Side effects: Permanently removes the lead's saved name, source label, consent note and link to the contact, and hides its tags. These stay: an unnamed record with its stage, source kind, dates and campaign attribution, no longer shown in the Leads inbox or lead lists but, unless typed in by hand or marked spam, still counted in enquiry totals; its stage and tag history; the contact with their email and phone; web visits and form answers; earlier alerts and the record of this approval. Importing the same row again does not bring it back.
Fails when: The lead was already deleted or cannot be found (unavailable)`,
            schema: getSchema.omit({ context: true }), policy: 'destructive',
            async prepareReview({ context, value, signal }) {
                const found = await presentLead({ leads, context, leadId: value.leadId }, { signal });
                if (!found.ok) return found;
                const name = await whose({ lead: found.value, context }, { addresses });
                return name.ok ? workspaceItemReview({ title: 'Delete this lead?', name: name.value, kind: 'Lead' }) : name;
            },
            async invoke({ context, value, signal }) {
                const removed = await leads.purgeLead({ context, ...value }, { signal });
                return removed.ok ? { ok: true, value: { leadId: value.leadId, deleted: true } } : removed;
            } }),
            search: { keywords: ['delete lead', 'remove prospect', 'enquiry added by mistake'],
                queries: ['Delete that lead.', 'Remove this prospect from the inbox.'] } },
    ];
}
