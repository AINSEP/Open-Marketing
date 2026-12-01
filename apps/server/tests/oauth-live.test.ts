import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOAuthUrlGuard } from '@jini-ai/oauth';
import { oauthChallengeSchema } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { bootServer } from '../src/composition/index.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { oauthCallbackPath } from '../src/integration-oauth-contracts.js';
import { removeStateRoot } from './state-root.js';

const namespace = 'io.github.ainsep.openmarketing';
const addons = '/api/addons/v1';
const oauth = addons + '/integrations/oauth';
const pluginId = 'fixture-oauth';
const otherId = 'other-oauth';

function upload({ id, issuer, version = '1.0.0' }: { id: string; issuer: string; version?: string }) {
    const card = { title: 'Fixture OAuth', label: 'Connect fixture', category: 'Fixture', intro: 'Test sign-in',
        usedFor: ['Loopback test'], helpUrl: 'https://127.0.0.1/help', helpLabel: 'Help', baseUrl: 'https://127.0.0.1', saveTarget: id };
    const files = {
        'plugin.json': { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: id, version,
            extensions: { [namespace]: { credentialCards: [{ ...card, target: id, saveKind: 'oauth' },
                { ...card, target: id + '-client', saveKind: 'oauth-client', fields: [{ name: 'clientId', label: 'Client ID', required: true }],
                    secretFields: [{ name: 'clientSecret', label: 'Client secret', required: true }] }] } } },
        [namespace + '/oauth.json']: { provider: { providerId: id, label: 'Fixture ' + version, supportedGrants: ['authorization_code'],
            authorizationEndpoint: issuer.replace('http:', 'https:') + '/authorize/' + version, tokenEndpoint: issuer + '/token',
            defaultScopes: ['fixture.read'], usesPkce: true, clientAuth: 'client_secret_post' } },
    };
    return { kind: 'agent-plugin', upload: { kind: 'files', files: Object.entries(files).map(([path, content]) =>
        ({ path, base64: Buffer.from(JSON.stringify(content)).toString('base64') })) } };
}

