import { bindAssistantEventReads } from '../src/assistant-event-reads.js';
import { createPackageInspection } from '../src/addon-package-files.js';
import { readPluginPackageFiles } from '@jini-ai/plugins/host/node';
/** D2 written-only fixtures: native SQLite and published Jini hosts; no vendors or real credentials. */
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { removeStateRoot } from './state-root.js';
import { writeLegacyRecharts } from './jini-recharts.js';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAgentPluginLayout } from '@jini-ai/agent-plugins/lifecycle';
import type { ArchiveEntry, ArchiveReaderPort } from '@jini-ai/agentic/skills/install';
import type { AddonKind, AddonUpload, AppError, CallContext, Outcome, ObserverPort } from '@open-marketing/contracts';
import { bindServerAddons, createNodeAddonEffects } from '../src/composition/addons.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindAgentPluginBackends, bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';
import { createEgressLane } from '../src/composition/egress-lane.js';
import { createSubjectLane } from '../src/composition/subject-lane.js';
import { bindBrowser } from '../src/composition/browser.js';
import { readAddonYaml, loadAddonModule } from '../src/composition/serve.js';
import { createBootPhases } from '../src/observability/timing.js';
import { createSqlAddonRepository } from '../src/addons.js';
import { addonBoundary, createMemoryPluginRepo, createPluginService } from '@open-marketing/plugins';
import { AddonRepositorySuite } from '@open-marketing/plugins/testing';
import { createSqliteFixture } from '@open-marketing/om-db/testing';
import type { AddonPackageAdapter } from '@open-marketing/plugins';
import { decodeAddonUpload } from '../src/addon-upload.js';
import { readAgentPluginAsset, readAgentPluginHtmlFragment } from '@jini-ai/agent-plugins/html-fragment';
import { createPluginPage, type PluginPageReader } from '../src/inbound/plugin-page.js';
import { handleAddonRequest } from '../src/inbound/addons.js';
import { handleOwnerRequest, type OwnerServices } from '../src/inbound/owner.js';
import { createConversations } from '../src/conversations.js';
import type { ExternalMcpConnection } from '../src/external-mcp.js';
import { createMemoryAccountDispatchLock, digestArguments } from '@open-marketing/safety';

export const context: CallContext = { scope: { ownerId: 'fixture-owner', workspaceId: 'fixture-workspace' },
    principal: { kind: 'owner', ownerId: 'fixture-owner' }, correlationId: 'fixture-correlation', traceId: 'fixture-trace' };
export function value<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error(required.result.error.code);
    return required.result.value;
}
const markdown = '---\n{"name":"fixture-skill","description":"Fixture instructions"}\n---\nFixture-only instructions.';

it.each<AppError>([
    { code: 'unavailable', message: 'Tool outcome unknown; reconcile before another attempt', retryable: false },
    { code: 'conflict', message: 'Fixture conflict permits retry', retryable: true },
])('preserves structured boundary failures ($code, retryable=$retryable)', async error => {
    const observer = { observe: vi.fn() };
    const result = await addonBoundary({ context, dependencies: { observer }, operation: 'fixture.write',
        run: async () => ({ ok: false, error }) });
    expect(result).toEqual({ ok: false, error });
    expect(observer.observe).toHaveBeenCalledWith({ operation: 'fixture.write', outcome: error.code,
        correlationId: context.correlationId, traceId: context.traceId, runId: context.runId });
});

it('maps unstructured boundary throws to the redacted retryable default', async () => {
    const result = await addonBoundary({ context, dependencies: { observer: { observe: vi.fn() } }, operation: 'fixture.write',
        run: async () => { throw new Error('fixture-secret'); } });
    expect(result).toEqual({ ok: false, error: { code: 'unavailable', message: 'Add-on operation unavailable or denied', retryable: true } });
});

export function upload(required: { kind: AddonKind; spend?: boolean; version?: string }): AddonUpload {
    const files: Record<string, string> = required.kind === 'skill' ? { 'SKILL.md': markdown } : agentFiles(required);
    if (required.kind === 'plugin') {
        const code = 'export default {definition:{setup(sdk){sdk.tools.add({name:"report",description:"Fixture report",inputSchema:{type:"object"},handler(){return {fixture:true}}})}}};';
        const manifest = { id: 'fixture-plugin', name: 'Fixture plugin', version: required.version ?? '1.0.0', sdkRange: '^1.0.0', engine: 1, tier: 'tier-3',
            capabilities: required.spend ? ['tools.register', 'ad_spend'] : ['tools.register'], hooks: [], fields: [],
            contributes: { tools: ['report'] }, integrity: { 'server/index.mjs': 'sha256-' + createHash('sha256').update(code).digest('hex') } };
        return filesUpload({ files: { 'jini.plugin.json': JSON.stringify(manifest), 'server/index.mjs': code } });
    }
    return filesUpload({ files });
}

function agentFiles(required: { spend?: boolean; version?: string }): Record<string, string> {
    return { 'plugin.json': JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'fixture-agent', version: required.version ?? '1.0.0',
        description: 'Fixture agent package', extensions: { 'io.github.ainsep.openmarketing': { capabilities: [{ effects: required.spend ? ['ad_spend', 'future_effect'] : ['read'] }] } } }),
        'skills/fixture-skill/SKILL.md': markdown, 'mcp.json': JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: {} }) };
}
function filesUpload(required: { files: Record<string, string> }): AddonUpload {
    return { kind: 'files', files: Object.entries(required.files).map(([path, content]) => ({ path, base64: Buffer.from(content).toString('base64') })) };
}

/** Native and memory adapters below run the same repository contract when the Coordinator runs tests. */
export function sqlFixture(_required: Record<string, never>) {
    const { native, close } = createSqliteFixture({ migrations: [readFileSync(new URL('../migrations/0002_addons.sql', import.meta.url), 'utf8')] });
    const { workspace: db, unit } = bindServerDatabase({ native, context, observer: { observe() {} } });
    return { native, db, unit, close };
}

export async function fixture(_required: Record<string, never>) {
    const { native, db, unit } = sqlFixture({});
    const root = await fs.mkdtemp(join(tmpdir(), 'om-addons-d2-'));
    await fs.mkdir(join(root, 'content/agent-plugins'), { recursive: true });
    let id = 0;
    const events: unknown[] = [];
    const sessionEvents: string[] = [];
    const observer: ObserverPort = { observe(event) { events.push(event); } };
    const clock = { now: () => 1000 };
    const effects = createNodeAddonEffects({ clock, ids: { next: () => 'fixture-id-' + ++id }, loadModule: loadAddonModule });
    const sessions = { async reload(input: { connection: ExternalMcpConnection }) { sessionEvents.push('reload:' + input.connection.connectionId); },
        async close(input: { connectionId: string }) { sessionEvents.push('close:' + input.connectionId); } };
    const dependencies = { context, db, unit, stateRoot: root, projectRoot: root, clock, effects, observer,
        audit: { async record() { return { ok: true as const, value: undefined }; } },
        async runningJobs() { return { ok: true as const, value: 0 }; },
        yamlReader: { read({ yaml }: { yaml: string }) { return JSON.parse(yaml); } }, sessions };
    const binding = bindServerAddons(dependencies);
    return { root, native, db, dependencies, binding, events, sessionEvents,
        async dispose() { await binding.dispose(); native.close(); await removeStateRoot({ path: root }); } };
}


/** Fixture package boundary runs the same service scenarios as the composed Jini adapters. */
function fixtureService(required: { f: Awaited<ReturnType<typeof fixture>>; kind: AddonKind }) {
    const backend: AddonPackageAdapter = {
        async prepare(input) { return { summary: { id: 'fixture-' + required.kind, kind: required.kind, name: 'Fixture', version: '1.0.0', description: '', enabled: false, revision: input.revision }, async commit() {} }; },
        async setEnabled() {}, async remove() {}, async describe() { return { instructions: 'fixture' }; },
    };
    return createPluginService({ repo: createMemoryPluginRepo({}), packages: { plugin: backend, 'agent-plugin': backend, skill: backend },
        ids: { next: () => required.f.dependencies.effects.ids.newId() }, audit: required.f.dependencies.audit, runningJobs: required.f.dependencies.runningJobs, observer: required.f.dependencies.observer,
        decodeUpload: (input, options) => decodeAddonUpload({ ...input, archiveReader: required.f.dependencies.effects.archiveReader }, options) });
}

for (const kind of ['plugin', 'agent-plugin', 'skill'] as const) {
    for (const adapter of ['fixture', 'composed'] as const) it(adapter + ' installs ' + kind + ' enabled, preserves opt-out on replay, and removes its source', async () => {
        const f = await fixture({});
        const service = adapter === 'composed' ? f.binding.addons : fixtureService({ f, kind });
        try {
            const request = { kind, upload: upload({ kind }) };
            const installed = value({ result: await service.install({ context, request }) });
            expect(installed).toMatchObject({ kind, enabled: true });
            const enabled = value({ result: await service.setEnabled({ context, request: { kind, id: installed.id, enabled: true } }) });
            expect(enabled.enabled).toBe(true);
            expect(value({ result: await service.install({ context, request }) })).toEqual(enabled);
            const disabled = value({ result: await service.setEnabled({ context, request: { kind, id: installed.id, enabled: false } }) });
            expect(disabled.enabled).toBe(false);
            expect(value({ result: await service.install({ context, request }) })).toEqual(disabled);
            value({ result: await service.setEnabled({ context, request: { kind, id: installed.id, enabled: true } }) });
            expect(await service.uninstall({ context, request: { kind, id: installed.id } })).toMatchObject({ ok: true, value: { removed: true } });
            expect(value({ result: await service.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
            expect(await service.describe({ context, kind, id: installed.id, revision: installed.revision })).toMatchObject({ ok: false });
        } finally { await f.dispose(); }
    });
}

it('installs a different executable-plugin version after disable and replays that version', async () => {
    const f = await fixture({});
    try {
        const installed = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'plugin' }) } }) });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'plugin', id: installed.id, enabled: true } }) });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'plugin', id: installed.id, enabled: false } }) });
        const request = { upload: upload({ kind: 'plugin', version: '1.1.0' }) };
        const upgraded = value({ result: await f.binding.addons.install({ context, request }) });
        expect(upgraded).toMatchObject({ id: installed.id, version: '1.1.0', enabled: false });
        expect(upgraded.revision).not.toBe(installed.revision);
        expect(value({ result: await f.binding.addons.install({ context, request }) })).toEqual(upgraded);
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([upgraded]);
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'plugin', id: installed.id, enabled: true } }) });
        expect(f.binding.registry.list({})[0].tools[0].name).toBe('report');
    } finally { await f.dispose(); }
});

it('refuses changed bytes at an installed executable-plugin version after disable', async () => {
    const f = await fixture({});
    try {
        const request = { upload: upload({ kind: 'plugin' }) };
        const installed = value({ result: await f.binding.addons.install({ context, request }) });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'plugin', id: installed.id, enabled: false } }) });
        expect(await f.binding.addons.install({ context, request: { upload: upload({ kind: 'plugin', spend: true }) } }))
            .toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([{ ...installed, enabled: false }]);
        expect(value({ result: await f.binding.addons.install({ context, request }) })).toEqual({ ...installed, enabled: false });
    } finally { await f.dispose(); }
});

it('bad standalone YAML returns a safe field diagnostic', async () => {
    const f = await fixture({});
    try {
        const cases = [
            ['---\nname: [fixture-parser-sentinel\n---\nBody', 'Use valid YAML frontmatter in SKILL.md.'],
            ['---\nname: fixture-skill\n---\nBody', 'Provide a name and a nonempty description in SKILL.md frontmatter.'],
            ['---\nname: invalid_name\ndescription: Field check\n---\nBody', 'Use 1–64 lowercase letters, digits, or single hyphens in the SKILL.md name.'],
            ['---\nname: fixture-skill\ndescription: ' + 'x'.repeat(1025) + '\n---\nBody', 'Keep the SKILL.md description within 1024 characters.'],
        ];
        const addons = bindServerAddons({ ...f.dependencies, yamlReader: { read: readAddonYaml } }).addons;
        for (const [contents, message] of cases) {
            const response = await handleAddonRequest({ context, addons, request: { method: 'POST', path: '/api/addons/v1/install',
                body: { kind: 'skill', upload: filesUpload({ files: { 'SKILL.md': contents } }) } } });
            expect(response).toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_input', message, retryable: false } } });
            expect(JSON.stringify(response)).not.toContain('fixture-parser-sentinel');
        }
    } finally { await f.dispose(); }
});

it('changed standalone skill tells the owner how to replace it', async () => {
    const f = await fixture({});
    try {
        const installed = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'skill' }) } }) });
        const enabled = value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'skill', id: installed.id, enabled: true } }) });
        const replacement = filesUpload({ files: { 'SKILL.md': markdown + '\nChanged instructions.' } });
        expect(await handleAddonRequest({ context, addons: f.binding.addons, request: { method: 'POST', path: '/api/addons/v1/install', body: { upload: replacement } } }))
            .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', message: 'Uninstall the existing skill before uploading revised bytes.' } } });
        expect(await f.binding.addons.install({ context, request: { upload: upload({ kind: 'skill' }) } })).toEqual({ ok: true, value: enabled });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([enabled]);
        expect(value({ result: await f.binding.addons.describe({ context, kind: 'skill', id: installed.id, revision: installed.revision, skill: 'fixture-skill' }) }).instructions).toBe(markdown);
    } finally { await f.dispose(); }
});

it('installs and enables an Agent Plugin with unusable optional capability metadata', async () => {
    const f = await fixture({});
    try {
        const files = { ...agentFiles({}), 'io.github.ainsep.openmarketing/capabilities.json': '{malformed' };
        const installed = value({ result: await f.binding.addons.install({ context, request: { upload: filesUpload({ files }) } }) });
        expect(installed.enabled).toBe(true);
        expect(await f.binding.agentPluginState({ context, pluginId: installed.id })).toMatchObject({ enabled: true, capabilities: [] });
    } finally { await f.dispose(); }
});

it('refuses bundled Agent Plugin replacement before closing the enabled runtime', async () => {
    const f = await fixture({});
    try {
        await writeBundledFixture({ root: f.root, files: agentFiles({}) });
        value({ result: await f.binding.start() });
        const installed = value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0];
        expect(await f.binding.readOAuthMetadata({ context, pluginId: installed.id })).toEqual({ ok: true, value: null });
        const enabled = value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: installed.id, enabled: true } }) });
        expect(await f.binding.addons.install({ context, request: { upload: upload({ kind: 'agent-plugin', spend: true }) } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([{ ...enabled, builtIn: true, hasCredentialCards: false,
            skillDescriptions: { 'fixture-skill': 'Fixture instructions' } }]);
        expect(value({ result: await f.binding.addons.describe({ context, kind: 'agent-plugin', id: installed.id, revision: installed.revision, skill: 'fixture-skill' }) }).instructions).toBe(markdown);
    } finally { await f.dispose(); }
});

