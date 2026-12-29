import { readFileSync } from 'node:fs';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import type { CallContext, ObserverEvent } from '@open-marketing/contracts';
import {
    createAesGcmSecretSealer, createCredentialBroker, createCredentialKeyring, createCredentialService,
    createMemoryCredentialAudit, createMemoryCredentialLock, createMemoryOAuthClient, createSqlCredentialRepo,
} from '@open-marketing/credentials';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { bindServerDatabase } from '../src/composition/database.js';
import { handleIntegrationRequest } from '../src/inbound/integrations.js';
import { createIntegrationConnectionCard, createTokenPaste } from '../src/integration-connection-card.js';
import { parseCredentialCardManifest } from '../src/integration-credential-cards.js';
import { createIntegrations, pluginBackendCredentialServiceId } from '../src/integrations.js';
import type { OmTools } from '../src/om-tool-types.js';
import type { HttpRequest } from '../src/ports.js';
import { credentialClearFixture } from './credential-clear-fixture.js';

const owner: CallContext = {
    scope: { ownerId: 'fixture-owner', workspaceId: 'fixture-workspace' },
    principal: { kind: 'owner', ownerId: 'fixture-owner' },
    correlationId: 'fixture-correlation', traceId: 'fixture-trace', runId: 'fixture-run',
};
const backend: CallContext = { ...owner, principal: { kind: 'service', serviceId: pluginBackendCredentialServiceId } };
const pluginId = 'fixture-plugin';
const target = 'fixture-token';
const token = 'fixture' + 'Ab3'.repeat(24);
const replacement = 'renewal' + 'Cd4'.repeat(24);
const root = '/api/addons/v1/integrations';
const tokenCard = {
    target, title: 'Fixture token', label: 'Save', category: 'Integration', intro: 'Save the fixture credential.',
    usedFor: [], helpUrl: 'https://fixture.example/help', helpLabel: 'Help', baseUrl: 'https://fixture.example',
};
const pluginSecret = 'fixture-only-plugin-secret';
const handles: Database.Database[] = [];

afterEach(() => {
    for (const handle of handles.splice(0)) handle.close();
});

function fixture(required: { tokenPattern?: string }) {
    const native = new Database(':memory:');
    handles.push(native);
    native.exec(readFileSync(new URL('../../../features/credentials/migrations/0001_credentials.sql', import.meta.url), 'utf8'));
    const events: ObserverEvent[] = [];
    const observer = { observe(event: ObserverEvent) { events.push(event); } };
    const { workspace: db } = bindServerDatabase({ native, context: owner, observer });
    const clock = { now: () => 1000 };
    let nonce = 0;
    let sequence = 0;
    const ids = { next: () => 'fixture-id-' + ++sequence };
    const keyring = createCredentialKeyring({ loadMaster: async () => ({ ok: true, value: new Uint8Array(32).fill(9) }) });
    const sealer = createAesGcmSecretSealer({
        keyring, configuration: { hkdfSalt: 'fixture-integration-salt-v1', envVarName: 'OM_CREDENTIAL_KEY', keyFilePath: '/fixture/key' },
        randomBytes: ({ size }) => new Uint8Array(size).fill(++nonce),
    });
    const locks = createMemoryCredentialLock({});
    const repo = createSqlCredentialRepo({ db, clock });
    const audit = createMemoryCredentialAudit({});
    const service = createCredentialService({ repo, sealer, keyring, locks, audit, clock, oauth: createMemoryOAuthClient({}) });
    const readCredentialCards = async (input: { pluginId: string }) => parseCredentialCardManifest({
        pluginId: input.pluginId,
        raw: JSON.stringify({ name: input.pluginId, extensions: { 'io.github.ainsep.openmarketing': { credentialCards: [
            { ...tokenCard, saveKind: 'api-key', tokenPattern: required.tokenPattern ?? '^fixture[A-Za-z0-9]{72}|renewal[A-Za-z0-9]{72}$',
                secretFields: [{ name: 'token', label: 'Token', required: true }] },
            { ...tokenCard, target: 'fixture-secret', saveKind: 'plugin-secret',
                secretFields: [{ name: 'operatorKey', label: 'Operator key', required: true }] },
        ] } } }),
    });
    const integrations = createIntegrations({
        repo, sealer, locks, audit, service, db, observer, readCredentialCards, oauthProviders: new Map(),
        broker: createCredentialBroker({ repo, sealer, locks, audit }),
    });
    const enabled: string[] = [];
    const addon = { kind: 'agent-plugin' as const, id: pluginId, name: 'Fixture', description: '', version: '1', revision: 'fixture-revision' };
    const addons = {
        async list() { return { ok: true as const, value: { items: [{ ...addon, enabled: false }], cursor: null } }; },
        async setEnabled(input: { request: { id: string } }) {
            enabled.push(input.request.id);
            return { ok: true as const, value: { ...addon, enabled: true } };
        },
    };
    const tokenPaste = createTokenPaste({ integrations, ids, readCredentialCards, addons });
    const http = (request: HttpRequest, optional?: { context?: CallContext; tools?: Pick<OmTools, 'dispatch'> }) =>
        handleIntegrationRequest({ context: optional?.context ?? owner, integrations, services: { tokenPaste, tools: optional?.tools }, request });
    return { native, events, audit, enabled, integrations, clock, ids, observer, readCredentialCards, addons, http,
        paste: (input: { text: string }) => http({ method: 'POST', path: root + '/token-paste', body: input }),
        status: (input: { pluginId: string }) => http({ method: 'GET', path: root + '/plugin-secret', query: input }),
        setSecret: (input: { pluginId: string; values: Record<string, string> | null }, optional?: { tools: Pick<OmTools, 'dispatch'>; operationId: string }) =>
            http({ method: 'POST', path: root + '/plugin-secret', body: input, headers: optional && { 'idempotency-key': optional.operationId } }, optional),
        list: () => integrations.list({ context: owner, query: { limit: 10 } }),
        access: (input: { connectionId: string }, optional?: { context: CallContext }) =>
            integrations.access({ context: optional?.context ?? backend, pluginId, ...input }),
    };
}

