import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { zipSync, type Zippable } from 'fflate';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { addonSummarySchema, type AddonSummary, type AddonUpload, type CallContext } from '@open-marketing/contracts';
import { bindServerAddons, createNodeAddonEffects } from '../src/composition/addons.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { loadAddonModule, readAddonYaml } from '../src/composition/serve.js';
import { invokeAddonManagementTool } from '../src/addon-tools.js';
import { handleAddonRequest } from '../src/inbound/addons.js';
import { removeStateRoot } from './state-root.js';

const context: CallContext = {
    scope: { ownerId: 'fixture-owner', workspaceId: 'fixture-workspace' },
    principal: { kind: 'owner', ownerId: 'fixture-owner' },
    correlationId: 'upload-correlation',
    traceId: 'upload-trace',
};
const manifestPath = 'jini.plugin.json';
const entryPath = 'server/index.mjs';

// Same executable manifest and SDK fixture as addons.test.ts, with distinct tools for restart.
function pluginFiles(required: { id?: string; tool?: string; version?: string; result?: boolean; extraFiles?: Record<string, Uint8Array> }): Zippable {
    const tool = required.tool ?? 'report';
    const code = 'export default {definition:{setup(sdk){sdk.tools.add({name:' + JSON.stringify(tool)
        + ',description:"Fixture report",inputSchema:{type:"object"},handler(){return {fixture:'
        + JSON.stringify(required.result ?? true) + '}}})}}};';
    const files = { ...required.extraFiles, [entryPath]: Buffer.from(code) };
    const integrity = Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, 'sha256-' + createHash('sha256').update(bytes).digest('hex')]));
    const manifest = {
        id: required.id ?? 'fixture-plugin', name: 'Fixture plugin', version: required.version ?? '1.0.0',
        sdkRange: '^1.0.0', engine: 1, tier: 'tier-3', capabilities: ['tools.register'], hooks: [], fields: [],
        contributes: { tools: [tool] }, integrity,
    };
    return { [manifestPath]: Buffer.from(JSON.stringify(manifest)), ...files };
}

function zipUpload(required: { files: Zippable; comment?: string }): AddonUpload {
    const archive = zipSync(required.files, { mtime: new Date('2020-01-01T12:00:00Z'), comment: required.comment });
    return { kind: 'zip', base64: Buffer.from(archive).toString('base64') };
}

async function createFixture(_required: Record<string, never>) {
    const migration = await fs.readFile(new URL('../migrations/0002_addons.sql', import.meta.url), 'utf8');
    const root = await fs.mkdtemp(join(tmpdir(), 'om-addon-zip-'));
    const native = new Database(':memory:');
    native.exec(migration);
    const observer = { observe() {} };
    const { workspace: db, unit } = bindServerDatabase({ native, context, observer });
    const clock = { now: () => 1000 };
    const effects = createNodeAddonEffects({ clock, ids: { next: randomUUID }, loadModule: loadAddonModule });
    const dependencies = { context, db, unit, stateRoot: root, projectRoot: root, clock, effects, observer,
        yamlReader: { read: readAddonYaml }, sessions: { async reload() {}, async close() {} },
        audit: { async record() { return { ok: true as const, value: undefined }; } },
        async runningJobs() { return { ok: true as const, value: 0 }; },
    };
    return { root, native, dependencies, binding: bindServerAddons(dependencies) };
}

let fixture: Awaited<ReturnType<typeof createFixture>>;

beforeEach(async () => { fixture = await createFixture({}); });
afterEach(async () => {
    try { await fixture.binding.dispose(); }
    finally {
        fixture.native.close();
        await removeStateRoot({ path: fixture.root });
    }
});

function install(required: { upload: AddonUpload }) {
    return handleAddonRequest({ context, addons: fixture.binding.addons,
        request: { method: 'POST', path: '/api/addons/v1/install', body: required } });
}

