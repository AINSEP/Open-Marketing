import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeEach, expect, it } from 'vitest';
import type { CallContext, ClockPort, IdPort, ObserverEvent, ObserverPort, Outcome } from '@open-marketing/contracts';
import { createSqlContactRepo } from '@open-marketing/contacts';
import { createMemoryAccountDispatchLock, createMemorySafetyRepo } from '@open-marketing/safety';
import { ingestWebhook } from '../../../content/agent-plugins/twilio-sms/io.github.ainsep.openmarketing/src/index.js';
import { credential } from '../../../content/agent-plugins/twilio-sms/io.github.ainsep.openmarketing/tests/fixtures.js';
import { bindAgentPluginBackends, bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';
import { bindServerDatabase, provisionWorkspace } from '../src/composition/database.js';
import { createEgressLane } from '../src/composition/egress-lane.js';
import { bindIdentity, createVisitTokens } from '../src/composition/identity.js';
import { migrationManifest } from '../src/composition/migrations.js';
import { createSubjectLane } from '../src/composition/subject-lane.js';
import { handleMessagingWebhook } from '../src/inbound/messaging-webhooks.js';
import type { HttpRequest } from '../src/ports.js';
import { removeStateRoot } from './state-root.js';

const context: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    principal: { kind: 'service', serviceId: 'public-ingress' },
    correlationId: 'webhook-correlation', traceId: 'webhook-trace', runId: 'webhook-run',
};
const pluginId = 'twilio-sms';
const connectionId = 'fixture-connection';
const path = '/hooks/agent-plugins/' + pluginId + '/' + connectionId + '/' + credential.accountSid;
const publicUrl = 'https://webhooks.example.test' + path;
const authToken = 'test-webhook-signing-token';
const subscriber = '+12133734250';
const sender = '+12133734252';
const unknownSenders = ['+12133734253', '+12133734254'];
const firstReceivedAt = 1_791_000_000_000;

function value<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(result.error.code + ': ' + result.error.message);
    return result.value;
}

/** The same SQL and plugin boundaries as the messaging suite, with no network transport. */
function bindFixture({ native, clock, ids, observer }: { native: Database.Database; clock: ClockPort; ids: IdPort; observer: ObserverPort }) {
    const database = bindServerDatabase({ native, observer, context });
    const subjectLane = createSubjectLane({ resolveSubject: createSqlContactRepo({ uow: database.unit }).get });
    const key = new Uint8Array([1, 2, 3]);
    const identity = bindIdentity({ unit: database.unit, clock, ids, observer, digestKey: key, subjectLane,
        tokens: createVisitTokens({ key, clock, ids }).tokens });
    const wait = async () => ({ ok: true as const, value: undefined });
    const { ingestWebhook: webhooks } = bindAgentPluginBackends({
        projectRoot: '/fixtures', clock, observer, mode: 'read_only', subjectLane, wait,
        egressLane: createEgressLane({ clock, wait }),
        addons: { async list() { return { ok: true, value: { items: [], cursor: null } }; } },
        state: async () => ({ enabled: true, admitted: true, bundled: false,
            revision: 'a'.repeat(64), entryUrl: 'file:///fixtures/twilio/index.mjs', metadata: {} }),
        moduleDigest: async () => 'b'.repeat(64),
        loadModule: async () => ({ ingestWebhook }),
        integrations: { async access() {
            return { ok: true, value: { accessToken: JSON.stringify({ ...credential, authToken, webhookUrl: publicUrl }) } };
        } },
        accounts: { async find({ externalAccountId }) {
            return { ok: true, value: { id: 'fixture-account', scope: context.scope, connectionId, externalAccountId } };
        } },
        safetyRepo: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }),
        accountLocks: createMemoryAccountDispatchLock({ ids }),
        jobs: bindAgentPluginJobs({ unit: database.unit, clock, ids, observer }),
        fetch: async () => { throw new Error('Unexpected provider request'); },
    });
    return { database, identity, handle: (request: HttpRequest) =>
        handleMessagingWebhook({ request, context, clock, observer, identity, webhooks }) };
}

let fixture: ReturnType<typeof bindFixture>;
let observations: ObserverEvent[];
let evidenceRows: () => unknown[];
let reopen: () => void;
let receivedAt: number;