it('requires whole-token matches on both sides of a manifest alternation', async () => {
    const f = fixture({});
    for (const text of [token + 'EXTRA', 'EXTRA' + replacement]) {
        const refused = await f.paste({ text });
        expect(refused).toMatchObject({ status: 200, body: { ok: true, value: { status: 'no-match' } } });
        expect(JSON.stringify(refused)).not.toContain(text);
    }
    expect(f.enabled).toEqual([]);
    expect(await f.list()).toEqual({ ok: true, value: { items: [], cursor: null } });
    expect(await f.paste({ text: 'save (' + replacement + ') please' })).toMatchObject({
        status: 200, body: { ok: true, value: { status: 'saved', text: 'save () please' } },
    });
    expect(await f.access({ connectionId: target })).toMatchObject({ ok: true, value: { accessToken: replacement } });
});

// One bad pattern must not hold back every message. The chat itself refuses text that looks like a token.
it('saves no token through a plugin whose pattern cannot be compiled', async () => {
    const f = fixture({ tokenPattern: '^[$' });
    const result = await f.paste({ text: token });
    expect(result).toMatchObject({ status: 200, body: { ok: true, value: { status: 'no-match' } } });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(f.enabled).toEqual([]);
    expect(await f.list()).toEqual({ ok: true, value: { items: [], cursor: null } });
});

// Regression: a whole-token match must not mask a separate wrapped match and leave its secret fragments in the continuation.
it('treats a whole token and a separate wrapped token as ambiguous', async () => {
    const f = fixture({});
    const wrapped = replacement.slice(0, 35) + '\n' + replacement.slice(35);
    const result = await f.paste({ text: '(' + token + ')\n\n' + wrapped });
    const saved = await f.list();
    expect({ result, enabled: f.enabled, saved }).toMatchObject({
        result: { status: 200, body: { ok: true, value: { status: 'ambiguous' } } },
        enabled: [], saved: { ok: true, value: { items: [], cursor: null } },
    });
    expect(JSON.stringify(result)).not.toContain(replacement.slice(0, 35));
    expect(JSON.stringify(result)).not.toContain(replacement.slice(35));
});

