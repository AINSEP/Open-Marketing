import { toolPage } from './tool-page.js';
import { z } from 'zod';
import { capabilityCatalog, idSchema } from '@open-marketing/contracts';
import type { CallContext, ClockPort, IdPort, ObserverPort, Outcome, SqlSession, ToolCall, UnitOfWork } from '@open-marketing/contracts';
import { createSqlJobRepo, createSqlScopedJobs } from '@open-marketing/jobs';
import type { MediaLibrary } from '@open-marketing/media-library';
import type { OmToolDefinition, OmTools } from '../om-tool-types.js';
import { isOwnerClick, toolNeedsExactApproval } from '../om-tool-types.js';
import { digestArguments } from '@open-marketing/safety';
import { formRetryPolicy } from './forms.js';
import { localFailure } from './local-auth.js';
import { insertSchedule, listSchedules, readSchedule, replaceSchedule, settleSchedule } from './organic-schedule-store.js';
import { linkDraft, readDraft, unlinkDraft } from './post-drafts.js';
import { imageReviewName, readPublicationImage } from './organic-image-review.js';
import { imagePublishCapability, imageSnapshot, organicCapability, postTextFact, reviewJob, type RescheduleInput, type ScheduleData, type ScheduleInput, type ScheduleKey } from './organic-schedule-types.js';

type Dependencies = {
    unit: UnitOfWork; ids: IdPort; observer: ObserverPort; clock: ClockPort; owner: CallContext;
    definitions(input: { context: CallContext }): Promise<Outcome<readonly OmToolDefinition[]>>;
    media?: Pick<MediaLibrary, 'readImage'>;
    dispatch: OmTools['dispatch'];
    operation: OmTools['operation'];
};
type ScopeInput = { context: CallContext };

function contained<T>(work: { run(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
    return work.run().catch(() => localFailure({ message: 'Scheduled posts unavailable. Check the current schedule before retrying.' }));
}

function publicSchedule({ row }: { row: NonNullable<Awaited<ReturnType<typeof readSchedule>>> }) {
    const { publisherRevision: _revision, approval, ...data } = row.data;
    return { scheduleId: row.scheduleId, revision: row.revision, state: row.state, ...data,
        publishesAutomatically: approval !== undefined, reviewOperationId: reviewJob({ key: row }).operationId };
}

/** What the owner approved: this text, connection, account and publisher. Time is not part of it. */
function approvalOf({ data }: { data: ScheduleData }, optional?: { legacy: true }): string | undefined {
    const digest = digestArguments({ arguments: { publisher: data.publisher,
        ...(optional?.legacy ? { publisherRevision: data.publisherRevision } : { destination: data.destination ?? null }),
        // The title is only a label: renaming the file in Media changes nothing that gets published.
        ...(data.imageMode && data.image ? { image: { assetId: data.image.assetId, sha256: data.image.sha256 } } : {}) } });
    return digest.ok ? digest.value : undefined;
}

function holdsApproval({ data }: { data: ScheduleData }): boolean {
    return data.approval !== undefined && (data.approval === approvalOf({ data }) || data.approval === approvalOf({ data }, { legacy: true }));
}

/** A post this late, for example because the server was off, asks again instead of going out. */
const latestSendMs = 60 * 60_000;

function publishesAlone({ data, now }: { data: ScheduleData; now: number }): boolean {
    return holdsApproval({ data }) && now - data.scheduledAt <= latestSendMs;
}

/** A picture may be queued for publishing only after its card showed these exact bytes. */
function showedPicture({ data, reviewedArguments }: { data: ScheduleData; reviewedArguments?: Reviewed }): boolean {
    const shown = shownPicture.safeParse(reviewedArguments?.picture);
    return shown.success && shown.data.assetId === data.image?.assetId && shown.data.sha256 === data.image.sha256;
}

/** An image preview can only be reviewed, so it is never approved for publishing. A card approves only
 * the publisher it was shown with; the owner's own click needs none for text. */
function approved(input: ScopeInput & { data: ScheduleData; reviewedArguments?: Reviewed }): Outcome<ScheduleData> {
    const { data, reviewedArguments } = input;
    // If the picture changed while its card was open, the owner must see the new one first.
    if (data.imageMode && !showedPicture(input))
        return localFailure({ code: 'conflict', message: 'The image changed after its card was shown. Schedule it again.' });
    const carded = reviewedArguments?.publisherRevision === data.publisherRevision;
    const previewOnly = data.image !== undefined && !data.imageMode;
    if (previewOnly || !(carded || isOwnerClick(input))) return { ok: true, value: data };
    return { ok: true, value: { ...data, approval: approvalOf(input) } };
}

type Reviewed = Readonly<Record<string, unknown>>;

type CardInput = { publisher: ScheduleInput['publisher']; account: string; scheduledAt: number; timeZone: string; image?: ScheduleData['image'] };

/** The exact card's plain lines. Long text is cut here and stays complete in the card's details. */
function postCard({ publisher, account, scheduledAt, timeZone, image }: CardInput) {
    const { text } = publisher.arguments;
    const picture = image && { assetId: image.assetId, sha256: image.sha256, caption: text };
    const when = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone }).format(scheduledAt);
    return { ...(picture ? { picture } : {}), reviewTitle: 'Publish this post by itself at the scheduled time?', reviewFacts: [
        postTextFact({ text }),
        { label: 'Account', value: (publisher.accountId + ' · ' + account).slice(0, 2048) },
        { label: 'Publishes at', value: when + ' (' + timeZone + ')' },
        { label: 'Media', value: image?.title ?? 'None (text only)' },
    ] };
}

