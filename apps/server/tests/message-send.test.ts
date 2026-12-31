import * as crmPlugin from "../../../content/agent-plugins/hubspot/io.github.ainsep.openmarketing/src/index.js";
import { createHubspotFake, fakeHubspotToken } from "../../../development/e2e/fake-services/hubspot.mjs";
import { messagingFetch, templateMessageFetch } from '../../../development/e2e/fake-services/messaging.mjs';
import * as whatsapp from '../../../content/agent-plugins/whatsapp-business/io.github.ainsep.openmarketing/src/index.js';
import * as twilio from '../../../content/agent-plugins/twilio-sms/io.github.ainsep.openmarketing/src/index.js';
import { createEgressLane } from '../src/composition/egress-lane.js';
/** Written-only regressions: actual SQLite identity, policy, allowances and jobs; fixture plugin I/O. */
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { unsentRequestDetail, type CallContext, type Outcome } from '@open-marketing/contracts';
import { createSqlContactRepo } from '@open-marketing/contacts';
import { createMemoryAccountDispatchLock, createMemoryConfirmationExchange, createMemorySafetyRepo, createSqlPaidSendingAllowances } from '@open-marketing/safety';
import type { PaidSendingAllowances } from '@open-marketing/safety';
import { bindAgentPluginBackends, bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';
import { bindServerDatabase, provisionWorkspace } from '../src/composition/database.js';
import { bindIdentity, createVisitTokens } from '../src/composition/identity.js';
import { migrationManifest } from '../src/composition/migrations.js';
import { createSubjectLane } from '../src/composition/subject-lane.js';
import { createOmTools } from '../src/om-tools.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace', runId: 'send-run' };
const agent: CallContext = { ...context, principal: { kind: 'agent', runId: 'send-run', agentInstanceId: 'fixture-agent' } };
const approver = { kind: 'local_token' as const, ownerId: 'owner', deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
const recipient = '+12133734250';
const request = { operationId: 'send-one', pluginId: 'fixture-messaging', connectionId: 'connection', accountId: 'account',
    recipient, purpose: 'notice', intent: 'marketing' as const, message: { content: 'Fixture message. Reply STOP.' }, maxCost: { currency: 'USD', minorUnits: 500 } };
type AuthorityInput = Pick<Parameters<PaidSendingAllowances['reserve']>[0], 'quote' | 'argumentsDigest'> & { execute(): Promise<Outcome<unknown>> };
type PluginSend = { deliveryId: string; dependencies: { authority(input: AuthorityInput): Promise<Outcome<unknown>> } };

function value<T>(required: { result: Outcome<T> }): T {
    expect(required.result.ok).toBe(true);
    if (!required.result.ok) throw new Error(required.result.error.code);
    return required.result.value;
}

/** The fake module exercises authority without vendor codecs; storage/policy are the real adapters. */
async function fixture(required: { consent?: boolean; audienceSms?: boolean; mode?: 'production' | 'read_only' | 'paused_campaigns'; amount?: number; outcome?: 'accepted' | 'refused' | 'unknown'; transport?: { module: object; token: string; fetch: typeof fetch; accountId: string; template?: { name: string; language: string; bodyParameters: string[] } } } = {}) {
    const { transport } = required;
    const message: Record<string, string | { name: string; language: string; bodyParameters: string[] }> =
        transport?.template ? { template: transport.template } : request.message;
    const sendRequest = { ...request, accountId: transport?.accountId ?? request.accountId, message };
    const native = new Database(':memory:');
    native.pragma('foreign_keys = ON');
    for (const entry of migrationManifest) native.exec(readFileSync(new URL('../../../' + entry.path, import.meta.url), 'utf8'));
    let instant = 1000, sequence = 0;
    const clock = { now: () => instant }, ids = { next: () => 'send-fixture-' + ++sequence }, observer = { observe() {} };
    const database = bindServerDatabase({ native, observer, context });
    await provisionWorkspace({ database: database.workspace, scope: context.scope });
    const subjectLane = createSubjectLane({ resolveSubject: createSqlContactRepo({ uow: database.unit }).get });
    const identity = bindIdentity({ unit: database.unit, clock, ids, observer, digestKey: new Uint8Array([1, 2, 3]), subjectLane,
        tokens: createVisitTokens({ key: new Uint8Array([1, 2, 3]), clock, ids }).tokens });
    const subject = value({ result: await identity.contacts.upsert({ context, identifiers: [{ kind: 'phone', raw: recipient }] }) });
    if (required.consent !== false) value({ result: await identity.policy.appendEvidence({ context, evidence: { kind: 'consent', scope: context.scope,
        id: 'consent', subjectId: subject.subjectId, sourceId: 'fixture', recordedAt: instant,
        consent: { scope: 'channel', target: transport?.template ? 'whatsapp' : 'sms', purpose: required.audienceSms ? 'marketing_sms' : request.purpose, status: 'granted', start: 0, end: 253402300799999 } } }) });
    const allowances = createSqlPaidSendingAllowances({ db: database.unit, clock, observer, timezone: 'UTC' });
    const reserve = vi.spyOn(allowances, 'reserve'), settle = vi.spyOn(allowances, 'settle');
    let amount = required.amount ?? 2;
    const execute = vi.fn(async ({ deliveryId }: { deliveryId: string }): Promise<Outcome<unknown>> => {
        expect(native.inTransaction).toBe(false);
        if (required.outcome === 'refused') return { ok: false, error: { code: 'forbidden', message: 'fixture-secret ' + recipient, retryable: false } };
        if (required.outcome === 'unknown') return { ok: true, value: { status: 'unknown', deliveryId } };
        return { ok: true, value: { status: 'accepted', deliveryId, providerMessageId: 'provider-message' } };
    });
    const sendMessage = vi.fn(async (input: PluginSend) => {
        const money = { currency: 'USD', minorUnits: amount }, argumentsDigest = 'a'.repeat(64);
        return input.dependencies.authority({ argumentsDigest, quote: { quoteId: input.deliveryId, argumentsDigest,
            estimated: money, upperBound: money, status: 'known', pricingEvidenceId: 'fixture-price', expiresAt: instant + 300000 },
            execute: () => execute({ deliveryId: input.deliveryId }) });
    });
    const backends = bindAgentPluginBackends({ egressLane: createEgressLane({ clock, wait: async () => ({ ok: true, value: undefined }) }), projectRoot: '/fixtures', clock, observer, mode: required.mode ?? 'production',
        unit: database.unit, crmContacts: identity.contacts, policyForTransaction: ({ unit }) => identity.forTransaction({ unit }).policy,
        audience: () => ({ get: async () => null, sendCampaignExclusion: vi.fn(), messageMembers: async () => ({ ok: true as const, value: [subject.subjectId, subject.subjectId, 'missing'] }) }),
        addons: { async list() { return { ok: true, value: { items: [], cursor: null } }; } },
        state: async () => ({ enabled: true, admitted: true, bundled: false, revision: 'a'.repeat(64), entryUrl: 'file:///fixture-message/index.mjs', metadata: {} }),
        moduleDigest: async () => 'b'.repeat(64), loadModule: async () => transport?.module ?? { messageChannel: 'sms', sendMessage },
        integrations: { async access() { return { ok: true, value: { accessToken: transport?.token ?? 'fixture-secret' } }; } },
        accounts: { async find({ externalAccountId }) { return { ok: true, value: { id: 'binding', scope: context.scope, connectionId: request.connectionId, externalAccountId } }; } },
        fetch: transport?.fetch ?? (async () => { throw new Error('Unexpected native egress'); }),
        // The fixture settles the injected deadline only when the host cancels it.
        wait: (_input, options) => new Promise(resolve => {
            options?.signal?.addEventListener('abort', () => resolve({ ok: false, error: {
                code: 'cancelled', message: 'Fixture deadline cancelled', retryable: false,
            } }), { once: true });
        }),
        safetyRepo: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }), accountLocks: createMemoryAccountDispatchLock({ ids }), subjectLane,
        jobs: bindAgentPluginJobs({ unit: database.unit, clock, ids, observer }), messaging: { contacts: identity.contacts, policy: identity.policy, paidSending: allowances } });
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const present = vi.spyOn(confirmations, 'present');
    const tools = createOmTools({ clock, observer, confirmations, definitions: backends.definitions, authorize: () => ({ ok: true, value: undefined }) });
    const definition = value({ result: await backends.definitions({ context }) }).find(tool => tool.name === 'om_message_send')!;
    expect(definition).toBeDefined();
    async function card() {
        expect(await tools.dispatch({ context: agent, call: { name: definition.name, operationId: request.operationId, input: sendRequest } })).toMatchObject({ value: { status: 'pending' } });
        const card = value({ result: await tools.card({ context, operationId: request.operationId }) });
        expect(card).not.toBeNull();
        return card!;
    }
    return { native, tools, definition, identity, subject, allowances, reserve, settle, execute, sendMessage, card, present,
        invoke: (input: typeof request = request) => definition.invoke({ context, input }),
        job: () => native.prepare('SELECT state FROM job ORDER BY created_at, id LIMIT 1').get(),
        setAmount(input: { amount: number }) { amount = input.amount; },
        nextDay() { instant += 86400000; },
        async close() { await tools.dispose({}); native.close(); } };
}