it('reports a sealed card save as unverified to both the owner and agent', async () => {
    const f = fixture({});
    const exchangeId = 'fixture-exchange';
    const surfaceExchanges = createSurfaceExchangeStore({
        clock: { nowMs: f.clock.now }, idGenerator: { newId: () => exchangeId },
        scheduler: { schedule: () => () => {} }, defaultChannel: 'mcp-ui',
    });
    const surfaces: unknown[] = [];
    const deliveries: unknown[] = [];
    const definition = createIntegrationConnectionCard({ ...f, surfaceExchanges, frontend: {
        async surface({ emission }) {
            surfaces.push(emission);
            if (surfaces.length !== 1) return;
            deliveries.push(surfaceExchanges.deliver({ exchangeId, params: { token }, principalId: owner.scope.ownerId },
                { toolId: 'integrations_request_connection', channel: 'mcp-ui' }));
        },
    } });
    const context: CallContext = { ...owner, principal: { kind: 'agent', agentInstanceId: 'fixture-agent', runId: 'fixture-run' } };
    const result = await definition.invoke({ context, input: { pluginId, target }, signal: new AbortController().signal });
    expect(deliveries).toHaveLength(1);
    expect(surfaces).toHaveLength(2);
    expect(result).toEqual({ ok: true, value: { status: 'saved, unverified', connectionId: target } });
    expect(JSON.stringify(surfaces[1])).toContain('Saved, unverified');
    expect(f.enabled).toEqual([pluginId]);
    const publicList = await f.http({ method: 'GET', path: root });
    expect(publicList.body).toEqual({ ok: true, value: { items: [{ pluginId, connectionId: target, status: 'saved' }], cursor: null } });
    const stored = f.native.prepare('SELECT ciphertext FROM om_credential_connection').all();
    expect(stored).toEqual([{ ciphertext: expect.any(String) }]);
    expect(JSON.stringify([surfaces, result, publicList, stored, f.events, f.audit.entries({})])).not.toContain(token);
    expect(await f.access({ connectionId: target })).toMatchObject({ ok: true, value: { accessToken: token } });
});

it('refuses a sealed token copied into another workspace even with the same connection ID', async () => {
    const f = fixture({});
    const otherOwner = { ...owner, scope: { ...owner.scope, workspaceId: 'other-workspace' } };
    const otherBackend = { ...backend, scope: otherOwner.scope };
    expect(await f.paste({ text: token })).toMatchObject({ status: 200, body: { value: { status: 'saved' } } });
    expect(await f.http({ method: 'POST', path: root + '/token', body: { pluginId, connectionId: target, plaintext: replacement } },
        { context: otherOwner })).toMatchObject({ status: 200, body: { value: { status: 'saved' } } });
    expect(await f.access({ connectionId: target }, { context: otherBackend })).toMatchObject({ ok: true, value: { accessToken: replacement } });
    const envelope = f.native.prepare<{ workspace: string }, { ciphertext: string; aad_digest: string }>(
        'SELECT ciphertext, aad_digest FROM om_credential_connection WHERE workspace_id = @workspace',
    ).get({ workspace: owner.scope.workspaceId });
    expect(envelope).toBeDefined();
    expect(f.native.prepare('UPDATE om_credential_connection SET ciphertext = @ciphertext, aad_digest = @aad_digest WHERE workspace_id = @workspace')
        .run({ ...envelope, workspace: otherOwner.scope.workspaceId }).changes).toBe(1);
    const refused = await f.access({ connectionId: target }, { context: otherBackend });
    expect(refused).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(JSON.stringify(refused)).not.toContain(token);
    expect(await f.access({ connectionId: target })).toMatchObject({ ok: true, value: { accessToken: token } });
});