it.each([
    { manifestAdmitted: undefined, capabilityAdmitted: undefined },
    { manifestAdmitted: true, capabilityAdmitted: false },
    { manifestAdmitted: false, capabilityAdmitted: true },
    { manifestAdmitted: true, capabilityAdmitted: true },
])('ignores legacy admission flags for enabled Agent Plugins (manifest=$manifestAdmitted, capabilities=$capabilityAdmitted)', async ({ manifestAdmitted, capabilityAdmitted }) => {
    const f = await fixture({});
    try {
        const files = agentFiles({});
        const manifest = JSON.parse(files['plugin.json']);
        manifest.extensions['io.github.ainsep.openmarketing'].admitted = manifestAdmitted;
        files['plugin.json'] = JSON.stringify(manifest);
        files['io.github.ainsep.openmarketing/capabilities.json'] = JSON.stringify({ admitted: capabilityAdmitted, capabilities: [] });
        const installed = value({ result: await f.binding.addons.install({ context, request: { kind: 'agent-plugin', upload: filesUpload({ files }) } }) });
        const repo = createSqlAddonRepository({ db: f.db });
        expect((await repo.list({ context }))[0]).not.toHaveProperty('admitted');
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0]).toMatchObject({ enabled: true });
        await repo.save({ context, addon: { ...installed, admitted: false } });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: installed.id, enabled: true } }) });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0]).toMatchObject({ enabled: true });
        expect(value({ result: await f.binding.addons.describe({ context, kind: 'agent-plugin', id: installed.id, revision: installed.revision, skill: 'fixture-skill' }) }).instructions).toBe(markdown);
    } finally { await f.dispose(); }
});

it('loads newly enabled executable contributions through the injected loader', async () => {
    const f = await fixture({});
    const loaded: string[] = [];
    const effects = createNodeAddonEffects({ clock: f.dependencies.clock, ids: { next: () => 'loader-fixture' },
        async loadModule(input) { loaded.push(input.moduleUrl); return loadAddonModule(input); } });
    const binding = bindServerAddons({ ...f.dependencies, effects });
    try {
        const installed = value({ result: await binding.addons.install({ context, request: { upload: upload({ kind: 'plugin' }) } }) });
        expect(installed.enabled).toBe(true);
        expect(loaded).toHaveLength(1);
        expect(binding.registry.list({})[0].tools[0].name).toBe('report');
    } finally {
        await binding.dispose();
        await f.dispose();
    }
});

it('restores executable contributions and retains standalone activation across binding restart', async () => {
    const f = await fixture({});
    try {
        for (const kind of ['plugin', 'skill'] as const) {
            const installed = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind }) } }) });
            value({ result: await f.binding.addons.setEnabled({ context, request: { kind, id: installed.id, enabled: true } }) });
        }
        value({ result: await f.binding.dispose() });
        const restarted = bindServerAddons(f.dependencies);
        value({ result: await restarted.start() });
        const listed = value({ result: await restarted.addons.list({ context, query: { limit: 100 } }) });
        expect(listed.items.every(row => row.enabled)).toBe(true);
        expect(restarted.registry.list({})[0].tools[0].name).toBe('report');
        value({ result: await restarted.dispose() });
    } finally { await f.dispose(); }
});

it('reports ready before saved MCP sessions connect, and an owner disable still wins', async () => {
    const f = await fixture({});
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        const files = agentFiles({});
        const manifest = JSON.parse(files['plugin.json']);
        manifest.extensions['io.github.ainsep.openmarketing'].enabled = true;
        const declaration = JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
            mcpServers: { fixture: { type: 'streamable-http', url: 'https://fixture.invalid/mcp' } } });
        await writeBundledFixture({ root: f.root, files: { ...files, 'plugin.json': JSON.stringify(manifest), 'mcp.json': declaration } });
        const restarted = bindServerAddons({ ...f.dependencies, sessions: { ...f.dependencies.sessions, reload: () => gate } });
        expect(await restarted.start({ deferSessions: true })).toMatchObject({ ok: true });
        // Already on: the record matches, so boot never runs the write that re-reads every package.
        const activations = (await fs.readdir(f.root, { recursive: true })).find(name => name.endsWith('/activations.json'))!;
        expect(readFileSync(join(f.root, activations), 'utf8')).not.toContain('system:restore');
        const disabling = restarted.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: 'fixture-agent', enabled: false } });
        release();
        expect(await disabling).toMatchObject({ ok: true, value: { enabled: false } });
        expect((await restarted.externalMcp.list({ context }))).toMatchObject({ ok: true, value: [{ enabled: false }] });
        value({ result: await restarted.dispose() });
    } finally { release(); await f.dispose(); }
});

it('seeds a bundled default-on plugin and preserves an operator disable across restart', async () => {
    const f = await fixture({});
    try {
        const files = agentFiles({});
        const manifest = JSON.parse(files['plugin.json']);
        manifest.extensions['io.github.ainsep.openmarketing'].enabled = true;
        await writeBundledFixture({ root: f.root, files: { ...files, 'plugin.json': JSON.stringify(manifest) } });
        value({ result: await f.binding.start() });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0]).toMatchObject({ enabled: true, builtIn: true, hasCredentialCards: false });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: 'fixture-agent', enabled: false } }) });
        value({ result: await bindServerAddons(f.dependencies).start() });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0].enabled).toBe(false);
        expect(f.sessionEvents.some(event => event.startsWith('reload:'))).toBe(false);
    } finally { await f.dispose(); }
});

it('times start-up for each bundled add-on by its fixed id', async () => {
    const f = await fixture({});
    try {
        await writeBundledFixture({ root: f.root, files: agentFiles({}) });
        const phases = createBootPhases({});
        value({ result: await bindServerAddons({ ...f.dependencies, timeStep: phases.step }).start() });
        expect(phases.steps().map(step => step.name)).toEqual(expect.arrayContaining([
            'add-ons: update check', 'add-ons: charts', 'add-ons: bundled copy', 'add-on copy: fixture-agent',
            'add-ons: plugin restore', 'add-ons: installed package read', 'add-on restore: fixture-agent', 'add-ons: other restore']));
        expect(phases.steps().find(step => step.name === 'add-ons: installed package read')?.counts).toEqual({ 'om.addons.revisions': 1 });
    } finally { await f.dispose(); }
});

it('publishes bundled charts on first boot and keeps an owner-disabled provider off on restart', async () => {
    const f = await fixture({});
    const restarted = bindServerAddons(f.dependencies);
    try {
        await fs.cp(new URL('../../../content/plugins/', import.meta.url), join(f.root, 'content/plugins'), { recursive: true });
        value({ result: await f.binding.start() });
        const providers = value({ result: await f.binding.listChartProviders({ context }) }).providers;
        expect(providers.map(provider => provider.pluginId).sort()).toEqual(['charts-chartjs', 'charts-echarts', 'charts-recharts']);
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'plugin', id: 'charts-chartjs', enabled: false } }) });
        value({ result: await f.binding.dispose() });
        value({ result: await restarted.start() });
        expect(value({ result: await restarted.listChartProviders({ context }) }).providers.map(provider => provider.pluginId).sort())
            .toEqual(['charts-echarts', 'charts-recharts']);
        const catalog = value({ result: await restarted.addons.list({ context, query: { kind: 'plugin', limit: 100 } }) });
        expect(catalog.items.find(addon => addon.id === 'charts-chartjs')).toMatchObject({ builtIn: true, enabled: false });
    } finally { await restarted.dispose(); await f.dispose(); }
});

it('starts when installed add-on files are missing and reinstalls the bundled ones', async () => {
    const f = await fixture({});
    const restarted = bindServerAddons(f.dependencies);
    const repository = createSqlAddonRepository({ db: f.db });
    try {
        await fs.cp(new URL('../../../content/plugins/', import.meta.url), join(f.root, 'content/plugins'), { recursive: true });
        value({ result: await f.binding.start() });
        const chart = (await repository.list({ context })).find(addon => addon.id === 'charts-echarts')!;
        await repository.save({ context, addon: { ...chart, id: 'uploaded-gone', enabled: true } });
        value({ result: await f.binding.dispose() });
        const { rootDir } = await f.binding.packageDirectory({ context, query: { kind: 'plugin', id: chart.id } });
        await fs.rm(join(rootDir, '..'), { recursive: true });
        value({ result: await restarted.start() });
        expect(value({ result: await restarted.listChartProviders({ context }) }).providers.map(provider => provider.pluginId)).toContain(chart.id);
        const rows = await repository.list({ context });
        expect(rows.find(addon => addon.id === chart.id)).toMatchObject({ enabled: true });
        expect(rows.find(addon => addon.id === 'uploaded-gone')).toMatchObject({ enabled: false });
    } finally { await restarted.dispose(); await f.dispose(); }
});

it('enables legacy seeded charts while honoring their recorded owner disables', async () => {
    const f = await fixture({});
    const pluginId = 'charts-chartjs';
    const argumentsDigest = value({ result: digestArguments({ arguments: { operation: 'disable.requested', pluginId } }) });
    const restarted = bindServerAddons({ ...f.dependencies, async readChoices() { return [argumentsDigest]; } });
    try {
        const chartjs = join(f.root, 'content/plugins', pluginId, '0.1.2');
        await fs.cp(new URL('../../../content/plugins/' + pluginId + '/0.1.2/', import.meta.url), chartjs, { recursive: true });
        for (const [id, source] of [['charts-recharts', await writeLegacyRecharts({ root: f.root })], [pluginId, chartjs]] as const) {
            const manifest = JSON.parse(await fs.readFile(join(source, 'jini.plugin.json'), 'utf8')) as { integrity: Record<string, string> };
            const files = await Promise.all(['jini.plugin.json', ...Object.keys(manifest.integrity)]
                .map(async path => ({ path, base64: await fs.readFile(join(source, path), 'base64') })));
            const installed = value({ result: await f.binding.addons.install({ context, request: { kind: 'plugin', upload: { kind: 'files', files } } }) });
            expect(installed).toMatchObject({ id, enabled: true });
            await createSqlAddonRepository({ db: f.db }).save({ context, addon: { ...installed, enabled: false } });
        }
        value({ result: await restarted.start() });
        const catalog = value({ result: await restarted.addons.list({ context, query: { kind: 'plugin', limit: 100 } }) });
        expect([...catalog.items].sort((a, b) => a.id.localeCompare(b.id))).toMatchObject([{ id: pluginId, enabled: false }, { id: 'charts-recharts', enabled: true }]);
        expect(value({ result: await restarted.listChartProviders({ context }) }).providers).toMatchObject([{ id: 'plugin.recharts' }]);
    } finally { await restarted.dispose(); await f.dispose(); }
});

/** Write only temporary package fixtures; referenced paths remain literal manifest data. */
async function writeBundledFixture(required: { root: string; pluginId?: string; files: Record<string, string | Uint8Array> }): Promise<string> {
    const source = join(required.root, 'content/agent-plugins', required.pluginId ?? 'fixture-agent');
    for (const [path, content] of Object.entries(required.files)) {
        await fs.mkdir(join(source, path, '..'), { recursive: true });
        await fs.writeFile(join(source, path), content);
    }
    return source;
}

it.each([false, true])('upgrades the old false default and honors a recorded disable (%s)', async explicitlyDisabled => {
    const f = await fixture({});
    const pluginId = 'fixture-agent';
    const metadata = 'io.github.ainsep.openmarketing';
    try {
        const files = agentFiles({});
        const manifest = JSON.parse(files['plugin.json']);
        const declarations = { admitted: false, capabilities: [] };
        const write = () => writeBundledFixture({ root: f.root, files: { ...files,
            'plugin.json': JSON.stringify(manifest), [metadata + '/capabilities.json']: JSON.stringify(declarations) } });
        Object.assign(manifest.extensions[metadata], { enabled: false, admitted: false });
        await write();
        value({ result: await f.binding.start() });

        const root = join(f.root, 'addons');
        const relative = (await fs.readdir(root, { recursive: true })).find(name => name.endsWith('/activations.json'))!;
        const path = join(root, relative);
        const activations = JSON.parse(await fs.readFile(path, 'utf8'));
        expect(activations.plugins[pluginId].enabled).toBe(true);
        Object.assign(activations.plugins[pluginId], { enabled: false, updatedBy: context.scope.ownerId });
        await fs.writeFile(path, JSON.stringify(activations));
        const argumentsDigest = value({ result: digestArguments({ arguments: { operation: 'disable.requested', pluginId } }) });
        const restarted = bindServerAddons({ ...f.dependencies, async readChoices() { return explicitlyDisabled ? [argumentsDigest] : []; } });
        Object.assign(manifest.extensions[metadata], { enabled: true, admitted: true });
        declarations.admitted = true;
        await write();
        value({ result: await restarted.start() });
        expect(value({ result: await restarted.addons.list({ context, query: { limit: 100 } }) }).items[0])
            .toMatchObject({ enabled: !explicitlyDisabled });
        const state = await restarted.agentPluginState({ context, pluginId });
        if (explicitlyDisabled) expect(state).toBeNull();
        else expect(state).toMatchObject({ enabled: true, bundled: true });
    } finally { await f.dispose(); }
});

function bundledModelManifest(required: { admitted: boolean }) {
    return { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'fixture-agent', version: '1.0.0', description: 'Fixture models',
        extensions: { 'io.github.ainsep.openmarketing': { version: 1, provides: ['model'], enabled: true, admitted: required.admitted, capabilities: {},
            modelProvider: { protocol: 'openai', endpoint: 'https://models.example.test', label: 'Fixture models',
                models: [{ id: 'fixture-model', label: 'Fixture model', efforts: [] }] } } } };
}

it.each([true, false])('seeds enabled model-only data without capabilities.json and ignores legacy admission %s', async admitted => {
    const f = await fixture({});
    try {
        const manifest = bundledModelManifest({ admitted });
        await writeBundledFixture({ root: f.root, files: { 'plugin.json': JSON.stringify(manifest) } });
        value({ result: await f.binding.start() });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0]).toMatchObject({ enabled: true });
        expect(await f.binding.agentPluginState({ context, pluginId: 'fixture-agent' }))
            .toMatchObject({ enabled: true, capabilities: [], metadata: manifest.extensions['io.github.ainsep.openmarketing'] });
    } finally { await f.dispose(); }
});

it('still lists what a model package provides after it is switched off', async () => {
    const f = await fixture({});
    try {
        await writeBundledFixture({ root: f.root, files: { 'plugin.json': JSON.stringify(bundledModelManifest({ admitted: true })) } });
        value({ result: await f.binding.start() });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: 'fixture-agent', enabled: false } }) });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0])
            .toMatchObject({ enabled: false, provides: ['model'] });
    } finally { await f.dispose(); }
});

