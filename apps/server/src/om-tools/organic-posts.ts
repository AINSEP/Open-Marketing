import { listScheduleInput, rescheduleInput, scheduleInput, scheduleKey } from '../composition/organic-schedule-types.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

export function organicPostDefinitions({ organicSchedules: posts }: Pick<OmFeatureServices, 'organicSchedules'>) {
    if (!posts) return [];
    return [
        { ...serviceDefinition({ name: 'om_posts_schedule', capability: 'Queue a social post for review at a chosen time. Supply a UTC epoch millisecond time and IANA time zone. For one still image pass imageAssetId and the exact target from om_posts_image_destination_get. Image review cannot publish. Text publishing still requires the exact owner card',
            policy: 'write', schema: scheduleInput, invoke: ({ context, value, operationId }) => operationId
                ? posts.create({ context, request: value, operationId }) : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Schedule operation ID is required.' })) }),
            search: { keywords: ['schedule unpaid post', 'organic', 'social calendar'],
                queries: ['Queue this unpaid post for Friday morning.', 'Can you schedule this caption for review tomorrow?'] } },
        { ...serviceDefinition({ name: 'om_posts_list', capability: 'Show your scheduled social posts. Includes approval handoff status',
            policy: 'read', schema: listScheduleInput, invoke: ({ context, value }) => posts.list({ context, ...value }) }),
            search: { keywords: ['social queue', 'content calendar', 'upcoming posts'],
                queries: ['What\'s in the social queue?', 'What social posts are coming up?'] } },
        { ...serviceDefinition({ name: 'om_posts_reschedule', capability: 'Move a queued social post to a different time. Use its schedule ID and current revision',
            policy: 'write', schema: rescheduleInput, invoke: ({ context, value: { scheduleId, revision, ...at } }) => posts.revise({ context, key: { scheduleId, revision }, at }) }),
            search: { keywords: ['move post', 'reschedule', 'social queue'],
                queries: ['Move that queued post to tomorrow.', 'Can you shift Friday\'s post to next week?'] } },
        { ...serviceDefinition({ name: 'om_posts_cancel', capability: 'Remove a social post from the schedule. Use its schedule ID and current revision',
            policy: 'write', schema: scheduleKey, invoke: ({ context, value }) => posts.revise({ context, key: value }) }),
            search: { keywords: ['cancel post', 'take out queue', 'unschedule'],
                queries: ['Take that post out of the queue.', 'Can you cancel tomorrow\'s scheduled post?'] } },
    ];
}