it('reconnects a rejected pasted credential while keeping the old authority unusable', async () => {
    const f = fixture({});
    expect(await f.paste({ text: token })).toMatchObject({ status: 200, body: { value: { status: 'saved' } } });
    const first = await f.access({ connectionId: target });
    if (!first.ok || !first.value.requireReconnect) throw new Error('Expected a bound reconnect signal');
    expect(await first.value.requireReconnect({})).toEqual({ ok: true, value: undefined });
    expect(await f.list()).toMatchObject({ ok: true, value: { items: [{ connectionId: target, status: 'reconnect_required' }] } });
    expect(await f.paste({ text: replacement })).toMatchObject({ status: 200, body: { value: { status: 'saved' } } });
    const listed = await f.list();
    if (!listed.ok) throw new Error(listed.error.code);
    expect(listed.value.items).toHaveLength(2);
    const active = listed.value.items.find(item => item.status === 'saved');
    if (!active) throw new Error('Expected a fresh saved connection');
    expect(active.connectionId).not.toBe(target);
    expect(await f.access({ connectionId: target })).toMatchObject({ ok: false });
    expect(await f.access({ connectionId: active.connectionId })).toMatchObject({ ok: true, value: { accessToken: replacement } });
});

it('preserves a configured plugin secret after refusing an undeclared replacement field', async () => {
    const f = fixture({});
    const unexpected = 'fixture-only-undeclared-value';
    expect(await f.setSecret({ pluginId, values: { operatorKey: pluginSecret } })).toMatchObject({ status: 200, body: { value: { configured: true } } });
    const refused = await f.setSecret({ pluginId, values: { operatorKey: unexpected, undeclared: unexpected } });
    expect(refused).toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_input' } } });
    expect(await f.status({ pluginId })).toMatchObject({ status: 200, headers: { 'cache-control': 'no-store' },
        body: { ok: true, value: { configured: true } } });
    expect(await f.paste({ text: token })).toMatchObject({ status: 200, body: { value: { status: 'saved' } } });
    expect(await f.access({ connectionId: target })).toMatchObject({ ok: true, value: { secrets: { operatorKey: pluginSecret } } });
    expect(JSON.stringify([refused, f.events, f.audit.entries({})])).not.toContain(unexpected);
});

it('fails closed when plugin-secret status encounters damaged sealed data', async () => {
    const f = fixture({});
    expect(await f.setSecret({ pluginId, values: { operatorKey: pluginSecret } })).toMatchObject({
        status: 200, body: { ok: true, value: { configured: true } },
    });
    expect(await f.status({ pluginId })).toMatchObject({ status: 200, body: { ok: true, value: { configured: true } } });
    expect(f.native.prepare('UPDATE om_credential_connection SET ciphertext = ?').run(pluginSecret).changes).toBe(1);
    const damaged = await f.status({ pluginId });
    expect(damaged).toMatchObject({ status: 403, headers: { 'cache-control': 'no-store' }, body: { ok: false, error: { code: 'forbidden' } } });
    expect(JSON.stringify([damaged, f.events, f.audit.entries({})])).not.toContain(pluginSecret);
});

it('keeps plugin-secret status independent when another plugin is cleared', async () => {
    const f = fixture({});
    const otherPlugin = 'other-fixture-plugin';
    expect(await f.status({ pluginId: otherPlugin })).toMatchObject({ status: 200, body: { ok: true, value: { configured: false } } });
    expect(await f.setSecret({ pluginId, values: { operatorKey: pluginSecret } })).toMatchObject({ status: 200, body: { value: { configured: true } } });
    expect(await f.setSecret({ pluginId: otherPlugin, values: { operatorKey: 'other-fixture-secret' } })).toMatchObject({
        status: 200, body: { value: { configured: true } },
    });
    const { tools, approveClear } = credentialClearFixture({ ...f, context: owner });
    const operationId = 'clear-plugin-secret';
    expect(await f.setSecret({ pluginId, values: null }, { tools, operationId })).toMatchObject({ status: 200, body: { value: { status: 'pending', operationId } } });
    expect((await f.status({ pluginId })).body).toEqual({ ok: true, value: { configured: true } });
    await approveClear({ name: 'integrations_plugin_secret_clear', input: { pluginId }, operationId });
    expect((await f.status({ pluginId })).body).toEqual({ ok: true, value: { configured: false } });
    expect((await f.status({ pluginId: otherPlugin })).body).toEqual({ ok: true, value: { configured: true } });
    expect(await f.list()).toEqual({ ok: true, value: { items: [], cursor: null } });
});
