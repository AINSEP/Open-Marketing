import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { META_TOOLS } from '@jini-ai/mcp';
import { approvalPayloadSchema, toolResultPayloadSchema } from '@open-marketing/contracts';
import type { ObserverEvent, Outcome, RunEvent } from '@open-marketing/contracts';
import { bootServer } from '../src/composition/index.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import type { ModelUpstream } from '../src/inbound/model.js';
import { bundledFixtureAddons } from './addon-roster.js';
import { namingReply, readEngineRequest } from './engine-script.fixture.js';
import { removeStateRoot } from './state-root.js';

function value<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
}

type ScriptCall = { name: string; toolId: string; input: unknown };

function scriptedUpstream(optional: { calls?: readonly ScriptCall[] } = {}): ModelUpstream {
    let attempts = 0;
    return {
        deadline: () => ({ signal: AbortSignal.timeout(5000), dispose() {} }),
        async send({ body }) {
            const { naming, offered } = readEngineRequest({ body });
            if (naming) return namingReply();
            const index = attempts++;
            const frame = ({ delta, finish = null }: { delta: object; finish?: string | null }) => JSON.stringify({
                id: 'fixture-' + index, model: 'gpt-5.2', object: 'chat.completion.chunk', created: 1,
                choices: [{ index: 0, delta, finish_reason: finish }],
            });
            const headers = { 'content-type': 'text/event-stream' };
            const calls = optional.calls ?? [{ name: META_TOOLS.executeReadonly, toolId: 'om_workspace_current', input: {} }];
            const requested = calls[index];
            if (!requested && !optional.calls) {
                // A syntactically valid partial stream ends before its terminal frame.
                return new Response('data: ' + frame({ delta: { content: 'Partial fixture answer' } }) + '\n\n', { headers });
            }
            const turn = requested
                ? { delta: { tool_calls: [{ index: 0, id: 'call-fixture-' + index, type: 'function', function: {
                    name: offered(requested), arguments: JSON.stringify({ toolId: requested.toolId, input: requested.input }),
                } }] }, finish: 'tool_calls' }
                : { delta: { content: 'The form was published and the accounts were read.' }, finish: 'stop' };
            const frames = [frame({ delta: { role: 'assistant' } }), frame({ delta: turn.delta }),
                frame({ delta: {}, finish: turn.finish }), JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } }), '[DONE]'];
            return new Response(frames.map(data => 'data: ' + data + '\n\n').join(''), { headers });
        },
    };
}

type PluginFetchInput = { url: Parameters<typeof fetch>[0]; init: Parameters<typeof fetch>[1] };

