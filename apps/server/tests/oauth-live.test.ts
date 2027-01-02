import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOAuthUrlGuard } from '@jini-ai/oauth';
import { oauthChallengeSchema } from '@open-marketing/contracts';
import type { Outcome } from '@open-marketing/contracts';
import { expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';
import { bootServer, type BootedServer } from '../src/composition/index.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { oauthCallbackPath, oauthStartResultSchema } from '../src/integration-oauth-contracts.js';
import { removeStateRoot } from './state-root.js';
import { signedInStudio } from './studio-approval.js';

const addons = '/api/addons/v1';
const oauth = addons + '/integrations/oauth';
const namespace = 'io.github.ainsep.openmarketing';
const pluginId = 'fixture-oauth';

function value<T>(result: Outcome<T>): T {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
}

function upload(required: { pluginId: string; tokenOrigin: string; version?: string; authorizationEndpoint?: string }) {
    const { pluginId, tokenOrigin } = required;
    const card = { title: 'Connect fixture', label: 'Connect', category: 'Advertising', intro: 'Synthetic OAuth provider',
        usedFor: ['Read fixtures'], helpUrl: 'https://127.0.0.1/help', helpLabel: 'Help', baseUrl: 'https://127.0.0.1' };
    const manifest = { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: pluginId,
        version: required.version ?? '1.0.0', description: 'Synthetic OAuth fixture', extensions: { [namespace]: { credentialCards: [
            { ...card, target: pluginId, saveKind: 'oauth' }, { ...card, target: pluginId + '-client', saveKind: 'oauth-client' },
        ] } } };
    const metadata = { provider: { providerId: pluginId, label: 'Fixture', supportedGrants: ['authorization_code'],
        authorizationEndpoint: required.authorizationEndpoint ?? tokenOrigin.replace('http:', 'https:') + '/authorize', tokenEndpoint: tokenOrigin + '/token',
        defaultScopes: ['read'], usesPkce: true, clientAuth: 'client_secret_post' } };
    return { kind: 'agent-plugin', upload: { kind: 'files', files: [
        { path: 'plugin.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
        { path: namespace + '/oauth.json', base64: Buffer.from(JSON.stringify(metadata)).toString('base64') },
    ] } };
}

async function startFake(_required: Record<string, never>) {
    const token = vi.fn();
    const http = createServer((request, response) => {
        if (request.url !== '/token' || request.method !== 'POST') { response.writeHead(404).end(); return; }
        token();
        request.resume();
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            access_token: 'fixture-access', token_type: 'Bearer', expires_in: 3600, scope: 'read',
        }));
    });
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
    return { origin: 'http://127.0.0.1:' + address.port, token,
        close: () => new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve())) };
}

async function fixture(required: { directory: string; fake: Awaited<ReturnType<typeof startFake>>; callbackOutcomes: string[] }) {
    const { directory, fake } = required;
    const stateRoot = join(directory, 'state');
    const studioRoot = join(directory, 'studio');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    await fs.mkdir(join(studioRoot, 'assets'), { recursive: true });
    await fs.writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>OAuth fixture</title>');
    await fs.symlink(join(projectRoot, 'features'), join(directory, 'features'), 'dir');
    await fs.symlink(join(projectRoot, 'apps'), join(directory, 'apps'), 'dir');
    const native = createNodeBootIo({ projectRoot: directory, studioRoot, ready() {} });
    const oauthHttp = {
        guard: createOAuthUrlGuard({ assertAllowed({ url }) { expect(new URL(url).hostname).toBe('127.0.0.1'); } }, { allowLoopbackHttp: true }),
        fetchFn: async ({ url }: { url: string | URL | Request }, options?: RequestInit) => {
            expect(new URL(String(url)).origin).toBe(fake.origin);
            return fetch(url, { ...options, redirect: 'error' });
        },
    };
    return bootServer({ env: { OM_STATE_ROOT: stateRoot }, io: { ...native, oauth: oauthHttp },
        clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe(event) {
            if (event.operation === 'integrations.oauth.callback') required.callbackOutcomes.push(event.outcome);
        } } });
}

