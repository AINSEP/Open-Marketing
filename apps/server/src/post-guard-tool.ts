import { postGuardName, postGuardSchema, parseBoundary, type CallContext, type Outcome, type PostGuardRequest, type ToolCall } from '@open-marketing/contracts';
import { comparePostingAccount, postingApprovalNeeded, postingReviewSchema, postingReviewText, type PostingReview, type BrowserService } from '@open-marketing/browser';
import { digestArguments } from '@open-marketing/safety';
import { localFailure } from './composition/local-auth.js';
import { toolInputSchema } from './om-tool-schema.js';
import type { OmToolDefinition, OmToolPolicy, StoredToolOperation } from './om-tool-types.js';

const description = 'Request approval for an exact action in the browser. Before you post, send, publish or spend, read the signed-in account and pass the exact destination, text and media names. Pass null if the account is unclear. Wait for the owner’s approval, then read the account and draft again and call with recheck: true using a fresh operation ID just before clicking. Open Marketing checks the saved account and records the approval. You report what you see and make the final click.';

export function postGuardTool({ service }: { service: BrowserService }): OmToolDefinition {
    const parse = ({ input }: { input: unknown }) => parseBoundary({ schema: postGuardSchema, input });
    return { name: postGuardName, description, capability: description,
        search: { keywords: ['browser approval', 'review before posting', 'confirm draft and account'],
            queries: ['Can I review the browser draft before it goes out?', 'Check which account will post this and ask me to approve.'] },
        inputSchema: toolInputSchema({ schema: postGuardSchema }),
        revision: '1', effects: ['post'], policy: 'write', exactApproval: true, sideEffects: 'local', parse,
        async prepareReview({ context, input, signal }) {
            const parsed = parse({ input });
            if (!parsed.ok) return parsed;
            if (parsed.value.recheck) return { ok: true, value: {} };
            const { origin, observedAccount: observed } = parsed.value;
            const review = await service.postingAccounts.check({ context, origin, observed }, { signal });
            return review.ok ? { ok: true, value: postReview({ review: review.value, destination: parsed.value.destination }) } : review;
        },
        async invoke({ context, input, signal, reviewed }) {
            const parsed = parse({ input });
            if (!parsed.ok) return parsed;
            const { origin, observedAccount: observed, recheck } = parsed.value;
            const review = postingReviewSchema.safeParse(reviewed?.arguments.posting);
            const result = recheck ? await service.postingAccounts.check({ context, origin, observed }, { signal })
                : review.success ? await service.postingAccounts.confirm({ context, review: review.data }, { signal }) : postingApprovalNeeded;
            if (!result.ok) return result;
            return result.value.expected ? { ok: true, value: { status: 'approved' } } : postingApprovalNeeded;
        },
    };
}

function postReview({ review, destination }: { review: PostingReview; destination: string }) {
    const site = new URL(review.origin).hostname;
    const account = review.observed.handle;
    const text = postingReviewText(review);
    return { posting: review, review: text, reviewTitle: `Post to ${site} as ${account}?`.slice(0, 320),
        reviewFacts: [{ label: 'Account check', value: text }, { label: 'Destination', value: destination }] };
}

export function postGuardPolicy({ context, parsed }: { context: CallContext; parsed: PostGuardRequest }): Outcome<OmToolPolicy> {
    if (context.principal.kind === 'service') return localFailure({ code: 'forbidden', message: 'Ask the owner to approve this while they are here.' });
    return { ok: true, value: parsed.recheck ? 'read' : 'write' };
}

function sameSite({ prior, context, origin }: { prior: StoredToolOperation; context: CallContext; origin: string }): boolean {
    if (prior.call.name !== postGuardName || prior.context.runId !== context.runId) return false;
    if (prior.context.scope.ownerId !== context.scope.ownerId || prior.context.scope.workspaceId !== context.scope.workspaceId) return false;
    const parsed = postGuardSchema.safeParse(prior.call.input);
    return parsed.success && !parsed.data.recheck && parsed.data.origin === origin;
}

function draftDigest({ destination, content, media }: PostGuardRequest) {
    return digestArguments({ arguments: { destination, content, media } });
}

/** Reuse the latest approval receipt for this site and run from the dispatcher’s bounded operations. */
export function checkPostGuardReceipt({ call, context, operations, now }: {
    call: ToolCall; context: CallContext; operations: Iterable<StoredToolOperation>; now: number;
}): Outcome<void> {
    const ok = { ok: true as const, value: undefined };
    if (call.name !== postGuardName) return ok;
    const current = postGuardSchema.safeParse(call.input);
    if (!current.success || !current.data.recheck) return ok;
    const { origin } = current.data;
    const prior = [...operations].findLast(prior => sameSite({ prior, context, origin }));
    if (!prior?.approvalId || prior.state.status !== 'completed' || prior.expiresAt <= now || prior.executing) return postingApprovalNeeded;
    const previous = postGuardSchema.parse(prior.call.input);
    const account = comparePostingAccount({ origin, observed: current.data.observedAccount, expected: previous.observedAccount });
    if (!account.ok) return account;
    const approved = draftDigest(previous);
    const draft = draftDigest(current.data);
    if (approved.ok && draft.ok && approved.value === draft.value) return ok;
    return localFailure({ code: 'conflict', message: 'The post changed after approval. Ask for approval of the updated version before clicking.' });
}
