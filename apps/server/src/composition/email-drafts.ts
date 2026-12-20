import { z } from 'zod';
import { idSchema, pageQuerySchema, type CallContext, type ClockPort, type SqlSession, type UnitOfWork } from '@open-marketing/contracts';
import { resolveAlertSender, type ProviderReaders } from '../alerts/provider-settings.js';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { localFailure } from './local-auth.js';
import { reviewTime } from './organic-schedule-types.js';

const key = z.strictObject({ draftId: idSchema.describe('Draft ID from the drafts list or save result.'), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1).describe('Current revision of this draft.') });
const content = z.strictObject({
    recipient: z.email().max(254).nullable().default(null).describe('Exact recipient address, or null while it is unknown.'), subject: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/).describe('Subject line of the email draft.'),
    body: z.string().min(1).max(4000).describe('Plain-text email content.'),
});
const saveInput = content.extend({ edit: key.optional().describe('Existing draft to update. Omit to create a draft.') });
const reviewInput = key.extend(reviewTime);
const review = z.strictObject({ ...reviewTime, from: z.email().max(254), pluginId: idSchema, connectionId: idSchema,
    cost: z.strictObject({ currency: z.literal('USD'), minorUnits: z.literal(0) }) });
const payload = content.extend({ review: review.optional() });
const stored = key.extend({ payload: z.string().max(32_000) });
type Draft = z.infer<typeof key> & z.infer<typeof payload>;
type Scope = { context: CallContext };
type Query = Scope & { session: SqlSession };
type Deps = ProviderReaders & { clock: ClockPort };
const success = <T>(result: { value: T }) => ({ ok: true as const, ...result });
const columns = 'draft_id AS draftId, revision, payload';
const scopeValues = ({ context }: Scope) => [context.scope.ownerId, context.scope.workspaceId];

function readRow({ row }: { row: unknown }): Draft {
    const { payload: raw, ...identity } = stored.parse(row);
    return { ...identity, ...payload.parse(JSON.parse(raw)) };
}
function view({ draft, now }: { draft: Draft; now: number }) {
    const state = !draft.review ? 'draft' : draft.review.scheduledAt > now ? 'scheduled_for_review' : 'due_for_review';
    return { ...draft, state, delivery: 'not_supported' as const };
}
function stale() {
    return localFailure<never>({ code: 'conflict', message: 'This draft changed. Refresh and use its current revision.' });
}
async function current(input: Query & { draftId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_email_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3',
        values: [...scopeValues(input), input.draftId] });
    return result.rows[0] ? readRow({ row: result.rows[0] }) : null;
}

async function update(input: Query & { draft: Draft }) {
    const { draftId, revision, ...data } = input.draft;
    const result = await input.session.query({ text: 'UPDATE server_email_draft SET revision=$4, payload=$5 WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3 AND revision=$6 RETURNING revision',
        values: [...scopeValues(input), draftId, revision, JSON.stringify(data), revision - 1] });
    return result.rows.length === 1;
}

async function save(input: Query & { value: z.infer<typeof saveInput>; operationId?: string; now: number }) {
    const { edit, ...data } = input.value;
    if (edit) {
        const prior = await current({ ...input, draftId: edit.draftId });
        if (!prior || prior.revision !== edit.revision) return stale();
        if (prior.review) return localFailure({ code: 'conflict', message: 'Cancel the current review before editing this draft.' });
        const draft = { ...data, draftId: edit.draftId, revision: edit.revision + 1 };
        return await update({ ...input, draft }) ? success({ value: view({ ...input, draft }) }) : stale();
    }
    if (!input.operationId) return localFailure({ code: 'invalid_input', message: 'A stable draft operation ID is required.' });
    const result = await input.session.query({ text: 'INSERT INTO server_email_draft(owner_id,workspace_id,draft_id,revision,payload) VALUES ($1,$2,$3,1,$4) ON CONFLICT DO NOTHING RETURNING revision',
        values: [...scopeValues(input), input.operationId, JSON.stringify(data)] });
    return result.rows.length ? success({ value: view({ ...input, draft: { ...data, draftId: input.operationId, revision: 1 } }) }) : stale();
}
async function changeReview(input: Query & { key: z.infer<typeof key>; review?: z.infer<typeof review>; now: number }) {
    const prior = await current({ ...input, draftId: input.key.draftId });
    if (!prior || prior.revision !== input.key.revision || Boolean(prior.review) === Boolean(input.review)) return stale();
    if (input.review && !prior.recipient) return localFailure({ code: 'invalid_input', message: 'Add the exact recipient address before scheduling this review.' });
    const { review: _priorReview, ...data } = prior;
    const draft = { ...data, revision: prior.revision + 1, ...(input.review ? { review: input.review } : {}) };
    return await update({ ...input, draft }) ? success({ value: view({ ...input, draft }) }) : stale();
}
async function list(input: Query & { cursor?: string; limit?: number; now: number }) {
    const limit = input.limit ?? 20;
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_email_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id>$3 ORDER BY draft_id LIMIT $4',
        values: [...scopeValues(input), input.cursor ?? '', limit + 1] });
    const items = result.rows.slice(0, limit).map(row => view({ ...input, draft: readRow({ row }) }));
    return success({ value: { items, cursor: result.rows.length > limit ? items.at(-1)!.draftId : null } });
}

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
