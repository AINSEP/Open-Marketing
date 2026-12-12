import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { META_TOOLS } from '@jini-ai/mcp';
import type { ObserverEvent, Outcome, RunEvent } from '@open-marketing/contracts';
import { bootServer } from '../src/composition/index.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import type { ModelUpstream } from '../src/inbound/model.js';
import { removeStateRoot } from './state-root.js';

function value<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
}

function scriptedUpstream(): ModelUpstream {
    let attempts = 0;
    return {
        deadline: () => ({ signal: AbortSignal.timeout(5000), dispose() {} }),
        async send() {
            const index = attempts++;
            const frame = ({ delta, finish = null }: { delta: object; finish?: string | null }) => JSON.stringify({
                id: 'fixture-' + index, model: 'gpt-5.2', object: 'chat.completion.chunk', created: 1,
                choices: [{ index: 0, delta, finish_reason: finish }],
            });
            const headers = { 'content-type': 'text/event-stream' };
            if (index > 0) {
                // A syntactically valid partial stream ends before its terminal frame.
                return new Response('data: ' + frame({ delta: { content: 'Partial fixture answer' } }) + '\n\n', { headers });
            }
            const tool = { index: 0, id: 'call-fixture', type: 'function', function: {
                name: META_TOOLS.executeReadonly, arguments: JSON.stringify({ toolId: 'om_workspace_current', input: {} }),
            } };
            const frames = [frame({ delta: { role: 'assistant' } }), frame({ delta: { tool_calls: [tool] } }),
                frame({ delta: {}, finish: 'tool_calls' }), JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } }), '[DONE]'];
            return new Response(frames.map(data => 'data: ' + data + '\n\n').join(''), { headers });
        },
    };
}

async function fixture() {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-sqlite-trace-'));
    const studioRoot = join(directory, 'studio');
    const stateRoot = join(directory, 'state');
    await fs.mkdir(studioRoot);
    await fs.writeFile(join(studioRoot, 'index.html'), '<head><title>Trace fixture</title></head>');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const io = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    const openSqlite = vi.fn(io.openSqlite);
    const observed: ObserverEvent[] = [];
    const refuse = async () => { throw new Error('External MCP is outside this fixture'); };
    const boot = ({ path, mode = 'test' }: { path?: string; mode?: string }) => bootServer({
        env: { NODE_ENV: mode, OM_STATE_ROOT: stateRoot, OM_TRACE_PATH: path, OM_TRACE_SCENARIO: 'trace-test', OM_TRACE_COMMIT: 'fixture-commit' },
        io: { ...io, openSqlite, modelUpstream: scriptedUpstream(),
            addonFederation: { exchange: { send: refuse }, openStdio: refuse } },
        clock: { now: () => Date.now() }, ids: { next: () => randomUUID() }, observer: { observe: event => { observed.push(event); } },
    });
    return { directory, stateRoot, openSqlite, boot, observed };
}

async function runScript({ studioUrl, stateRoot, observed }: { studioUrl: string; stateRoot: string; observed: ObserverEvent[] }) {
    const owner = value({ result: await readLocalOwner({ fs, stateRoot }) });
    const origin = new URL(studioUrl).origin;
    const headers = { authorization: 'Bearer ' + owner.token, 'content-type': 'application/json' };
    async function post({ path, body }: { path: string; body: unknown }) {
        const response = await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
        expect(response.status).toBe(200);
        return response.json();
    }
    await post({ path: '/api/addons/v1/integrations/token', body: { pluginId: 'openai', connectionId: 'fixture-key', plaintext: 'sealed-fixture-key' } });
    await post({ path: '/api/assistant/settings', body: { mode: 'model', model: 'gpt-5.2', connectionId: 'fixture-key' } });
    const receipt = await post({ path: '/api/runs', body: { prompt: 'Trace this scripted turn with sealed-fixture-key' } });
    const runId: string = receipt.value.runId;
    await vi.waitFor(() => {
        const outcomes = observed.filter(event => event.runId === runId).map(event => event.operation + ':' + event.outcome);
        expect(outcomes, JSON.stringify(outcomes)).toContain('server.agent.event:error');
    }, { timeout: 35000 });
    const response = await fetch(origin + '/api/runs/' + runId + '/events?after=0', { headers });
    const { value: page } = await response.json() as { value: { status: string; events: RunEvent[] } };
    expect(page.status).toBe('interrupted');
    expect(page.events.map(({ kind }) => kind)).toContain('tool_result');
    const error = page.events.find(({ kind }) => kind === 'error');
    expect(error?.incidentId).toMatch(/^ERR-(?:[A-F0-9]{4}-){3}[A-F0-9]{4}$/);
    return { runId, incidentId: String(error?.incidentId) };
}

