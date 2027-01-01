/** Failed tool calls from scripted model and native CLI turns through the hosted run and Observability reads. */
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { META_TOOLS } from '@jini-ai/mcp';
import { toolFailureDetails } from '@open-marketing/contracts';
import { bootServer } from '../src/composition/index.js';
import { createNodeAgentEffects } from '../src/composition/agent.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import type { ModelUpstream } from '../src/inbound/model.js';
import { bundledFixtureAddons } from './addon-roster.js';
import { namingReply, readEngineRequest } from './engine-script.fixture.js';
import { removeStateRoot } from './state-root.js';

const calls = [
    { gateway: META_TOOLS.executeReadonly, toolId: 'om_reports_get', input: { reportId: 'report_missing' } },
    { gateway: META_TOOLS.execute, toolId: 'om_conversation_rename', input: { conversationId: 'missing', title: '' } },
];

function scriptedUpstream({ status }: { status?: number }): ModelUpstream {
    let attempts = 0;
    return {
        deadline: () => ({ signal: AbortSignal.timeout(30000), dispose() {} }),
        async send({ body }) {
            if (status) {
                const message = (status === 401 ? 'Key rejected' : 'Server overloaded') + ' sealed-fixture-key Bearer secret1234567890 ' + 'more '.repeat(200);
                return Response.json({ error: { message } }, { status });
            }
            const { naming, offered } = readEngineRequest({ body });
            if (naming) return namingReply();
            const index = attempts++;
            const call = calls[index];
            const frame = ({ delta, finish = null }: { delta: object; finish?: string | null }) => JSON.stringify({ id: 'fixture-' + index, model: 'gpt-5.2',
                object: 'chat.completion.chunk', created: 1, choices: [{ index: 0, delta, finish_reason: finish }] });
            const turn = call ? frame({ delta: { tool_calls: [{ index: 0, id: 'call-' + index, type: 'function', function: {
                name: offered({ name: call.gateway }), arguments: JSON.stringify({ toolId: call.toolId, input: call.input }) } }] }, finish: 'tool_calls' }) : frame({ delta: { content: 'Done.' }, finish: 'stop' });
            const usage = JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } });
            return new Response([frame({ delta: { role: 'assistant' } }), turn, frame({ delta: {}, finish: call ? 'tool_calls' : 'stop' }), usage, '[DONE]']
                .map(data => 'data: ' + data + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
        },
    };
}

type Rows = Record<string, unknown>[];

const cases = [
    { mode: 'model', status: 401, expected: [] },
    { mode: 'model', status: 500, expected: [] },
    { mode: 'model', status: undefined, expected: [{ tool: 'om_reports_get', reason: /report.*not found/i },
        { tool: 'om_conversation_rename', reason: /title: must not be empty/i }] },
    { mode: 'cli', status: undefined, expected: [{ tool: 'om_reports_get', reason: /report.*not found/i }] },
] as const;

async function fixtureEnvironment({ directory, mode }: { directory: string; mode: 'model' | 'cli' }) {
    const bin = join(directory, 'bin');
    const home = join(directory, 'home');
    await fs.mkdir(bin);
    await fs.mkdir(home, { mode: 0o700 });
    if (mode === 'cli') await writeFakeCli({ bin });
    return { PATH: bin, HOME: home };
}

async function writeFakeCli({ bin }: { bin: string }) {
    const entry = fileURLToPath(new URL('./fixtures/failed-tool-agy.mjs', import.meta.url));
    await fs.symlink(process.execPath, join(bin, 'node'));
    await fs.symlink(entry, join(bin, 'failed-tool-agy.mjs'));
    const script = [
        '#!/bin/sh',
        'case "$1" in',
        '  --version) printf "%s\\n" "agy 1.6.2" ;;',
        '  --help) printf "%s\\n" "--no-server" ;;',
        '  models) printf "%s\\t%s\\n" "gemini-4-neon-high" "Gemini 4 Neon (High)" ;;',
        '  *) exec "${0%/*}/node" "${0%/*}/failed-tool-agy.mjs" "$@" ;;',
        'esac',
        '',
    ].join('\n');
    await fs.writeFile(join(bin, 'agy'), script, { mode: 0o700 });
}