function publisherCall({ key, data }: { key: ScheduleKey; data: ScheduleInput & Pick<ScheduleData, 'image'> }): ToolCall {
    const { tool, arguments: caption, ...selection } = data.publisher;
    const { operationId } = reviewJob({ key });
    // Only the dedicated capability receives an image. A text-only tool never sees an image schedule.
    const image = data.imageMode && data.image ? { assetId: data.image.assetId, sha256: data.image.sha256 } : undefined;
    return { name: tool, operationId, input: { ...selection, arguments: image ? { ...caption, image } : caption, operationId } };
}

const shownPicture = z.object({ assetId: idSchema, sha256: z.string() });
const imageTarget = z.object({ label: z.string().min(1).max(200), revision: idSchema, image: imageSnapshot });

/** Resolve the same target and media at approval time and when the job is due. */
async function resolveSchedule(input: ScopeInput & { deps: Dependencies; data: ScheduleInput; key: ScheduleKey }): Promise<Outcome<ScheduleData>> {
    const { imageAssetId, imageMode } = input.data;
    // Existing previews continue through their local review destination.
    if (imageAssetId && !imageMode) return resolveImage({ ...input, assetId: imageAssetId });
    const media = imageAssetId ? await readPublicationImage({ ...input, media: input.deps.media, assetId: imageAssetId }) : undefined;
    if (media && !media.ok) return media;
    const data = { ...input.data, ...(media ? { image: media.value.image } : {}) };
    const checked = await checkPublisher({ ...input, call: publisherCall({ ...input, data }) });
    return checked.ok ? { ok: true, value: { ...data, publisherRevision: checked.value.revision,
        ...(data.imageMode ? { destination: publisherLabel({ definition: checked.value }) } : {}) } } : checked;
}

function publisherLabel({ definition }: { definition: OmToolDefinition }): string {
    return (definition.sourcePackage?.name ?? definition.name).slice(0, 200);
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
    if (!data.image || data.imageMode) return publisherCall({ key, data });
    const { arguments: caption, ...target } = data.publisher;
    return { name: imageReviewName, operationId: reviewJob({ key }).operationId,
        input: { ...target, label: data.destination!, revision: data.publisherRevision, text: caption.text, image: data.image, scheduledAt: data.scheduledAt, timeZone: data.timeZone } };
}

/** The current publisher must still resolve to the same destination and media. */
function sameReview({ current, stored }: { current: ScheduleData; stored: ScheduleData }) {
    return current.destination === stored.destination
        && current.image?.sha256 === stored.image?.sha256 && current.image?.assetId === stored.image?.assetId;
}

function eligible({ definition, capability }: { definition: OmToolDefinition; capability: string }): boolean {
    return definition.typedCapability === capability && !definition.unavailableReason
        && definition.policy === 'write' && definition.effects.join() === 'publish' && toolNeedsExactApproval(definition);
}

async function checkPublisher(input: ScopeInput & { deps: Dependencies; call: ToolCall; data: ScheduleInput }) {
    const tools = await input.deps.definitions({ context: input.context });
    if (!tools.ok) return tools;
    const definition = tools.value.find(tool => tool.name === input.call.name);
    const capability = input.data.imageMode ? imagePublishCapability : organicCapability;
    if (!definition || !eligible({ definition, capability })) return localFailure<never>({ code: 'forbidden', message: 'Choose a connected publisher that supports this post.' });
    const parsed = definition.parse({ input: input.call.input });
    return parsed.ok ? { ok: true as const, value: definition } : parsed;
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
    if (linked.state === 'scheduled' && reviewed) return queuedProblem({ state: reviewed });
    return queuedProblem({ state: linked.state });
}

function queuedProblem({ state }: { state: string }) {
    if (finishedPost.has(state)) return undefined;
    return localFailure<never>({ code: 'conflict', message: state === 'scheduled' || state === 'awaiting_approval'
        ? 'This draft is already queued. Cancel that post first, or save a copy as a new draft.'
        : 'We cannot tell whether this draft was posted. Check the account first, then save a copy as a new draft if it was not.' });
}