function ownerApi(required: { origin: string; token: string }) {
    return async (input: { path: string; body?: unknown; operationId?: string }) => {
        const headers = { authorization: 'Bearer ' + required.token, 'content-type': 'application/json',
            ...(input.operationId ? { 'idempotency-key': input.operationId } : {}) };
        const response = await fetch(required.origin + input.path, { headers,
            ...(input.body === undefined ? {} : { method: 'POST', body: JSON.stringify(input.body) }) });
        expect(response.ok, input.path).toBe(true);
        return value(await response.json());
    };
}

type OwnerApi = ReturnType<typeof ownerApi>;

async function begin(required: { api: OwnerApi; pluginId: string; operationId: string }) {
    const { api, pluginId, operationId } = required;
    const operation = oauthStartResultSchema.parse(await api({ path: oauth + '/start', body: { pluginId }, operationId }));
    if (operation.status !== 'completed') throw new Error('OAuth start ended as ' + operation.status);
    const { transactionId, authorizationUrl } = oauthChallengeSchema.parse(operation.output);
    const state = new URL(authorizationUrl).searchParams.get('state')!;
    return { transactionId, authorizationUrl, query: new URLSearchParams({ state, code: 'fixture-code' }) };
}

async function navigateCallback({ url, site }: { url: URL; site: 'cross-site' | 'same-origin' }) {
    const headers = { 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
        const request = get(url, { headers }, response => {
            response.setEncoding('utf8');
            let body = '';
            response.on('data', (chunk: string) => { body += chunk; });
            response.once('error', reject);
            response.once('end', () => resolve({ status: response.statusCode, body }));
        });
        request.once('error', reject);
    });
}

it('connects uploaded OAuth plugins live and expires only the callbacks for removed or changed descriptors', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-oauth-live-'));
    const fake = await startFake({});
    const callbackOutcomes: string[] = [];
    let server: BootedServer | undefined;
    try {
        server = value(await fixture({ directory, fake, callbackOutcomes }));
        const origin = new URL(server.studioUrl).origin;
        const { token } = value(await readLocalOwner({ fs, stateRoot: join(directory, 'state') }));
        const api = ownerApi({ origin, token });
        const statusPath = oauth + '/status?pluginId=' + pluginId;
        const transactionStatus = oauth + '/status?transactionId=';
        const request = upload({ pluginId, tokenOrigin: fake.origin });
        expect(await api({ path: addons + '/packages?kind=agent-plugin' })).toMatchObject({ items: [] });
        await api({ path: addons + '/install', body: request });
        expect(await api({ path: statusPath })).toMatchObject({ credentialCards: [
            expect.objectContaining({ saveKind: 'oauth', actionSupported: true }),
            expect.objectContaining({ saveKind: 'oauth-client', actionSupported: true }),
        ] });
        await api({ path: oauth + '/client', body: { pluginId, client: { clientId: 'fixture-client', clientSecret: 'fixture-secret' } } });
        const first = await begin({ api, pluginId, operationId: 'first' });
        const callbackUrl = new URL(oauthCallbackPath + '?' + first.query, origin);
        const continuation = await navigateCallback({ url: callbackUrl, site: 'cross-site' });
        expect(continuation.status).toBe(403);
        expect(continuation.body).toContain('<a href="">Finish connecting</a>');
        expect(fake.token).not.toHaveBeenCalled();
        const completed = await navigateCallback({ url: callbackUrl, site: 'same-origin' });
        expect(completed.status).toBe(200);
        expect(await api({ path: transactionStatus + first.transactionId })).toMatchObject({ status: 'complete' });
        expect(fake.token).toHaveBeenCalledTimes(1);

        const removed = await begin({ api, pluginId, operationId: 'removed' });
        const reinstalled = await begin({ api, pluginId, operationId: 'reinstalled' });
        const otherId = 'fixture-other';
        await api({ path: addons + '/install', body: upload({ pluginId: otherId, tokenOrigin: fake.origin }) });
        await api({ path: oauth + '/client', body: { pluginId: otherId, client: { clientId: 'other-client', clientSecret: 'fixture-secret' } } });
        const other = await begin({ api, pluginId: otherId, operationId: 'other' });
        await api({ path: addons + '/set-enabled', body: { kind: 'agent-plugin', id: otherId, enabled: true } });
        const asked = await api({ path: addons + '/uninstall', body: { kind: 'agent-plugin', id: pluginId } });
        await (await signedInStudio(server)).allow(asked as { cardId: string });
        expect(await api({ path: addons + '/packages?kind=agent-plugin' })).toMatchObject({ items: [{ id: otherId }] });
        const expired = await fetch(origin + oauthCallbackPath + '?' + removed.query);
        expect(expired.status).toBe(400);
        expect(await expired.text()).toContain('expired');
        expect(await api({ path: transactionStatus + removed.transactionId })).toEqual({ status: 'expired' });
        expect(fake.token).toHaveBeenCalledTimes(1);

        await api({ path: addons + '/install', body: request });
        expect((await fetch(origin + oauthCallbackPath + '?' + reinstalled.query)).status).toBe(400);
        expect(await api({ path: transactionStatus + reinstalled.transactionId })).toEqual({ status: 'expired' });
        expect(fake.token).toHaveBeenCalledTimes(1);

        const changed = await begin({ api, pluginId, operationId: 'changed' });
        const authorizationEndpoint = 'https://127.0.0.1/authorize/updated';
        const updatedProvider = { pluginId, tokenOrigin: fake.origin, authorizationEndpoint };
        await api({ path: addons + '/install', body: upload({ ...updatedProvider, version: '2.0.0' }) });
        const updated = await begin({ api, pluginId, operationId: 'updated' });
        expect(updated.authorizationUrl.split('?')[0]).toBe(authorizationEndpoint);
        await api({ path: addons + '/install', body: upload({ ...updatedProvider, version: '3.0.0' }) });
        const declined = await fetch(origin + oauthCallbackPath, {
            method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify({ state: changed.query.get('state'), error: 'access_denied' }),
        });
        expect(await declined.json()).toMatchObject({ ok: false, error: { code: 'expired' } });
        expect(fake.token).toHaveBeenCalledTimes(1);
        expect((await fetch(origin + oauthCallbackPath + '?' + other.query)).status).toBe(200);
        expect((await fetch(origin + oauthCallbackPath + '?' + updated.query)).status).toBe(200);
        expect(fake.token).toHaveBeenCalledTimes(3);
        expect(callbackOutcomes).toEqual(['succeeded', 'expired', 'expired', 'expired', 'succeeded', 'succeeded']);
    } finally {
        await server?.stop({});
        await fake.close();
        await removeStateRoot({ path: directory });
    }
});


const chromiumPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();
it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(chromiumPath))('completes a connection by clicking through the browser return', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'oauth-return-'));
    const fake = await startFake({});
    let server: BootedServer | undefined;
    try {
        server = value(await fixture({ directory, fake, callbackOutcomes: [] }));
        const origin = new URL(server.studioUrl).origin;
        const { token } = value(await readLocalOwner({ fs, stateRoot: join(directory, 'state') }));
        const api = ownerApi({ origin, token });
        await api({ path: addons + '/install', body: upload({ pluginId, tokenOrigin: fake.origin }) });
        await api({ path: oauth + '/client', body: { pluginId, client: { clientId: 'fixture-client', clientSecret: 'fixture-secret' } } });
        const challenge = await begin({ api, pluginId, operationId: 'browser-return' });
        const callback = new URL(oauthCallbackPath + '?' + challenge.query, origin);
        const browser = await chromium.launch({ executablePath: chromiumPath });
        try {
            const page = await browser.newPage();
            const provider = 'http://localhost:9123';
            await page.route(provider + '/', route => route.fulfill({ contentType: 'text/html', body: '<a href="/authorize">Authorize connection</a>' }));
            await page.route(provider + '/authorize', route => route.fulfill({ status: 302, headers: { location: callback.href } }));
            await page.goto(provider + '/');
            await page.getByRole('link', { name: 'Authorize connection' }).click();
            const continuation = page.getByRole('link', { name: 'Finish connecting' });
            await continuation.waitFor({ state: 'visible' });
            expect(fake.token).not.toHaveBeenCalled();
            await continuation.click();
            await page.getByText('Sign-in saved.', { exact: false }).waitFor({ state: 'visible' });
            expect(await api({ path: oauth + '/status?transactionId=' + challenge.transactionId })).toMatchObject({ status: 'complete' });
            expect(fake.token).toHaveBeenCalledTimes(1);
        } finally {
            await browser.close();
        }
    } finally {
        await server?.stop({});
        await fake.close();
        await removeStateRoot({ path: directory });
    }
}, 20000);