it('reads the installed catalog once for each assistant settings request and observes a later disable', async () => {
    const f = await fixture({});
    const pluginId = 'fixture-agent';
    const model = 'fixture-model';
    try {
        const manifest = bundledModelManifest({ admitted: true });
        await writeBundledFixture({ root: f.root, files: { 'plugin.json': JSON.stringify(manifest) } });
        value({ result: await f.binding.start() });
        f.native.exec(readFileSync(new URL('../migrations/0001_assistant.sql', import.meta.url), 'utf8'));
        let reads = 0;
        const query: typeof f.db.query = input => {
            if (input.text.includes('FROM addon_package')) reads++;
            return f.db.query(input);
        };
        const db = { query };
        const addons = bindServerAddons({ ...f.dependencies, db });
        const { kernel } = bindServerDatabase({ ...f.dependencies, native: f.native });
        const conversations = createConversations({ eventReads: bindAssistantEventReads({ kernel }), addons, db, kernel, ids: { next: () => 'unused' }, observer: f.dependencies.observer,
            stores() { throw new Error('Settings do not need chat storage'); },
            integrations: { async list() { return { ok: true, value: { items: [], cursor: null } }; } } });
        const services = { conversations } as OwnerServices;
        const settings = (input: { method: 'GET' | 'POST'; body?: unknown }) =>
            handleOwnerRequest({ context, services, request: { ...input, path: '/api/assistant/settings' } });
        expect(await settings({ method: 'GET' })).toMatchObject({ status: 200, body: { value: { runtimes: [{ id: pluginId }] } } });
        expect(reads).toBe(1);
        expect(await settings({ method: 'POST', body: { mode: 'model', model, provider: pluginId, connectionId: null } }))
            .toMatchObject({ status: 200, body: { value: { settings: { model } } } });
        expect(reads).toBe(2);
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: pluginId, enabled: false } }) });
        expect(await settings({ method: 'GET' })).toMatchObject({ status: 200, body: { value: { ready: false, runtimes: [] } } });
        expect(reads).toBe(3);
    } finally { await f.dispose(); }
});

it('serves metadata-only settings, Browser and inventory with 30 gated plugin packages', { timeout: 45000 }, async () => {
    const fullRead = Promise.withResolvers<void>();
    const f = await fixture({});
    try {
        const plugins = Array.from({ length: 30 }, (_, i) => 'fixture-model-' + i);
        for (const pluginId of plugins) {
            const manifest = { ...bundledModelManifest({ admitted: true }), name: pluginId };
            if (pluginId === plugins[0]) Object.assign(manifest.extensions['io.github.ainsep.openmarketing'], {
                browserDrivers: [{ id: 'fixture_browser', label: 'Fixture browser', module: 'io.github.ainsep.openmarketing/dist/index.mjs',
                    export: 'createBrowserBackend', contract: 1, hostPorts: [], settings: { fields: [] } }],
            });
            await writeBundledFixture({ root: f.root, pluginId, files: { 'plugin.json': JSON.stringify(manifest), 'skills/fixture-skill/SKILL.md': markdown } });
        }
        value({ result: await f.binding.start() });
        f.native.exec(readFileSync(new URL('../migrations/0001_assistant.sql', import.meta.url), 'utf8'));
        const filesystem = { ...f.dependencies.effects.filesystem };
        const readdir = filesystem.readdir;
        let walks = 0;
        let backstop: ReturnType<typeof setTimeout> | undefined;
        vi.spyOn(filesystem, 'readdir').mockImplementation(async (...args) => {
            if (String(args[0]).endsWith('/skills/fixture-skill')) {
                walks++;
                backstop ??= setTimeout(fullRead.resolve, 1500);
                await fullRead.promise;
                clearTimeout(backstop);
            }
            return readdir(...args);
        });
        const activationReads = vi.spyOn(filesystem, 'readFile');
        const skillFilesystem = { ...f.dependencies.effects.skillFilesystem };
        const declarationReads = vi.spyOn(skillFilesystem, 'readFile');
        let catalogReads = 0;
        const query: typeof f.db.query = input => {
            if (input.text.includes('FROM addon_package')) catalogReads++;
            return f.db.query(input);
        };
        const db = { query };
        const reads = () => ({ catalog: catalogReads,
            activations: activationReads.mock.calls.filter(([path]) => String(path).endsWith('/activations.json')).length,
            declarations: declarationReads.mock.calls.filter(([input]) => input.path.endsWith('/plugin.json')).length });
        const addons = bindServerAddons({ ...f.dependencies, db, effects: { ...f.dependencies.effects, filesystem, skillFilesystem } });
        const { kernel } = bindServerDatabase({ ...f.dependencies, native: f.native });
        const conversations = createConversations({ eventReads: bindAssistantEventReads({ kernel }), addons, db, kernel, observer: f.dependencies.observer,
            ids: { next: () => 'unused' }, stores() { throw new Error('Settings do not need chat storage'); },
            integrations: { async list() { return { ok: true, value: { items: [], cursor: null } }; } } });
        const browser = fixtureBrowser({ fixture: f, addons });
        const services = { conversations, handleBrowserRequest: browser.handleRequest } as OwnerServices;
        const get = await timedOwner({ services, method: 'GET', path: '/api/assistant/settings' });
        expect(reads()).toEqual({ catalog: 1, activations: 1, declarations: 30 });
        const settings = { mode: 'model', model: 'fixture-model', provider: plugins[0], connectionId: null, cliProviderKeys: { retired: ['fixture'] } };
        const post = await timedOwner({ services, method: 'POST', path: '/api/assistant/settings', body: settings });
        expect(reads()).toEqual({ catalog: 2, activations: 2, declarations: 60 });
        const refused = await timedOwner({ services, method: 'POST', path: '/api/assistant/settings', body: { ...settings, model: 'invented' } });
        expect(refused.response).toMatchObject({ status: 400 });
        expect(reads()).toEqual({ catalog: 3, activations: 3, declarations: 90 });
        const browserList = await timedOwner({ services, method: 'GET', path: '/api/browser/backends' });
        const listedAt = performance.now();
        const addonList = value({ result: await addons.addons.list({ context, query: { limit: 100, kind: 'agent-plugin' } }) });
        const listMs = Math.round(performance.now() - listedAt);
        console.info('speed-1208 settings GET %d ms, POST %d ms, Browser %d ms, add-ons %d ms, package walks %d',
            get.ms, post.ms, browserList.ms, listMs, walks);
        expect(get.response).toMatchObject({ status: 200, body: { value: { runtimes: expect.arrayContaining(plugins.map(id => expect.objectContaining({ id }))) } } });
        expect(post.response).toMatchObject({ status: 200, body: { value: { settings: { provider: plugins[0] } } } });
        expect(browserList.response).toMatchObject({ status: 200, body: { value: { items: [{ pluginId: plugins[0], label: 'Fixture browser' }] } } });
        expect(addonList.items).toHaveLength(30);
        expect(Math.max(get.ms, post.ms, browserList.ms, listMs)).toBeLessThan(1000);
        expect(walks).toBe(0);
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: plugins[0], enabled: false } }) });
        const disabled = await timedOwner({ services, method: 'GET', path: '/api/assistant/settings' });
        expect(disabled.response).toMatchObject({ status: 200, body: { value: { status: 'unavailable',
            runtimes: expect.not.arrayContaining([expect.objectContaining({ id: plugins[0] })]) } } });
    } finally { fullRead.resolve(); await f.dispose(); }
});

function fixtureBrowser(input: { fixture: Awaited<ReturnType<typeof fixture>>; addons: ReturnType<typeof bindServerAddons> }) {
    const { fixture: f, addons } = input;
    const noIo = () => { throw new Error('Browser inventory must not use execution ports'); };
    const ids = { next: () => 'unused' };
    const backends = bindAgentPluginBackends({ ...f.dependencies, ...addons, mode: 'sandbox', state: addons.agentPluginState,
        fetch: noIo, loadModule: noIo, moduleDigest: noIo, wait: noIo, accounts: { find: noIo }, integrations: { access: noIo }, safetyRepo: { snapshot: noIo },
        jobs: bindAgentPluginJobs({ ...f.dependencies, ids }), egressLane: createEgressLane({ clock: f.dependencies.clock, wait: noIo }),
        subjectLane: createSubjectLane({ resolveSubject: noIo }), accountLocks: createMemoryAccountDispatchLock({ ids }),
    });
    return bindBrowser({ ...f.dependencies, audit: { record: noIo }, media: { uploadImage: noIo }, ids, env: {}, plugins: backends });
}

async function timedOwner(input: { services: OwnerServices; method: 'GET' | 'POST'; path: string; body?: unknown }) {
    const t0 = performance.now();
    const response = await handleOwnerRequest({ context, services: input.services,
        request: { method: input.method, body: input.body, path: input.path } });
    return { response, ms: Math.round(performance.now() - t0) };
}

it.each([['skill'], ['site-guide'], ['tools']] as const)('omits missing capability metadata without granting executable authority for %s', async provides => {
    const f = await fixture({});
    try {
        const manifest = { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'fixture-agent', version: '1.0.0', description: 'Fixture instructions',
            extensions: { 'io.github.ainsep.openmarketing': { version: 1, provides: [provides], enabled: true, admitted: true, capabilities: [] } } };
        await writeBundledFixture({ root: f.root, files: { 'plugin.json': JSON.stringify(manifest) } });
        value({ result: await f.binding.start() });
        expect(await f.binding.agentPluginState({ context, pluginId: 'fixture-agent' }))
            .toMatchObject({ enabled: true, capabilities: [] });
    } finally { await f.dispose(); }
});

it('reads an installed plugin package once for the tool catalog, until a package changes', async () => {
    const f = await fixture({});
    const filesystem = { ...f.dependencies.effects.filesystem };
    const readdir = vi.spyOn(filesystem, 'readdir');
    const binding = bindServerAddons({ ...f.dependencies, effects: { ...f.dependencies.effects, filesystem } });
    const walks = () => readdir.mock.calls.filter(([path]) => String(path).endsWith('/skills/fixture-skill')).length;
    const state = () => binding.discoverAgentPlugins({ context }).state({ pluginId: 'fixture-agent' });
    const toggle = async ({ enabled }: { enabled: boolean }) => value({ result: await binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: 'fixture-agent', enabled } }) });
    try {
        value({ result: await binding.start() });
        expect(await state()).toBeNull();
        value({ result: await binding.addons.install({ context, request: { kind: 'agent-plugin', upload: filesUpload({ files: agentFiles({}) }) } }) });
        const first = await state();
        expect(first).toMatchObject({ enabled: true });
        const walked = walks();
        // Each tool request asks again with its own discovery.
        expect(await state()).toEqual(first);
        expect(await state()).toEqual(first);
        expect(walks()).toBe(walked);
        await toggle({ enabled: false });
        expect(await state()).toBeNull();
        await toggle({ enabled: true });
        expect(await state()).toEqual(first);
        expect(walks()).toBeGreaterThan(walked);
        await toggle({ enabled: false });
        value({ result: await binding.addons.uninstall({ context, request: { kind: 'agent-plugin', id: 'fixture-agent' } }) });
        expect(await state()).toBeNull();
    } finally { await binding.dispose(); await f.dispose(); }
});

/** Discover the actual published snapshot rather than relying on a test-owned layout formula. */
async function bundledSnapshot(required: { root: string }): Promise<string> {
    const addonsRoot = join(required.root, 'addons');
    const path = (await fs.readdir(addonsRoot, { recursive: true })).find(path => path.endsWith('/plugin.json'));
    if (!path) throw new Error('Fixture snapshot missing');
    return join(addonsRoot, path, '..');
}

it('seeds portable content and declared bindings, excluding dependency and build trees', async () => {
    const f = await fixture({});
    try {
        const files = agentFiles({});
        const manifest = JSON.parse(files['plugin.json']);
        manifest.extensions['io.github.ainsep.openmarketing'].capabilities = {
            'fixture-read': { binding: './io.github.ainsep.openmarketing/bindings/read.json' },
        };
        const bindingPath = 'io.github.ainsep.openmarketing/bindings/read.json';
        const binaryPath = 'skills/fixture-skill/references/asset.bin';
        const source = await writeBundledFixture({ root: f.root, files: { ...files, 'plugin.json': JSON.stringify(manifest),
            [bindingPath]: '{"effects":["read"]}', [binaryPath]: Uint8Array.from([0, 255, 1]),
            'io.github.ainsep.openmarketing/oauth.json': '{"fixture":true}',
            LICENSE: 'Fixture license', NOTICE: 'Fixture notice', 'package.json': '{}',
            'io.github.ainsep.openmarketing/src/index.ts': 'development-only',
            'io.github.ainsep.openmarketing/undeclared.json': '{}',
        } });
        const artifacts = ['node_modules', 'dist', 'build', '.git', '.cache', '.turbo', '.vite', 'coverage'];
        for (const directory of artifacts) {
            for (const prefix of ['', 'skills/fixture-skill/']) {
                // A copied marker would make the upload ambiguous; a walked link would fail closed.
                await fs.mkdir(join(source, prefix, directory), { recursive: true });
                await fs.writeFile(join(source, prefix, directory, 'plugin.json'), '{}');
                await fs.symlink('/outside-fixture', join(source, prefix, directory, 'link'));
            }
        }
        await fs.writeFile(join(source, 'skills/fixture-skill/build.tsbuildinfo'), 'cache');
        value({ result: await f.binding.start() });
        const snapshot = await bundledSnapshot({ root: f.root });
        expect((await fs.readdir(snapshot, { recursive: true })).sort()).toEqual([
            'LICENSE', 'NOTICE', 'plugin.json', 'mcp.json', 'skills', 'skills/fixture-skill', 'skills/fixture-skill/SKILL.md',
            'skills/fixture-skill/references', binaryPath, 'io.github.ainsep.openmarketing',
            'io.github.ainsep.openmarketing/bindings', bindingPath,
            'io.github.ainsep.openmarketing/oauth.json',
        ].sort());
        expect(await fs.readFile(join(snapshot, binaryPath))).toEqual(Buffer.from([0, 255, 1]));
        expect(await fs.readFile(join(snapshot, bindingPath), 'utf8')).toBe('{"effects":["read"]}');
        expect((await fs.stat(snapshot)).mode & 0o222).toBe(0);
        const addon = value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0];
        expect(addon).toMatchObject({ id: 'fixture-agent', enabled: true });
        expect(value({ result: await f.binding.readOAuthMetadata({ context, pluginId: addon.id }) })).toBe('{"fixture":true}');
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: addon.id, enabled: true } }) });
        expect(value({ result: await f.binding.addons.describe({ context, kind: 'agent-plugin', id: addon.id, revision: addon.revision }) }).effects).toContain('read');
    } finally { await f.dispose(); }
});

it('skips extraction on unchanged restart and snapshots only changed package content', async () => {
    const f = await fixture({});
    // Instrument the injected copy, preserving the native overloads and all real filesystem effects.
    const filesystem = { ...f.dependencies.effects.filesystem };
    const mkdtemp = vi.spyOn(filesystem, 'mkdtemp');
    const dependencies = { ...f.dependencies, effects: { ...f.dependencies.effects,
        filesystem } };
    try {
        const source = await writeBundledFixture({ root: f.root, files: { ...agentFiles({}), 'node_modules/ignored.txt': 'first' } });
        value({ result: await bindServerAddons(dependencies).start() });
        expect(mkdtemp).toHaveBeenCalled();
        const first = value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0];
        const snapshot = await bundledSnapshot({ root: f.root });
        mkdtemp.mockClear();
        await fs.writeFile(join(source, 'node_modules/ignored.txt'), 'changed development artifact');
        value({ result: await bindServerAddons(dependencies).start() });
        expect(mkdtemp).not.toHaveBeenCalled();
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0]).toEqual(first);
        expect(await bundledSnapshot({ root: f.root })).toBe(snapshot);
        expect(await fs.readFile(join(snapshot, 'skills/fixture-skill/SKILL.md'), 'utf8')).toBe(markdown);
        await fs.writeFile(join(source, 'skills/fixture-skill/SKILL.md'), markdown + '\nUpdated fixture.');
        value({ result: await bindServerAddons(dependencies).start() });
        expect(mkdtemp).toHaveBeenCalled();
        const updated = value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0];
        expect(updated.revision).not.toBe(first.revision);
        expect(updated.enabled).toBe(true);
        expect(await fs.readFile(join(snapshot, '..', updated.revision, 'skills/fixture-skill/SKILL.md'), 'utf8')).toBe(markdown + '\nUpdated fixture.');
    } finally { mkdtemp.mockRestore(); await f.dispose(); }
});