/** Compose a post intent on the only existing leased outbox. The due worker publishes an approved
 * text post, and otherwise presents an exact card, through the ordinary dispatcher. A scheduled or queued post has not been published. */
export function bindOrganicSchedules(deps: Dependencies) {
    function queue(input: ScopeInput & { key: ScheduleKey; data: ScheduleData; session: SqlSession }) {
        const repo = createSqlJobRepo({ database: input.session, clock: deps.clock, ids: deps.ids, retryPolicy: formRetryPolicy });
        return repo.enqueue({ context: input.context, job: reviewJob({ key: input.key }), availableAt: input.data.scheduledAt });
    }
    async function create(input: ScopeInput & { request: ScheduleInput; operationId: string; reviewedArguments?: Reviewed }): Promise<Outcome<ReturnType<typeof publicSchedule>>> {
        const valid = future({ ...input.request, deps });
        if (!valid.ok) return valid;
        const key = { scheduleId: input.operationId, revision: 1 };
        const checked = await resolveSchedule({ ...input, deps, key, data: input.request });
        if (!checked.ok) return checked;
        const approval = approved({ ...input, data: checked.value });
        if (!approval.ok) return approval;
        const data = approval.value;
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
        // Changing only the time keeps the approved publisher, destination and content.
        const data = { ...old.data, ...input.at };
        const job = await queue({ ...input, key, data });
        if (!job.ok) return job;
        const row = { ...key, jobId: job.value.jobId, data, state: 'scheduled' as const };
        await replaceSchedule({ ...input, ...row });
        return { ok: true as const, value: publicSchedule({ row }) };
    }
    /** Bind the resolved target and optional image to the owner's schedule card. */
    async function createReview(input: ScopeInput & { request: ScheduleInput }) {
        const key = { scheduleId: 'review', revision: 1 };
        // Keep a readable publisher name on existing text-post cards.
        if (!input.request.imageMode) {
            const data = input.request;
            const checked = await checkPublisher({ ...input, deps, data, call: publisherCall({ key, data }) });
            if (!checked.ok) return checked;
            return { ok: true as const, value: { publisherRevision: checked.value.revision,
                ...postCard({ ...data, account: publisherLabel({ definition: checked.value }) }) } };
        }
        const checked = await resolveSchedule({ ...input, deps, data: input.request, key });
        if (!checked.ok) return checked;
        const { publisherRevision, destination, publisher, image } = checked.value;
        return { ok: true as const, value: { publisherRevision,
            ...postCard({ ...input.request, image, account: destination ?? publisher.tool }) } };
    }
    function queuedRow(input: ScopeInput & { key: ScheduleKey }) {
        return deps.unit.transaction({ work: ({ session }) => readSchedule({ ...input, ...input.key, session }) });
    }
    /** Only a post the owner already approved has an approval the assistant's new time could undo. */
    async function movesApproved(input: ScopeInput & { key: ScheduleKey }) {
        const row = await queuedRow(input);
        return !!row && holdsApproval(row);
    }
    async function moveReview(input: ScopeInput & { key: ScheduleKey; at: Pick<RescheduleInput, 'scheduledAt' | 'timeZone'> }) {
        const row = await queuedRow(input);
        if (!row || !holdsApproval(row)) return { ok: true as const, value: {} as Record<string, unknown> };
        const { publisher, scheduledAt, timeZone } = row.data;
        const card = postCard({ publisher, ...input.at, image: row.data.image, account: row.data.destination ?? publisher.tool });
        const current = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone }).format(scheduledAt);
        return { ok: true as const, value: { ...card, post: publisher, reviewTitle: 'Move this scheduled post?', reviewFacts: [...card.reviewFacts,
            { label: 'Now set for', value: current + ' (' + timeZone + '). It still publishes then if you do not allow the move.' }] } };
    }
    async function list(input: ScopeInput & { limit?: number; cursor?: string }) {
        const page = await deps.unit.transaction({ work: ({ session }) =>
            listSchedules({ ...input, session, limit: input.limit ?? 20, cursor: input.cursor ?? '' }) });
        const items = await Promise.all(page.items.map(row => withReviewStatus({ row, context: input.context, deps })));
        return { ok: true as const, value: toolPage({ rows: items, limit: input.limit ?? 20, more: page.cursor !== null, cursorOf: ({ row }) => row.scheduleId }) };
    }
    /** Publish an approved post on time, or put up today's card for one that is over an hour late or
     * has no matching approval. An
     * operation that already exists is only reported: an interrupted run is never sent again. */
    async function handOver(input: ScopeInput & { key: ScheduleKey; data: ScheduleData }): Promise<'awaiting_approval' | 'review_unavailable'> {
        const { context, key, data } = input;
        const { operationId } = reviewJob({ key });
        if ((await deps.operation({ context, operationId })).ok) return 'awaiting_approval';
        const checked = await resolveSchedule({ deps, context, key, data });
        if (!checked.ok || !sameReview({ current: checked.value, stored: data })) return 'review_unavailable';
        const current = checked.value;
        const call = dueCall({ key, data: current });
        if (!publishesAlone({ data, now: deps.clock.now({}) })) {
            const card = await deps.dispatch({ context, call });
            return card.ok && card.value.status === 'pending' && card.value.cardId ? 'awaiting_approval' : 'review_unavailable';
        }
        const sent = await deps.dispatch({ context, call, ownerApprovedRevision: current.publisherRevision });
        // A failed or uncertain send keeps its operation, which the list reads for the true outcome.
        return sent.ok || (await deps.operation({ context, operationId })).ok ? 'awaiting_approval' : 'review_unavailable';
    }
    async function offerReview(input: ScopeInput & { key: ScheduleKey }) {
        const row = await deps.unit.transaction({ work: ({ session }) => readSchedule({ ...input, ...input.key, session }) });
        if (!row || row.state !== 'scheduled' || row.revision !== input.key.revision) return { ok: true as const, value: undefined };
        const context = { ...deps.owner, correlationId: input.context.correlationId, traceId: input.context.traceId };
        const state = await handOver({ context, key: input.key, data: row.data });
        await deps.unit.transaction({ work: ({ session }) => settleSchedule({ ...input, state, session }) });
        return { ok: true as const, value: undefined };
    }
    return {
        create: (input: Parameters<typeof create>[0]) => contained({ run: () => create(input) }),
        revise: (input: Parameters<typeof revise>[0]) => contained({ run: () => revise(input) }),
        list: (input: Parameters<typeof list>[0]) => contained({ run: () => list(input) }),
        offerReview: (input: Parameters<typeof offerReview>[0]) => contained({ run: () => offerReview(input) }),
        createReview: (input: Parameters<typeof createReview>[0]) => contained({ run: () => createReview(input) }),
        moveReview: (input: Parameters<typeof moveReview>[0]) => contained<Record<string, unknown>>({ run: () => moveReview(input) }),
        movesApproved: (input: Parameters<typeof movesApproved>[0]) => movesApproved(input),
    };
}

