import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddonList, AddonSummary, AddonUpload, Outcome, ToolDescriptor } from '@open-marketing/contracts';
import { createMemoryPluginAudit, createMemoryPluginObserver, createMemoryPluginRepo, createPluginService } from '../index.js';
import type { AddonPackageAdapter } from '../index.js';
import { context } from './fixtures/plugin.js';

const skillSummary: AddonSummary = {
    kind: 'skill', id: 'catalog-skill', name: 'Catalog skill', description: '', version: '1', revision: 'original', enabled: true,
};
const skillUpload: AddonUpload = { kind: 'files', files: [{ path: 'SKILL.md', base64: 'YQ==' }] };

function success<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
}

function serviceFixture() {
    const adapter: AddonPackageAdapter = {
        async prepare() { return { summary: skillSummary, async commit() {} }; },
        async setEnabled() {},
        async remove() {},
        async describe() { return { instructions: 'Catalog fixture instructions' }; },
    };
    let operationId = 0;
    return createPluginService({
        repo: createMemoryPluginRepo({}), audit: createMemoryPluginAudit({}), observer: createMemoryPluginObserver({}),
        packages: { skill: adapter, plugin: adapter, 'agent-plugin': adapter },
        ids: { next: () => `catalog-operation-${++operationId}` },
        async decodeUpload() { return { ok: true, value: { kind: 'skill', revision: skillSummary.revision, files: new Map() } }; },
        async runningJobs() { return { ok: true, value: 0 }; },
    });
}