it('installs a new bundled revision without reading superseded ones', async () => {
    const f = await fixture({});
    const filesystem = { ...f.dependencies.effects.filesystem };
    const readFile = vi.spyOn(filesystem, 'readFile');
    const read: string[] = [];
    const timeStep = async <T>(required: { name: string; run(): Promise<T> }) => {
        if (!required.name.startsWith('add-on copy: ')) return required.run();
        readFile.mockClear();
        const result = await required.run();
        read.push(...readFile.mock.calls.map(([path]) => String(path)));
        return result;
    };
    const dependencies = { ...f.dependencies, effects: { ...f.dependencies.effects, filesystem }, timeStep };
    try {
        const source = await writeBundledFixture({ root: f.root, files: agentFiles({}) });
        const revisions: string[] = [];
        for (const text of ['', '\nSecond.', '\nThird.']) {
            await fs.writeFile(join(source, 'skills/fixture-skill/SKILL.md'), markdown + text);
            read.length = 0;
            value({ result: await bindServerAddons(dependencies).start() });
            revisions.push(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0].revision);
        }
        const [first, second] = revisions;
        expect(read.some(path => path.endsWith(join(second!, 'plugin.json')))).toBe(true);
        expect(read.some(path => path.endsWith(join(first!, 'plugin.json')))).toBe(false);
    } finally { readFile.mockRestore(); await f.dispose(); }
});

it('recreates a missing digest snapshot while keeping the same catalog revision', async () => {
    const f = await fixture({});
    try {
        await writeBundledFixture({ root: f.root, files: agentFiles({}) });
        value({ result: await f.binding.start() });
        const first = value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0];
        const snapshot = await bundledSnapshot({ root: f.root });
        await removeStateRoot({ path: snapshot });
        value({ result: await bindServerAddons(f.dependencies).start() });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items[0]).toEqual(first);
        expect(await fs.readFile(join(snapshot, 'skills/fixture-skill/SKILL.md'), 'utf8')).toBe(markdown);
    } finally { await f.dispose(); }
});

// Computed outside the code under test: sha256 of sha256 over each sorted [path, byteLength] header and its bytes.
// A change here reinstalls every bundled plugin at the owner's next start.
const pinnedDigest = 'e3a5c2392545d42d63ec1d9a66b519f5e8539ae29390e8f87f196b3f6203349a';
const pinnedMetadata = 'io.github.ainsep.openmarketing';
const pinnedFiles = {
    'plugin.json': '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"fixture-agent","version":"1.0.0","description":"Pinned package","extensions":{"io.github.ainsep.openmarketing":{"capabilities":[{"effects":["read"]}]}}}',
    LICENSE: 'Fixture license',
    'skills/fixture-skill/SKILL.md': '---\n{"name":"fixture-skill","description":"Fixture instructions"}\n---\nPinned instructions.',
    'skills/fixture-skill/Z.md': 'upper',
    'skills/fixture-skill/a.test.md': 'kept test',
    [pinnedMetadata + '/dist/index.mjs']: 'export {};',
    [pinnedMetadata + '/dist/declared.tsbuildinfo']: 'shipped',
};

it('keeps the bundled digest of an unchanged package', async () => {
    const f = await fixture({});
    try {
        await writeBundledFixture({ root: f.root, files: { ...pinnedFiles, 'node_modules/cache.txt': 'ignored',
            'skills/fixture-skill/cache.tsbuildinfo': 'ignored' } });
        value({ result: await f.binding.start() });
        expect(basename(await bundledSnapshot({ root: f.root }))).toBe(pinnedDigest);
    } finally { await f.dispose(); }
});

it.each(['skills/fixture-skill/linked.md', 'LICENSE'])('refuses a bundled symlink at %s', async path => {
    const f = await fixture({});
    try {
        const source = await writeBundledFixture({ root: f.root, files: agentFiles({}) });
        await fs.writeFile(join(f.root, 'outside.md'), 'outside');
        await fs.symlink(join(f.root, 'outside.md'), join(source, path));
        expect(await f.binding.start()).toMatchObject({ ok: false });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { await f.dispose(); }
});

it.each(['../outside.json', './node_modules/binding.json', './dist/binding.json', './.git/binding.json', './missing.json'])('fails boot on invalid or missing declared binding %s', async binding => {
    const f = await fixture({});
    try {
        const files = agentFiles({});
        const manifest = JSON.parse(files['plugin.json']);
        manifest.extensions['io.github.ainsep.openmarketing'].capabilities = { 'fixture-read': { binding } };
        await writeBundledFixture({ root: f.root, files: { ...files, 'plugin.json': JSON.stringify(manifest) } });
        expect(await f.binding.start()).toMatchObject({ ok: false });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { await f.dispose(); }
});

it('removes frozen state and leaves symlink targets untouched, including repeated cleanup', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'om-frozen-cleanup-'));
    const state = join(root, 'state');
    const outside = join(root, 'outside');
    try {
        await fs.mkdir(join(state, 'snapshot'), { recursive: true });
        await fs.mkdir(outside);
        await fs.writeFile(join(state, 'snapshot/plugin.json'), '{}', { mode: 0o444 });
        await fs.writeFile(join(outside, 'keep.txt'), 'untouched');
        await fs.symlink(outside, join(state, 'external'));
        for (const path of [state, join(state, 'snapshot'), outside]) await fs.chmod(path, 0o555);
        await removeStateRoot({ path: state });
        await expect(fs.stat(state)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await fs.readFile(join(outside, 'keep.txt'), 'utf8')).toBe('untouched');
        expect((await fs.stat(outside)).mode & 0o222).toBe(0);
        await expect(removeStateRoot({ path: state })).resolves.toBeUndefined();
    } finally { await removeStateRoot({ path: root }); }
});

it('rejects wrong-kind and ambiguous root uploads before any package publication', async () => {
    const f = await fixture({});
    try {
        const agent = upload({ kind: 'agent-plugin' });
        expect(await f.binding.addons.install({ context, request: { kind: 'skill', upload: agent } })).toMatchObject({ ok: false });
        const ambiguous = filesUpload({ files: { 'plugin.json': '{}', 'jini.plugin.json': '{}' } });
        expect(await f.binding.addons.install({ context, request: { upload: ambiguous } })).toMatchObject({ ok: false });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { await f.dispose(); }
});

it('keeps an installed Agent Plugin version immutable and replays identical bytes', async () => {
    const f = await fixture({});
    try {
        const request = { upload: upload({ kind: 'agent-plugin' }) };
        const installed = value({ result: await f.binding.addons.install({ context, request }) });
        const enabled = value({ result: await f.binding.addons.setEnabled({ context, request: { kind: installed.kind, id: installed.id, enabled: true } }) });
        expect(await f.binding.addons.install({ context, request: { upload: upload({ kind: 'agent-plugin', spend: true }) } }))
            .toEqual({ ok: false, error: { code: 'conflict', message: 'Change the version to update this plugin.', retryable: false } });
        expect(value({ result: await f.binding.addons.install({ context, request }) })).toEqual(enabled);
        expect(value({ result: await f.binding.addons.describe({ context, kind: installed.kind, id: installed.id, revision: installed.revision }) })).toBeDefined();
        expect(await f.binding.addons.list({ context: { ...context, scope: { ...context.scope, ownerId: 'another-owner' } }, query: { limit: 100 } })).toMatchObject({ ok: false });
    } finally { await f.dispose(); }
});

it('names the invalid executable-plugin manifest field without echoing its value', async () => {
    const f = await fixture({});
    try {
        const original = upload({ kind: 'plugin' });
        if (original.kind !== 'files') throw new Error('Expected fixture files');
        const cases = [
            { edit: { id: undefined }, hint: /valid id/ },
            { edit: { version: undefined }, hint: /semantic version/ },
            { edit: { version: 'private-fixture-value' }, hint: /semantic version/ },
            { edit: { engine: 99 }, hint: /supported plugin engine/ },
        ];
        for (const { edit, hint } of cases) {
            const files = original.files.map(file => file.path === 'jini.plugin.json' ? { ...file,
                base64: Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(file.base64, 'base64').toString('utf8')), ...edit })).toString('base64'),
            } : file);
            const result = await handleAddonRequest({ context, addons: f.binding.addons,
                request: { method: 'POST', path: '/api/addons/v1/install', body: { upload: { ...original, files } } } });
            expect(result).toMatchObject({ status: 400, body: { error: { code: 'invalid_input', message: expect.stringMatching(hint) } } });
            expect(JSON.stringify(result)).not.toContain('private-fixture-value');
        }
    } finally { await f.dispose(); }
});

it('returns the typed JSON body limit on the add-on install route before decoding', async () => {
    const f = await fixture({});
    try {
        const install = vi.spyOn(f.binding.addons, 'install');
        const error = { code: 'limit_exceeded', message: 'Request body exceeds route limit', retryable: false } as const;
        const result = await handleAddonRequest({ context, addons: f.binding.addons,
            request: { method: 'POST', path: '/api/addons/v1/install', readBody: async () => ({ ok: false, error }) } });
        expect(result).toMatchObject({ status: 413, body: { ok: false, error } });
        expect(install).not.toHaveBeenCalled();
    } finally { await f.dispose(); }
});

it('reports safe ZIP, manifest, integrity, active upgrade and downgrade refusals', async () => {
    const f = await fixture({});
    try {
        const install = (required: { upload: AddonUpload }) => handleAddonRequest({ context, addons: f.binding.addons,
            request: { method: 'POST', path: '/api/addons/v1/install', body: required } });
        const agent = agentFiles({ version: '2.0.0' });
        const manifest = JSON.parse(agent['plugin.json']);
        const executable = upload({ kind: 'plugin', version: '2.0.0' });
        if (executable.kind !== 'files') throw new Error('Expected fixture files');
        const corrupt = { ...executable, files: executable.files.map(file => file.path === 'server/index.mjs'
            ? { ...file, base64: Buffer.from('private-fixture-value').toString('base64') } : file) };
        const cases: [AddonUpload, RegExp][] = [
            [{ kind: 'zip', base64: 'AAAA' }, /Could not read the ZIP/],
            [filesUpload({ files: { 'plugin.json': '{}', 'jini.plugin.json': '{}' } }), /exactly one add-on package root/],
            [filesUpload({ files: { ...agent, 'plugin.json': JSON.stringify({ ...manifest, name: undefined }) } }), /name in plugin.json/],
            [filesUpload({ files: { ...agent, 'plugin.json': JSON.stringify({ ...manifest,
                $schema: 'https://agent-plugins.org/schemas/99.0.0/plugin.schema.json' }) } }), /supported \$schema/],
            [corrupt, /integrity to match/],
        ];
        for (const [upload, message] of cases) expect(await install({ upload })).toMatchObject({ status: 400,
            body: { ok: false, error: { code: 'invalid_input', message: expect.stringMatching(message), retryable: false } } });
        const agentRow = value({ result: await f.binding.addons.install({ context, request: { upload: filesUpload({ files: agent }) } }) });
        const site = value({ result: await f.binding.addons.install({ context, request: { upload: executable } }) });
        for (const row of [agentRow, site])
            value({ result: await f.binding.addons.setEnabled({ context, request: { kind: row.kind, id: row.id, enabled: true } }) });
        expect(await install({ upload: upload({ kind: 'plugin', version: '3.0.0' }) })).toMatchObject({ status: 409,
            body: { error: { code: 'conflict', message: expect.stringMatching(/Turn off the plugin/), retryable: false } } });
        expect(await install({ upload: upload({ kind: 'agent-plugin' }) })).toMatchObject({ status: 409,
            body: { error: { code: 'conflict', message: expect.stringMatching(/Downgrades are refused/), retryable: false } } });
        expect(value({ result: await f.binding.addons.describe({ context, kind: agentRow.kind, id: agentRow.id, revision: agentRow.revision }) })).toBeDefined();
        expect(f.binding.registry.list({})).toHaveLength(1);
    } finally { await f.dispose(); }
});

it('rejects corrupt credential assets and a present non-string Agent Plugin version before publication', async () => {
    const f = await fixture({});
    try {
        const files = agentFiles({});
        const manifest = JSON.parse(files['plugin.json']);
        const path = 'io.github.ainsep.openmarketing/assets/icon.svg';
        const evidencePath = 'io.github.ainsep.openmarketing/assets/evidence.json';
        const icon = '<svg xmlns="http://www.w3.org/2000/svg"/>';
        files[evidencePath] = '{}';
        manifest.extensions['io.github.ainsep.openmarketing'].credentialAssets = {
            [path]: createHash('sha256').update(icon).digest('hex'),
            [evidencePath]: createHash('sha256').update(files[evidencePath]).digest('hex'),
        };
        files['plugin.json'] = JSON.stringify(manifest);
        const install = (required: { files: Record<string, string> }) => handleAddonRequest({ context, addons: f.binding.addons,
            request: { method: 'POST', path: '/api/addons/v1/install', body: { upload: filesUpload(required) } } });
        for (const bad of [files, { ...files, [path]: 'wrong bytes' }])
            expect(await install({ files: bad })).toMatchObject({ status: 400, body: { error: { message: expect.stringMatching(/credentialAssets/), retryable: false } } });
        expect(await install({ files: { ...files, [path]: icon, 'plugin.json': JSON.stringify({ ...manifest, version: [] }) } }))
            .toMatchObject({ status: 400, body: { error: { message: expect.stringMatching(/plugin.json version/), retryable: false } } });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        const nested = Object.fromEntries(Object.entries({ ...files, [path]: icon }).map(([path, bytes]) => ['nested/package/' + path, bytes]));
        expect(await install({ files: nested })).toMatchObject({ status: 200, body: { ok: true, value: { version: '1.0.0', enabled: true } } });
    } finally { await f.dispose(); }
});

/** ZIP and folder transports share identical detection; strict ZIP decoding is Jini-owned. */
it('uses the injected archive reader, retains binary assets and always closes the ZIP', async () => {
    const binary = new Uint8Array([0, 255, 128]);
    let closed = false;
    const reader = { async open() { return { entries: (async function* () {
        yield { kind: 'file' as const, path: 'folder/jini.plugin.json', size: 2, async *read() { yield Buffer.from('{}'); } };
        yield { kind: 'file' as const, path: 'folder/client/asset.bin', size: 3, async *read() { yield binary; } };
    })(), close() { closed = true; } }; } };
    const result = value({ result: await decodeAddonUpload({ upload: { kind: 'zip', base64: 'AAAA' }, archiveReader: reader }) });
    expect(result.kind).toBe('plugin');
    expect([...result.files.get('client/asset.bin')!]).toEqual([...binary]);
    expect(closed).toBe(true);
});