/** Query the owning job or operation after releasing the schedule transaction. */
async function withReviewStatus(input: ScopeInput & { row: Parameters<typeof publicSchedule>[0]['row']; deps: Dependencies }) {
    const { row, context, deps } = input;
    const item = publicSchedule({ row });
    if (item.state === 'scheduled') {
        const state = await scheduledJobStatus({ context, deps, jobId: row.jobId });
        if (state !== 'reconcile') return { ...item, state };
    } else if (item.state !== 'awaiting_approval') return item;
    // A crash can leave a committed receipt or card ahead of the schedule row. Never redispatch here.
    const result = await deps.operation({ context, operationId: item.reviewOperationId });
    if (!result.ok) return { ...item, state: item.state === 'scheduled' ? 'unknown' : 'status_unavailable' };
    switch (result.value.status) {
        case 'pending': return waiting({ item: { ...item, state: 'awaiting_approval' }, cardId: result.value.cardId });
        case 'cancelled': return { ...item, state: 'declined' };
        case 'failed':
        case 'interrupted': return { ...item, state: 'review_unavailable' };
        case 'unknown': return { ...item, state: 'unknown' };
        case 'completed': return { ...item, state: completedPostStatus({ data: row.data, output: result.value.output }) };
    }
}

async function scheduledJobStatus({ context, deps, jobId }: ScopeInput & { deps: Dependencies; jobId: string }) {
    const job = await createSqlScopedJobs({ ...deps, database: deps.unit }).get({ context, jobId });
    if (!job.ok || !job.value) return 'status_unavailable';
    switch (job.value.state) {
        case 'cancelled': return 'cancelled';
        case 'failed':
        case 'denied': return 'review_unavailable';
        case 'reconcile':
        case 'succeeded': return 'reconcile';
        default: return 'scheduled';
    }
}

function completedPostStatus({ data, output }: { data: ScheduleData; output: unknown }): string {
    // A local preview receipt has no provider status. Both publishing capabilities share the same receipt.
    if (data.image && !data.imageMode) return 'reviewed';
    return capabilityCatalog[organicCapability].output.safeParse(output).data?.status ?? 'unknown';
}

/** An approved post has no card; pending then means the send is still running. */
function waiting<T extends object>({ item, cardId }: { item: T; cardId?: string }) {
    return cardId ? { ...item, cardId } : { ...item, state: 'publishing' };
}

function closedSchedule() {
    return localFailure<never>({ code: 'conflict', message: 'This version is no longer queued. Refresh the schedule, or decline its approval card if one is open.' });
}
