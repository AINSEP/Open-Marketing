import { z } from 'zod';
import { idSchema, pageQuerySchema, type CallContext, type ClockPort, type SqlSession, type UnitOfWork } from '@open-marketing/contracts';
import { resolveAlertSender, type ProviderReaders } from '../alerts/provider-settings.js';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { localFailure } from './local-auth.js';
import { reviewTime } from './organic-schedule-types.js';

const key = z.strictObject({ draftId: idSchema, revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1) });
const content = z.strictObject({
    recipient: z.email().max(254).nullable().default(null), subject: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/),
    body: z.string().min(1).max(4000),
});
const saveInput = content.extend({ edit: key.optional() });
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
            capability: 'Save or edit one local plain-text email draft. Saving never adds consent, a contact or delivery authority. Pass edit with draftId and revision when editing',
            invoke: input => deps.unit.transaction({ work: ({ session }) => save({ ...input, session, now: deps.clock.now({}) }) }) }),
            search: { keywords: ['keep unsent', 'save email copy', 'draft message'],
                queries: ['Keep this email copy for later without sending it.', 'Can you save this as a draft email?'] } },
        { ...serviceDefinition({ name: 'om_email_drafts_list', schema: pageQuerySchema.partial(), policy: 'read',
            capability: 'Show unsent email drafts and scheduled reviews',
            invoke: input => deps.unit.transaction({ work: ({ session }) => list({ ...input, ...input.value, session, now: deps.clock.now({}) }) }) }),
            search: { keywords: ['where unsent emails', 'draft list'],
                queries: ['Where are my unsent emails?', 'Show me the email drafts I\'ve saved.'] } },
        { ...serviceDefinition({ name: 'om_email_schedule_review', schema: reviewInput, policy: 'write',
            capability: 'Schedule a time to review an unsent email. Provide the date and IANA time zone and configure a mail provider. The review sends no email',
            invoke: input => schedule({ ...input, deps }) }),
            search: { keywords: ['review reminder', 'unsent email', 'monday'],
                queries: ['Set a reminder to review this email on Monday.', 'Can you put this draft up for review tomorrow?'] } },
        { ...serviceDefinition({ name: 'om_email_review_cancel', schema: key, policy: 'write',
            capability: 'Cancel the scheduled review, keeping the unsent draft',
            invoke: input => deps.unit.transaction({ work: ({ session }) => changeReview({ ...input, session, key: input.value, now: deps.clock.now({}) }) }) }),
            search: { keywords: ['cancel reminder', 'email review', 'keep draft'],
                queries: ['Cancel the email review for Friday.', 'Can you remove that review without deleting the draft?'] } },
    ];
}