it('rejects duplicate normalized ZIP paths, links and observed expansion overflow and closes each archive', async () => {
    for (const attack of ['duplicate', 'link', 'overflow'] as const) {
        let closed = false;
        const reader = { async open() { return { entries: (async function* () {
            yield { kind: 'file' as const, path: 'SKILL.md', size: 1, async *read() { yield Buffer.from('a'); } };
            yield { kind: attack === 'link' ? 'other' as const : 'file' as const,
                path: attack === 'duplicate' ? 'SKILL.md' : 'other.bin', size: 1,
                async *read() { yield new Uint8Array(16777217); } };
        })(), close() { closed = true; } }; } };
        expect(await decodeAddonUpload({ upload: { kind: 'zip', base64: 'AAAA' }, archiveReader: reader })).toMatchObject({ ok: false });
        expect(closed).toBe(true);
    }
});

/** A valid skill marker followed by caller-supplied entries; closure state belongs to each reader.
 * @complexity O(n) iteration for n supplied entries, O(1) iterator state; no ZIP encoding or I/O.
 */
function stubArchive(required: { entries: ArchiveEntry[] }) {
    let closed = false;
    const reader: ArchiveReaderPort = { async open() { return { entries: (async function* () {
        yield { kind: 'file' as const, path: 'SKILL.md', size: Buffer.byteLength(markdown), async *read() { yield Buffer.from(markdown); } };
        yield* required.entries;
    })(), close() { closed = true; } }; } };
    return { reader, closed: () => closed };
}

it('refuses ZIP traversal before installation and closes the archive', async () => {
    const f = await fixture({});
    const archive = stubArchive({ entries: [{ kind: 'file', path: '../x', size: 1, async *read() { yield Buffer.from('x'); } }] });
    const binding = bindServerAddons({ ...f.dependencies, effects: { ...f.dependencies.effects, archiveReader: archive.reader } });
    try {
        // Covers the entry-path and appendFile path guards together, before Jini installation.
        expect(await binding.addons.install({ context, request: { upload: { kind: 'zip', base64: 'AAAA' } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        expect(archive.closed()).toBe(true);
    } finally { await binding.dispose(); await f.dispose(); }
});

it('tells the uploader what was wrong with an archive', async () => {
    const entry = ({ path, kind, size }: { path: string; kind: 'file' | 'other'; size: number }): ArchiveEntry => ({ kind, path, size, async *read() { yield new Uint8Array(1); } });
    for (const [bad, message] of [
        [entry({ path: '.DS_Store', kind: 'file', size: 1 }), /File path not allowed: ".DS_Store"/],
        [entry({ path: 'link', kind: 'other', size: 1 }), /link or special file/],
        [entry({ path: 'big.bin', kind: 'file', size: 16777217 }), /larger than 16 MiB/],
        [entry({ path: 'short.bin', kind: 'file', size: 2 }), /recorded size/],
    ] as const) {
        const archive = stubArchive({ entries: [bad] });
        expect(await decodeAddonUpload({ upload: { kind: 'zip', base64: 'AAAA' }, archiveReader: archive.reader }))
            .toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringMatching(message) } });
    }
});

it('accepts 4096 ZIP entries and refuses 4097 before installation, counting directories', async () => {
    const f = await fixture({});
    const entries: ArchiveEntry[] = Array.from({ length: 4096 }, (_, index) => ({ kind: 'directory', path: 'd' + index + '/', size: 0, async *read() {} }));
    const archive = stubArchive({ entries });
    const binding = bindServerAddons({ ...f.dependencies, effects: { ...f.dependencies.effects, archiveReader: archive.reader } });
    try {
        const control = stubArchive({ entries: entries.slice(0, -1) });
        expect(await decodeAddonUpload({ upload: { kind: 'zip', base64: 'AAAA' }, archiveReader: control.reader })).toMatchObject({ ok: true });
        expect(await binding.addons.install({ context, request: { upload: { kind: 'zip', base64: 'AAAA' } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        expect(archive.closed()).toBe(true);
    } finally { await binding.dispose(); await f.dispose(); }
});

it('refuses ZIP expansion over 32 MiB before installation with each file within 16 MiB', async () => {
    const f = await fixture({});
    const chunk = new Uint8Array(1048576);
    const read = vi.fn(async function* () { for (let index = 0; index < 16; index++) yield chunk; });
    const archive = stubArchive({ entries: ['a.bin', 'b.bin'].map(path => ({ kind: 'file', path, size: 16777216, read })) });
    const binding = bindServerAddons({ ...f.dependencies, effects: { ...f.dependencies.effects, archiveReader: archive.reader } });
    try {
        // SKILL.md plus a.bin leave less than 16 MiB; b.bin must be refused before its read.
        expect(await binding.addons.install({ context, request: { upload: { kind: 'zip', base64: 'AAAA' } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(read).toHaveBeenCalledTimes(1);
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        expect(archive.closed()).toBe(true);
    } finally { await binding.dispose(); await f.dispose(); }
});

it('authenticates before reading the large install body and rejects plaintext management fields', async () => {
    const f = await fixture({});
    let reads = 0;
    try {
        const request = { method: 'POST' as const, path: '/api/addons/v1/install', async readBody() { reads++; return { ok: true as const, value: { upload: upload({ kind: 'skill' }) } }; } };
        expect((await handleAddonRequest({ request, context: { ...context, principal: { kind: 'service', serviceId: 'fixture' } }, addons: f.binding.addons })).status).toBe(403);
        expect(reads).toBe(0);
        expect((await handleAddonRequest({ request, context, addons: f.binding.addons })).status).toBe(200);
        expect((await handleAddonRequest({ request: { method: 'POST', path: '/api/addons/v1/set-enabled', body: { kind: 'skill', id: 'fixture-skill', enabled: true, plaintext: 'fixture-secret' } }, context, addons: f.binding.addons })).status).toBe(400);
        expect(JSON.stringify(f.events)).not.toContain('fixture-secret');
    } finally { await f.dispose(); }
});

it('failed enable removes partial contributions and leaves durable activation disabled', async () => {
    const f = await fixture({});
    try {
        const installed = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'plugin' }) } }) });
        const effects = { ...f.dependencies.effects, async importModule() { return { definition: { setup() { throw new Error('fixture-secret'); } } }; } };
        const failed = bindServerAddons({ ...f.dependencies, effects });
        expect(await failed.addons.setEnabled({ context, request: { kind: 'plugin', id: installed.id, enabled: true } })).toMatchObject({ ok: false });
        expect(failed.registry.list({})).toEqual([]);
        expect(value({ result: await failed.addons.list({ context, query: { limit: 100 } }) }).items[0].enabled).toBe(false);
        expect(JSON.stringify(f.events)).not.toContain('fixture-secret');
    } finally { await f.dispose(); }
});

AddonRepositorySuite({ create: () => {
    const sql = sqlFixture({});
    return { repo: createSqlAddonRepository({ db: sql.db }), dispose: sql.close };
} });

// Deterministic fixture ZIPs, generated with Python's standard zipfile; regular files only.
const zipFixtures = {
    "plugin": "UEsDBBQAAAAIAAAATl2rAucl4AAAAE4BAAAQAAAAamluaS5wbHVnaW4uanNvbkWOQW7DIBBFr2Kxrl1jih33AD1At1UqDTB2JnHAAlylinz3ApHSFfr/vY/mzsiw94pNdIubx3pdtpkse6mYhStm8vEg1T/5QR/I2Qx50zZt7oK5fIKdy+L72aJNk9zxFCKhzzi/tchYwwqKFkpNSOSLReeW0HicKcQkH5Nzcu5SYA4T4WKeSTsbPaktlvX9sS7/eFydj+y4J4tsxNlT/C1OQJ/OfyVr8NZcz1ln4QSd7GujWqkn4Fz2CvuuM+agQQqtlOgHMXXAtRG9keMoBz2pEQ+gxwHkiJ3iGt7Yvv8BUEsDBBQAAAAIAAAATl2Q3//2gQAAAKMAAAAQAAAAc2VydmVyL2luZGV4Lm1qczXNQQoDIQwF0KuIK4VhDmD3vUBPYE2GsXVUYoQpwbvXtnSRz4fPI3jWQqwAN98TK5kl5sixZCcNuVfT4GllxsqlpLZ6ACPZH+g04cfqBbAFivWL9DWe3AnVf4y5dr6FHQ/vhF91unJ/YGA9lt1nSEjGCs1XlJVsP+2YOo4x7LzLG1BLAQIUAxQAAAAIAAAATl2rAucl4AAAAE4BAAAQAAAAAAAAAAAAAACAgQAAAABqaW5pLnBsdWdpbi5qc29uUEsBAhQDFAAAAAgAAABOXZDf//aBAAAAowAAABAAAAAAAAAAAAAAAICBDgEAAHNlcnZlci9pbmRleC5tanNQSwUGAAAAAAIAAgB8AAAAvQEAAAAA",
    "agent-plugin": "UEsDBBQAAAAIAAAATl3lUUgwdAAAAJ4AAAALAAAAcGx1Z2luLmpzb24tjEEOgzAMBL8SWT0WG648gH9EwQ1pIUSxQZWq/r0J6W01u7MfuIlbeLMwGlhUk4xE1nPULq2HD1Fwz57aRmjAAXtqDTaIT9kj3A1Eu3F9eYS3Hpm766UWJ2cJZVO6YmNf2czickj651NzzOWYZN2rJPj+AFBLAwQUAAAACAAAAE5duOhxDkkAAABgAAAAHQAAAHNraWxscy9maXh0dXJlLXNraWxsL1NLSUxMLm1k09XV5apWykvMTVWyUkrLrCgpLUrVLc7OzMlR0lFKSS1OLsosKMnMzwPKukFkFTLzikuKSpNBosVKtVy6QBOgUrr5eTmVKPJ6AFBLAwQUAAAACAAAAE5dEM3JJ1AAAABYAAAACAAAAG1jcC5qc29uq1ZSKU7OSM1NVLJSUMooKSkottLXT0xPzSvRLcgpTc/MK9bLL0rXh6gp1jfUM9Qz0M9NLtCDiOhlFefnKekoKAGFglOLylKLioEGVdfWAgBQSwECFAMUAAAACAAAAE5d5VFIMHQAAACeAAAACwAAAAAAAAAAAAAAgIEAAAAAcGx1Z2luLmpzb25QSwECFAMUAAAACAAAAE5duOhxDkkAAABgAAAAHQAAAAAAAAAAAAAAgIGdAAAAc2tpbGxzL2ZpeHR1cmUtc2tpbGwvU0tJTEwubWRQSwECFAMUAAAACAAAAE5dEM3JJ1AAAABYAAAACAAAAAAAAAAAAAAAgIEhAQAAbWNwLmpzb25QSwUGAAAAAAMAAwC6AAAAlwEAAAAA",
    "skill": "UEsDBBQAAAAIAAAATl246HEOSQAAAGAAAAAIAAAAU0tJTEwubWTT1dXlqlbKS8xNVbJSSsusKCktStUtzs7MyVHSUUpJLU4uyiwoyczPA8q6QWQVMvOKS4pKk0GixUq1XLpAE6BSuvl5OZUo8noAUEsBAhQDFAAAAAgAAABOXbjocQ5JAAAAYAAAAAgAAAAAAAAAAAAAAICBAAAAAFNLSUxMLm1kUEsFBgAAAAABAAEANgAAAG8AAAAAAA=="
} as const;

it('changed versionless ZIP cannot replace a running package', async () => {
    const versionless = { kind: 'zip', base64: 'UEsDBBQAAAAIAAAATl3IlCyLawAAAIoAAAALAAAAcGx1Z2luLmpzb24lzEsOwyAMBNCrIKvLxG62HKD3QNQl5EMQdqRKUe9eArvRvNFc8BA/8+7AGphVs1giFzjpmLczxCR4lEB9IzThhE/qgr3ERY4Eg4Hkdr5fPvGrZ+GxvdzwZvElZo11V/3V3TQ32fm1Jvj9AVBLAwQUAAAACAAAAE5duOhxDkkAAABgAAAAHQAAAHNraWxscy9maXh0dXJlLXNraWxsL1NLSUxMLm1k09XV5apWykvMTVWyUkrLrCgpLUrVLc7OzMlR0lFKSS1OLsosKMnMzwPKukFkFTLzikuKSpNBosVKtVy6QBOgUrr5eTmVKPJ6AFBLAwQUAAAACAAAAE5dEM3JJ1AAAABYAAAACAAAAG1jcC5qc29uq1ZSKU7OSM1NVLJSUMooKSkottLXT0xPzSvRLcgpTc/MK9bLL0rXh6gp1jfUM9Qz0M9NLtCDiOhlFefnKekoKAGFglOLylKLioEGVdfWAgBQSwECFAMUAAAACAAAAE5dyJQsi2sAAACKAAAACwAAAAAAAAAAAAAAgIEAAAAAcGx1Z2luLmpzb25QSwECFAMUAAAACAAAAE5duOhxDkkAAABgAAAAHQAAAAAAAAAAAAAAgIGUAAAAc2tpbGxzL2ZpeHR1cmUtc2tpbGwvU0tJTEwubWRQSwECFAMUAAAACAAAAE5dEM3JJ1AAAABYAAAACAAAAAAAAAAAAAAAgIEYAQAAbWNwLmpzb25QSwUGAAAAAAMAAwC6AAAAjgEAAAAA' } as const;
    const f = await fixture({});
    try {
        const request = { upload: versionless };
        const first = value({ result: await f.binding.addons.install({ context, request }) });
        expect(first).toMatchObject({ version: '1', enabled: true });
        expect(await f.binding.addons.install({ context, request })).toEqual({ ok: true, value: first });
        const current = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'agent-plugin', version: '2.0.0' }) } }) });
        const selection = { kind: current.kind, id: current.id };
        value({ result: await f.binding.addons.setEnabled({ context, request: { ...selection, enabled: true } }) });
        expect(await f.binding.addons.install({ context, request })).toMatchObject({ ok: false, error: { code: 'conflict',
            message: 'Set an explicit version in plugin.json to update this plugin.' } });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items)
            .toMatchObject([{ version: current.version, revision: current.revision, enabled: true }]);
        expect(await f.binding.addons.describe({ context, ...selection, revision: current.revision })).toMatchObject({ ok: true });
    } finally { await f.dispose(); }
});

for (const kind of ['plugin', 'agent-plugin', 'skill'] as const) {
    it('installs a real yauzl-decoded ' + kind + ' ZIP through the same upload flow', async () => {
        const f = await fixture({});
        try {
            const installed = value({ result: await f.binding.addons.install({ context, request: { upload: { kind: 'zip', base64: zipFixtures[kind] } } }) });
            expect(installed).toMatchObject({ kind, enabled: true });
        } finally { await f.dispose(); }
    });
}

