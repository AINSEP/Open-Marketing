/** One booted server and a scripted model turn: what its failed tool calls leave in the Observability reads. */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { META_TOOLS } from '@jini-ai/mcp';
import { toolFailureDetails } from '@open-marketing/contracts';
import { bootServer } from '../src/composition/index.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import type { ModelUpstream } from '../src/inbound/model.js';
import { bundledFixtureAddons } from './addon-roster.js';
import { removeStateRoot } from './state-root.js';

const calls = [{ toolId: 'om_reports_get', input: { reportId: 'report_missing' } }, { toolId: 'om_conversation_rename', input: { conversationId: 'missing', title: 'x' } }];

function scriptedUpstream(): ModelUpstream {
    let attempts = 0;
    return {
        deadline: () => ({ signal: AbortSignal.timeout(5000), dispose() {} }),
        async send() {
            const index = attempts++;
            const call = calls[index];
            const frame = ({ delta, finish = null }: { delta: object; finish?: string | null }) => JSON.stringify({ id: 'fixture-' + index, model: 'gpt-5.2',
                object: 'chat.completion.chunk', created: 1, choices: [{ index: 0, delta, finish_reason: finish }] });
            const turn = call ? frame({ delta: { tool_calls: [{ index: 0, id: 'call-' + index, type: 'function', function: {
                name: META_TOOLS.executeReadonly, arguments: JSON.stringify(call) } }] }, finish: 'tool_calls' }) : frame({ delta: { content: 'Done.' }, finish: 'stop' });
            const usage = JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } });
            return new Response([frame({ delta: { role: 'assistant' } }), turn, frame({ delta: {}, finish: call ? 'tool_calls' : 'stop' }), usage, '[DONE]']
                .map(data => 'data: ' + data + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
        },
    };
}

type Rows = Record<string, unknown>[];

it('keeps one readable error row per failed tool call, says why, names the steps and says a report was not found', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-run-faults-'));
    const studioRoot = join(directory, 'studio');
    const stateRoot = join(directory, 'state');
    await fs.mkdir(studioRoot);
    await fs.writeFile(join(studioRoot, 'index.html'), '<head><title>Fixture</title></head>');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const io = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    const booted = await bootServer({ env: { NODE_ENV: 'test', OM_STATE_ROOT: stateRoot, OM_TRACE_PATH: join(directory, 'trace.sqlite'), OM_TRACE_CAPTURE: 'metadata' },
        io: { ...io, addonEffects: bundledFixtureAddons({ io, pluginIds: ['openai'] }), modelUpstream: scriptedUpstream() },
        clock: { now: () => Date.now() }, ids: { next: () => randomUUID() }, observer: { observe() {} } });
    if (!booted.ok) throw new Error(booted.error.message);
    const server = booted.value;
    try {
        const owner = await readLocalOwner({ fs, stateRoot });
        if (!owner.ok) throw new Error(owner.error.message);
        const origin = new URL(server.studioUrl).origin;
        const headers = { authorization: 'Bearer ' + owner.value.token, 'content-type': 'application/json' };
        const get = async <T>({ path }: { path: string }) => await (await fetch(origin + path, { headers })).json() as T;
        const post = async <T>({ path, body }: { path: string; body: unknown }) => await (await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) })).json() as T;
        await post({ path: '/api/addons/v1/integrations/token', body: { pluginId: 'openai', connectionId: 'fixture-key', plaintext: 'sealed-fixture-key' } });
        await post({ path: '/api/assistant/settings', body: { mode: 'model', model: 'gpt-5.2', connectionId: 'fixture-key' } });
        const receipt = await post<{ value: { runId: string } }>({ path: '/api/runs', body: { prompt: 'open the report' } });
        const events = await vi.waitFor(async () => {
            const page = await get<{ value: { status: string; events: { kind: string; payload: { result?: { error?: { message: string } } } }[] } }>({ path: '/api/runs/' + receipt.value.runId + '/events?after=0' });
            expect(page.value.status).not.toBe('running');
            return page.value.events;
        }, { timeout: 30000 });
        expect(events.find(event => event.kind === 'tool_result')!.payload.result!.error!.message).toBe(toolFailureDetails.report_not_found);

        const data = '/api/observability/data';
        const errors = await vi.waitFor(async () => {
            const page = await get<{ rows: Rows }>({ path: data + '/errors' });
            expect(page.rows).toHaveLength(2);
            return page.rows;
        }, { timeout: 20000 });
        // Two different failures, two titles, each naming its tool and reason; no row carries the recorder's own stack.
        expect(errors.map(row => row.message).sort()).toEqual([
            expect.stringContaining('om_conversation_rename'), expect.stringContaining('om_reports_get')]);
        expect(errors.map(row => row.count)).toEqual([1, 1]);
        expect(JSON.stringify(errors)).not.toContain('assistant-trace');
        const runs = (await get<{ rows: { traceId: string; toolFailure: { reasons: { text: string }[] } }[] }>({ path: data + '/ai/runs' })).rows;
        for (const { text } of runs[0]!.toolFailure.reasons) expect(text).not.toBe('execution');
        const steps = (await get<{ spans: { name: string }[] }>({ path: data + '/timings/spans?traceId=' + runs[0]!.traceId })).spans.map(span => span.name);
        expect(steps).toEqual(expect.arrayContaining(['server.tool.call: om_reports_get', 'server.tool.call: om_conversation_rename']));
    } finally {
        await server.stop({});
        await removeStateRoot({ path: directory });
    }
}, 90000);