async function installPlugin(required: { upload: AddonUpload }): Promise<AddonSummary> {
    const response = await install(required);
    expect(response).toMatchObject({ status: 200, body: { ok: true } });
    return addonSummarySchema.parse((response.body as { value: unknown }).value);
}

async function enable(required: { addon: AddonSummary }) {
    const { kind, id } = required.addon;
    const result = await fixture.binding.addons.setEnabled({ context, request: { kind, id, enabled: true } });
    expect(result).toMatchObject({ ok: true, value: { enabled: true } });
}

function catalog(required: { binding: typeof fixture.binding }) {
    return required.binding.addons.list({ context, query: { limit: 100 } });
}

const refused = ({ message }: { message: string }) => ({ status: 400, body: { ok: false,
    error: { code: 'invalid_input', message: expect.stringContaining(message), retryable: false } } });
/** The archive reader itself rejects unsafe names before our own checks see them. */
const invalidZip = refused({ message: 'Could not read the ZIP.' });
const emptyCatalog = { ok: true, value: { items: [] } };

it('replays a byte-identical ZIP without changing the enabled plugin', async () => {
    const request = { upload: zipUpload({ files: pluginFiles({}) }) };
    const first = await installPlugin(request);
    expect(first).toMatchObject({ kind: 'plugin', version: '1.0.0', enabled: true });
    const active = first;
    expect(await install(request)).toMatchObject({ status: 200, body: { ok: true, value: active } });
    expect(await catalog(fixture)).toMatchObject({ ok: true, value: { items: [active] } });
    expect(fixture.binding.registry.list({})).toMatchObject([{ pluginId: first.id, tools: [{ name: 'report' }] }]);
});

it('recognizes identical package bytes in a rewrapped ZIP', async () => {
    const files = pluginFiles({});
    const original = zipUpload({ files });
    const rewrapped = zipUpload({ files: { package: files }, comment: 'Repacked fixture' });
    expect(rewrapped).not.toEqual(original);
    const first = await installPlugin({ upload: original });
    expect(await installPlugin({ upload: rewrapped })).toEqual(first);
    expect(await catalog(fixture)).toMatchObject({ ok: true, value: { items: [first] } });
});

it('keeps disabled version bytes immutable and accepts the changed bytes under a new version', async () => {
    const original = pluginFiles({});
    const first = await installPlugin({ upload: zipUpload({ files: original }) });
    const disabled = await fixture.binding.addons.setEnabled({ context, request: { kind: first.kind, id: first.id, enabled: false } });
    expect(disabled).toMatchObject({ ok: true, value: { enabled: false } });
    const changed = zipUpload({ files: pluginFiles({ result: false }) });
    expect(await install({ upload: changed })).toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict' } } });
    const directory = await fixture.binding.packageDirectory({ context, query: { kind: first.kind, id: first.id } });
    expect(await fs.readFile(join(directory.rootDir, entryPath))).toEqual(original[entryPath]);
    expect(await catalog(fixture)).toMatchObject({ ok: true, value: { items: [{ ...first, enabled: false }] } });

    const upgraded = await installPlugin({ upload: zipUpload({ files: pluginFiles({ version: '1.1.0', result: false }) }) });
    expect(upgraded).toMatchObject({ id: first.id, version: '1.1.0', enabled: false });
    expect(upgraded.revision).not.toBe(first.revision);
});

it.each([
    { label: 'parent-relative', path: '../fixture.txt' },
    { label: 'embedded parent segment', path: 'package/../fixture.txt' },
])('rejects a ZIP path with a $label before publishing', async ({ path }) => {
    const files = { ...pluginFiles({}), [path]: Buffer.from('fixture only') };
    expect(await install({ upload: zipUpload({ files }) })).toMatchObject(invalidZip);
    expect(await catalog(fixture)).toMatchObject(emptyCatalog);
    expect(await fs.readdir(fixture.root)).toEqual([]);
});

