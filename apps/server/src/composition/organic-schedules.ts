import { z } from 'zod';
import { capabilityCatalog, idSchema } from '@open-marketing/contracts';
import type { CallContext, ClockPort, IdPort, ObserverPort, Outcome, SqlSession, ToolCall, UnitOfWork } from '@open-marketing/contracts';
import { createSqlJobRepo, createSqlScopedJobs } from '@open-marketing/jobs';
import type { OmToolDefinition, OmTools } from '../om-tool-types.js';
import { toolNeedsExactApproval } from '../om-tool-types.js';
import { formRetryPolicy } from './forms.js';
import { localFailure } from './local-auth.js';
import { insertSchedule, listSchedules, readSchedule, replaceSchedule, settleSchedule } from './organic-schedule-store.js';
import { linkDraft, readDraft, unlinkDraft } from './post-drafts.js';
import { imageReviewName } from './organic-image-review.js';
import { imageSnapshot, organicCapability, reviewJob, type RescheduleInput, type ScheduleData, type ScheduleInput, type ScheduleKey } from './organic-schedule-types.js';

type Dependencies = {
    unit: UnitOfWork; ids: IdPort; observer: ObserverPort; clock: ClockPort; owner: CallContext;
    definitions(input: { context: CallContext }): Promise<Outcome<readonly OmToolDefinition[]>>;
    dispatch: OmTools['dispatch'];
    operation: OmTools['operation'];
};
type ScopeInput = { context: CallContext };

