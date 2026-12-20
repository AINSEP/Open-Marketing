import { z } from 'zod';
import { pageQuerySchema } from '@open-marketing/contracts';
import type { ContactService } from '@open-marketing/contacts';
import { localFailure } from '../composition/local-auth.js';
import { audienceSchemas, type Audience } from '../composition/audience-segments.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

const { saveInput, membersInput, sendInput, segmentKey } = audienceSchemas;
const contactPage = z.strictObject({ page: z.strictObject({ limit: z.number().int().min(1).max(100), cursor: z.string().max(16).optional() }) });
export const audienceReadToolNames = ['om_contacts_list', 'om_audience_segments_list', 'om_audience_segment_members'] as const;

/** Contacts list is metadata only: subject ID, created time, timezone and merge lineage, never addresses. */
export function contactListDefinitions(required: { contacts?: ContactService }): OmToolDefinition[] {
    const contacts = required.contacts;
    if (!contacts) return [];
    return [{ ...serviceDefinition({ name: 'om_contacts_list', policy: 'read', schema: contactPage,
        capability: 'Show your active contacts and their time zones. Email and phone are never returned. Use om_leads_list with subjectId for a contact\'s leads',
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
            capability: 'Save a group of leads based on rules. '
                + 'Example: "Won in the last 30 days" = { stage: "won", createdWithinDays: 30 }; "LA 25-34" = { tags: ["LA", "25-34"] }. Pass edit with segmentId and revision to change one',
            invoke: ({ context, value, operationId }) => audience.save({ context, value, operationId }) }),
            search: { keywords: ['save group', 'recent prospects', 'filter audience', 'VIP label'],
                queries: ['Save a group of recent prospects with the VIP label.', 'Can you make a segment for leads from this month?'] } },
        { ...serviceDefinition({ name: 'om_audience_segments_list', policy: 'read', schema: pageQuerySchema.partial(),
            capability: 'List saved audience segments with their rules',
            invoke: ({ context, value }) => audience.list({ context, ...value }) }),
            search: { keywords: ['saved groups', 'audience list', 'filters'],
                queries: ['What audiences have I saved?', 'Can you show my saved groups and their rules?'] } },
        { ...serviceDefinition({ name: 'om_audience_segment_members', policy: 'read', schema: membersInput,
            capability: 'Show which leads currently match a saved audience. Includes name, stage, tags and contact subject ID. Returns truncated true past the limit',
            invoke: ({ context, value, signal }) => audience.members({ context, value }, { signal }) }),
            search: { keywords: ['who\'s in saved group', 'repeat customers', 'segment members'],
                queries: ['Who\'s in my saved group of repeat customers?', 'Which leads are in the VIP audience today?'] } },
        { ...serviceDefinition({ name: 'om_audience_segment_delete', policy: 'destructive', schema: segmentKey,
            capability: 'Delete a saved audience segment. Its leads and contacts are not changed. The owner approves each deletion',
            async prepareReview({ context, value }) {
                const found = await audience.get({ context, segmentId: value.segmentId });
                return found ? workspaceItemReview({ title: 'Delete this audience segment?', name: found.name, kind: 'Audience segment' }) : missing();
            },
            invoke: ({ context, value }) => audience.remove({ context, value }) }),
            search: { keywords: ['delete group', 'remove saved audience'],
                queries: ['Can you delete the saved VIP segment?', 'Remove that audience rule without deleting the people.'] } },
        { ...serviceDefinition({ name: 'om_audience_segment_send', policy: 'destructive', sideEffects: 'external', schema: sendInput,
            capability: 'Send a segment\'s contacts to an existing custom audience on a connected ad platform (pluginId, connectionId, accountId, audienceId). '
                + 'Only contacts whose consent allows sharing are hashed and uploaded; the result counts accepted, not_permitted, no_email and failed. The owner approves each send',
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
