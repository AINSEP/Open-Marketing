import { listScheduleInput, rescheduleInput, scheduleInput, scheduleKey } from '../composition/organic-schedule-types.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

export function organicPostDefinitions({ organicSchedules: posts }: Pick<OmFeatureServices, 'organicSchedules'>) {
    if (!posts) return [];
    return [
        serviceDefinition({ name: 'om_posts_schedule', capability: 'Schedule a review for an organic post at a UTC epoch millisecond time with an IANA time zone. Publishing still requires the exact owner card',
            policy: 'write', schema: scheduleInput, invoke: ({ context, value, operationId }) => operationId
                ? posts.create({ context, request: value, operationId }) : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Schedule operation ID is required.' })) }),
        serviceDefinition({ name: 'om_posts_list', capability: 'List scheduled organic posts and their approval handoff states',
            policy: 'read', schema: listScheduleInput, invoke: ({ context, value }) => posts.list({ context, ...value }) }),
        serviceDefinition({ name: 'om_posts_reschedule', capability: 'Move a queued organic post to a new time by schedule ID and current revision',
            policy: 'write', schema: rescheduleInput, invoke: ({ context, value: { scheduleId, revision, ...at } }) => posts.revise({ context, key: { scheduleId, revision }, at }) }),
        serviceDefinition({ name: 'om_posts_cancel', capability: 'Cancel a queued organic post by schedule ID and current revision',
            policy: 'write', schema: scheduleKey, invoke: ({ context, value }) => posts.revise({ context, key: value }) }),
    ];
}
