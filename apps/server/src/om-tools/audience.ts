import { z } from 'zod';
import { pageQuerySchema } from '@open-marketing/contracts';
import type { ContactService } from '@open-marketing/contacts';
import { localFailure } from '../composition/local-auth.js';
import { audienceSchemas, type Audience } from '../composition/audience-segments.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

const { saveInput, membersInput, sendInput, segmentKey } = audienceSchemas;
const contactPage = z.strictObject({ page: z.strictObject({ limit: z.number().int().min(1).max(100).describe('Maximum contacts to return.'), cursor: z.string().max(16).optional().describe('Continuation returned by the previous contact page.') }).describe('Pagination for the contact directory.') });
export const audienceReadToolNames = ['om_contacts_list', 'om_audience_segments_list', 'om_audience_segment_members'] as const;

/** Contacts list is metadata only: subject ID, created time, timezone and merge lineage, never addresses. */
export function contactListDefinitions(required: { contacts?: ContactService }): OmToolDefinition[] {
    const contacts = required.contacts;
    if (!contacts) return [];
    return [{ ...serviceDefinition({ name: 'om_contacts_list', policy: 'read', schema: contactPage,
        capability: `List active contacts and their saved time zones.
Use when: You want to browse the contact directory and identify a subject record.
Don't use when: You already have an email or phone number and need its matching contact — use om_contacts_resolve instead.
Arguments: Continue with cursor from the previous contact page.
Returns: A page of contact metadata without addresses. Pass subjectId to om_leads_list for a person's leads.
Side effects: None; read-only.
Fails when: The contact page input is invalid (invalid_input) or the directory cannot be read (unavailable)`,
        invoke: ({ context, value, signal }) => contacts.list({ context, ...value }, { signal }) }),
        search: { keywords: ['address book', 'people list', 'contact directory'],
            queries: ['Who is in my contact list?', 'Show my active contacts and their time zones.'] } }];
}

function missing() {
    return localFailure<never>({ code: 'unavailable', message: 'No audience segment with that ID in this workspace.' });
}

