import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCommandInputRecovery } from '@jini-ai/core';
import { META_TOOLS, scriptedCall } from '@jini-ai/mcp';
import { assertCommandSurface, createCommandSurfaceFixture } from '@jini-ai/mcp/testing';
import { expect, it } from 'vitest';
import { toolFailureDetailSchema, type CallContext } from '@open-marketing/contracts';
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
const context = { callContext, operationId: 'trusted-operation' };

type SurfaceReply = Awaited<ReturnType<ReturnType<typeof bindOmCommandSurface>['call']>>;

// Jini 0.7.42 emits type details that its own conformance fixture does not yet accept.
function fixtureRecovery({ reply }: { reply: SurfaceReply }): SurfaceReply {
    const recovery = readCommandInputRecovery({ value: reply.structuredContent });
    const first = reply.content[0];
    if (!recovery || first?.type !== 'text') return reply;
    const endOfHeader = first.text.indexOf('\n') + 1;
    expect(JSON.parse(first.text.slice(endOfHeader))).toEqual(recovery);
    expect(recovery.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: '/recordId', expectedType: 'string', receivedType: 'undefined' }),
        expect.objectContaining({ path: '/limit', expectedType: 'integer', receivedType: 'string' }),
        expect.objectContaining({ path: '/unexpected', receivedType: 'boolean' }),
    ]));
    const legacy = { ...recovery, issues: recovery.issues.map(({ path, kind, schema }) => ({ path, kind, schema })) };
    return { ...reply, structuredContent: legacy,
        content: [{ ...first, text: first.text.slice(0, endOfHeader) + JSON.stringify(legacy) }, ...reply.content.slice(1)] };
}

it('runs Jini conformance through the OM surface with the original context and host operation ID', async () => {
    const fixture = createCommandSurfaceFixture({ context });
    const surface = bindOmCommandSurface(fixture.host);
    await assertCommandSurface({
        tools: surface.tools,
        async call(request, options) { return fixtureRecovery({ reply: await surface.call(request, options) }); },
    }, { fixture });
    expect(fixture.dispatches.length).toBeGreaterThan(0);
    for (const call of fixture.dispatches) {
        expect(call.context.callContext).toBe(callContext);
        expect(call.context.operationId).toBe('trusted-operation');
        expect(call.operationId).toBeUndefined();
    }
});

it('serves a later plugin command without an example and checks its input before dispatch', async () => {
    // Jini 0.7.15: a missing or bad example no longer makes a command unavailable; the input schema still gates every call.
    let revision = 0;
    const dispatched: string[] = [];
    const surface = bindOmCommandSurface({
        commands: { revision: () => revision, list: () => revision ? [{
            id: 'plugin_lookup', description: 'Read a plugin record', readOnly: true,
            input: { type: 'object', properties: { recordId: { type: 'string' } }, required: ['recordId'] },
        }] : [] },
        dispatch(call) { dispatched.push(call.toolId); return { observed: call.toolId }; },
    });
    revision++;
    const described = await surface.call({ name: META_TOOLS.describe, input: { id: 'plugin_lookup' } }, { context });
    expect(JSON.stringify(described)).toContain('recordId: string');
    expect(JSON.stringify(described)).not.toMatch(/unavailable/i);
    const missing = await surface.call(scriptedCall('plugin_lookup', {}), { context });
    expect(missing.isError).toBe(true);
    expect(dispatched).toEqual([]);
    const executed = await surface.call(scriptedCall('plugin_lookup', { recordId: 'record' }), { context });
    expect(executed.isError).not.toBe(true);
    expect(dispatched).toEqual(['plugin_lookup']);
});


it('rejects invalid shapes and absent commands before calling OM and binds the original host operation', async () => {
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
    const request = scriptedCall(definition.name, { value: 2 });
    expect(dispatches).toEqual([]);
    const reply = await binding.call({ ...host, ...request });
    expect(reply.isError).not.toBe(true);
    expect(dispatches[0].context).toBe(callContext);
    expect(dispatches[0].call).toEqual({ name: definition.name, operationId: host.operationId, input: { value: 2, operationId: host.operationId } });
    exists = false;
    expect(await binding.call({ ...host, ...request })).toMatchObject({ isError: true });
    expect(dispatches).toHaveLength(1);
});

function scopedCommand({ name }: { name: string }): OmToolDefinition {
    return { name, description: 'Find a scope witness', capability: 'Find a scope witness', effects: ['read'], policy: 'read', revision: '1',
        inputSchema: { type: 'object' }, parse: () => ({ ok: true, value: {} }), invoke: async () => ({ ok: true, value: {} }) };
}