describe('plugin service catalog', () => {
    it('keeps a disabled installation in the management list at the same revision', async () => {
        const service = serviceFixture();
        const { id, kind, revision } = skillSummary;
        const request = { id, kind };
        const list = () => service.list({ context, query: { limit: 10, kind } });
        success({ result: await service.install({ context, request: { upload: skillUpload } }) });
        expect(success({ result: await list() }).items).toMatchObject([{ id, revision, enabled: false }]);
        success({ result: await service.setEnabled({ context, request: { ...request, enabled: true } }) });
        expect(success({ result: await list() }).items).toMatchObject([{ id, revision, enabled: true }]);
        success({ result: await service.setEnabled({ context, request: { ...request, enabled: false } }) });
        expect(success({ result: await list() }).items).toMatchObject([{ id, revision, enabled: false }]);
    });

    it('refuses to describe the same revision after disable', async () => {
        const service = serviceFixture();
        const { id, kind, revision } = skillSummary;
        const request = { id, kind };
        success({ result: await service.install({ context, request: { upload: skillUpload } }) });
        success({ result: await service.setEnabled({ context, request: { ...request, enabled: true } }) });
        expect(success({ result: await service.describe({ context, ...request, revision }) }).instructions)
            .toBe('Catalog fixture instructions');
        success({ result: await service.setEnabled({ context, request: { ...request, enabled: false } }) });
        expect(await service.describe({ context, ...request, revision })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    });
});

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const packagesPath = '/api/addons/v1/packages?kind=agent-plugin&limit=100';

// Catalog tests talk to the public server over HTTP. Stub only the unrelated Studio and agent.
const agentStub = `
const { createServer } = require('node:http');
const server = createServer((request, response) => {
    if (request.url !== '/internal/v1/health') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, value: { protocolVersion: 1, ready: true, runtime: 'available' } }));
});
server.listen(0, '127.0.0.1', () => {
    const origin = 'http://127.0.0.1:' + server.address().port;
    console.log('OM_AGENT_READY ' + JSON.stringify({ origin, pid: process.pid }));
});`;

async function prepareServer({ root }: { root: string }) {
    for (const path of ['apps/server', 'apps/studio/dist', 'apps/agent/dist/composition', 'content/agent-plugins', 'state']) {
        await mkdir(join(root, path), { recursive: true });
    }
    for (const path of ['apps/server/src', 'apps/server/node_modules', 'apps/server/migrations', 'features']) {
        await symlink(join(projectRoot, path), join(root, path), 'junction');
    }
    await writeFile(join(root, 'apps/server/package.json'), '{"type":"module"}');
    await writeFile(join(root, 'apps/studio/dist/index.html'), '<!doctype html><title>Catalog fixture</title>');
    await writeFile(join(root, 'apps/agent/dist/composition/serve.js'), agentStub);
}

function launchServer({ root }: { root: string }) {
    const entry = join(root, 'apps/server/src/composition/serve.ts');
    const child = spawn(process.execPath, ['--preserve-symlinks-main', '--import', 'tsx', entry], {
        cwd: projectRoot,
        env: { OM_MODE: 'local-sandbox', OM_STATE_ROOT: join(root, 'state'), OM_HOST: '127.0.0.1', OM_PORT: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = once(child, 'close').catch(() => undefined);
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1500); });
    return {
        async ready() {
            const lines = createInterface({ input: child.stdout, signal: AbortSignal.timeout(12000) });
            for await (const line of lines) {
                if (line.startsWith('OM_READY ')) return (JSON.parse(line.slice('OM_READY '.length)) as { studioUrl: string }).studioUrl;
            }
            throw new Error(`Catalog server did not start. ${diagnostics}`);
        },
        async stop() {
            child.kill();
            const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
            try { await closed; } finally { clearTimeout(timeout); }
        },
    };
}

async function connect({ studioUrl }: { studioUrl: string }) {
    const origin = new URL(studioUrl).origin;
    const bootstrap = await fetch(studioUrl, { redirect: 'manual', signal: AbortSignal.timeout(4000) });
    const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error('Expected an owner session cookie');
    return async function request<T>({ path, body }: { path: string; body?: unknown }): Promise<Outcome<T>> {
        const response = await fetch(origin + path, {
            method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
            headers: { cookie, origin, 'content-type': 'application/json' }, signal: AbortSignal.timeout(4000),
        });
        return await response.json() as Outcome<T>;
    };
}

function pluginUpload({ id, displayName, description, version, admitted = false }: {
    id: string; displayName?: string; description: string; version?: string; admitted?: boolean;
}): AddonUpload {
    const extension = 'io.github.ainsep.openmarketing';
    const files = {
        'plugin.json': { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: id,
            description, version, extensions: { [extension]: { displayName, admitted } } },
        [`${extension}/capabilities.json`]: { admitted, capabilities: [] },
    };
    return { kind: 'files', files: Object.entries(files).map(([path, content]) => ({
        path, base64: Buffer.from(JSON.stringify(content)).toString('base64'),
    })) };
}

describe('owner tool catalog', () => {
    let root: string;
    let server: ReturnType<typeof launchServer> | undefined;
    let request: Awaited<ReturnType<typeof connect>>;
    const targetId = 'ctests-catalog-target';
    const decoyId = 'ctests-catalog-decoy';
    const displayName = 'Quarterly Atlas';
    const fixtureDescription = 'Contains the catalog ranking fixture.';

    const install = ({ upload }: { upload: AddonUpload }) => request<AddonSummary>({ path: '/api/addons/v1/install', body: { upload } });
    const setEnabled = async ({ id, enabled }: { id: string; enabled: boolean }) => success({
        result: await request<AddonSummary>({ path: '/api/addons/v1/set-enabled', body: { kind: 'agent-plugin', id, enabled } }),
    });
    const search = async ({ query, limit = 10 }: { query: string; limit?: number }) => success({
        result: await request<ToolDescriptor[]>({ path: `/api/tools?${new URLSearchParams({ query, limit: String(limit) })}` }),
    });
    const packages = async () => success({ result: await request<AddonList>({ path: packagesPath }) }).items;
    const installFixture = async ({ id, admitted }: { id: string; admitted?: boolean }) => success({
        result: await install({ upload: pluginUpload({ id, admitted, version: '1.0.0', description: 'Catalog visibility fixture' }) }),
    });

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'om-catalog-ctests-'));
        await prepareServer({ root });
        server = launchServer({ root });
        request = await connect({ studioUrl: await server.ready() });
        success({ result: await install({ upload: pluginUpload({ id: decoyId, version: '1.0.0',
            description: `${fixtureDescription} Mentions ${displayName} and ${targetId}.` }) }) });
        success({ result: await install({ upload: pluginUpload({ id: targetId, version: '1.0.0', displayName, description: fixtureDescription }) }) });
        await setEnabled({ id: decoyId, enabled: true });
        await setEnabled({ id: targetId, enabled: true });
    }, 20000);

    afterAll(async () => {
        await server?.stop();
        if (!root) return;
        const state = join(root, 'state');
        for (const entry of await readdir(state, { recursive: true, withFileTypes: true })) {
            if (entry.isDirectory()) await chmod(join(entry.parentPath, entry.name), 0o700);
        }
        await rm(root, { recursive: true, force: true });
    }, 10000);

    it('exposes a package to search only after it is enabled', async () => {
        const { id } = await installFixture({ id: 'ctests-enable-visibility' });
        expect(await search({ query: id })).toEqual([]);
        await setEnabled({ id, enabled: true });
        expect(await search({ query: id })).toMatchObject([{ description: expect.stringContaining(id) }]);
    });

    it('removes a disabled package from search while keeping its management entry', async () => {
        const { id, revision } = await installFixture({ id: 'ctests-disable-visibility' });
        await setEnabled({ id, enabled: true });
        expect(await search({ query: id })).toHaveLength(1);
        await setEnabled({ id, enabled: false });
        expect(await search({ query: id })).toEqual([]);
        expect(await packages()).toContainEqual(expect.objectContaining({ id, revision, enabled: false }));
    });

    it.each([
        { field: 'display name', query: '  QUARTERLY-atlas ' },
        { field: 'ID', query: 'CTESTS catalog TARGET' },
    ])('ranks an exact package $field ahead of a description match', async ({ query }) => {
        const candidates = await search({ query: 'catalog ranking fixture' });
        const target = candidates.find(tool => tool.description.includes(`(${targetId})`));
        const decoy = candidates.find(tool => tool.description.includes(`(${decoyId})`));
        if (!target || !decoy) throw new Error('Both ranking fixtures must be discoverable');
        expect((await search({ query })).map(tool => tool.name)).toEqual([target.name, decoy.name]);
        expect((await search({ query, limit: 1 })).map(tool => tool.name)).toEqual([target.name]);
    });

    it('refuses a saved tool description link after its package is disabled', async () => {
        const { id } = await installFixture({ id: 'ctests-describe-disabled' });
        await setEnabled({ id, enabled: true });
        const [tool] = await search({ query: id });
        const path = `/api/tools/describe/${tool.name}`;
        expect(success({ result: await request<ToolDescriptor>({ path }) }).name).toBe(tool.name);
        await setEnabled({ id, enabled: false });
        expect(await request({ path })).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
    });

    it('preserves admission on a disabled package without exposing its tool', async () => {
        const { id } = await installFixture({ id: 'ctests-admitted-disabled', admitted: true });
        expect(await packages()).toContainEqual(expect.objectContaining({ id, admitted: true, enabled: false }));
        expect(await search({ query: id })).toEqual([]);
    });

    it('exposes a read-only instruction tool for an enabled, unadmitted package', async () => {
        const { id } = await installFixture({ id: 'ctests-enabled-unadmitted', admitted: false });
        await setEnabled({ id, enabled: true });
        expect(await packages()).toContainEqual(expect.objectContaining({ id, admitted: false, enabled: true }));
        expect(await search({ query: id })).toMatchObject([{ description: expect.stringContaining(id), effects: ['read'] }]);
    });

    it('refuses a versionless replacement and keeps the enabled revision discoverable', async () => {
        const { id, revision, version } = await installFixture({ id: 'ctests-versionless-replacement' });
        await setEnabled({ id, enabled: true });
        const replacement = pluginUpload({ id, description: 'Changed bytes without a version' });
        expect(await install({ upload: replacement })).toMatchObject({ ok: false, error: {
            code: 'conflict', message: 'Set an explicit version in plugin.json to update this plugin.', retryable: false,
        } });
        expect(await packages()).toContainEqual(expect.objectContaining({ id, revision, version, enabled: true }));
        expect(await search({ query: id })).toMatchObject([{ description: expect.stringContaining('Catalog visibility fixture') }]);
    });
});