function assertTrace({ path, runId, incidentId }: { path: string; runId: string; incidentId: string }) {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
        const run = db.prepare('SELECT trace_id, app, scenario, "commit" FROM runs WHERE run_id=?').get(runId) as { trace_id: string };
        expect(run).toEqual({ trace_id: expect.any(String), app: 'open-marketing', scenario: 'trace-test', commit: 'fixture-commit' });
        const traceId = run.trace_id;
        const input = db.prepare('SELECT input_text FROM runs WHERE trace_id=?').get(traceId);
        expect(input).toEqual({ input_text: expect.stringContaining('Trace this scripted turn') });
        expect(JSON.stringify(input)).not.toContain('sealed-fixture-key');
        expect(db.prepare('SELECT model FROM turns WHERE trace_id=?').all(traceId)).toEqual([
            { model: 'gpt-5.2' }, { model: 'gpt-5.2' },
        ]);
        expect(db.prepare('SELECT name FROM tool_calls WHERE trace_id=?').all(traceId)).toEqual([{ name: 'om_workspace_current' }]);
        const error = db.prepare('SELECT error_id, trace_id, span_id FROM errors WHERE error_id=?').get(incidentId) as { span_id: string };
        expect(error).toEqual({ error_id: incidentId, trace_id: traceId, span_id: expect.any(String) });
        expect(db.prepare('SELECT name FROM spans WHERE trace_id=? AND span_id=?').get(traceId, error.span_id)).toEqual({ name: 'server.assistant.run' });
    } finally { db.close(); }
    const manifest = createRequire(import.meta.url).resolve('@jini-ai/provider-plugins/observability-sqlite-trace');
    const script = join(dirname(manifest), 'trace-run.mjs');
    const output = execFileSync(process.execPath, [script, path, '--incident', incidentId], {
        encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeout: 5000,
    });
    expect(output).toContain(incidentId);
    expect(output).toContain('om_workspace_current');
    expect(output).toContain('gpt-5.2');
}

it('records the assistant run, model turns, tool call and returned incident in the SQLite timeline', async () => {
    const f = await fixture();
    const path = join(f.directory, 'trace.sqlite');
    const boot = await f.boot({ path });
    try {
        const server = value({ result: boot });
        const incident = await runScript({ studioUrl: server.studioUrl, stateRoot: f.stateRoot, observed: f.observed });
        expect(await server.stop({})).toEqual({ ok: true, value: undefined });
        assertTrace({ path, ...incident });
    } finally {
        if (boot.ok) await boot.value.stop({});
        await removeStateRoot({ path: f.directory });
    }
});

it('refuses the application database as a trace destination before opening SQLite', async () => {
    const f = await fixture();
    const boot = await f.boot({ path: join(f.stateRoot, 'om.sqlite') });
    try {
        expect(boot).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('application database') } });
        await fs.mkdir(f.stateRoot);
        const appDb = join(f.stateRoot, 'om.sqlite');
        const alias = join(f.directory, 'alias.sqlite');
        await fs.writeFile(appDb, '');
        await fs.link(appDb, alias);
        const linked = await f.boot({ path: alias });
        if (linked.ok) await linked.value.stop({});
        expect(linked).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(f.openSqlite).not.toHaveBeenCalled();
    } finally {
        if (boot.ok) await boot.value.stop({});
        await removeStateRoot({ path: f.directory });
    }
});

it('ignores the trace destination in production', async () => {
    const f = await fixture();
    const path = join(f.directory, 'trace.sqlite');
    const boot = await f.boot({ path, mode: 'production' });
    try {
        const server = value({ result: boot });
        const owner = value({ result: await readLocalOwner({ fs, stateRoot: f.stateRoot }) });
        const response = await fetch(new URL('/api/status', server.studioUrl), { headers: { authorization: 'Bearer ' + owner.token } });
        expect(response.ok).toBe(true);
        expect(await server.stop({})).toEqual({ ok: true, value: undefined });
        expect(f.openSqlite).toHaveBeenCalledTimes(1);
        await expect(fs.stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
        if (boot.ok) await boot.value.stop({});
        await removeStateRoot({ path: f.directory });
    }
});