it.each(['plugin', 'agent-plugin', 'skill'] as const)('real %s adapter retains bytes during activity and job-start races', async kind => {
    const f = await fixture({}); let count = 1; let reads = 0; let race = false;
    const binding = bindServerAddons({ ...f.dependencies, async runningJobs() {
        reads++; return { ok: true, value: race && reads > 1 ? 1 : count };
    } });
    try {
        const installed = value({ result: await binding.addons.install({ context, request: { upload: upload({ kind }) } }) });
        value({ result: await binding.addons.setEnabled({ context, request: { kind, id: installed.id, enabled: true } }) });
        const request = { kind, id: installed.id };
        expect(await binding.addons.uninstall({ context, request })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(value({ result: await binding.addons.describe({ context, kind, id: installed.id, revision: installed.revision, skill: 'fixture-skill' }) })).toBeDefined();
        count = 0; reads = 0; race = true;
        expect(await binding.addons.uninstall({ context, request })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items[0]).toMatchObject({ enabled: false, revision: installed.revision });
        race = false;
        expect(await binding.addons.uninstall({ context, request })).toMatchObject({ ok: true });
    } finally { await binding.dispose(); await f.dispose(); }
});

it('real composition refuses audit failure before package effects or closing an enabled runtime', async () => {
    const f = await fixture({}); let reject = true;
    const operations: string[] = [];
    const binding = bindServerAddons({ ...f.dependencies, audit: { async record(input) {
        operations.push(input.operation);
        return reject ? { ok: false, error: { code: 'unavailable', message: 'Audit unavailable', retryable: false } } : { ok: true, value: undefined };
    } } });
    try {
        const request = { upload: upload({ kind: 'plugin' }) };
        expect(await binding.addons.install({ context, request })).toMatchObject({ ok: false });
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        reject = false;
        const installed = value({ result: await binding.addons.install({ context, request }) });
        value({ result: await binding.addons.setEnabled({ context, request: { kind: 'plugin', id: installed.id, enabled: true } }) });
        reject = true;
        expect(await binding.addons.uninstall({ context, request: { kind: 'plugin', id: installed.id } })).toMatchObject({ ok: false });
        expect(binding.registry.list({})).toHaveLength(1);
        expect(operations).toEqual(['install.requested', 'install.requested', 'install.completed', 'enable.requested', 'uninstall.requested']);
    } finally { await binding.dispose(); await f.dispose(); }
});

it('Jini replacement preserves activation but invalidates the old revision', async () => {
    const f = await fixture({});
    try {
        const first = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'agent-plugin' }) } }) });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: first.id, enabled: true } }) });
        const replacement = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'agent-plugin', spend: true, version: '1.1.0' }) } }) });
        expect(replacement).toMatchObject({ id: first.id, enabled: true }); expect(replacement.revision).not.toBe(first.revision);
        expect(await f.binding.addons.describe({ context, kind: first.kind, id: first.id, revision: first.revision })).toMatchObject({ ok: false });
        expect(value({ result: await f.binding.addons.describe({ context, kind: first.kind, id: first.id, revision: replacement.revision }) }).effects).toContain('ad_spend');
    } finally { await f.dispose(); }
});

it('refuses invalid MCP before publication and boots around an old bad revision', async () => {
    const f = await fixture({});
    const active = new Set<string>();
    let failCompletionAudit = false;
    const dependencies = { ...f.dependencies, sessions: {
        async reload({ connection }: { connection: ExternalMcpConnection }) { active.add(connection.connectionId); },
        async close({ connectionId }: { connectionId: string }) { active.delete(connectionId); },
    }, audit: { async record({ operation }: { operation: string }) {
        return failCompletionAudit && operation === 'install.completed'
            ? { ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture audit fault', retryable: false } }
            : { ok: true as const, value: undefined };
    } } };
    const binding = bindServerAddons(dependencies);
    const restarted = bindServerAddons(dependencies);
    const repo = createSqlAddonRepository({ db: f.db });
    const scopeId = createHash('sha256').update(JSON.stringify([context.scope.ownerId, context.scope.workspaceId])).digest('hex');
    const world = createAgentPluginLayout({ root: join(f.root, 'addons', scopeId, 'agent-plugins') }).forWorkspace({ workspaceId: scopeId });
    const server = { type: 'stdio', command: 'fixture-only', args: [] };
    const mcp = (input: { servers: Record<string, unknown> }) => JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: input.servers,
    });
    const request = (input: { id: string; version: string; declaration: string }) => {
        const files = agentFiles({ version: input.version });
        return { upload: filesUpload({ files: { ...files,
            'plugin.json': JSON.stringify({ ...JSON.parse(files['plugin.json']), name: input.id }),
            'mcp.json': input.declaration,
        } }) };
    };
    const pluginId = 'fixture-agent';
    const first = request({ id: pluginId, version: '1.0.0', declaration: mcp({ servers: { retained: server, retired: server } }) });
    const next = request({ id: pluginId, version: '2.0.0', declaration: mcp({ servers: { replacement: server } }) });
    const invalid = request({ id: pluginId, version: '2.0.0', declaration: mcp({ servers: { valid: server, invalid: { type: 'unsupported' } } }) });
    const invalidId = request({ id: pluginId, version: '2.0.0', declaration: mcp({ servers: { ['s'.repeat(256)]: server } }) });
    const install = (input: typeof next) => handleAddonRequest({ context, addons: binding.addons,
        request: { method: 'POST', path: '/api/addons/v1/install', body: input } });
    const enable = (input: { id: string }) => binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: input.id, enabled: true } });
    const roster = async () => value({ result: await binding.externalMcp.list({ context }) });
    const packages = world.pluginPackagesDir({ pluginId });
    try {
        const refused = { status: 400, body: { ok: false, error: { code: 'invalid_input', message: expect.stringContaining('mcp.json') } } };
        expect(await install(invalid)).toMatchObject(refused);
        expect(await install(invalidId)).toMatchObject(refused);
        await expect(fs.access(world.root)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await roster()).toEqual([]);
        expect(await repo.list({ context })).toEqual([]);

        // The catalog write is last in the SQL transaction, so this fails after the roster write.
        f.native.exec("CREATE TRIGGER refuse_v2 BEFORE INSERT ON addon_package WHEN json_extract(NEW.summary, '$.version') = '2.0.0' BEGIN SELECT RAISE(ABORT, 'fixture SQL fault'); END");
        expect(await install(next)).toMatchObject({ status: 503 });
        await expect(fs.access(packages)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await roster()).toEqual([]);
        expect(await repo.list({ context })).toEqual([]);
        expect(active.size).toBe(0);

        const old = value({ result: await binding.addons.install({ context, request: first }) });
        const enabled = value({ result: await enable({ id: old.id }) });
        const priorRoster = await roster();
        const priorPackages = await fs.readdir(packages);
        expect(priorRoster).toHaveLength(2);
        expect(active).toEqual(new Set(priorRoster.map(row => row.connectionId)));
        expect(await install(invalid)).toMatchObject(refused);
        expect(await repo.list({ context })).toEqual([enabled]);
        expect(await roster()).toEqual(priorRoster);
        expect(await install(next)).toMatchObject({ status: 503 });
        expect(await repo.list({ context })).toEqual([enabled]);
        expect(await roster()).toEqual(priorRoster);
        expect(active).toEqual(new Set(priorRoster.map(row => row.connectionId)));
        expect(await fs.readdir(packages)).toEqual(priorPackages);

        f.native.exec('DROP TRIGGER refuse_v2');
        failCompletionAudit = true;
        expect(await install(next)).toMatchObject({ status: 503, body: { error: { message: 'Add-on installed. Reconcile the completion audit.' } } });
        const updated = value({ result: await binding.addons.install({ context, request: next }) });
        expect(updated).toMatchObject({ version: '2.0.0', enabled: true });
        expect(await roster()).toMatchObject([{ connectionId: 'agent-plugin:fixture-agent:replacement', enabled: true }]);
        expect(active).toEqual(new Set(['agent-plugin:fixture-agent:replacement']));
        failCompletionAudit = false;

        const healthy = await binding.addons.install({ context, request: request({ id: 'healthy-agent', version: '1.0.0', declaration: mcp({ servers: { running: server } }) }) });
        const orphan = await binding.addons.install({ context, request: request({ id: 'orphan-agent', version: '1.0.0', declaration: mcp({ servers: { stray: server } }) }) });
        for (const addon of [updated, value({ result: healthy }), value({ result: orphan })]) value({ result: await enable({ id: addon.id }) });
        await repo.remove({ context, kind: 'agent-plugin', id: 'orphan-agent' });
        const directory = await binding.packageDirectory({ context, query: { kind: 'agent-plugin', id: updated.id } });
        const file = join(directory.rootDir, 'mcp.json');
        await fs.chmod(file, 0o600);
        await fs.writeFile(file, '{legacy malformed data');
        await fs.chmod(file, 0o444);
        value({ result: await restarted.start() });
        expect(await repo.list({ context })).toMatchObject([{ id: updated.id, revision: updated.revision, enabled: false }, { id: 'healthy-agent', enabled: true }]);
        expect(active).toEqual(new Set(['agent-plugin:healthy-agent:running']));
        expect((await roster()).map(row => [row.pluginId, row.enabled])).toEqual([
            ['fixture-agent', false], ['healthy-agent', true], ['orphan-agent', false],
        ]);
        expect(await fs.readFile(file, 'utf8')).toBe('{legacy malformed data');
        expect(await fs.readdir(world.pluginPackagesDir({ pluginId: 'orphan-agent' }))).toHaveLength(1);
        expect(f.events).toEqual(expect.arrayContaining([
            expect.objectContaining({ operation: 'addons.agent-plugin.restore', outcome: 'package_disabled' }),
            expect.objectContaining({ operation: 'addons.agent-plugin.restore', outcome: 'uncataloged_package' }),
        ]));
        expect(await restarted.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: updated.id, enabled: true } })).toMatchObject({ ok: false });
    } finally { await restarted.dispose(); await binding.dispose(); await f.dispose(); }
});

it('files a committed Agent Plugin update journal at startup before accepting another revision', async () => {
    const f = await fixture({});
    const restarted = bindServerAddons(f.dependencies);
    try {
        const installed = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'agent-plugin' }) } }) });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: installed.kind, id: installed.id, enabled: false } }) });
        const scopeId = createHash('sha256').update(JSON.stringify([context.scope.ownerId, context.scope.workspaceId])).digest('hex');
        const layout = createAgentPluginLayout({ root: join(f.root, 'addons', scopeId, 'agent-plugins') });
        const pluginRoot = layout.forWorkspace({ workspaceId: scopeId }).pluginRootDir({ pluginId: installed.id });
        const journalPath = join(pluginRoot, 'update-journal.json');
        const journal = { schemaVersion: 1, pluginId: installed.id, actor: 'fixture-owner', enabled: false,
            fromDigest: 'a'.repeat(64), toDigest: createHash('sha256').update(Buffer.from(installed.revision, 'hex')).digest('hex'),
            transactionId: 'fixture-interrupted-update', startedAt: '2026-10-27T00:00:00.000Z', state: 'committed' };
        await fs.writeFile(journalPath, JSON.stringify(journal));
        value({ result: await f.binding.dispose() });
        value({ result: await restarted.start() });
        // Mutation also settles committed journals in Jini: assert boot recovery before any upload.
        await expect(fs.readFile(journalPath)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(JSON.parse(await fs.readFile(join(pluginRoot, 'update-history', journal.transactionId + '.json'), 'utf8'))).toEqual(journal);
        expect(await restarted.addons.install({ context, request: { upload: upload({ kind: 'agent-plugin', spend: true, version: '1.1.0' }) } }))
            .toMatchObject({ ok: true, value: { id: installed.id, enabled: false } });
    } finally { await restarted.dispose(); await f.dispose(); }
});

it('failed catalog disable still closes real executable resources before returning', async () => {
    const f = await fixture({});
    try {
        const installed = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'plugin' }) } }) });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'plugin', id: installed.id, enabled: true } }) });
        f.native.exec("CREATE TRIGGER refuse_catalog_save BEFORE UPDATE ON addon_package BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
        expect(await f.binding.addons.setEnabled({ context, request: { kind: 'plugin', id: installed.id, enabled: false } })).toMatchObject({ ok: false, error: { retryable: false } });
        expect(f.binding.registry.list({})).toEqual([]);
    } finally { await f.dispose(); }
});