async function checkModelFailure({ status, directory, get }: {
    status: number; directory: string; get<T>(input: { path: string }): Promise<T>;
}) {
    const path = '/api/observability/data/ai/runs';
    const run = await vi.waitFor(async () => {
        const page = await get<{ rows: { outcome: string; modelFailure?: { reasons: { text: string }[] } }[] }>({ path });
        expect(page.rows[0]?.outcome).toBe('failed');
        return page.rows[0]!;
    }, { timeout: 20000 });
    const db = new Database(join(directory, 'trace.sqlite'), { readonly: true });
    try {
        const row = db.prepare<[], { diagnostic_message: string }>('SELECT diagnostic_message FROM runs').get()!;
        expect(row.diagnostic_message).toContain(status === 401 ? 'Key rejected' : 'Server overloaded');
        expect(row.diagnostic_message).toContain('HTTP ' + status);
        expect(row.diagnostic_message.length).toBeLessThanOrEqual(500);
        expect(JSON.stringify([row, run])).not.toMatch(/sealed-fixture-key|secret1234567890/);
        expect(run.modelFailure?.reasons[0]?.text).toBe(row.diagnostic_message);
    } finally { db.close(); }
}

it.each(cases)('keeps readable failure reasons and names each step in a $mode run ($status)', async ({ mode, expected, status }) => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-run-faults-'));
    const studioRoot = join(directory, 'studio');
    const stateRoot = join(directory, 'state');
    await fs.mkdir(studioRoot);
    await fs.writeFile(join(studioRoot, 'index.html'), '<head><title>Fixture</title></head>');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const io = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    const environment = await fixtureEnvironment({ directory, mode });
    const ids = { next: () => randomUUID() };
    const agentEffects = createNodeAgentEffects({ projectRoot, stateRoot, ids, hostEnvironment: environment });
    const deadline = agentEffects.runtime.deadline.create;
    // Child readiness is exercised separately. Give a cold fixture agent time to import its packages on a busy runner.
    agentEffects.runtime.deadline.create = ({ timeoutMs }) => deadline({ timeoutMs: timeoutMs === 15000 ? 60000 : timeoutMs });
    const booted = await bootServer({ env: { ...environment, NODE_ENV: 'test', OM_STATE_ROOT: stateRoot,
        OM_TRACE_PATH: join(directory, 'trace.sqlite'), OM_TRACE_CAPTURE: 'metadata' },
        io: { ...io, agentEffects, addonEffects: bundledFixtureAddons({ io, pluginIds: mode === 'cli' ? ['google'] : ['openai'] }),
            modelLookup: async () => [{ id: 'gpt-5.2', label: 'Fixture', efforts: [] }],
            modelUpstream: scriptedUpstream({ status }) },
        clock: { now: () => Date.now() }, ids, observer: { observe() {} } });
    if (!booted.ok) {
        await removeStateRoot({ path: directory });
        throw new Error(booted.error.message);
    }
    const server = booted.value;
    try {
        const owner = await readLocalOwner({ fs, stateRoot });
        if (!owner.ok) throw new Error(owner.error.message);
        const origin = new URL(server.studioUrl).origin;
        const headers = { authorization: 'Bearer ' + owner.value.token, 'content-type': 'application/json' };
        const get = async <T>({ path }: { path: string }) => await (await fetch(origin + path, { headers })).json() as T;
        const post = async <T>({ path, body }: { path: string; body: unknown }) => await (await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) })).json() as T;
        if (mode === 'model') {
            expect(await post({ path: '/api/addons/v1/integrations/token', body: { pluginId: 'openai', connectionId: 'fixture-key',
                plaintext: 'sealed-fixture-key' } })).toMatchObject({ ok: true });
        }
        const settings = mode === 'cli'
            ? { mode, provider: 'google', runtimeId: 'antigravity', model: 'gemini-4-neon-high', connectionId: null }
            : { mode, model: 'gpt-5.2', connectionId: 'fixture-key' };
        expect(await post({ path: '/api/assistant/settings', body: settings })).toMatchObject({ ok: true });
        if (mode === 'cli') {
            // The settings read can return while the local CLI probe is still in flight.
            const path = '/api/assistant/settings?prefer=antigravity';
            await vi.waitFor(async () => {
                const { value } = await get<{ value: { runtimes: { runtimeId?: string; available: boolean; discoveryPending?: boolean; diagnostic?: string }[] } }>({ path });
                const runtime = value.runtimes.find(item => item.runtimeId === 'antigravity');
                expect(runtime, runtime?.diagnostic).toMatchObject({ available: true, discoveryPending: false });
            }, { timeout: 35000, interval: 500 });
        }
        const receipt = await post<{ value: { runId: string } }>({ path: '/api/runs', body: { prompt: 'open the report' } });
        expect(receipt).toMatchObject({ ok: true, value: { runId: expect.any(String) } });
        const events = await vi.waitFor(async () => {
            const page = await get<{ value: { status: string; events: { kind: string; payload: { result?: { error?: { message: string } } } }[] } }>({ path: '/api/runs/' + receipt.value.runId + '/events?after=0' });
            expect(page.value.status).not.toBe('running');
            return page.value.events;
        }, { timeout: 75000, interval: 250 });
        if (status) return await checkModelFailure({ status, directory, get });
        expect(events, JSON.stringify(events.at(-1)?.payload)).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'tool_result', payload: expect.objectContaining({ result: expect.objectContaining({
                error: expect.objectContaining({ message: toolFailureDetails.report_not_found }),
            }) }) }),
        ]));

        const data = '/api/observability/data';
        // The final stage spans and the tool errors can land in separate trace batches.
        const { errors, runs, steps } = await vi.waitFor(async () => {
            const page = await get<{ rows: Rows }>({ path: data + '/errors' });
            expect(page.rows).toHaveLength(expected.length);
            const runs = (await get<{ rows: { traceId: string; toolFailure?: { reasons: { text: string }[] } }[] }>({ path: data + '/ai/runs' })).rows;
            expect(runs).toHaveLength(1);
            const steps = (await get<{ spans: { name: string }[] }>({ path: data + '/timings/spans?traceId=' + runs[0]!.traceId })).spans.map(span => span.name);
            expect(steps).toEqual(expect.arrayContaining(expected.map(({ tool }) => 'server.tool.call: ' + tool)));
            if (mode === 'cli') expect(steps).toContain('server.assistant.stage: until process.spawn');
            return { errors: page.rows, runs, steps };
        }, { timeout: 20000 });
        expect(errors.map(row => row.count)).toEqual(expected.map(() => 1));
        expect(JSON.stringify(errors)).not.toContain('assistant-trace');
        const reasons = runs[0]?.toolFailure?.reasons ?? [];
        expect(reasons.length).toBeGreaterThan(0);
        expect(reasons).toHaveLength(expected.length);
        for (const { tool, reason } of expected) {
            expect(errors.find(row => String(row.message).includes(tool))?.message).toMatch(reason);
            expect(reasons.find(row => row.text.includes(tool))?.text).toMatch(reason);
        }
        for (const step of steps) {
            expect(step.trim()).toMatch(/\S/u);
            expect(step).not.toMatch(/^(?:execution|unknown|server\.tool\.(?:call|step|approval)|server\.assistant\.stage)$/iu);
        }
    } finally {
        await server.stop({});
        await removeStateRoot({ path: directory });
    }
}, 210000);