it('shows recipient, exact message and USD maximum on an owner-only Allow/Cancel card', async () => {
    const f = await fixture();
    try {
        expect(f.definition).toMatchObject({ ownerOnly: true, policy: 'write', effects: ['send'], revision: '1' });
        const card = await f.card();
        expect(card.allowedChoices).toEqual(['allow', 'cancel']);
        expect(card.arguments).toEqual({ tool: 'om_message_send', input: request });
        expect(f.sendMessage).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
    } finally { await f.close(); }
});
it('keeps a cancelled send out of the outbox when a late Allow arrives for the same card', async () => {
    const f = await fixture();
    try {
        const { cardId, operationId, argumentsDigest } = await f.card();
        const response = { cardId, operationId, argumentsDigest };
        value({ result: await f.tools.answer({ context, approver, response: { ...response, choice: 'cancel' } }) });
        expect(await f.tools.answer({ context, approver, response: { ...response, choice: 'allow' } }))
            .toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await f.tools.operation({ context, operationId })).toMatchObject({ value: { status: 'cancelled' } });
        expect(f.job()).toBeUndefined();
        expect(f.reserve).not.toHaveBeenCalled();
        expect(f.sendMessage).not.toHaveBeenCalled();
        expect(f.execute).not.toHaveBeenCalled();
    } finally { await f.close(); }
});