function contained<T>(work: { run(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
    return work.run().catch(() => localFailure({ message: 'Scheduled posts unavailable. Check the current schedule before retrying.' }));
}

function publicSchedule({ row }: { row: NonNullable<Awaited<ReturnType<typeof readSchedule>>> }) {
    const { publisherRevision: _revision, ...data } = row.data;
    return { scheduleId: row.scheduleId, revision: row.revision, state: row.state, ...data, reviewOperationId: reviewJob({ key: row }).operationId };
}

function publisherCall({ key, data }: { key: ScheduleKey; data: ScheduleInput }): ToolCall {
    const { tool, ...selection } = data.publisher;
    const { operationId } = reviewJob({ key });
    return { name: tool, operationId, input: { ...selection, operationId } };
}

const imageTarget = z.object({ label: z.string().min(1).max(200), revision: idSchema, image: imageSnapshot });

/** An image review is never routed to a publishing capability. Verify its exact target and bytes
 * both before persisting and after the due lease. */
async function resolveSchedule(input: ScopeInput & { deps: Dependencies; data: ScheduleInput; key: ScheduleKey }): Promise<Outcome<ScheduleData>> {
    if (input.data.imageAssetId) return resolveImage({ ...input, assetId: input.data.imageAssetId });
    const checked = await checkPublisher({ ...input, call: publisherCall(input) });
    return checked.ok ? { ok: true, value: { ...input.data, publisherRevision: checked.value } } : checked;
}

async function resolveImage(input: ScopeInput & { deps: Dependencies; data: ScheduleInput; assetId: string }): Promise<Outcome<ScheduleData>> {
    const tools = await input.deps.definitions({ context: input.context });
    if (!tools.ok) return tools;
    const check = tools.value.find(tool => tool.name === 'om_posts_image_snapshot' && tool.policy === 'read');
    if (!check) return localFailure({ code: 'forbidden', message: 'Image review destinations are unavailable.' });
    const { arguments: _caption, ...target } = input.data.publisher;
    const result = await check.invoke({ context: input.context, input: { target, assetId: input.assetId } });
    if (!result.ok) return result;
    const snapshot = imageTarget.safeParse(result.value);
    return snapshot.success ? { ok: true, value: { ...input.data, image: snapshot.data.image, destination: snapshot.data.label, publisherRevision: snapshot.data.revision } }
        : localFailure({ message: 'Image review destination could not be verified.' });
}

function dueCall({ key, data }: { key: ScheduleKey; data: ScheduleData }): ToolCall {
    if (!data.image) return publisherCall({ key, data });
    const { arguments: caption, ...target } = data.publisher;
    return { name: imageReviewName, operationId: reviewJob({ key }).operationId,
        input: { ...target, label: data.destination!, revision: data.publisherRevision, text: caption.text, image: data.image, scheduledAt: data.scheduledAt, timeZone: data.timeZone } };
}

function sameReview({ current, stored }: { current: ScheduleData; stored: ScheduleData }) {
    return current.publisherRevision === stored.publisherRevision && current.destination === stored.destination
        && current.image?.sha256 === stored.image?.sha256 && current.image?.assetId === stored.image?.assetId;
}

function eligible({ definition }: { definition: OmToolDefinition }): boolean {
    return definition.typedCapability === organicCapability && !definition.unavailableReason
        && definition.policy === 'write' && definition.effects.join() === 'publish' && toolNeedsExactApproval(definition);
}

async function checkPublisher(input: ScopeInput & { deps: Dependencies; call: ToolCall }) {
    const tools = await input.deps.definitions({ context: input.context });
    if (!tools.ok) return tools;
    const definition = tools.value.find(tool => tool.name === input.call.name);
    if (!definition || !eligible({ definition })) return localFailure<never>({ code: 'forbidden', message: 'Choose an admitted organic publishing tool. No post was sent.' });
    const parsed = definition.parse({ input: input.call.input });
    return parsed.ok ? { ok: true as const, value: definition.revision } : parsed;
}

function future(input: { deps: Dependencies; scheduledAt: number }): Outcome<void> {
    return input.scheduledAt > input.deps.clock.now({}) ? { ok: true, value: undefined }
        : localFailure({ code: 'invalid_input', message: 'Choose a future scheduled time.' });
}

type ReviewedPost = { scheduleId: string; revision: number; state: string };

/** Read the job or approval outcome for a draft's linked post before queuing a new post. */
export async function draftLink(input: ScopeInput & { deps: Dependencies; draftId: string }): Promise<ReviewedPost | undefined> {
    const linked = await input.deps.unit.transaction({ work: async ({ session }) => {
        const draft = await readDraft({ ...input, session });
        return draft?.scheduleId ? readSchedule({ ...input, session, scheduleId: draft.scheduleId }) : null;
    } });
    return linked ? withReviewStatus({ row: linked, context: input.context, deps: input.deps }) : undefined;
}

/** Review states that say the earlier post is over: not sent, or sent. */
const finishedPost = new Set(['cancelled', 'declined', 'review_unavailable', 'reviewed', 'published', 'processing', 'rejected']);

/** A draft holds one queued post at a time, so cancelling it cannot hide another. */
export async function draftProblem(input: Parameters<typeof readDraft>[0] & { reviewed?: ReviewedPost }) {
    const draft = await readDraft(input);
    if (!draft) return localFailure<never>({ code: 'invalid_input', message: 'That post draft no longer exists.' });
    const linked = draft.scheduleId ? await readSchedule({ ...input, scheduleId: draft.scheduleId }) : null;
    if (!linked) return undefined;
    // A link made after the review was read has not been checked yet.
    const reviewed = input.reviewed?.scheduleId === linked.scheduleId && input.reviewed.revision === linked.revision ? input.reviewed.state : undefined;
    if (linked.state === 'awaiting_approval') return queuedProblem({ state: reviewed ?? 'status_unavailable' });
    if (linked.state === 'scheduled' && reviewed === 'cancelled') return undefined;
    return queuedProblem({ state: linked.state });
}

function queuedProblem({ state }: { state: string }) {
    if (finishedPost.has(state)) return undefined;
    return localFailure<never>({ code: 'conflict', message: state === 'scheduled' || state === 'awaiting_approval'
        ? 'This draft is already queued. Cancel that post first, or save a copy as a new draft.'
        : 'We cannot tell whether this draft was posted. Check the account first, then save a copy as a new draft if it was not.' });
}

/** Compose a post intent on the only existing leased outbox. The due worker presents an exact
 * card through the ordinary dispatcher. A scheduled or queued post has not been published. */
export function bindOrganicSchedules(deps: Dependencies) {
    function queue(input: ScopeInput & { key: ScheduleKey; data: ScheduleData; session: SqlSession }) {
        const repo = createSqlJobRepo({ database: input.session, clock: deps.clock, ids: deps.ids, retryPolicy: formRetryPolicy });
        return repo.enqueue({ context: input.context, job: reviewJob({ key: input.key }), availableAt: input.data.scheduledAt });
    }
    async function create(input: ScopeInput & { request: ScheduleInput; operationId: string }): Promise<Outcome<ReturnType<typeof publicSchedule>>> {
        const valid = future({ ...input.request, deps });
        if (!valid.ok) return valid;
        const key = { scheduleId: input.operationId, revision: 1 };
        const checked = await resolveSchedule({ ...input, deps, key, data: input.request });
        if (!checked.ok) return checked;
        const data = checked.value;
        const reviewed = data.draftId ? await draftLink({ ...input, deps, draftId: data.draftId }) : undefined;
        return deps.unit.transaction({ work: async ({ session }) => {
            const prior = await readSchedule({ ...input, ...key, session });
            if (prior) return localFailure<never>({ code: 'conflict', message: 'Schedule ID is already in use.' });
            const blocked = data.draftId ? await draftProblem({ ...input, session, draftId: data.draftId, reviewed }) : undefined;
            if (blocked) return blocked;
            const job = await queue({ ...input, key, data, session });
            if (!job.ok) return job;
            const row = { ...key, jobId: job.value.jobId, data, state: 'scheduled' as const };
            await insertSchedule({ ...input, ...row, session });
            if (data.draftId) await linkDraft({ ...input, session, draftId: data.draftId, scheduleId: key.scheduleId });
            return { ok: true as const, value: publicSchedule({ row }) };
        } });
    }
    async function revise(input: ScopeInput & { key: ScheduleKey; at?: Pick<RescheduleInput, 'scheduledAt' | 'timeZone'> }): Promise<Outcome<ReturnType<typeof publicSchedule>>> {
        if (input.at) {
            const valid = future({ ...input.at, deps });
            if (!valid.ok) return valid;
        }
        return deps.unit.transaction({ work: async ({ session }) => change({ ...input, session }) });
    }
    async function change(input: Parameters<typeof revise>[0] & { session: SqlSession }) {
        const old = await readSchedule({ ...input, ...input.key });
        if (!old || old.state !== 'scheduled' || old.revision !== input.key.revision) return closedSchedule();
        const jobs = createSqlScopedJobs({ ...deps, database: input.session });
        const cancelled = await jobs.cancel({ context: input.context, jobId: old.jobId });
        if (!cancelled.ok) return cancelled;
        if (!cancelled.value.cancelled) return closedSchedule();
        if (!input.at) {
            await settleSchedule({ ...input, state: 'cancelled' });
            await unlinkDraft({ ...input, scheduleId: old.scheduleId });
            return { ok: true as const, value: publicSchedule({ row: { ...old, state: 'cancelled' } }) };
        }
        const key = { scheduleId: old.scheduleId, revision: old.revision + 1 };
        const data = { ...old.data, ...input.at };
        const job = await queue({ ...input, key, data });
        if (!job.ok) return job;
        const row = { ...key, jobId: job.value.jobId, data, state: 'scheduled' as const };
        await replaceSchedule({ ...input, ...row });
        return { ok: true as const, value: publicSchedule({ row }) };
    }
    async function list(input: ScopeInput & { limit?: number; cursor?: string }) {
        const page = await deps.unit.transaction({ work: ({ session }) =>
            listSchedules({ ...input, session, limit: input.limit ?? 20, cursor: input.cursor ?? '' }) });
        const items = await Promise.all(page.items.map(row => withReviewStatus({ row, context: input.context, deps })));
        return { ok: true as const, value: { items, cursor: page.cursor } };
    }
    async function offerReview(input: ScopeInput & { key: ScheduleKey }) {
        const row = await deps.unit.transaction({ work: ({ session }) => readSchedule({ ...input, ...input.key, session }) });
        if (!row || row.state !== 'scheduled' || row.revision !== input.key.revision) return { ok: true as const, value: undefined };
        const context = { ...deps.owner, correlationId: input.context.correlationId, traceId: input.context.traceId };
        const call = dueCall({ key: input.key, data: row.data });
        const checked = await resolveSchedule({ deps, context, key: input.key, data: row.data });
        const available = checked.ok && sameReview({ current: checked.value, stored: row.data });
        const result = available ? await deps.dispatch({ context, call }) : undefined;
        const state = result?.ok && result.value.status === 'pending' && result.value.cardId ? 'awaiting_approval' : 'review_unavailable';
        await deps.unit.transaction({ work: ({ session }) => settleSchedule({ ...input, state, session }) });
        return { ok: true as const, value: undefined };
    }
    return {
        create: (input: Parameters<typeof create>[0]) => contained({ run: () => create(input) }),
        revise: (input: Parameters<typeof revise>[0]) => contained({ run: () => revise(input) }),
        list: (input: Parameters<typeof list>[0]) => contained({ run: () => list(input) }),
        offerReview: (input: Parameters<typeof offerReview>[0]) => contained({ run: () => offerReview(input) }),
    };
}

/** Query the owning job or operation after releasing the schedule transaction. */
async function withReviewStatus(input: ScopeInput & { row: Parameters<typeof publicSchedule>[0]['row']; deps: Dependencies }) {
    const { row, context, deps } = input;
    const item = publicSchedule({ row });
    if (item.state === 'scheduled') {
        const job = await createSqlScopedJobs({ ...deps, database: deps.unit }).get({ context, jobId: row.jobId });
        if (!job.ok) return { ...item, state: 'status_unavailable' };
        return job.value?.state === 'cancelled' ? { ...item, state: 'cancelled' } : item;
    }
    if (item.state !== 'awaiting_approval') return item;
    const result = await deps.operation({ context, operationId: item.reviewOperationId });
    if (!result.ok) return { ...item, state: 'status_unavailable' };
    switch (result.value.status) {
        case 'pending': return { ...item, cardId: result.value.cardId };
        case 'cancelled': return { ...item, state: 'declined' };
        case 'failed':
        case 'interrupted': return { ...item, state: 'review_unavailable' };
        case 'unknown': return { ...item, state: 'unknown' };
        case 'completed': {
            const state = item.image ? 'reviewed' : capabilityCatalog[organicCapability].output.safeParse(result.value.output).data?.status;
            return { ...item, state: state ?? 'unknown' };
        }
    }
}

function closedSchedule() {
    return localFailure<never>({ code: 'conflict', message: 'This version is no longer queued. Refresh the schedule, or decline its approval card if one is open.' });
}
