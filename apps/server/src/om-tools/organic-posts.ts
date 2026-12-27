import { isOwnerClick, type OmToolDefinition } from '../om-tool-types.js';
import { listScheduleInput, rescheduleInput, scheduleInput, scheduleKey } from '../composition/organic-schedule-types.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

type CardCall = Parameters<NonNullable<OmToolDefinition['requiresOwnerCard']>>[0];

function scheduleCard({ context, input }: CardCall): boolean {
    const request = scheduleInput.parse(input);
    // Publishing a photo always needs a visible card. A legacy preview asks at its scheduled time.
    return request.imageMode === 'publish' || (!isOwnerClick({ context }) && !request.imageAssetId);
}

export function organicPostDefinitions({ organicSchedules: posts }: Pick<OmFeatureServices, 'organicSchedules'>) {
    if (!posts) return [];
    return [
        { ...serviceDefinition({ name: 'om_posts_schedule', capability: `Queue an organic social post to publish at a specified time.
Use when: You want a connected publisher to send a post later, or you want to queue a local still-image preview.
Don't use when: The post is already in the review queue and only needs a different time — use om_posts_reschedule instead. For a reminder use om_scheduler_create; for a dated event with no publisher use om_calendar_create_event.
Arguments: Needs a connected publisher (publisher.tool, connectionId, accountId, arguments). Give epoch milliseconds and an IANA time zone. To publish a still image, use imageMode publish, a saved imageAssetId, and a connected still-image publishing tool; if none is connected, do not say the picture will be sent. For a preview, omit imageMode and use the target from om_posts_image_destination_get. When queuing a saved draft, give its draftId.
Returns: A schedule with scheduleId, revision and state. Keep the ID and revision to change or cancel it.
Side effects: The owner approves a text post once, on a card shown when you schedule it, and it then publishes by itself at that time. A picture with imageMode publish is approved the same way, on a card that always shows the picture and caption. It shows a new card at that time instead if it is over an hour late or the publishing plugin changed. A still-image preview (no imageMode) is only reviewed at that time and cannot publish.
Fails when: The time is not in the future (invalid_input), the publishing target is unavailable (forbidden), or the schedule ID is already used (conflict)`,
            policy: 'write', schema: scheduleInput, prepareReview: ({ context, value }) => value.imageAssetId && !value.imageMode
                ? Promise.resolve({ ok: true, value: {} }) : posts.createReview({ context, request: value }),
            invoke: ({ context, value, operationId, reviewedArguments }) => operationId
                ? posts.create({ context, request: value, operationId, reviewedArguments }) : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Schedule operation ID is required.' })) }),
            requiresOwnerCard: ({ context, input }: CardCall) => scheduleCard({ context, input }),
            search: { keywords: ['schedule unpaid post', 'organic', 'social calendar'],
                queries: ['Queue this unpaid post for Friday morning.', 'Can you schedule this caption for review tomorrow?'] } },
        { ...serviceDefinition({ name: 'om_posts_list', capability: `List the workspace's scheduled social posts and their review status.
Use when: You want to see queued posts or find which reviews are waiting for approval.
Don't use when: You want to move a specific queued review — use om_posts_reschedule instead.
Arguments: The default page size is 20. Continue using the returned cursor.
Returns: A page of schedules in items. Use scheduleId and revision to manage one, and cardId when awaiting approval.
Side effects: None; read-only.
Fails when: The pagination input is invalid (invalid_input) or the schedule store cannot be read (unavailable)`,
            policy: 'read', schema: listScheduleInput, invoke: ({ context, value }) => posts.list({ context, ...value }) }),
            search: { keywords: ['social queue', 'content calendar', 'upcoming posts'],
                queries: ['What\'s in the social queue?', 'What social posts are coming up?'] } },
        { ...serviceDefinition({ name: 'om_posts_reschedule', capability: `Move a queued social post to a different time.
Use when: The caption and destination are right, and you only need to change its date or time.
Don't use when: There is no saved schedule yet — use om_posts_schedule instead.
Arguments: Copy scheduleId and revision from om_posts_list. Supply the new time in epoch milliseconds and an IANA time zone.
Returns: The saved schedule with the new revision, time and state. Use that revision for further changes.
Side effects: Cancels the old pending job and queues its replacement. Moving a post approved to publish shows a card first; until it is allowed, the old time stands.
Fails when: The review is already claimed or the supplied revision is stale (conflict), or the replacement time is not in the future (invalid_input)`,
            policy: 'write', schema: rescheduleInput, prepareReview: ({ context, value: { scheduleId, revision, ...at } }) => posts.moveReview({ context, key: { scheduleId, revision }, at }),
            invoke: ({ context, value: { scheduleId, revision, ...at }, reviewedArguments }) => posts.revise({ context, key: { scheduleId, revision }, at, reviewedArguments }) }),
            async requiresOwnerCard({ context, input }: CardCall) {
                const { scheduleId, revision } = rescheduleInput.parse(input);
                return !isOwnerClick({ context }) && posts.movesApproved({ context, key: { scheduleId, revision } });
            },

            search: { keywords: ['move post', 'reschedule', 'social queue'],
                queries: ['Move that queued post to tomorrow.', 'Can you shift Friday\'s post to next week?'] } },
        { ...serviceDefinition({ name: 'om_posts_cancel', capability: `Cancel one queued review for an organic social post.
Use when: You want to remove a social post from the review schedule before the job has been claimed.
Don't use when: You only want to shift the review to a different date — use om_posts_reschedule instead.
Arguments: Copy scheduleId and current revision from om_posts_list. If a card is already open, decline that card.
Returns: The schedule with state cancelled on successful cancellation.
Side effects: Cancels its queued review. It does not remove posts that already went out.
Fails when: The schedule is stale, already claimed, or no longer in the queue (conflict)`,
            policy: 'write', schema: scheduleKey, invoke: ({ context, value }) => posts.revise({ context, key: value }) }),
            search: { keywords: ['cancel post', 'take out queue', 'unschedule'],
                queries: ['Take that post out of the queue.', 'Can you cancel tomorrow\'s scheduled post?'] } },
    ];
}