it('rejects a ZIP symlink even when its target is inside the package', async () => {
    const files: Zippable = { ...pluginFiles({}),
        'entry-link.mjs': [Buffer.from(entryPath), { os: 3, attrs: (0o120777 << 16) >>> 0 }],
    };
    expect(await install({ upload: zipUpload({ files }) })).toMatchObject(refused({ message: 'contains a link or special file' }));
    expect(await catalog(fixture)).toMatchObject(emptyCatalog);
    expect(await fs.readdir(fixture.root)).toEqual([]);
});

it('rejects malformed ZIP manifest JSON and allows a corrected upload', async () => {
    const files = pluginFiles({});
    const malformed = { ...files, [manifestPath]: Buffer.from('{"fixture-manifest-sentinel":') };
    const rejected = await install({ upload: zipUpload({ files: malformed }) });
    expect(rejected).toMatchObject({ status: 400, body: { ok: false,
        error: { code: 'invalid_input', message: expect.stringContaining(manifestPath), retryable: false } } });
    expect(JSON.stringify(rejected)).not.toContain('fixture-manifest-sentinel');
    expect(await catalog(fixture)).toMatchObject(emptyCatalog);
    expect(await installPlugin({ upload: zipUpload({ files }) })).toMatchObject({ version: '1.0.0', enabled: true });
});

// Regression: a failed executable restore must not abort add-on startup before restoring the later healthy plugin.
it('isolates a broken executable plugin on boot and restores the healthy plugin', async () => {
    const broken = await installPlugin({ upload: zipUpload({ files: pluginFiles({ id: 'a-broken', tool: 'broken_report' }) }) });
    const healthy = await installPlugin({ upload: zipUpload({ files: pluginFiles({ id: 'z-healthy', tool: 'healthy_report' }) }) });
    await enable({ addon: broken });
    await enable({ addon: healthy });
    const directory = await fixture.binding.packageDirectory({ context, query: { kind: broken.kind, id: broken.id } });
    expect(await fixture.binding.dispose()).toMatchObject({ ok: true });
    const entry = join(directory.rootDir, entryPath);
    await fs.chmod(entry, 0o600);
    await fs.writeFile(entry, 'throw new Error("fixture corruption");');
    const restarted = bindServerAddons(fixture.dependencies);
    try {
        expect(await restarted.start()).toMatchObject({ ok: true });
        const restored = await catalog({ binding: restarted });
        expect(restored).toMatchObject({ ok: true, value: { items: expect.arrayContaining([
            { ...broken, enabled: false }, { ...healthy, enabled: true },
        ]) } });
        expect(restarted.registry.list({})).toMatchObject([{ pluginId: healthy.id, tools: [{ name: 'healthy_report' }] }]);
    } finally { await restarted.dispose(); }
});

it.each([true, false])('uses the real archive reader for a scoped attachment reference (valid: %s)', async valid => {
    const files = pluginFiles({ extraFiles: { 'padding.txt': new Uint8Array(70000) } });
    if (!valid) files['package/../blocked.txt'] = Buffer.from('fixture only');
    const bytes = zipSync(files, { level: 0 });
    const ref = { id: 'opaque-ref', name: 'fixture.zip' };
    const result = await invokeAddonManagementTool({ context, name: 'addons_install', input: { upload: { kind: 'attachmentRef', ref } },
        dependencies: { addons: fixture.binding.addons, observer: fixture.dependencies.observer, hasRunPackage: async () => true,
            async packages() { return { workspaceId: context.scope.workspaceId, name: ref.name, size: bytes.length,
                packageKind: 'zip', storageKey: 'fixture', bytes: async () => bytes }; },
            integrations: { async list() { return { ok: true, value: { items: [], cursor: null } }; }, async disconnect() { throw new Error('Unexpected credential effect'); } } } });
    expect(bytes.length).toBeGreaterThan(65536);
    if (valid) expect(result).toMatchObject({ ok: true, value: { kind: 'plugin', enabled: true } });
    else expect(result).toMatchObject(invalidZip.body);
});