beforeEach(async ({ onTestFinished }) => {
    const directory = await mkdtemp(join(tmpdir(), 'om-webhooks-'));
    const filename = join(directory, 'webhooks.sqlite');
    const connect = () => {
        const connection = new Database(filename);
        connection.pragma('foreign_keys = ON');
        return connection;
    };
    let native = connect();
    onTestFinished(async () => {
        if (native.open) native.close();
        await removeStateRoot({ path: directory });
    });
    let sequence = 0;
    receivedAt = firstReceivedAt;
    observations = [];
    const clock = { now: () => receivedAt };
    const ids = { next: () => 'webhook-test-' + ++sequence };
    const observer: ObserverPort = { observe: event => { observations.push(event); } };
    for (const { path: migration } of migrationManifest) {
        native.exec(readFileSync(new URL('../../../' + migration, import.meta.url), 'utf8'));
    }
    fixture = bindFixture({ native, clock, ids, observer });
    await provisionWorkspace({ database: fixture.database.workspace, scope: context.scope });
    reopen = () => {
        native.close();
        native = connect();
        fixture = bindFixture({ native, clock, ids, observer });
    };
    evidenceRows = () => native.prepare('SELECT subject_id FROM policy_evidence').all();
});

/** Sign a synthetic Twilio form using the public URL and decoded, sorted parameters. */
function sms({ fields = {}, signingUrl = publicUrl }: { fields?: Record<string, string>; signingUrl?: string } = {}): HttpRequest {
    const form = new URLSearchParams({
        MessageSid: 'SM' + 'c'.repeat(32), From: subscriber, To: sender, Body: 'STOP',
        AccountSid: credential.accountSid, MessagingServiceSid: credential.messagingServiceSid,
        MessageStatus: 'received', ...fields,
    });
    const sorted = new URLSearchParams(form);
    sorted.sort();
    const parameters = [...sorted].map(([name, field]) => name + field).join('');
    const signature = createHmac('sha1', authToken).update(signingUrl + parameters).digest('base64');
    return { method: 'POST', path, headers: { 'x-twilio-signature': signature },
        readRawBody: async () => ({ ok: true, value: Buffer.from(form.toString()) }) };
}

function delivery({ status }: { status: 'delivered' | 'sent' }): HttpRequest {
    return sms({ fields: { MessageSid: 'SM' + 'd'.repeat(32), From: sender, To: subscriber, Body: '', MessageStatus: status } });
}

async function seedSubscriber(_required: Record<string, never>) {
    const result = await fixture.identity.contacts.upsert({ context, identifiers: [{ kind: 'phone', raw: subscriber }] });
    return value({ result }).subjectId;
}

async function suppressions({ subjectId }: { subjectId: string }) {
    return value({ result: await fixture.identity.policy.snapshot({ context, subjectId }) }).suppressions;
}

it('accepts a STOP signed over decoded form fields in a different wire order', async () => {
    const subjectId = await seedSubscriber({});
    const response = await fixture.handle(sms({ fields: { ExtraVendorField: 'café + friends & family' } }));

    expect(response).toMatchObject({ status: 204, body: '' });
    expect(await suppressions({ subjectId })).toEqual([expect.objectContaining({ channel: 'sms' })]);
});

it('rejects an unsigned STOP from an existing contact', async () => {
    const subjectId = await seedSubscriber({});

    expect(await fixture.handle({ ...sms(), headers: {} })).toMatchObject({ status: 401 });
    expect(await suppressions({ subjectId })).toEqual([]);
});

it('rejects a signed STOP when an extra form field is changed', async () => {
    const subjectId = await seedSubscriber({});
    const signed = sms({ fields: { ExtraVendorField: 'original' } });
    const tampered = sms({ fields: { ExtraVendorField: 'changed' } });

    expect(await fixture.handle({ ...tampered, headers: signed.headers })).toMatchObject({ status: 401 });
    expect(await suppressions({ subjectId })).toEqual([]);
});