it('merges scoped conversion settings into live plugin metadata without disabling state on a corrupt override', async () => {
    const f = await fixture({}); const pluginId = 'fixture-agent';
    f.native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    const metadata = { version: 1, provides: ['model'], enabled: true, capabilities: {},
        conversionSettings: { fields: [{ name: 'target', label: 'Target', kind: 'string', format: 'decimal-id' }] },
        modelProvider: { protocol: 'openai', endpoint: 'https://models.example.test', label: 'Fixture', models: [{ id: 'fixture', label: 'Fixture', efforts: [] }] } };
    try {
        await writeBundledFixture({ root: f.root, files: { 'plugin.json': JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',  name: pluginId, version: '1.0.0', description: 'Fixture', extensions: { 'io.github.ainsep.openmarketing': metadata } }) } });
        value({ result: await f.binding.start() });
        const write = f.native.prepare('INSERT INTO om_owner_settings VALUES (?,?,?,?) ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=excluded.value_json');
        write.run(context.scope.ownerId, context.scope.workspaceId, 'conversion-settings.' + pluginId, JSON.stringify({ target: '123' }));
        expect(await f.binding.agentPluginState({ context, pluginId })).toMatchObject({ enabled: true, metadata: { ...metadata, conversionConfiguration: { target: '123' } } });
        for (const values of [{ unexpected: '123' }, { target: '-1' }, 'corrupt-shape']) {
            write.run(context.scope.ownerId, context.scope.workspaceId, 'conversion-settings.' + pluginId, JSON.stringify(values));
            const state = await f.binding.agentPluginState({ context, pluginId });
            expect(state).not.toBeNull(); expect(state!.metadata).toEqual(metadata);
        }
        write.run(context.scope.ownerId, context.scope.workspaceId, 'conversion-settings.' + pluginId, '{}');
        expect(await f.binding.agentPluginState({ context, pluginId })).toMatchObject({ metadata: { conversionConfiguration: {} } });
    } finally { await f.dispose(); }
});

it('package inspection rejects traversal and non-owner callers before directory resolution', async () => {
    const f = await fixture({}); let resolutions = 0;
    const addons = { ...f.binding.addons, packageFiles: createPackageInspection({ realpath: fs.realpath, readFiles: readPluginPackageFiles, async packageDirectory() { resolutions++; return { rootDir: f.root, containerDir: f.root }; } }) };
    try {
        for (const id of ['../outside', '%2e%2e%2foutside', '%252e%252e', '/absolute', '..', 'a/../../b', 'a\\b']) {
            expect((await handleAddonRequest({ context, addons, request: { method: 'GET', path: '/api/addons/v1/package-files', query: { kind: 'plugin', id } } })).status).toBe(400);
        }
        expect((await handleAddonRequest({ context: { ...context, principal: { kind: 'service', serviceId: 'fixture' } }, addons,
            request: { method: 'GET', path: '/api/addons/v1/package-files', query: { kind: 'plugin', id: 'fixture' } } })).status).toBe(403);
        expect(resolutions).toBe(0);
    } finally { await f.dispose(); }
});

it('package inspection lists ordinary files, flags secret-shaped content and hides escaping symlinks and junk', async () => {
    const f = await fixture({});
    try {
        const rootDir = join(f.root, 'inspection'); await fs.mkdir(rootDir);
        await fs.writeFile(join(rootDir, 'README.md'), 'Safe package text');
        await fs.writeFile(join(rootDir, 'oauth.json'), '{"authorizationUrl":"https://example.test/authorize","scopes":["read"]}');
        await fs.writeFile(join(rootDir, '.gitkeep'), '');
        await fs.mkdir(join(rootDir, 'src')); await fs.mkdir(join(rootDir, 'node_modules')); await fs.mkdir(join(rootDir, '.git'));
        await fs.writeFile(join(rootDir, 'src', 'token-access.ts'), 'export const readToken = (input: { token: string }) => input.token;');
        await fs.writeFile(join(rootDir, 'node_modules', 'junk.js'), 'junk-sentinel');
        await fs.writeFile(join(rootDir, '.git', 'HEAD'), 'junk-sentinel');
        await fs.writeFile(join(rootDir, 'keys.txt'), '-----BEGIN RSA PRIVATE KEY-----\nprivate-sentinel\n-----END RSA PRIVATE KEY-----');
        await fs.writeFile(join(rootDir, 'image.bin'), Uint8Array.from([0, 255]));
        await fs.writeFile(join(rootDir, 'large.txt'), 'x'.repeat(262145));
        await fs.writeFile(join(f.root, 'outside.txt'), 'outside-sentinel');
        await fs.symlink(join(f.root, 'outside.txt'), join(rootDir, 'escape.txt'));
        const addons = { ...f.binding.addons, packageFiles: createPackageInspection({ realpath: fs.realpath, readFiles: readPluginPackageFiles, async packageDirectory() { return { rootDir, containerDir: f.root }; } }) };
        const result = await handleAddonRequest({ context, addons, request: { method: 'GET', path: '/api/addons/v1/package-files', query: { kind: 'plugin', id: 'fixture' } } });
        expect(result.status).toBe(200); expect(result.headers).toMatchObject({ 'cache-control': 'no-store' });
        expect(result.body).toMatchObject({ ok: true, value: { files: expect.arrayContaining([
            { relativePath: 'README.md', sizeBytes: 17, content: 'Safe package text', omitted: null },
            { relativePath: 'image.bin', sizeBytes: 2, content: null, omitted: 'binary' },
            { relativePath: 'large.txt', sizeBytes: 262145, content: null, omitted: 'too-large' },
            expect.objectContaining({ relativePath: 'oauth.json', omitted: null, content: expect.stringContaining('scopes') }),
            expect.objectContaining({ relativePath: 'src/token-access.ts', omitted: null, content: expect.stringContaining('readToken') }),
            expect.objectContaining({ relativePath: '.gitkeep' }),
            expect.objectContaining({ relativePath: 'keys.txt', content: null, omitted: 'secret' }),
        ]), secretFile: 'keys.txt' } });
        expect(JSON.stringify(result.body)).not.toMatch(/private-sentinel|outside-sentinel|junk-sentinel|escape.txt|node_modules|\.git\/HEAD/);
        const escaped = { ...addons, packageFiles: createPackageInspection({ realpath: fs.realpath, readFiles: readPluginPackageFiles, async packageDirectory() { return { rootDir: f.root, containerDir: rootDir }; } }) };
        expect((await handleAddonRequest({ context, addons: escaped, request: { method: 'GET', path: '/api/addons/v1/package-files', query: { kind: 'plugin', id: 'fixture' } } })).status).toBe(503);
    } finally { await f.dispose(); }
});

it('seeds a declared registry package unchanged and retains activation on restart', async () => {
    const f = await fixture({});
    const dependencies = { ...f.dependencies, yamlReader: { read: ({ yaml }: { yaml: string }) => readAddonYaml({ yaml }) } };
    let binding = bindServerAddons(dependencies);
    const upstream = new URL('../node_modules/@jini-ai/agent-plugins/higgsfield-media/', import.meta.url);
    try {
        const source = join(f.root, 'content/agent-plugins/higgsfield-media');
        await fs.mkdir(source);
        await fs.copyFile(new URL('../../../content/agent-plugins/higgsfield-media/package-source.json', import.meta.url), join(source, 'package-source.json'));
        await fs.mkdir(join(f.root, 'content/agent-plugin-overlays'), { recursive: true });
        await fs.copyFile(new URL('../../../content/agent-plugin-overlays/higgsfield-media.json', import.meta.url), join(f.root, 'content/agent-plugin-overlays/higgsfield-media.json'));
        value({ result: await binding.start() });
        const row = value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items.find(item => item.id === 'higgsfield-media')!;
        const upstream = new URL('../node_modules/@jini-ai/agent-plugins/higgsfield-media/', import.meta.url);
        const manifest = JSON.parse(await fs.readFile(new URL('plugin.json', upstream), 'utf8'));
        expect(row).toMatchObject({ name: row.id, enabled: true, builtIn: true, version: manifest.version, hasCredentialCards: true });
        expect(Object.keys(row.skillDescriptions ?? {}).sort()).toEqual([...row.skills ?? []].sort());
        const cards = value({ result: await binding.readCredentialCards({ context, pluginId: row.id }) });
        expect(cards.credentialCards[0]).toMatchObject({ title: 'Connect Higgsfield', saveKind: 'oauth', pluginId: row.id });
        expect(JSON.parse(value({ result: await binding.readOAuthMetadata({ context, pluginId: row.id }) })!)).toMatchObject({ provider: { clientAuth: 'none', usesPkce: true } });
        const state = await binding.agentPluginState({ context, pluginId: row.id });
        expect(state).toMatchObject({ enabled: true, capabilities: [], metadata: { servers: { higgsfield: { riskHints: {
            generate_image: ['write', 'generation'], jobs_wait: ['read'], reveal_generation: ['write'], generate_video: ['write', 'generation'] } } } } });
        const directory = await binding.packageDirectory({ context, query: { kind: 'agent-plugin', id: row.id } });
        for (const path of ['plugin.json', 'mcp.json', 'skills/higgsfield-media/SKILL.md', 'skills/higgsfield-media/references/failure-modes.md']) {
            expect(await fs.readFile(join(directory.rootDir, path))).toEqual(await fs.readFile(new URL(path, upstream)));
        }
        const described = value({ result: await binding.addons.describe({ context, kind: 'agent-plugin', id: row.id, revision: row.revision, skill: 'higgsfield-media' }) });
        expect(described.instructions).toContain('OM host guidance:');
        const connections = value({ result: await binding.externalMcp.list({ context, pluginId: row.id }) });
        expect(connections.map(connection => connection.connectionId)).toEqual(['agent-plugin:higgsfield-media:higgsfield']);
        expect(f.sessionEvents.filter(event => event.startsWith('reload:agent-plugin:higgsfield-media:'))).toEqual([
            'reload:agent-plugin:higgsfield-media:higgsfield',
        ]);
        value({ result: await binding.dispose() });
        binding = bindServerAddons(dependencies);
        value({ result: await binding.start() });
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([{ ...row, enabled: true }]);
    } finally { await binding.dispose(); await f.dispose(); }
});

it.each([
    ['calendar', ['rpc.mjs', 'providers/remote/tools.mjs', 'providers/remote/availability.mjs',
        'providers/remote/events.mjs', 'providers/remote/http.mjs', 'providers/remote/time.mjs',
        'lib/timing.mjs', 'lib/validate.mjs']],
    ['higgsfield-media', ['server.mjs', 'rpc.mjs', 'http-session.mjs']],
] as const)('replaces an older bundled %s snapshot with all its stdio files', async (pluginId, runtimeFiles) => {
    const f = await fixture({});
    const upstream = new URL('../node_modules/@jini-ai/agent-plugins/' + pluginId + '/', import.meta.url);
    const source = new URL('../../../content/agent-plugins/' + pluginId + '/package-source.json', import.meta.url);
    const dependencies = { ...f.dependencies, yamlReader: { read: readAddonYaml } };
    const reload = vi.spyOn(dependencies.sessions, 'reload');
    let binding = bindServerAddons(dependencies);
    try {
        const declaration = JSON.parse(await fs.readFile(source, 'utf8'));
        const { runtimePaths: _runtimePaths, includeMcp: _includeMcp, ...older } = declaration;
        const sourcePath = 'content/agent-plugins/' + pluginId + '/package-source.json';
        await writeBundledFixture({ root: f.root, pluginId, files: { 'package-source.json': JSON.stringify(older) } });
        value({ result: await binding.start() });
        const query = { kind: 'agent-plugin' as const, id: pluginId };
        const previous = await binding.packageDirectory({ context, query });
        expect(await fs.readFile(join(previous.rootDir, 'mcp.json'))).toEqual(await fs.readFile(new URL('mcp.json', upstream)));
        await expect(fs.access(join(previous.rootDir, runtimeFiles[0]))).rejects.toMatchObject({ code: 'ENOENT' });
        value({ result: await binding.dispose() });

        await fs.writeFile(join(f.root, sourcePath), JSON.stringify(declaration));
        binding = bindServerAddons(dependencies);
        value({ result: await binding.start() });
        const current = await binding.packageDirectory({ context, query });
        const launch = reload.mock.calls.findLast(([{ connection }]) => connection.server.type === 'stdio')?.[0].connection.server;
        if (declaration.includeMcp === false) {
            await expect(fs.access(join(current.rootDir, 'mcp.json'))).rejects.toMatchObject({ code: 'ENOENT' });
            expect(value({ result: await binding.externalMcp.list({ context, pluginId }) })).toEqual([]);
            expect(await binding.findTrustedPage({ context, pluginId })).toMatchObject({ pluginId });
        } else expect(launch).toMatchObject({ args: [join(current.rootDir, runtimeFiles[0])],
            env: { JINI_PLUGIN_MCP_MODULE: expect.stringMatching(/^file:/) } });
        for (const path of ['plugin.json', ...(declaration.includeMcp === false ? [] : ['mcp.json']), ...runtimeFiles]) {
            expect(await fs.readFile(join(current.rootDir, path))).toEqual(await fs.readFile(new URL(path, upstream)));
        }
    } finally { await binding.dispose(); await f.dispose(); }
});

it('trusts the bundled Calendar page without admitting an Open Marketing backend', async () => {
    const f = await fixture({});
    const binding = bindServerAddons({ ...f.dependencies, yamlReader: { read: readAddonYaml } });
    const pluginId = 'calendar';
    try {
        const source = new URL('../../../content/agent-plugins/calendar/package-source.json', import.meta.url);
        await writeBundledFixture({ root: f.root, pluginId, files: { 'package-source.json': await fs.readFile(source) } });
        value({ result: await binding.start() });
        const catalog = async () => value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items;
        expect(await catalog()).toMatchObject([{ id: pluginId, enabled: true }]);
        expect(value({ result: await binding.externalMcp.list({ context, pluginId }) })).toEqual([]);
        expect(await binding.findTrustedPage({ context, pluginId })).toMatchObject({ pluginId });
        // Page files are asked for together; they share one integrity check, so they get the same verdict.
        const [first, second] = await Promise.all([binding.findTrustedPage({ context, pluginId }), binding.findTrustedPage({ context, pluginId })]);
        expect(second).toBe(first);
        expect(await binding.agentPluginState({ context, pluginId })).toMatchObject({
            enabled: true, bundled: true, capabilities: [], metadata: {},
        });
        value({ result: await binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: pluginId, enabled: false } }) });
        expect(await catalog()).toMatchObject([{ id: pluginId, enabled: false }]);
    } finally { await binding.dispose(); await f.dispose(); }
});

// The page declares its own files; a hand-kept bundle list that misses one leaves the whole page unable to load.
it.each(['calendar', 'office', 'scheduler', 'spreadsheets'] as const)('serves every file the bundled %s page declares', async pluginId => {
    const f = await fixture({});
    const binding = bindServerAddons({ ...f.dependencies, yamlReader: { read: readAddonYaml } });
    try {
        const source = new URL('../../../content/agent-plugins/' + pluginId + '/package-source.json', import.meta.url);
        await writeBundledFixture({ root: f.root, pluginId, files: { 'package-source.json': await fs.readFile(source) } });
        value({ result: await binding.start() });
        const view = createPluginPage({ entryPath: 'ui/' + pluginId + '.html', assetPrefix: '', reader: {
            findVerdict: input => binding.findTrustedPage({ context: input.context, pluginId }),
            readFragment: readAgentPluginHtmlFragment as PluginPageReader['readFragment'],
            readAsset: readAgentPluginAsset as PluginPageReader['readAsset'],
        } });
        const page = await view.page({ context });
        expect(page?.assets.length).toBeGreaterThan(0);
        for (const path of page?.assets ?? []) {
            await expect(view.asset({ context, path }), path).resolves.toBeDefined();
        }
    } finally { await binding.dispose(); await f.dispose(); }
});

it('loads bundled mailbox skills and waits for a scoped credential transport before offering mailbox calls', async () => {
    const f = await fixture({});
    const binding = bindServerAddons({ ...f.dependencies, yamlReader: { read: readAddonYaml } });
    const pluginId = 'gmail';
    try {
        const source = new URL('../../../content/agent-plugins/gmail/package-source.json', import.meta.url);
        await writeBundledFixture({ root: f.root, pluginId, files: { 'package-source.json': await fs.readFile(source) } });
        value({ result: await binding.start() });
        const [plugin] = value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items;
        expect(plugin).toMatchObject({ id: pluginId, enabled: true, builtIn: true, skills: ['draft-reply', 'inbox-triage'] });
        const draft = value({ result: await binding.addons.describe({ context, kind: 'agent-plugin', id: pluginId,
            revision: plugin.revision, skill: 'draft-reply' }) });
        expect(draft.instructions).toContain('the host approves the');
        expect(value({ result: await binding.externalMcp.list({ context, pluginId }) })).toEqual([]);
        expect(value({ result: await binding.readOAuthMetadata({ context, pluginId }) })).toBeNull();
    } finally { await binding.dispose(); await f.dispose(); }
});

it('keeps a trusted page verdict across requests until the package is switched off or on', async () => {
    const f = await fixture({});
    const binding = bindServerAddons({ ...f.dependencies, yamlReader: { read: readAddonYaml } });
    const pluginId = 'calendar';
    const trustedPage = () => binding.findTrustedPage({ context, pluginId });
    try {
        const source = new URL('../../../content/agent-plugins/calendar/package-source.json', import.meta.url);
        await writeBundledFixture({ root: f.root, pluginId, files: { 'package-source.json': await fs.readFile(source) } });
        value({ result: await binding.start() });
        const first = await trustedPage();
        expect(first).toMatchObject({ pluginId });
        // One page asks once per file and command, one after another. A new object means a new walk.
        expect(await trustedPage()).toBe(first);
        value({ result: await binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: pluginId, enabled: false } }) });
        expect(await trustedPage()).toBeUndefined();
        value({ result: await binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: pluginId, enabled: true } }) });
        const again = await trustedPage();
        expect(again).toMatchObject({ pluginId });
        expect(again).not.toBe(first);
    } finally { await binding.dispose(); await f.dispose(); }
});

