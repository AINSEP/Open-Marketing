import { z } from 'zod';
import { digestSchema, idSchema, moneySchema, parseBoundary, toolDescriptorSchema, type CallContext, type ClockPort, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import { createSqlContactRepo } from '@open-marketing/contacts';
import { leadTagSchema } from '@open-marketing/leads';
import { dispatchDecision, type PolicyService } from '@open-marketing/policy';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { Audience } from './audience-segments.js';
import { localFailure } from './local-auth.js';

const footer = '\nReply STOP to opt out.';
const request = z.strictObject({
    pluginId: idSchema.describe('Messaging plugin ID from om_message_connections.'),
    connectionId: idSchema.describe('Saved messaging connection ID.'),
    accountId: idSchema.describe('Sending account on this connection.'),
    channel: z.literal('sms').describe('SMS delivery channel.'),
    tag: leadTagSchema.optional().describe('Exact lead tag. Supply either tag or segmentId.'),
    segmentId: idSchema.optional().describe('Saved audience segment ID when selecting by segment.'),
    content: z.string().trim().min(1).max(1600).describe('Message text including space for the opt-out footer.'),
    maxCost: moneySchema.extend({ currency: z.literal('USD').describe('Currency for the per-recipient cost ceiling.') }).describe('Maximum USD cents per recipient.'),
});
const approved = request.extend({
    operationId: idSchema, recipients: z.int().min(1).max(100).describe('Eligible recipient count from preparation.'),
    excluded: z.int().min(0).max(500).describe('Count excluded from this audience during preparation.'),
    audienceDigest: digestSchema.describe('Exact prepared recipient digest.'),
    maximumTotalCents: z.int().nonnegative().describe('Prepared maximum total cost in USD cents.'),
});
type Draft = z.infer<typeof request>;
type Target = { subjectId: string; recipient: string; identifierDigest: string };
type Call = { context: CallContext; signal?: AbortSignal; input: Draft };
type Dependencies = {
    clock: ClockPort; unit: UnitOfWork; policy: Pick<PolicyService, 'snapshot'>; members: Audience['messageMembers'];
    digest(input: { value: unknown }): string;
    ready(input: Call): Promise<boolean>;
    deliver(input: Call & { target: Target; operationId: string }): Promise<Outcome<unknown>>;
};

async function eligible({ deps, context, subjectId, signal }: { deps: Dependencies; context: CallContext; subjectId: string; signal?: AbortSignal }): Promise<Target | undefined> {
    const repo = createSqlContactRepo({ uow: deps.unit });
    const subject = await repo.get({ context, subjectId }, { signal });
    if (!subject.ok || !subject.value) return;
    const root = subject.value.subjectId;
    const policy = await deps.policy.snapshot({ context, subjectId: root }, { signal });
    if (!policy.ok) return;
    const ids = [{ sourceSubjectId: root }, ...subject.value.lineage];
    const decision = dispatchDecision({ subject: { scope: context.scope, subjectId: root }, policy: policy.value, now: deps.clock.now({}),
        lineage: ids.map(({ sourceSubjectId }) => ({ subject: { scope: context.scope, subjectId: sourceSubjectId }, erasure: "none" as const })),
        action: { kind: 'messaging', channel: { id: 'sms', intent: 'marketing' }, purpose: 'marketing_sms' } });
    if (!decision.allowed) return;
    const saved = await repo.identifiersFor({ context, subjectId: root }, { signal });
    if (!saved.ok) return;
    const phones = saved.value.filter(({ kind }) => kind === 'phone');
    if (phones.length !== 1) return;
    return { subjectId: root, recipient: phones[0].normalizedValue, identifierDigest: phones[0].identifierDigest };
}

async function prepare(call: Call, deps: Dependencies): Promise<Outcome<{ review: Omit<z.infer<typeof approved>, 'operationId'>; targets: Target[] }>> {
    const { input, context, signal } = call;
    if (Boolean(input.tag) === Boolean(input.segmentId)) return localFailure({ code: 'invalid_input', message: 'Select exactly one segment or tag.' });
    const content = input.content.endsWith(footer) ? input.content : input.content + footer;
    if (content.length > 1600 || !await deps.ready(call)) return localFailure({ code: 'invalid_input', message: 'Check SMS connection and length including opt-out text.' });
    const members = await deps.members({ context, tag: input.tag, segmentId: input.segmentId }, { signal });
    if (!members.ok) return members;
    const unique = new Set(members.value);
    const bySubject = new Map<string, Target>();
    for (const subjectId of unique) {
        const target = await eligible({ deps, context, subjectId, signal });
        if (target) bySubject.set(target.subjectId, target);
    }
    const targets = [...bySubject.values()].sort((a: Target, b: Target) => a.subjectId.localeCompare(b.subjectId));
    const maximumTotalCents = input.maxCost.minorUnits * targets.length;
    if (targets.length > 100 || !Number.isSafeInteger(maximumTotalCents)) return localFailure({ code: 'limit_exceeded', message: 'Reduce the audience or cost. At most 100 recipients.' });
    const audienceDigest = deps.digest({ value: targets.map(({ subjectId, identifierDigest }) => ({ subjectId, identifierDigest })) });
    return { ok: true, value: { targets, review: { ...input, content, recipients: targets.length, excluded: unique.size - targets.length, audienceDigest, maximumTotalCents } } };
}

async function send(call: Call & { input: z.infer<typeof approved> }, deps: Dependencies) {
    const { operationId: _id, ...review } = call.input;
    const current = await prepare({ ...call, input: request.strip().parse(review) }, deps);
    if (!current.ok) return current;
    if (deps.digest({ value: review }) !== deps.digest({ value: current.value.review }))
        return localFailure({ code: 'conflict', message: 'Audience, consent or message changed. Prepare again.' });
    const counts = { accepted: 0, failed: 0, unknown: 0, remaining: review.recipients };
    for (const target of current.value.targets) {
        if (call.signal?.aborted) break;
        // A fresh card or a different overlapping segment cannot replay the same copy to a person.
        const operationId = deps.digest({ value: ['audience-sms', call.context.scope, target.subjectId, review.content] });
        const result = await deps.deliver({ ...call, target, operationId });
        const status = z.object({ status: z.enum(['accepted', 'failed', 'unknown']) }).safeParse(result.ok ? result.value : null);
        counts[status.success ? status.data.status : 'unknown']++;
        counts.remaining--;
    }
    return { ok: true as const, value: counts };
}

export function audienceMessageDefinitions(deps: Dependencies): OmToolDefinition[] {
    return [{
        name: 'om_audience_message_prepare', effects: ['read'], policy: 'read', revision: '1', capability: 'Prepare segment or tag SMS',
        description: `Prepare a marketing SMS for one saved segment or lead tag.
Use when: Check consent, opt-out text and cost before requesting approval.
Returns: Message with footer, recipient and exclusion counts, digest and maximum cost. If eligible recipients exist, pass the result unchanged to om_audience_message_send.
Fails when: The selection, connection or text is invalid or more than 100 recipients qualify.`,
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(request)),
        parse: ({ input }) => parseBoundary({ schema: request, input }),
        async invoke({ context, input, signal }) {
            const parsed = parseBoundary({ schema: request, input });
            if (!parsed.ok) return parsed;
            const result = await prepare({ context, signal, input: parsed.value }, deps);
            return result.ok ? { ok: true, value: result.value.review } : result;
        },
    }, {
        name: 'om_audience_message_send', policy: 'write', revision: '1', ownerOnly: true, effects: ['send'], bindOperationId: true,
        capability: 'Send approved segment or tag SMS', description: `Send an audience SMS after exact owner approval.
Use when: Submit the unchanged om_audience_message_prepare result for approval and recheck eligibility.
Returns: Accepted, failed, unknown and remaining counts. Reconcile unknown outcomes before further action.
Fails when: The approved audience, consent, message or cost has changed. Prepare again.`,
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(approved)),
        parse: ({ input }) => parseBoundary({ schema: approved, input }),
        async invoke({ context, input, signal }) {
            const parsed = parseBoundary({ schema: approved, input });
            return parsed.ok ? send({ context, signal, input: parsed.value }, deps) : parsed;
        },
    }];
}
