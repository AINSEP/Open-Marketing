import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { META_TOOLS, scriptedCall } from '@jini-ai/mcp';
import { assertCommandSurface, createCommandSurfaceFixture } from '@jini-ai/mcp/testing';
import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import type { OmToolDefinition } from '../src/om-tools.js';
import { bootServer } from '../src/composition/index.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { removeStateRoot } from './state-root.js';
import { bindOmCommandSurface, createOmCommandBinding, type SurfaceCommand } from '../src/composition/om-command-surface.js';

const callContext: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'agent', runId: 'run', agentInstanceId: 'agent' },
    runId: 'run', correlationId: 'correlation', traceId: 'trace',
};
const context = { callContext, operationId: 'trusted-operation', visible: new Map<string, string>() as ReadonlyMap<string, string> };

it('runs Jini conformance through the OM surface with the original context and host operation ID', async () => {
    const fixture = createCommandSurfaceFixture({ context });
    const surface = bindOmCommandSurface(fixture.host);
    await assertCommandSurface(surface, { fixture });
    expect(fixture.dispatches.length).toBeGreaterThan(0);
    for (const call of fixture.dispatches) {
        expect(call.context.callContext).toBe(callContext);
        expect(call.context.operationId).toBe('trusted-operation');
        expect(call.operationId).toBeUndefined();
    }
});

it('rejects an unavailable later plugin with a readable reason and never dispatches', async () => {
    let revision = 0;
    let dispatches = 0;
    const surface = bindOmCommandSurface({
        commands: { revision: () => revision, list: () => revision ? [{
            id: 'plugin_lookup', description: 'Read a plugin record', readOnly: true,
            input: { type: 'object', properties: { recordId: { type: 'string' } }, required: ['recordId'] },
        }] : [] },
        dispatch() { dispatches++; },
    });
    revision++;
    const described = await surface.call({ name: META_TOOLS.describe, input: { id: 'plugin_lookup' } }, { context });
    expect(JSON.stringify(described)).toMatch(/unavailable.*example/i);
    const executed = await surface.call(scriptedCall('plugin_lookup', { recordId: 'record' }), { context });
    expect(executed.isError).toBe(true);
    expect(JSON.stringify(executed)).toMatch(/unavailable.*example/i);
    expect(dispatches).toBe(0);
});


it('rejects shapes and revoked commands before calling OM and binds the original host operation', async () => {
    let allowed = true;
    let exists = true;
    const dispatches: Parameters<Parameters<typeof createOmCommandBinding>[0]['dispatch']>[0][] = [];
    const definition: OmToolDefinition = { name: 'fixture_write', description: 'Save a record', capability: 'Save a record',
        effects: ['write'], policy: 'write' as const, revision: 'first', bindOperationId: true as const,
        inputSchema: { type: 'object', properties: { operationId: { type: 'string' }, value: { type: 'number' } },
            required: ['operationId', 'value'], additionalProperties: false },
        parse: () => ({ ok: true as const, value: undefined }),
        invoke: async () => ({ ok: true as const, value: undefined }),
    };
    const binding = createOmCommandBinding({
        async catalog() { return { ok: true, value: exists ? [definition] : [] }; },
        admitted: () => allowed ? { ok: true, value: undefined } :
            { ok: false, error: { code: 'forbidden', message: 'Revoked', retryable: false } },
        async dispatch(input) {
            dispatches.push(input);
            return { ok: true, value: { status: 'completed', output: { ok: false } } };
        },
    });
    const host = { callContext, operationId: context.operationId };
    expect(await binding.call({ ...host, name: META_TOOLS.execute, input: {} })).toMatchObject({
        isError: true, structuredContent: { failureStage: 'invalid_envelope' },
    });
    expect(await binding.call({ ...host, ...scriptedCall(definition.name, { value: 'wrong' }) })).toMatchObject({
        isError: true, structuredContent: { stage: 'invalid_command_arguments' },
    });
    expect(await binding.call({ ...host, ...scriptedCall(definition.name, { value: 2, operationId: 'forged' }) }))
        .toMatchObject({ isError: true });
    allowed = false;
    const request = scriptedCall(definition.name, { value: 2 });
    for (const call of [request, { name: META_TOOLS.describe, input: { id: definition.name } }]) {
        expect(await binding.call({ ...host, ...call })).toMatchObject({ isError: true });
    }
    const deniedSearch = await binding.call({ ...host, name: META_TOOLS.search, input: { query: definition.name } });
    expect(JSON.stringify(deniedSearch)).not.toContain(definition.name);
    expect(dispatches).toEqual([]);
    allowed = true;
    const reply = await binding.call({ ...host, ...request });
    expect(reply.isError).not.toBe(true);
    expect(dispatches[0].context).toBe(callContext);
    expect(dispatches[0].call).toEqual({ name: definition.name, operationId: host.operationId, input: { value: 2, operationId: host.operationId } });
    exists = false;
    expect(await binding.call({ ...host, ...request })).toMatchObject({ isError: true });
    expect(dispatches).toHaveLength(1);
});

it('inspects the complete boot registry, including bundled plug-ins, without dispatch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'om-command-registry-'));
    const studioRoot = join(root, 'studio');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    await mkdir(studioRoot);
    await writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Registry test</title>');
    const native = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    let registered: SurfaceCommand[] = [];
    let schemaOmitted: string[] = [];
    const io: typeof native = { ...native, async catalogEvidence(evidence) {
        registered = evidence.commands; schemaOmitted = evidence.schemaOmitted;
    },
        addonFederation: native.addonFederation && { ...native.addonFederation, exchange: {
            async send() { throw new Error('Inventory fixture does not use external MCP'); },
        } } };
    const running = await bootServer({ io, env: { OM_STATE_ROOT: join(root, 'state') },
        clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} } });
    try {
        if (!running.ok) throw new Error(running.error.message);
        expect(registered.map(({ id }) => id)).toEqual(expect.arrayContaining([
            'om_status', 'site_guide', 'search_components', 'describe_component', 'assistant_render_ui', 'assistant_chart_surface',
        ]));
        expect(registered.some(({ id }) => id.startsWith('addon_agent_plugin_'))).toBe(true);
        expect(registered.some(({ id }) => id.startsWith('vendor_'))).toBe(true);
        expect(schemaOmitted).toEqual([]);
        const surface = bindOmCommandSurface({
            commands: registered, dispatch() { throw new Error('Inventory must not dispatch'); },
        });
        const unavailable = await Promise.all(registered.map(async ({ id }) => {
            const reply = await surface.call({ name: META_TOOLS.describe, input: { id } }, { context });
            const text = reply.content.map(block => block.type === 'text' ? block.text : '').join('\n');
            return reply.isError || text.includes('"unavailableReason"') ? { id, text } : null;
        }));
        expect(unavailable.filter(Boolean)).toEqual([]);
    } finally {
        if (running.ok) await running.value.stop({});
        await removeStateRoot({ path: root });
    }
}, 120000);