it('rejects a signature for a different callback origin even when forwarded headers match it', async () => {
    const subjectId = await seedSubscriber({});
    const request = sms({ signingUrl: 'https://alternate.example.test' + path });

    expect(await fixture.handle({ ...request, headers: { ...request.headers, host: 'alternate.example.test',
        'x-forwarded-host': 'alternate.example.test', 'x-forwarded-proto': 'https' } })).toMatchObject({ status: 401 });
    expect(await suppressions({ subjectId })).toEqual([]);
});

it('stores one suppression when duplicate STOP requests overlap', async () => {
    const subjectId = await seedSubscriber({});
    const responses = await Promise.all([fixture.handle(sms()), fixture.handle(sms())]);

    expect(responses.map(response => response.status)).toEqual([204, 204]);
    expect(evidenceRows()).toEqual([{ subject_id: subjectId }]);
});

it('acknowledges a replay after reopening storage and preserves the original suppression', async () => {
    const subjectId = await seedSubscriber({});
    expect(await fixture.handle(sms())).toMatchObject({ status: 204 });
    const original = await suppressions({ subjectId });
    expect(original).toEqual([expect.objectContaining({ channel: 'sms', start: firstReceivedAt })]);

    receivedAt += 60_000;
    reopen();
    expect(await fixture.handle(sms())).toMatchObject({ status: 204 });
    expect(await suppressions({ subjectId })).toEqual(original);
    expect(evidenceRows()).toHaveLength(1);
});

it('acknowledges repeat delivery receipts without writing policy evidence', async () => {
    const subjectId = await seedSubscriber({});

    expect(await fixture.handle(delivery({ status: 'delivered' }))).toMatchObject({ status: 204 });
    expect(await fixture.handle(delivery({ status: 'delivered' }))).toMatchObject({ status: 204 });
    expect(await suppressions({ subjectId })).toEqual([]);
    expect(evidenceRows()).toEqual([]);
});

it('preserves suppression when a sent receipt arrives after a delivered receipt', async () => {
    const subjectId = await seedSubscriber({});
    expect(await fixture.handle(delivery({ status: 'delivered' }))).toMatchObject({ status: 204 });
    expect(await fixture.handle(sms())).toMatchObject({ status: 204 });

    receivedAt += 60_000;
    expect(await fixture.handle(delivery({ status: 'sent' }))).toMatchObject({ status: 204 });
    expect(await suppressions({ subjectId })).toEqual([expect.objectContaining({ channel: 'sms', start: firstReceivedAt })]);
    expect(evidenceRows()).toHaveLength(1);
});

it('keeps a STOP in force when a START callback arrives later', async () => {
    const subjectId = await seedSubscriber({});
    expect(await fixture.handle(sms())).toMatchObject({ status: 204 });

    expect(await fixture.handle(sms({ fields: { MessageSid: 'SM' + 'e'.repeat(32), Body: 'START' } }))).toMatchObject({ status: 204 });
    expect(await suppressions({ subjectId })).toEqual([expect.objectContaining({ channel: 'sms' })]);
    expect(evidenceRows()).toHaveLength(1);
});

it('refuses a signed STOP from an unknown number without creating a contact or policy evidence', async () => {
    const raw = unknownSenders[0];
    const response = await fixture.handle(sms({ fields: { From: raw } }));

    expect(response).toMatchObject({ status: 422 });
    expect(JSON.stringify(response)).not.toContain(raw);
    expect(await fixture.identity.contacts.resolve({ context, identifier: { kind: 'phone', raw } }))
        .toMatchObject({ ok: false, error: { code: 'unavailable', message: 'Subject not found' } });
    expect(evidenceRows()).toEqual([]);
    expect(JSON.stringify(observations)).not.toContain(raw);
});

// Regression: unknown phone numbers receive 422 and must increment the unmapped webhook count.
it('counts each signed STOP from an unknown number', async () => {
    for (const [index, From] of unknownSenders.entries()) {
        const response = await fixture.handle(sms({ fields: { From, MessageSid: 'SM' + (index + 1).toString().repeat(32) } }));
        expect(response).toMatchObject({ status: 422 });
    }

    const counts = observations.filter(event => event.operation === 'server.messaging.webhook.unmapped_count');
    expect(counts.map(event => event.outcome)).toEqual(['1', '1']);
});