/** A switched-on bundled fixture; a new version is a new installed revision. */
function shippedFixture(required: { name: string; version: string }): Record<string, string> {
    const files = agentFiles({ version: required.version });
    const manifest = JSON.parse(files['plugin.json']!);
    manifest.name = required.name;
    manifest.extensions['io.github.ainsep.openmarketing'].enabled = true;
    return { ...files, 'plugin.json': JSON.stringify(manifest) };
}

it('boots and checks a page from shipped revisions without reading superseded or other packages', async () => {
    const f = await fixture({});
    const filesystem = { ...f.dependencies.effects.filesystem };
    const readFile = vi.spyOn(filesystem, 'readFile');
    // Jini keeps an unchanged package's index, so a later check only stats its manifest.
    const stat = vi.spyOn(filesystem, 'stat');
    const phases = createBootPhases({});
    const dependencies = { ...f.dependencies, effects: { ...f.dependencies.effects, filesystem } };
    const restarted = bindServerAddons({ ...dependencies, timeStep: phases.step });
    const pluginId = 'fixture-agent';
    const otherId = 'fixture-other';
    try {
        await writeBundledFixture({ root: f.root, files: shippedFixture({ name: pluginId, version: '1.0.0' }) });
        await writeBundledFixture({ root: f.root, pluginId: otherId, files: shippedFixture({ name: otherId, version: '1.0.0' }) });
        value({ result: await f.binding.start() });
        const repo = createSqlAddonRepository({ db: f.db });
        const revision = async () => (await repo.list({ context })).find(row => row.id === pluginId)!.revision;
        const superseded = await revision();
        await writeBundledFixture({ root: f.root, files: shippedFixture({ name: pluginId, version: '1.1.0' }) });
        value({ result: await restarted.start() });
        const shipped = await revision();
        expect(shipped).not.toBe(superseded);
        expect(phases.steps().find(step => step.name === 'add-ons: installed package read')?.counts).toEqual({ 'om.addons.revisions': 2 });
        readFile.mockClear();
        stat.mockClear();
        expect(await restarted.findTrustedPage({ context, pluginId })).toMatchObject({ pluginId });
        const read = [...readFile.mock.calls, ...stat.mock.calls].map(([path]) => String(path));
        expect(read.some(path => path.endsWith(join(shipped, 'plugin.json')))).toBe(true);
        expect(read.some(path => path.includes(superseded) || path.includes(join(otherId, 'package')))).toBe(false);
        // Checks of two plugins that run together each get their own package.
        value({ result: await restarted.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: otherId, enabled: true } }) });
        const pages = await Promise.all([pluginId, otherId].map(id => restarted.findTrustedPage({ context, pluginId: id })));
        expect(pages).toMatchObject([{ pluginId }, { pluginId: otherId }]);
    } finally { readFile.mockRestore(); stat.mockRestore(); await restarted.dispose(); await f.dispose(); }
});

it('restores a catalog revision that is not the recorded shipped copy instead of switching it off', async () => {
    const f = await fixture({});
    const restarted = bindServerAddons(f.dependencies);
    try {
        const source = await writeBundledFixture({ root: f.root, files: shippedFixture({ name: 'fixture-agent', version: '1.0.0' }) });
        value({ result: await f.binding.start() });
        const repo = createSqlAddonRepository({ db: f.db });
        const [older] = await repo.list({ context });
        await writeBundledFixture({ root: f.root, files: shippedFixture({ name: 'fixture-agent', version: '1.1.0' }) });
        value({ result: await bindServerAddons(f.dependencies).start() });
        // No longer shipped: the digest record still names 1.1.0, while the catalog row records 1.0.0.
        await fs.rm(source, { recursive: true });
        await repo.save({ context, addon: older! });
        value({ result: await restarted.start() });
        expect((await repo.list({ context }))[0]).toMatchObject({ enabled: true, revision: older!.revision });
    } finally { await restarted.dispose(); await f.dispose(); }
});

it('copies a declared package page folder and trusts it only while the bundled plugin is switched on', async () => {
    const f = await fixture({});
    const dependencies = { ...f.dependencies, yamlReader: { read: ({ yaml }: { yaml: string }) => readAddonYaml({ yaml }) } };
    const binding = bindServerAddons(dependencies);
    const upstream = new URL('../node_modules/@jini-ai/agent-plugins/google-workspace/', import.meta.url);
    try {
        const source = join(f.root, 'content/agent-plugins/google-workspace');
        await fs.mkdir(source, { recursive: true });
        await fs.writeFile(join(source, 'package-source.json'), JSON.stringify({ registryPackage: '@jini-ai/agent-plugins/google-workspace', pages: ['ui'] }));
        value({ result: await binding.start() });
        const directory = await binding.packageDirectory({ context, query: { kind: 'agent-plugin', id: 'google-workspace' } });
        const pages = (await fs.readdir(new URL('ui/', upstream))).filter(name => !name.startsWith('.'));
        expect(pages.length).toBeGreaterThan(0);
        for (const name of pages) expect(await fs.readFile(join(directory.rootDir, 'ui', name))).toEqual(await fs.readFile(new URL('ui/' + name, upstream)));
        const trusted = await binding.findTrustedPage({ context, pluginId: 'google-workspace' });
        expect(trusted).toMatchObject({ pluginId: 'google-workspace', packageRoot: directory.rootDir });
        expect(await binding.findTrustedPage({ context, pluginId: 'higgsfield-media' })).toBeUndefined();
        await expect(binding.findTrustedPage({ context: { ...context, scope: { ...context.scope, workspaceId: 'elsewhere' } }, pluginId: 'google-workspace' })).rejects.toThrow('Add-on scope mismatch');
        value({ result: await binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: 'google-workspace', enabled: false } }) });
        expect(await binding.findTrustedPage({ context, pluginId: 'google-workspace' })).toBeUndefined();
    } finally { await binding.dispose(); await f.dispose(); }
});

it.each([['dependency folder', 'node_modules'], ['parent escape', '../outside'], ['absolute path', '/etc']] as const)('rejects a package source page path: %s', async (_issue, page) => {
    const f = await fixture({});
    try {
        await writeBundledFixture({ root: f.root, files: { 'package-source.json': JSON.stringify({ registryPackage: '@jini-ai/agent-plugins/higgsfield-media', pages: [page] }) } });
        await fs.rename(join(f.root, 'content/agent-plugins/fixture-agent'), join(f.root, 'content/agent-plugins/higgsfield-media'));
        expect(await f.binding.start()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { await f.dispose(); }
});

it.each(['ambiguous', 'mismatched', 'unknown key', 'oversized'] as const)('rejects invalid package source declarations: %s', async issue => {
    const f = await fixture({});
    try {
        const registryPackage = '@jini-ai/agent-plugins/higgsfield-media';
        const declaration = JSON.stringify(issue === 'unknown key' ? { registryPackage, extra: true } : { registryPackage });
        const files = { 'package-source.json': issue === 'oversized' ? declaration.padEnd(1025) : declaration };
        await writeBundledFixture({ root: f.root, files: issue === 'ambiguous' ? { ...agentFiles({}), ...files } : files });
        if (issue === 'unknown key' || issue === 'oversized') {
            await fs.rename(join(f.root, 'content/agent-plugins/fixture-agent'), join(f.root, 'content/agent-plugins/higgsfield-media'));
        }
        expect(await f.binding.start()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        expect(value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { await f.dispose(); }
});

it('serves a declared bundled package display name and keeps the owner activation on reseed', async () => {
    const f = await fixture({});
    try {
        const files = agentFiles({});
        await writeBundledFixture({ root: f.root, files });
        value({ result: await f.binding.start() });
        const [row] = value({ result: await f.binding.addons.list({ context, query: { limit: 100 } }) }).items;
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: row.id, enabled: true } }) });
        const manifest = JSON.parse(files['plugin.json']);
        manifest.extensions['io.github.ainsep.openmarketing'].displayName = 'Fixture API tools';
        await writeBundledFixture({ root: f.root, files: { ...files, 'plugin.json': JSON.stringify(manifest) } });
        value({ result: await f.binding.start() });
        const listed = await handleAddonRequest({ context, addons: f.binding.addons, request: { method: 'GET', path: '/api/addons/v1/packages', query: {} } });
        expect(listed.status).toBe(200);
        expect(listed.body).toMatchObject({ ok: true, value: { items: [{ id: row.id, enabled: true, name: 'Fixture API tools' }] } });
    } finally { await f.dispose(); }
});

it('refuses a truncated archive entry without publishing a package and allows a complete retry', async () => {
    const f = await fixture({});
    const read = vi.fn(async function* () { yield Buffer.from('data'); })
        .mockImplementationOnce(async function* () { yield Buffer.from('dat'); });
    const archive = stubArchive({ entries: [{ kind: 'file', path: 'references/payload.txt', size: 4, read }] });
    const binding = bindServerAddons({ ...f.dependencies, effects: { ...f.dependencies.effects, archiveReader: archive.reader } });
    const install = { context, request: { upload: { kind: 'zip' as const, base64: 'AAAA' } } };
    try {
        expect(await binding.addons.install(install)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(archive.closed()).toBe(true);
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        expect(value({ result: await binding.addons.install(install) })).toMatchObject({ kind: 'skill', enabled: true });
    } finally { await binding.dispose(); await f.dispose(); }
});

it('cancels a ZIP being read, closes its reader and leaves no install behind', async () => {
    const f = await fixture({});
    const abort = new AbortController();
    const archive = stubArchive({ entries: [{ kind: 'file', path: 'payload.bin', size: 4, async *read() {
        yield Buffer.from('da');
        abort.abort();
        yield Buffer.from('ta');
    } }] });
    const binding = bindServerAddons({ ...f.dependencies, effects: { ...f.dependencies.effects, archiveReader: archive.reader } });
    try {
        const install = { context, request: { upload: { kind: 'zip' as const, base64: 'AAAA' } } };
        expect(await binding.addons.install(install, { signal: abort.signal })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
        expect(archive.closed()).toBe(true);
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { await binding.dispose(); await f.dispose(); }
});

it('cancels a ZIP after the final chunk even when it matches an installed revision', async () => {
    const f = await fixture({});
    const abort = new AbortController();
    const archive = stubArchive({ entries: [{ kind: 'file', path: 'references/payload.txt', size: 4, async *read() {
        yield Buffer.from('data');
        abort.abort();
    } }] });
    const binding = bindServerAddons({ ...f.dependencies, effects: { ...f.dependencies.effects, archiveReader: archive.reader } });
    try {
        const upload = filesUpload({ files: { 'SKILL.md': markdown, 'references/payload.txt': 'data' } });
        const installed = value({ result: await binding.addons.install({ context, request: { upload } }) });
        const request = { upload: { kind: 'zip' as const, base64: 'AAAA' } };
        expect(await binding.addons.install({ context, request }, { signal: abort.signal }))
            .toMatchObject({ ok: false, error: { code: 'cancelled' } });
        expect(archive.closed()).toBe(true);
        expect(value({ result: await binding.addons.list({ context, query: { limit: 100 } }) }).items).toEqual([installed]);
    } finally { await binding.dispose(); await f.dispose(); }
});

it('restarts an unchanged enabled Agent Plugin without switching it on again', async () => {
    const f = await fixture({});
    const restarted = bindServerAddons(f.dependencies);
    try {
        const addon = value({ result: await f.binding.addons.install({ context, request: { upload: upload({ kind: 'agent-plugin' }) } }) });
        value({ result: await f.binding.addons.setEnabled({ context, request: { kind: addon.kind, id: addon.id, enabled: true } }) });
        const root = join(f.root, 'addons');
        const path = join(root, (await fs.readdir(root, { recursive: true })).find(name => name.endsWith('/activations.json'))!);
        const before = await fs.readFile(path, 'utf8');
        value({ result: await restarted.start() });
        expect(await fs.readFile(path, 'utf8')).toBe(before);
        expect(value({ result: await restarted.addons.list({ context, query: { limit: 100 } }) }).items[0]).toMatchObject({ enabled: true });
    } finally { await restarted.dispose(); await f.dispose(); }
});

it('reports package revision lookup faults once and skips expected digest misses', async () => {
    const f = await fixture({});
    const operation = 'addons.catalog.package-revision';
    try {
        await writeBundledFixture({ root: f.root, files: agentFiles({}) });
        value({ result: await f.binding.start() });
        const snapshot = await bundledSnapshot({ root: f.root });
        const other = createHash('sha256').update(Buffer.from(basename(snapshot), 'hex')).digest('hex');
        const read = () => f.binding.readCredentialCards({ context, pluginId: 'fixture-agent' });
        const reports = () => f.events.filter(event => (event as { operation: string }).operation === operation);
        f.events.length = 0;
        expect(await read()).toMatchObject({ ok: true });
        expect(reports()).toHaveLength(0);

        const filesystem = { ...f.dependencies.effects.filesystem };
        vi.spyOn(filesystem, 'lstat').mockImplementation((path, options) => {
            if (basename(String(path)) === other) return Promise.reject(Object.assign(new Error('Fixture I/O fault'), { code: 'EIO' }));
            return f.dependencies.effects.filesystem.lstat(path, options);
        });
        const faulty = bindServerAddons({ ...f.dependencies, effects: { ...f.dependencies.effects, filesystem } });
        try {
            expect(await faulty.readCredentialCards({ context, pluginId: 'fixture-agent' })).toMatchObject({ ok: true });
            expect(reports()).toEqual([expect.objectContaining({ vendorMessage: 'Error EIO' })]);
        } finally { await faulty.dispose(); }

        f.events.length = 0;
        await removeStateRoot({ path: snapshot });
        expect(await read()).toMatchObject({ ok: false });
        expect(reports()).toEqual([expect.objectContaining({ vendorMessage: 'Error ENOENT' })]);
    } finally { await f.dispose(); }
});

for (const engine of [undefined, 'duckdb'] as const) it('launches bundled spreadsheet SQL with ' + (engine ?? 'default SQLite'), async () => {
    const f = await fixture({});
    const reload = vi.spyOn(f.dependencies.sessions, 'reload');
    const binding = bindServerAddons({ ...f.dependencies, spreadsheetSqlEngine: engine, yamlReader: { read: readAddonYaml } });
    try {
        const source = new URL('../../../content/agent-plugins/spreadsheets/package-source.json', import.meta.url);
        await writeBundledFixture({ root: f.root, pluginId: 'spreadsheets', files: { 'package-source.json': await fs.readFile(source) } });
        value({ result: await binding.start() });
        const launch = reload.mock.calls.find(([{ connection }]) => connection.server.type === 'stdio')?.[0].connection.server;
        expect(launch).toMatchObject({ type: 'stdio', env: { JINI_PLUGIN_MCP_MODULE: expect.stringMatching(/^file:/) } });
        expect(launch?.type === 'stdio' && launch.env?.SPREADSHEET_SQL_ENGINE).toBe(engine);
    } finally { await binding.dispose(); await f.dispose(); }
});