/** Segments the assistant can create from plain language, their members, and the send-to-ad-platform action. */
export function audienceDefinitions(required: { audience?: Audience }): OmToolDefinition[] {
    const audience = required.audience;
    if (!audience) return [];
    return [
        { ...serviceDefinition({ name: 'om_audience_segment_save', policy: 'write', schema: saveInput,
            capability: `Save or edit a named audience segment based on lead rules.
Use when: You want to reuse a lead filter for a group such as recent wins or leads with several tags.
Don't use when: You just want to see who matches an existing segment — use om_audience_segment_members instead.
Arguments: Provide a title and at least one rule. For example stage won and createdWithinDays 30. To edit, pass the segmentId and revision from the list.
Returns: A segment with segmentId, revision, name and rules. Use segmentId to evaluate members.
Side effects: Saves the filtering rules. It does not store a fixed member list or upload contacts.
Fails when: No stable operation ID is supplied for creation (invalid_input) `
                + `or the saved audience segment revision changed (conflict)`,
            invoke: ({ context, value, operationId }) => audience.save({ context, value, operationId }) }),
            search: { keywords: ['save group', 'recent prospects', 'filter audience', 'VIP label'],
                queries: ['Save a group of recent prospects with the VIP label.', 'Can you make a segment for leads from this month?'] } },
        { ...serviceDefinition({ name: 'om_audience_segments_list', policy: 'read', schema: pageQuerySchema.partial(),
            capability: `List saved audience segments and the rules defining them.
Use when: You want to browse the filters that are saved in the workspace or find a segment ID.
Don't use when: You want to see which leads currently match one segment — use om_audience_segment_members instead.
Arguments: The default page size is 50. Pass cursor from the returned page to continue.
Returns: An items list with segmentId, revision, name and rules. Use segmentId to inspect members.
Side effects: None; read-only.
Fails when: The saved segment page request contains invalid inputs (invalid_input)`,
            invoke: ({ context, value }) => audience.list({ context, ...value }) }),
            search: { keywords: ['saved groups', 'audience list', 'filters'],
                queries: ['What audiences have I saved?', 'Can you show my saved groups and their rules?'] } },
        { ...serviceDefinition({ name: 'om_audience_segment_members', policy: 'read', schema: membersInput,
            capability: `List leads that currently match one saved audience segment.
Use when: You want to check the people in a group before using it in a campaign.
Don't use when: You want to change how the audience is defined — use om_audience_segment_save instead.
Arguments: Use segmentId from om_audience_segments_list. The default limit is 100.
Returns: A segment plus matching items with leadId, subjectId and stage. Read truncated to see if some matches were left out.
Side effects: None; read-only.
Fails when: The saved segment is missing in this workspace (unavailable) or its lookup arguments fail validation (invalid_input)`,
            invoke: ({ context, value, signal }) => audience.members({ context, value }, { signal }) }),
            search: { keywords: ['who\'s in saved group', 'repeat customers', 'segment members'],
                queries: ['Who\'s in my saved group of repeat customers?', 'Which leads are in the VIP audience today?'] } },
        { ...serviceDefinition({ name: 'om_audience_segment_delete', policy: 'destructive', schema: segmentKey,
            capability: `Delete one saved audience segment and keep its contacts.
Use when: You want to remove a segment's saved filtering rules after reviewing its name.
Don't use when: You want to revise a segment rather than remove it — use om_audience_segment_save instead.
Arguments: Use segmentId and revision from om_audience_segments_list. Confirm exact removal as the owner.
Returns: An object with segmentId and deleted. Check deleted before reporting success.
Side effects: Removes the saved segment rules. Contact records and leads are retained.
Fails when: The segment changed (conflict) or it cannot be found during review (unavailable)`,
            async prepareReview({ context, value }) {
                const found = await audience.get({ context, segmentId: value.segmentId });
                return found ? workspaceItemReview({ title: 'Delete this audience segment?', name: found.name, kind: 'Audience segment' }) : missing();
            },
            invoke: ({ context, value }) => audience.remove({ context, value }) }),
            search: { keywords: ['delete group', 'remove saved audience', 'delete segment'],
                queries: ['Can you delete the saved VIP segment?', 'Remove that audience rule without deleting the people.'] } },
        { ...serviceDefinition({ name: 'om_audience_segment_send', policy: 'destructive', sideEffects: 'external', schema: sendInput,
            capability: `Send eligible contacts from a segment to an existing ad platform custom audience.
Use when: The owner wants to share a selected segment with a specific connected platform audience.
Don't use when: You only need to preview who matches the segment — use om_audience_segment_members instead.
Arguments: Use the saved segment ID and the exact plugin, connection, account and audience IDs. Each send requires owner approval.
Returns: Counts of accepted, unknown, not_permitted, no_email and failed. Check truncated before assuming the group is complete.
Side effects: Uploads consent-checked email hashes for matched contacts. It does not send raw addresses or create the destination audience.
Fails when: The segment cannot be loaded (unavailable) `
                + `or the workspace does not have the audience upload and contacts bindings (unavailable)`,
            async prepareReview({ context, value, signal }) {
                const evaluated = await audience.members({ context, value: { segmentId: value.segmentId, limit: 500 } }, { signal });
                if (!evaluated.ok) return evaluated;
                const people = new Set(evaluated.value.items.map(item => item.subjectId)).size;
                return { ok: true, value: { reviewTitle: 'Send this segment to an ad platform audience?', reviewFacts: [
                    { label: 'Segment', value: evaluated.value.segment.name }, { label: 'Contacts', value: String(people) + (evaluated.value.truncated ? '+' : '') },
                    { label: 'Ad platform', value: value.pluginId }, { label: 'Account', value: value.accountId }, { label: 'Audience', value: value.audienceId },
                ] } };
            },
            invoke: ({ context, value, operationId, signal }) => audience.send({ context, value, operationId }, { signal }) }),
            search: { keywords: ['custom audience', 'send contacts', 'upload audience'],
                queries: ['Can you send this group to my connected ad account?', 'Sync this segment to the existing custom audience.'] } },
    ];
}