it('uses the same exact approval and paid-send reservation on the local host', async () => {
    const f = await fixture({ mode: 'paused_campaigns' });
    try {
        const { cardId, operationId, argumentsDigest } = await f.card();
        expect(f.sendMessage).not.toHaveBeenCalled();
        expect(await f.tools.answer({ context, approver, response: { cardId, operationId, argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        expect(await f.tools.operation({ context, operationId })).toMatchObject({ value: { status: 'completed', output: { status: 'accepted' } } });
        expect(f.reserve).toHaveBeenCalledOnce();
        expect(f.execute).toHaveBeenCalledOnce();
    } finally { await f.close(); }
});
it('sends the exact approved SMS through the installed adapter and paid-send reservation', async () => {
    const accountSid = 'AC' + '1'.repeat(32);
    const messageSid = 'SM' + '2'.repeat(32);
    const fetch = vi.fn(messagingFetch({ accountSid, recipient, messageSid }));
    const token = JSON.stringify({ accountSid, apiKeySid: 'SK' + '3'.repeat(32), apiKeySecret: 'fixture-only',
        messagingServiceSid: 'MG' + '4'.repeat(32), tollfreeVerificationSid: 'HH' + '5'.repeat(32) });
    const f = await fixture({ transport: { module: twilio, token, fetch, accountId: accountSid } });
    try {
        const card = await f.card();
        expect(card.arguments).toEqual({ tool: 'om_message_send', input: { ...request, accountId: accountSid } });
        expect(fetch).not.toHaveBeenCalled();
        value({ result: await f.tools.answer({ context, approver, response: {
            cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
        } }) });
        expect(await f.tools.operation({ context, operationId: card.operationId })).toMatchObject({
            value: { status: 'completed', output: { status: 'accepted', providerMessageId: messageSid } },
        });
        expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'GET', 'POST']);
        const payload = new URLSearchParams(String(fetch.mock.calls[2]?.[1]?.body));
        expect(payload.get('To')).toBe(recipient);
        expect(payload.get('Body')).toBe(request.message.content);
        expect(f.reserve).toHaveBeenCalledOnce();
        expect(f.job()).toMatchObject({ state: 'succeeded' });
    } finally { await f.close(); }
});

it('sends the exact approved template through the installed messaging adapter', async () => {
    const accountId = '902', phoneNumberId = '903', messageId = 'fixture-template-receipt';
    const template = { name: 'fixture_update', language: 'en_US', bodyParameters: ['Fixture detail'] };
    const token = JSON.stringify({ accessToken: 'fixture-token', wabaId: accountId, phoneNumberId });
    const fetch = vi.fn(templateMessageFetch({ accountId, phoneNumberId, messageId, recipient, template }));
    const module = { ...whatsapp, sendMessage: ((input, options) => whatsapp.sendMessage(input,
        { ...options, rates: { Fixture: { marketing: '0.01' } } })) satisfies typeof whatsapp.sendMessage };
    const f = await fixture({ transport: { module, token, fetch, accountId, template } });
    try {
        const card = await f.card();
        expect(card.arguments).toEqual({ tool: 'om_message_send', input: { ...request, accountId, message: { template } } });
        expect(fetch).not.toHaveBeenCalled();
        value({ result: await f.tools.answer({ context, approver, response: {
            cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
        } }) });
        expect(await f.tools.operation({ context, operationId: card.operationId })).toMatchObject({
            value: { status: 'completed', output: { status: 'accepted', providerMessageId: messageId } },
        });
        expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'GET', 'POST']);
        expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toMatchObject({ to: recipient.slice(1),
            template: { name: template.name, language: { code: template.language },
                components: [{ type: 'body', parameters: [{ type: 'text', text: template.bodyParameters[0] }] }] },
        });
        expect(f.reserve).toHaveBeenCalledOnce();
        expect(f.job()).toMatchObject({ state: 'succeeded' });
    } finally { await f.close(); }
});