it('returns catalog ownership as MCP metadata only when a plugin command runs', async () => {
    const sourcePackage = { id: 'fixture-plugin', name: 'Fixture Plugin' };
    const plugin = { ...scopedCommand({ name: 'fixture_lookup' }), sourcePackage };
    const guidance = { ...scopedCommand({ name: 'fixture_guidance' }), sourcePackage, addonId: sourcePackage.id };
    const core = scopedCommand({ name: 'fixture_core_lookup' });
    const binding = createOmCommandBinding({
        catalog: async () => ({ ok: true, value: [plugin, guidance, core] }),
        dispatch: async () => ({ ok: true, value: { status: 'completed', output: { count: 3 } } }),
    });
    const host = { callContext, operationId: context.operationId };
    const reply = await binding.call({ ...host, ...scriptedCall(plugin.name, {}) });
    expect(reply._meta).toMatchObject({ 'io.github.ainsep.openmarketing/toolPlugin': sourcePackage });
    expect(reply.content).toEqual([{ type: 'text', text: '{"status":"completed","output":{"count":3}}' }]);
    for (const id of [plugin.name, guidance.name]) {
        const described = await binding.call({ ...host, name: META_TOOLS.describe, input: { id } });
        expect(described._meta).toEqual({ 'io.github.ainsep.openmarketing/toolDisplayName': sourcePackage.name });
    }
    for (const call of [scriptedCall(guidance.name, {}), scriptedCall(core.name, {})]) {
        const untouched = await binding.call({ ...host, ...call });
        expect(untouched._meta).toBeUndefined();
    }
});

it('preserves the typed refusal from OM dispatch for an unavailable command', async () => {
    const unavailableReason = 'This command requires a verified financial quote.';
    const tool = { ...scopedCommand({ name: 'fixture_unavailable' }), unavailableReason, policy: 'generation' as const };
    const binding = createOmCommandBinding({
        async catalog() { return { ok: true, value: [tool] }; },
        async dispatch() { return { ok: false, error: { code: 'not_implemented', message: unavailableReason, retryable: false } }; },
    });
    const request = { callContext, operationId: context.operationId, ...scriptedCall(tool.name, {}) };
    expect(await binding.call(request)).toMatchObject({ isError: true, structuredContent: { code: 'not_implemented', message: unavailableReason } });
    expect(await binding.call({ ...request, name: META_TOOLS.executeReadonly })).not.toHaveProperty('structuredContent');
});

it('keeps concurrent caller catalogs isolated across search and describe', async () => {
    const owner: CallContext = { ...callContext, principal: { kind: 'owner', ownerId: 'owner' } };
    const release = Promise.withResolvers<void>();
    const agentTool = scopedCommand({ name: 'agent_scope_witness' });
    const ownerTool = scopedCommand({ name: 'owner_scope_witness' });
    const binding = createOmCommandBinding({
        async catalog({ context: caller }) {
            await release.promise;
            return { ok: true, value: [caller.principal.kind === 'agent' ? agentTool : ownerTool] };
        },
        async dispatch() { throw new Error('Discovery must not dispatch'); },
    });
    const search = { operationId: context.operationId, name: META_TOOLS.search, input: { query: 'scope witness' } };
    const pending = [binding.call({ ...search, callContext }), binding.call({ ...search, callContext: owner })];
    release.resolve();
    const [agent, ownerReply] = await Promise.all(pending);
    expect(JSON.parse('text' in agent.content[0] ? agent.content[0].text : '')).toMatchObject([{ id: agentTool.name }]);
    expect(JSON.parse('text' in ownerReply.content[0] ? ownerReply.content[0].text : '')).toMatchObject([{ id: ownerTool.name }]);
    const describe = { ...search, name: META_TOOLS.describe, input: { id: agentTool.name } };
    const [allowed, hidden] = await Promise.all([
        binding.call({ ...describe, callContext }), binding.call({ ...describe, callContext: owner }),
    ]);
    expect(allowed.isError).not.toBe(true);
    expect(hidden.isError).toBe(true);
});