async function loopback(_required: Record<string, never>) {
    let exchanges = 0;
    const server = createServer((request, response) => {
        expect(request.method).toBe('POST');
        expect(request.url).toBe('/token');
        exchanges++;
        request.resume();
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ access_token: 'fixture-access', token_type: 'Bearer', scope: 'fixture.read', expires_in: 3600 }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (typeof address !== 'object' || !address) throw new Error('Missing loopback listener');
    return { issuer: 'http://127.0.0.1:' + address.port, exchanges: () => exchanges, close: () => server.close() };
}

/** Match boot.test.ts's temporary SQLite, Studio assets and real listener with an empty bundled catalog. */
async function withServer({ run }: { run: (input: OwnerHttp & { issuer: string; exchanges: () => number; callbackOutcomes: string[] }) => Promise<void> }) {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-oauth-live-'));
    const stateRoot = join(directory, 'state');
    const studioRoot = join(directory, 'studio');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const fake = await loopback({});
    const callbackOutcomes: string[] = [];
    try {
        await fs.mkdir(join(studioRoot, 'assets'), { recursive: true });
        await fs.writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Fixture</title>');
        await fs.writeFile(join(studioRoot, 'assets', 'app.js'), 'console.log("fixture")');
        for (const path of ['apps', 'features']) await fs.symlink(join(projectRoot, path), join(directory, path));
        const io = createNodeBootIo({ projectRoot: directory, studioRoot, ready() {} });
        const guard = createOAuthUrlGuard({ assertAllowed({ url }) { expect(url.hostname).toBe('127.0.0.1'); } }, { allowLoopbackHttp: true });
        const result = await bootServer({ env: { OM_STATE_ROOT: stateRoot }, clock: { now: () => 1000 }, ids: { next: randomUUID },
            observer: { observe(event) { if (event.operation === 'integrations.oauth.callback') callbackOutcomes.push(event.outcome); } },
            io: { ...io, oauth: { guard, fetchFn({ url }, init) {
                expect(String(url)).toBe(fake.issuer + '/token');
                return fetch(url, init);
            } } } });
        if (!result.ok) throw new Error(result.error.message);
        try {
            const owner = await readLocalOwner({ fs, stateRoot });
            if (!owner.ok) throw new Error(owner.error.message);
            await run({ ...fake, callbackOutcomes, origin: new URL(result.value.studioUrl).origin,
                headers: { authorization: 'Bearer ' + owner.value.token, 'content-type': 'application/json' } });
        } finally { await result.value.stop({}); }
    } finally {
        fake.close();
        await removeStateRoot({ path: directory });
    }
}

type OwnerHttp = { origin: string; headers: Record<string, string> };

async function post({ origin, headers, path, body, operationId }: OwnerHttp & { path: string; body: unknown; operationId?: string }) {
    const response = await fetch(origin + path, { method: 'POST', headers: { ...headers, ...(operationId && { 'idempotency-key': operationId }) }, body: JSON.stringify(body) });
    const result = await response.json();
    expect(response.status, JSON.stringify(result)).toBe(200);
    return result.value;
}

async function begin(input: OwnerHttp & { id: string; operationId: string }) {
    const pending = await post({ ...input, path: oauth + '/start', body: { pluginId: input.id } });
    expect(pending.status).toBe('pending');
    const approval = '/api/safety/approvals/' + pending.cardId;
    const card = await (await fetch(input.origin + approval, { headers: input.headers })).json();
    await post({ ...input, path: approval + '/answer', body: { cardId: pending.cardId, operationId: input.operationId,
        argumentsDigest: card.value.argumentsDigest, choice: 'allow' } });
    const operation = await (await fetch(input.origin + '/api/tools/operations/' + input.operationId, { headers: input.headers })).json();
    expect(operation).toMatchObject({ value: { status: 'completed' } });
    const challenge = oauthChallengeSchema.parse(operation.value.output);
    const state = new URL(challenge.authorizationUrl).searchParams.get('state')!;
    return { ...challenge, query: new URLSearchParams({ state, code: 'fixture-code' }) };
}

async function prepare(input: OwnerHttp & { id: string; issuer: string }) {
    await post({ ...input, path: addons + '/install', body: upload(input) });
    const status = await fetch(input.origin + oauth + '/status?pluginId=' + input.id, { headers: input.headers });
    expect(await status.json()).toMatchObject({ ok: true, value: { credentialCards: expect.arrayContaining([
        expect.objectContaining({ saveKind: 'oauth', actionSupported: true }),
    ]) } });
    await post({ ...input, path: oauth + '/client', body: { pluginId: input.id, client: { clientId: 'fixture-id', clientSecret: 'fixture-secret' } } });
}

it('registers uploaded OAuth immediately and expires only removed or changed plugins’ pending grants', () => withServer({ async run(input) {
    const { origin, headers, exchanges, callbackOutcomes } = input;
    const catalog = await fetch(origin + addons + '/packages?kind=agent-plugin', { headers });
    expect(await catalog.json()).toMatchObject({ ok: true, value: { items: [] } });
    await prepare({ ...input, id: pluginId });
    const finish = ({ query }: { query: URLSearchParams }) => fetch(origin + oauthCallbackPath + '?' + query);
    const first = await begin({ ...input, id: pluginId, operationId: 'first' });
    expect((await finish(first)).status).toBe(200);
    expect(exchanges()).toBe(1);
    const removed = await begin({ ...input, id: pluginId, operationId: 'removed' });
    const replay = await begin({ ...input, id: pluginId, operationId: 'reinstall' });
    await prepare({ ...input, id: otherId });
    const other = await begin({ ...input, id: otherId, operationId: 'other' });
    await post({ ...input, path: addons + '/set-enabled', body: { kind: 'agent-plugin', id: otherId, enabled: true } });
    await post({ ...input, path: addons + '/uninstall', body: { kind: 'agent-plugin', id: pluginId } });
    const installed = await fetch(origin + addons + '/packages?kind=agent-plugin', { headers });
    expect(await installed.json()).toMatchObject({ value: { items: [{ id: otherId }] } });
    expect((await finish(removed)).status).toBe(400);
    const status = await fetch(origin + oauth + '/status?transactionId=' + removed.transactionId, { headers });
    expect(await status.json()).toMatchObject({ value: { status: 'expired' } });
    expect(exchanges()).toBe(1);
    await post({ ...input, path: addons + '/install', body: upload({ ...input, id: pluginId }) });
    const changed = await begin({ ...input, id: pluginId, operationId: 'changed' });
    expect((await finish(replay)).status).toBe(400);
    await post({ ...input, path: addons + '/install', body: upload({ ...input, id: pluginId, version: '2.0.0' }) });
    const updated = await begin({ ...input, id: pluginId, operationId: 'updated' });
    expect(new URL(updated.authorizationUrl).pathname).toBe('/authorize/2.0.0');
    expect((await finish(changed)).status).toBe(400);
    expect(exchanges()).toBe(1);
    expect((await finish(other)).status).toBe(200);
    expect(exchanges()).toBe(2);
    expect(callbackOutcomes).toEqual(['succeeded', 'expired', 'expired', 'expired', 'succeeded']);
} }));