it('rechecks STOP suppression appended after the card and refuses without calling the plugin or reserving', async () => {
    const f = await fixture();
    try {
        const card = await f.card();
        value({ result: await f.identity.policy.appendEvidence({ context, evidence: { kind: 'suppression', scope: context.scope,
            id: 'STOP', subjectId: f.subject.subjectId, sourceId: 'fixture', recordedAt: 1000,
            suppression: { channel: 'sms', start: 1000, end: 253402300799999 } } }) });
        value({ result: await f.tools.answer({ context, approver, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
        expect(await f.tools.operation({ context, operationId: request.operationId })).toMatchObject({ value: { output: { status: 'failed', reason: 'suppressed' } } });
        expect(f.job()).toMatchObject({ state: 'failed' });
        expect(f.sendMessage).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
    } finally { await f.close(); }
});
it('refuses missing consent before plugin invocation', async () => {
    const f = await fixture({ consent: false });
    try {
        expect(await f.invoke()).toMatchObject({ value: { status: 'failed', reason: 'consent_missing' } });
        expect(f.job()).toMatchObject({ state: 'failed' });
        expect(f.sendMessage).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
    } finally { await f.close(); }
});
it('refuses recipients outside OM contacts', async () => {
    const f = await fixture();
    try {
        expect(await f.invoke({ ...request, recipient: '+12133734259' })).toMatchObject({ value: { status: 'failed', reason: 'unknown_recipient' } });
        expect(f.job()).toMatchObject({ state: 'failed' });
        expect(f.sendMessage).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
    } finally { await f.close(); }
});
it('refuses a removed or corrected phone despite the contact\'s consent', async () => {
    const f = await fixture();
    try {
        const { subjectId } = value({ result: await f.identity.contacts.resolve({ context, identifier: { kind: 'phone', raw: recipient } }) });
        value({ result: await f.identity.contacts.editAddress({ context, subjectId, kind: 'phone', oldValue: recipient, newValue: '+12133734251' }) });
        expect(await f.invoke()).toMatchObject({ value: { status: 'failed', reason: 'address_removed' } });
        expect(f.sendMessage).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
    } finally { await f.close(); }
});
it('refuses quotes above the exact approved ceiling before reserving', async () => {
    const f = await fixture({ amount: 501 });
    try {
        expect(await f.invoke()).toMatchObject({ value: { status: 'failed', reason: 'quote_exceeds_approved_maximum: 501 USD cents' } });
        expect(f.job()).toMatchObject({ state: 'failed' });
        expect(f.reserve).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled();
    } finally { await f.close(); }
});
it('refuses an exhausted paid-sending allowance without execute', async () => {
    const f = await fixture({ amount: 501 });
    try {
        expect(await f.invoke({ ...request, maxCost: { currency: 'USD', minorUnits: 600 } })).toMatchObject({ value: { status: 'failed' } });
        expect(f.reserve).toHaveBeenCalledOnce(); expect(f.execute).not.toHaveBeenCalled();
        expect(f.job()).toMatchObject({ state: 'failed' });
    } finally { await f.close(); }
});
it('succeeds once, settles at the quoted upper bound and conflicts on operation replay', async () => {
    const f = await fixture();
    try {
        expect(await f.invoke()).toMatchObject({ value: { status: 'accepted' } });
        expect(f.job()).toMatchObject({ state: 'succeeded' });
        expect(f.settle).toHaveBeenCalledWith({ context, settlement: { reservationId: request.operationId,
            observationId: 'provider-message', actual: { currency: 'USD', minorUnits: 2 } } });
        expect(await f.invoke()).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(f.execute).toHaveBeenCalledOnce(); expect(f.sendMessage).toHaveBeenCalledOnce();
    } finally { await f.close(); }
});
it('settles a definitive refusal to zero and records failed without leaking provider errors', async () => {
    const f = await fixture({ outcome: 'refused', amount: 500 });
    try {
        const result = await f.invoke();
        expect(result).toMatchObject({ value: { status: 'failed', reason: 'forbidden' } });
        expect(JSON.stringify(result)).not.toContain('fixture-secret'); expect(JSON.stringify(result)).not.toContain(recipient);
        expect(f.job()).toMatchObject({ state: 'failed' });
        expect(f.settle).toHaveBeenCalledWith({ context, settlement: { reservationId: request.operationId,
            observationId: request.operationId + ':refused', actual: { currency: 'USD', minorUnits: 0 } } });
        f.setAmount({ amount: 500 });
        expect(await f.invoke({ ...request, operationId: 'after-refusal' })).toMatchObject({ value: { status: 'failed', reason: 'forbidden' } });
        expect(f.execute).toHaveBeenCalledTimes(2);
    } finally { await f.close(); }
});
it('records unknown as reconcile, retains its hold and blocks next-day one-cent exposure', async () => {
    const f = await fixture({ outcome: 'unknown', amount: 500 });
    try {
        expect(await f.invoke()).toMatchObject({ value: { status: 'unknown' } });
        expect(f.job()).toMatchObject({ state: 'reconcile' });
        expect(f.settle).not.toHaveBeenCalled();
        f.nextDay(); f.setAmount({ amount: 1 });
        expect(await f.invoke({ ...request, operationId: 'after-unknown' })).toMatchObject({ value: { status: 'failed' } });
        expect(f.execute).toHaveBeenCalledOnce();
    } finally { await f.close(); }
});
it('makes read_only sending unavailable before creating any card', async () => {
    const f = await fixture({ mode: 'read_only' });
    try {
        expect(f.definition.unavailableReason).toBe('Local vendor account mode is read-only');
        expect(await f.tools.dispatch({ context: agent, call: { name: f.definition.name, operationId: request.operationId, input: request } })).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
        expect(await f.invoke()).toMatchObject({ ok: false, error: { code: 'not_implemented', message: `${unsentRequestDetail} Local vendor account mode is read-only` } });
        expect(f.present).not.toHaveBeenCalled(); expect(f.sendMessage).not.toHaveBeenCalled();
    } finally { await f.close(); }
});

it('reviews unique eligible recipients and keeps uncertain sends in reconciliation across retries', async () => {
    const f = await fixture({ audienceSms: true, outcome: 'unknown' });
    try {
        const { pluginId, connectionId, accountId, maxCost } = request;
        const draft = { pluginId, connectionId, accountId, maxCost, tag: 'members', channel: 'sms', content: 'Hello' };
        const preview = await f.tools.dispatch({ context: agent, call: { name: 'om_audience_message_prepare', operationId: 'prepare', input: draft } });
        expect(preview).toMatchObject({ value: { status: 'completed', output: { recipients: 1, excluded: 1, content: 'Hello\nReply STOP to opt out.' } } });
        if (!preview.ok || preview.value.status !== 'completed') throw new Error('Missing preview');
        for (const operationId of ['first', 'retry']) {
            const input = { ...preview.value.output as Record<string, unknown>, operationId };
            expect(await f.tools.dispatch({ context: agent, call: { name: 'om_audience_message_send', operationId, input } })).toMatchObject({ value: { status: 'pending' } });
            const card = value({ result: await f.tools.card({ context, operationId }) })!;
            expect(card.arguments).toMatchObject({ input });
            expect(card.allowedChoices).toEqual(['allow', 'cancel']);
            if (operationId === 'first') expect(f.execute).not.toHaveBeenCalled();
            await f.tools.answer({ context, approver, response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
        }
        expect(f.execute).toHaveBeenCalledOnce();
        expect(f.job()).toMatchObject({ state: 'reconcile' });
    } finally { await f.close(); }
});

it('blocks the reviewed batch if SMS suppression arrives before approval', async () => {
    const f = await fixture({ audienceSms: true });
    try {
        const { pluginId, connectionId, accountId, maxCost } = request;
        const draft = { pluginId, connectionId, accountId, maxCost, segmentId: 'saved', channel: 'sms', content: 'Hello' };
        const preview = value({ result: await f.tools.dispatch({ context: agent, call: { name: 'om_audience_message_prepare', operationId: 'prepare', input: draft } }) });
        if (preview.status !== 'completed') throw new Error('Missing preview');
        const operationId = 'batch';
        const input = { ...preview.output as Record<string, unknown>, operationId };
        await f.tools.dispatch({ context: agent, call: { name: 'om_audience_message_send', operationId, input } });
        const { cardId, argumentsDigest } = value({ result: await f.tools.card({ context, operationId }) })!;
        value({ result: await f.identity.policy.appendEvidence({ context, evidence: { kind: 'suppression', scope: context.scope,
            id: 'stop', sourceId: 'stop', subjectId: f.subject.subjectId, recordedAt: 1000,
            suppression: { channel: 'sms', start: 0, end: 253402300799999 } } }) });
        await f.tools.answer({ context, approver, response: { cardId, operationId, argumentsDigest, choice: 'allow' } });
        expect(f.sendMessage).not.toHaveBeenCalled();
        expect(f.reserve).not.toHaveBeenCalled();
    } finally { await f.close(); }
});

it('previews, checkpoints and reconciles CRM contacts without overwriting two-sided edits', async () => {
    const fake = createHubspotFake();
    const f = await fixture({ transport: { module: crmPlugin, token: fakeHubspotToken, fetch: fake.fetch, accountId: '4242' } });
    const binding = { pluginId: request.pluginId, connectionId: request.connectionId, accountId: '4242' };
    let seq = 0;
    async function preview() {
        const result = value({ result: await f.tools.dispatch({ context: agent, call: { name: 'om_crm_sync_preview', operationId: 'preview-' + ++seq, input: binding } }) });
        if (result.status !== 'completed') throw new Error('Expected preview');
        return result.output as Record<string, unknown>;
    }
    async function apply({ review, status = 'completed' }: { review: Record<string, unknown>; status?: 'completed' | 'unknown' }) {
        const operationId = 'apply-' + seq;
        const input = { ...review, operationId };
        expect(await f.tools.dispatch({ context: agent, call: { name: 'om_crm_sync_apply', operationId, input } })).toMatchObject({ value: { status: 'pending' } });
        const { cardId, argumentsDigest } = value({ result: await f.tools.card({ context, operationId }) })!;
        await f.tools.answer({ context, approver, response: { cardId, operationId, argumentsDigest, choice: 'allow' } });
        expect(await f.tools.operation({ context, operationId })).toMatchObject({ value: { status } });
    }
    try {
        const local = value({ result: await f.identity.contacts.upsert({ context, identifiers: [{ kind: 'email', raw: 'local@example.test' }] }) });
        const inbound = await preview();
        expect(inbound).toMatchObject({ imports: 2, exports: 0, more: true,
            changes: [{ fields: ['email'] }, { fields: ['email'] }] });
        await apply({ review: inbound });
        const outbound = await preview();
        expect(outbound).toMatchObject({ exports: 1, more: false });
        expect(fake.state.contacts.size).toBe(2);
        // Simulate a crash between remote acceptance and the local checkpoint.
        f.native.exec("CREATE TEMP TRIGGER interrupt_sync BEFORE INSERT ON server_contact_sync_map BEGIN SELECT RAISE(ABORT,'interrupted'); END");
        await apply({ review: outbound, status: 'unknown' });
        f.native.exec('DROP TRIGGER interrupt_sync');
        expect(fake.state.contacts.size).toBe(3);
        await apply({ review: await preview() });
        expect(fake.state.calls.filter(({ method, path }) => method === 'POST' && path.endsWith('/contacts'))).toHaveLength(1);
        expect(await preview()).toMatchObject({ imports: 0, exports: 0, conflicts: [] });
        value({ result: await f.identity.contacts.editAddress({ context, subjectId: local.subjectId, kind: 'email', oldValue: 'local@example.test', newValue: 'changed@example.test' }) });
        const edited = await preview();
        expect(edited).toMatchObject({ exports: 1 });
        await apply({ review: edited });
        expect(fake.state.contacts.get('103')!.properties.email).toBe('changed@example.test');
        await apply({ review: await preview() });
        fake.state.contacts.get('103')!.properties.email = 'inbound@example.test';
        const update = await preview();
        expect(update).toMatchObject({ imports: 1 });
        await apply({ review: update });
        await apply({ review: await preview() });
        value({ result: await f.identity.contacts.editAddress({ context, subjectId: local.subjectId, kind: 'email', oldValue: 'inbound@example.test', newValue: 'again@example.test' }) });
        fake.state.contacts.get('103')!.properties.email = 'remote@example.test';
        const conflict = await preview();
        expect(conflict).toMatchObject({ imports: 0, exports: 0, conflicts: [{ subjectId: local.subjectId, remoteId: '103' }] });
        await apply({ review: conflict });
        expect(fake.state.contacts.get('103')!.properties.email).toBe('remote@example.test');
    } finally { await f.close(); }
});