it('returns a failed catalog read as a refusal without displacing the healthy caller catalog', async () => {
    const failure = { code: 'unavailable', message: 'The catalog could not be read.', retryable: true } as const;
    const tool = scopedCommand({ name: 'available_scope_witness' });
    let fail = false;
    const binding = createOmCommandBinding({
        async catalog() { return fail ? { ok: false, error: failure } : { ok: true, value: [tool] }; },
        async dispatch() { throw new Error('Discovery must not dispatch'); },
    });
    const describe = { callContext, operationId: context.operationId, name: META_TOOLS.describe, input: { id: tool.name } };
    const healthy = binding.call(describe);
    fail = true;
    const refused = binding.call(describe);
    const [before, error] = await Promise.all([healthy, refused]);
    expect(before.isError).not.toBe(true);
    expect(error).toMatchObject({ isError: true, structuredContent: { code: failure.code, message: failure.message },
        content: [{ type: 'text', text: failure.message }] });
    fail = false;
    expect(await binding.call(describe)).toEqual(before);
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

it('pages a 300 KiB tool schema through describe_tool so no schema is cut and no reply exceeds the agent bound', async () => {
    // Root: the agent refused callback replies over 128 KiB, so a vendor tool with a large schema could not be described.
    const properties = Object.fromEntries(Array.from({ length: 300 }, (_, index) =>
        ['field_' + index, { type: 'string', description: 'Option ' + index + ' ' + 'x'.repeat(1000) }]));
    const definition: OmToolDefinition = { name: 'vendor_large', description: 'Large vendor tool', capability: 'Large vendor tool',
        effects: ['read'], policy: 'read', revision: '1', inputSchema: { type: 'object', properties },
        parse: () => ({ ok: true, value: {} }), invoke: async () => ({ ok: true, value: {} }) };
    expect(JSON.stringify(definition.inputSchema).length).toBeGreaterThan(300 * 1024);
    const binding = createOmCommandBinding({
        async catalog() { return { ok: true, value: [definition] }; },
        async dispatch() { return { ok: true, value: { status: 'completed', output: {} } }; },
    });
    const host = { callContext, operationId: context.operationId };
    const discover = async () => {
        const reply = await binding.call({ ...host, name: META_TOOLS.search,
            input: { query: 'Read the next page of a saved tool result.', limit: 3 } });
        expect(reply.isError).not.toBe(true);
        const block = reply.content[0];
        if (block.type !== 'text') throw new Error('Expected search results');
        return (JSON.parse(block.text) as { id: string }[]).map(hit => hit.id);
    };
    expect(await discover()).not.toContain('read_result_page');
    const first = await binding.call({ ...host, name: META_TOOLS.describe, input: { id: definition.name } });
    expect(await discover()).toContain('read_result_page');
    let page = JSON.parse(first.content[0].type === 'text' ? first.content[0].text : '') as { resultId: string; nextOffset: number | null; text: string };
    let text = page.text;
    while (page.nextOffset !== null) {
        const reply = await binding.call({ ...host, name: META_TOOLS.executeReadonly, input: { toolId: 'read_result_page', input: { resultId: page.resultId, offset: page.nextOffset } } });
        const block = reply.content[0];
        expect(reply.isError).not.toBe(true);
        expect(block.type === 'text' && Buffer.byteLength(block.text)).toBeLessThan(64 * 1024);
        page = (JSON.parse(block.type === 'text' ? block.text : '') as { output: typeof page }).output;
        text += page.text;
    }
    expect(JSON.parse(text)).toMatchObject({ inputSchema: { properties } });
    const stranger = { ...host, callContext: { ...callContext, scope: { ownerId: 'owner', workspaceId: 'other' } } };
    const denied = await binding.call({ ...stranger, name: META_TOOLS.executeReadonly, input: { toolId: 'read_result_page', input: { resultId: page.resultId } } });
    expect(denied.isError).toBe(true);
});

it('puts a connected tool first when it is searched by its own name', async () => {
    const input = { type: 'object', properties: {} };
    const commands: readonly SurfaceCommand[] = [
        { id: 'om_allowance_get', description: 'Generate image budget. Read the image generation allowance for every generated image.',
            input, readOnly: true },
        { id: 'mcp_aabb_generate_image', description: 'Package Fixture media.', input, readOnly: false },
    ];
    const surface = bindOmCommandSurface({ commands, dispatch() { throw new Error('Discovery must not dispatch'); } });
    const reply = await surface.call({ name: META_TOOLS.search, input: { query: 'generate_image', limit: 1 } }, { context });
    const [block] = reply.content;
    if (block?.type !== 'text') throw new Error('Expected text search results');
    expect(JSON.parse(block.text)).toMatchObject([{ id: 'mcp_aabb_generate_image' }]);
});

// Providers no longer receive describe_tool's "one of these ids" rule, so the reply must say it.
it('tells the model which argument describe_tool needs when a call names no tool', async () => {
    const binding = createOmCommandBinding({
        catalog: async () => ({ ok: true, value: [] }),
        dispatch: async () => ({ ok: true, value: { status: 'completed', output: {} } }),
    });
    const host = { callContext, operationId: context.operationId };
    const message = 'id: provide exactly one of id, toolId, tool_id, name';
    for (const input of [{}, { id: 7 }]) {
        expect(await binding.call({ ...host, name: META_TOOLS.describe, input }))
            .toMatchObject({ isError: true, structuredContent: { code: 'invalid_input', message } });
    }
    expect(toolFailureDetailSchema.safeParse(message).success).toBe(true);
});