async function fixture(optional: { calls?: readonly ScriptCall[]; pluginFetch?: (input: PluginFetchInput) => Promise<Response> } = {}) {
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
    const pluginFetch = optional.pluginFetch ?? refuse;
    // Adapt the platform fetch signature at the host port.
    const fetchPlugin: typeof fetch = (url, init) => pluginFetch({ url, init });
    const boot = ({ path, mode = 'test', capture }: { path?: string; mode?: string; capture?: string }) => bootServer({
        env: { NODE_ENV: mode, OM_STATE_ROOT: stateRoot, OM_TRACE_PATH: path, OM_TRACE_SCENARIO: 'trace-test', OM_TRACE_COMMIT: 'fixture-commit',
            OM_TRACE_CAPTURE: capture },
        io: { ...io, addonEffects: optional.calls ? bundledFixtureAddons({ io, pluginIds: ['openai', 'meta-ads'] }) : io.addonEffects, openSqlite, modelLookup: async () => [{ id: 'gpt-5.2', label: 'Fixture', efforts: [] }],
            modelUpstream: scriptedUpstream(optional),
            agentPlugins: { ...io.agentPlugins!, fetch: fetchPlugin },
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
            // Two steps of the turn and the engine's request to name the chat.
            { model: 'gpt-5.2' }, { model: 'gpt-5.2' }, { model: 'gpt-5.2' },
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

it('refuses another database as a trace destination and leaves it unchanged', async () => {
    const f = await fixture();
    const path = join(f.directory, 'other.sqlite');
    const other = new Database(path);
    other.exec('CREATE TABLE notes (body TEXT)');
    other.close();
    const before = await fs.readFile(path);
    const boot = await f.boot({ path });
    try {
        expect(boot).toMatchObject({ ok: false, error: { message: expect.stringContaining('not a trace file') } });
        expect(await fs.readFile(path)).toEqual(before);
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
        // The app's own database and the always-on timing records; never the requested trace destination.
        expect(f.openSqlite.mock.calls.map(([input]) => basename(input.path))).toEqual(['om.sqlite', 'observability.sqlite', 'observability.sqlite']);
        await expect(fs.stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
        if (boot.ok) await boot.value.stop({});
        await removeStateRoot({ path: f.directory });
    }
});

it('keeps names and codes, never chat text or keys, in the always-on log', async () => {
    const f = await fixture();
    const path = join(f.directory, 'trace.sqlite');
    const boot = await f.boot({ path, mode: 'production', capture: 'metadata' });
    try {
        const server = value({ result: boot });
        await runScript({ studioUrl: server.studioUrl, stateRoot: f.stateRoot, observed: f.observed });
        expect(await server.stop({})).toEqual({ ok: true, value: undefined });
        const db = new Database(path, { readonly: true, fileMustExist: true });
        try {
            expect(db.prepare('SELECT name FROM tool_calls').all()).toEqual([{ name: 'om_workspace_current' }]);
            const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
            const everything = JSON.stringify(tables.map(({ name }) => db.prepare('SELECT * FROM "' + name + '"').all()));
            expect(everything).not.toContain('Trace this scripted turn');
            expect(everything).not.toContain('sealed-fixture-key');
        } finally { db.close(); }
    } finally {
        if (boot.ok) await boot.value.stop({});
        await removeStateRoot({ path: f.directory });
    }
}, 60000);

const traceIdentity = { 'om.correlation_id': 'fixture-correlation', 'om.trace_id': 'fixture-trace' };
const personal = 'unconsented.person@example.test';
const secret = 'sealed-fixture-key';
const rawVendor = 'raw-vendor-payload-canary';
const pluginToken = 'EAA' + 'FakeMetaToken'.repeat(5);
const form = { publicationId: 'trace-publication', formDefinitionId: 'trace-form', slug: 'trace-form',
    version: 1, fields: [{ id: 'contact', label: personal, type: 'email', required: true }], consent: [], publishedAt: 1000 };
const accounts = [{ pageId: '123', pageName: personal, igUserId: '456' }];

async function traceRunClient({ studioUrl, stateRoot }: { studioUrl: string; stateRoot: string }) {
    const owner = value({ result: await readLocalOwner({ fs, stateRoot }) });
    const origin = new URL(studioUrl).origin;
    const bootstrap = await fetch(studioUrl, { redirect: 'manual' });
    const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error('Missing Studio bootstrap cookie');
    const headers = { cookie, origin, 'content-type': 'application/json',
        'x-correlation-id': traceIdentity['om.correlation_id'], 'x-trace-id': traceIdentity['om.trace_id'] };
    async function post({ path, body }: { path: string; body: unknown }) {
        const response = await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
        const receipt = await response.json();
        expect(response.status, path + ' ' + JSON.stringify(receipt.error)).toBe(200);
        expect(receipt.ok).toBe(true);
        return receipt.value;
    }
    async function events({ runId }: { runId: string }) {
        const response = await fetch(origin + '/api/runs/' + runId + '/events?after=0', { headers });
        expect(response.status).toBe(200);
        const receipt = await response.json() as { ok: true; value: { status: string; events: RunEvent[] } };
        expect(receipt.ok).toBe(true);
        return receipt.value;
    }
    return { post, events, ownerToken: owner.token };
}

function findRunCard({ events }: { events: RunEvent[] }) {
    return events.map(event => approvalPayloadSchema.safeParse(event.payload).data).find(payload => payload?.type === 'confirmation')?.card;
}

async function runApprovedPluginTurn({ studioUrl, stateRoot }: { studioUrl: string; stateRoot: string }) {
    const { post, events, ownerToken } = await traceRunClient({ studioUrl, stateRoot });
    const connect = '/api/addons/v1/integrations/token';
    await post({ path: connect, body: { pluginId: 'openai', connectionId: 'fixture-key', plaintext: secret } });
    await post({ path: connect, body: { pluginId: 'meta-ads', connectionId: 'fixture-plugin', plaintext: pluginToken } });
    await post({ path: '/api/assistant/settings', body: { mode: 'model', model: 'gpt-5.2', connectionId: 'fixture-key' } });
    const { runId } = await post({ path: '/api/runs', body: { prompt: 'Publish the form for ' + personal + ' with ' + secret } });
    await expect.poll(async () => findRunCard(await events({ runId }))?.arguments.tool, { timeout: 25_000 }).toBe('om_forms_publish');
    const approval = findRunCard(await events({ runId }))!;
    await post({ path: '/api/safety/approvals/' + approval.cardId + '/answer', body: { cardId: approval.cardId,
        operationId: approval.operationId, argumentsDigest: approval.argumentsDigest, choice: 'allow' } });
    await expect.poll(async () => (await events({ runId })).status, { timeout: 25_000 }).toBe('completed');
    const completed = (await events({ runId })).events.flatMap(({ payload }) => {
        const parsed = toolResultPayloadSchema.safeParse(payload);
        return parsed.success && parsed.data.result.status === 'completed' ? [parsed.data.result.output] : [];
    });
    expect(completed).toEqual([expect.objectContaining(form), { accounts, hasMore: false }]);
    return { runId: String(runId), ownerToken };
}

type SpanRow = { kind: string; name: string; trace_id: string; span_id: string; parent_span_id: string | null; outcome: string; attributes: string };

function assertCorrelatedSpans({ path, runId, ownerToken }: { path: string; runId: string; ownerToken: string }) {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
        const rows = db.prepare('SELECT kind, name, trace_id, span_id, parent_span_id, outcome, attributes FROM spans ORDER BY rowid').all() as SpanRow[];
        const run = db.prepare('SELECT trace_id FROM runs WHERE run_id=?').get(runId) as { trace_id: string };
        const spans = rows.filter(row => row.trace_id === run.trace_id && row.kind !== 'http.request' && !row.name.startsWith('server.boot') && row.kind !== 'db.query' && row.name !== 'server.tool.step');
        expect(spans.map(row => [row.name, row.outcome])).toEqual([
            ['server.assistant.run', 'succeeded'], ['server.tool.approval', 'completed'], ['server.tool.call', 'completed'],
            ['server.tool.call', 'completed'], ['server.plugin.call', 'completed'],
        ]);
        const own = { ...traceIdentity, 'om.run_id': runId };
        const [answered, ...steps] = spans.map(row => JSON.parse(row.attributes));
        expect(answered).toMatchObject({ ...own, 'om.ai.model': 'gpt-5.2', 'om.ai.input_tokens': 40, 'om.ai.output_tokens': 4 });
        // The store keeps no text with a space, so a label is saved with a middle dot in its place.
        const labelled = ['om_forms_publish', 'vendor_meta_ads_instagram_accounts', 'meta-ads\u00b7instagram_accounts']
            .map(label => ({ ...own, 'om.label': label, 'http.route': label }));
        expect(steps).toEqual([own, ...labelled]);
        const ingress = rows.find(row => row.span_id === spans[0].parent_span_id);
        expect(ingress).toMatchObject({ kind: 'http.request', name: expect.stringMatching(/^POST \//), trace_id: run.trace_id });
        expect(spans.map(row => row.parent_span_id)).toEqual([ingress?.span_id, spans[0].span_id, spans[0].span_id, spans[0].span_id, spans[3].span_id]);
        const attributes = JSON.stringify(rows.map(row => JSON.parse(row.attributes)));
        for (const value of [personal, secret, rawVendor, pluginToken, ownerToken]) expect(attributes).not.toContain(value);
    } finally { db.close(); }
}

it('joins the completed chat turn, owner approval, tool invocations and plugin call without recording private span attributes', async () => {
    const requests: string[] = [];
    const f = await fixture({ calls: [
        { name: META_TOOLS.execute, toolId: 'om_forms_publish', input: { publication: form } },
        { name: META_TOOLS.executeReadonly, toolId: 'vendor_meta_ads_instagram_accounts', input: {
            connectionId: 'fixture-plugin', accountId: null, arguments: {},
        } },
    ], async pluginFetch({ url, init }) {
        requests.push(new URL(String(url)).pathname);
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + pluginToken);
        return Response.json({ data: [{ id: '123', name: personal, instagram_business_account: { id: '456' } }], extra: rawVendor });
    } });
    const path = join(f.directory, 'trace.sqlite');
    const boot = await f.boot({ path });
    try {
        const server = value({ result: boot });
        const result = await runApprovedPluginTurn({ studioUrl: server.studioUrl, stateRoot: f.stateRoot });
        expect(requests).toEqual(['/v25.0/me/accounts']);
        expect(await server.stop({})).toEqual({ ok: true, value: undefined });
        assertCorrelatedSpans({ path, ...result });
    } finally {
        if (boot.ok) await boot.value.stop({});
        await removeStateRoot({ path: f.directory });
    }
}, 65000);
