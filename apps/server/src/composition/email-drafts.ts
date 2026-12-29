import { key, saveInput, reviewInput, review, changeReview, list, save } from './email-drafts-store.js';
import { z } from 'zod';
import { pageQuerySchema, type CallContext, type ClockPort } from '@open-marketing/contracts';
import { resolveAlertSender, type ProviderReaders } from '../alerts/provider-settings.js';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { localFailure } from './local-auth.js';
type Scope = { context: CallContext };
type Deps = ProviderReaders & { clock: ClockPort };
/** Project an exact review of a current configured sender without opening its credential.
 * Review cost is zero. No delivery quote, consent or authenticated provider sender is inferred. */
async function schedule(input: Scope & { value: z.infer<typeof reviewInput>; deps: Deps }) {
    const now = input.deps.clock.now({});
    const { scheduledAt, timeZone, ...key } = input.value;
    if (scheduledAt <= now) return localFailure({ code: 'invalid_input', message: 'Choose a future email review time.' });
    const sender = await resolveAlertSender({ ...input.deps, context: input.context });
    if (!sender.ok) return sender;
    const parsed = review.safeParse({ from: sender.value?.alertFrom, pluginId: sender.value?.pluginId,
        connectionId: sender.value?.connectionId, scheduledAt, timeZone,
        cost: { currency: 'USD', minorUnits: 0 } });
    if (!parsed.success) return localFailure({ code: 'forbidden', message: 'Set up a mail provider and sender first. Your draft is still unsent.' });
    return input.deps.unit.transaction({ work: ({ session }) => changeReview({ ...input, session, key, review: parsed.data, now }) });
}

export function emailDraftDefinitions(deps: Deps) {
    return [
        { ...serviceDefinition({ name: 'om_email_draft_save', schema: saveInput, policy: 'write',
            capability: `Save or edit a plain-text email draft in this workspace.
Use when: You have email copy to keep for later or want to revise an unsent draft.
Don't use when: You want to put an existing draft up for review — use om_email_schedule_review instead.
Arguments: For edits, take draftId and revision from om_email_drafts_list. Omit recipient if you are still choosing one.
Returns: The saved draft, including draftId and revision for later edits and review.
Side effects: Saves the draft locally. It sends nothing and creates no contact, consent or delivery authorization.
Fails when: The draft changed or has an active review (conflict), or a new draft lacks a stable operation ID (invalid_input)`,
            invoke: input => deps.unit.transaction({ work: ({ session }) => save({ ...input, session, now: deps.clock.now({}) }) }) }),
            search: { keywords: ['keep unsent', 'save email copy', 'draft message'],
                queries: ['Keep this email copy for later without sending it.', 'Can you save this as a draft email?'] } },
        { ...serviceDefinition({ name: 'om_email_drafts_list', schema: pageQuerySchema.partial(), policy: 'read',
            capability: `List saved email drafts and their review status.
Use when: You want to find unsent email copy or see which draft is due for review.
Don't use when: You want to create or change an email draft — use om_email_draft_save instead.
Arguments: The default page size is 20. Pass the returned cursor for the next page.
Returns: Drafts in items with draftId, revision, content and state. Use draftId and revision to edit an item.
Side effects: None; read-only.
Fails when: The supplied email draft page arguments are malformed (invalid_input)`,
            invoke: input => deps.unit.transaction({ work: ({ session }) => list({ ...input, ...input.value, session, now: deps.clock.now({}) }) }) }),
            search: { keywords: ['unsent emails', 'draft list', 'find drafts', 'review queue'],
                queries: ['Where are my unsent emails?', 'Show me the email drafts I\'ve saved.'] } },
        { ...serviceDefinition({ name: 'om_email_schedule_review', schema: reviewInput, policy: 'write',
            capability: `Set a date and time to review an unsent email draft.
Use when: The draft has a recipient and you have selected a mail provider with a From address.
Don't use when: The draft's contents still need editing — use om_email_draft_save instead.
Arguments: Use draftId and revision from om_email_drafts_list. Provide epoch milliseconds and an IANA time zone.
Returns: The draft with an updated revision and review details, including scheduledAt and from.
Side effects: Adds a local review to the draft. It never sends or queues an email for delivery.
Fails when: The time or recipient is invalid (invalid_input), the sender is missing (forbidden), or the draft is stale (conflict)`,
            invoke: input => schedule({ ...input, deps }) }),
            search: { keywords: ['review reminder', 'schedule review', 'email review date'],
                queries: ['Set a reminder to review this email on Monday.', 'Can you put this draft up for review tomorrow?'] } },
        { ...serviceDefinition({ name: 'om_email_review_cancel', schema: key, policy: 'write',
            capability: `Remove a scheduled email review and keep the unsent draft.
Use when: You want to withdraw a review, including when you need to edit the message again.
Don't use when: You only want to see the review state — use om_email_drafts_list instead.
Arguments: Pass the draftId and current revision returned by om_email_drafts_list.
Returns: The retained draft with state draft and an updated revision. Use that revision when saving edits.
Side effects: Removes the review from the draft. The recipient, subject and body stay saved.
Fails when: The requested review is missing or the email draft revision is stale (conflict)`,
            invoke: input => deps.unit.transaction({ work: ({ session }) => changeReview({ ...input, session, key: input.value, now: deps.clock.now({}) }) }) }),
            search: { keywords: ['cancel reminder', 'email review', 'keep draft'],
                queries: ['Cancel the email review for Friday.', 'Can you remove that review without deleting the draft?'] } },
    ];
}
