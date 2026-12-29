import { expect, it, vi } from 'vitest';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { incidentLog } from '../src/composition/sqlite-trace.js';
import { describedErrors, hostlessCalls, maskedErrors, maskErrorText } from '../src/observability/error-text.js';

type Report = Parameters<ObservabilityPort['reportError']>[0];

function sink() {
    const seen: Report[] = [];
    const port = { reportError: (input: Report) => { seen.push(input); } } as unknown as ObservabilityPort;
    return { port, seen };
}

it('hides keys, passwords, emails, phone numbers and the home folder', () => {
    const key = 'sk-ant-api03-' + 'a1B2c3D4'.repeat(6);
    const masked = maskErrorText({ text: `key ${key} password=hunter2 to person@example.test or +44 20 7946 0958 `
        + 'or (415) 555-0123 at /Users/example/work/app.js:4:9' }, { home: '/Users/example' });
    for (const secret of [key, 'hunter2', 'person', '7946', '555-0123', '/Users/example']) expect(masked).not.toContain(secret);
    expect(masked).toContain('~/work/app.js:4:9');
});

it('keeps epoch times and ordinary ids readable', () => {
    const text = 'run 3f2a9c1e-7b4d-4e8a-9c1f-2a6b8d0e4f13 attempt 2 at 1797933600000 and 1797933600.';
    expect(maskErrorText({ text }, { home: '/Users/example' }))
        .toBe('run 3f2a9c1e-7b4d-4e8a-9c1f-2a6b8d0e4f13 attempt 2 at 2026-12-22T10:00:00.000Z and 2026-12-22T10:00:00.000Z.');
});

it('masks a secret the host already knows', () => {
    expect(maskErrorText({ text: 'refused owner-token-value' }, { exactSecrets: ['owner-token-value'] })).not.toContain('owner-token-value');
});

it('hides another account\'s home folder, and the text a JSON error quotes', () => {
    const text = 'at /Users/Jane Roe/app/a.js:1:2 and C:\\Users\\jroe\\app\\b.js:3:4 from https://example.test/home/page: '
        + 'Unexpected token \'M\', "My name is"... is not valid JSON';
    expect(maskErrorText({ text }, { home: '/Users/example' }))
        .toBe('at ~/app/a.js:1:2 and ~\\app\\b.js:3:4 from https://example.test/home/page: Unexpected token \'M\', [text] is not valid JSON');
});

it('saves the code, masked message and masked stack on this computer', () => {
    const { port, seen } = sink();
    const error = Object.assign(new TypeError('no account for person@example.test'), { code: 'ENOENT' });
    error.stack = 'TypeError: no account\n    at read (/Users/example/app/read.js:1:2)';
    maskedErrors({ port }, { home: '/Users/example' }).reportError({ error, context: { operation: 'server.http.owner' } });
    const [report] = seen;
    const saved = report!.error as Error;
    expect([saved.name, saved.message]).toEqual(['TypeError', 'no account for [REDACTED:email]']);
    expect(saved.stack).toBe('TypeError: no account\n    at read (~/app/read.js:1:2)');
    expect(Object.keys(saved)).toEqual([]);
    expect(Reflect.get(saved, 'code')).toBe('ENOENT');
    expect(report!.context.attributes).toEqual({ 'om.error': 'TypeError', 'om.code': 'ENOENT' });
});

it('reports a credential-like error name as Error', () => {
    const { port, seen } = sink();
    const error = new Error('fixture failure');
    error.name = 'AIza' + 'A'.repeat(30) + 'Error';
    maskedErrors({ port }).reportError({ error, context: { operation: 'job.run' } });
    expect(seen[0]?.error).toMatchObject({ name: 'Error' });
    expect(seen[0]?.context.attributes).toEqual({ 'om.error': 'Error' });
});

it('keeps the masked message and code of a thrown application failure', () => {
    const { port, seen } = sink();
    const error = { code: 'conflict', message: 'Already saved for owner-token-value', retryable: false };
    maskedErrors({ port }, { exactSecrets: ['owner-token-value'] })
        .reportError({ error, context: { operation: 'server.http.owner' } });
    expect(seen[0]?.error).toMatchObject({ code: 'conflict', message: expect.stringContaining('Already saved for') });
    expect((seen[0]?.error as Error).message).not.toContain('owner-token-value');
});

it('keeps the causes of an error, and the members of a group, under its stack', () => {
    const { port, seen } = sink();
    const refused = Object.assign(new TypeError('refused for person@example.test'), { code: 'ECONNREFUSED' });
    refused.stack = 'TypeError: refused\n    at connect (/Users/example/app/net.js:5:6)';
    const error = new Error('send failed', { cause: new AggregateError([refused, 'gave up'], 'all attempts failed') });
    error.stack = 'Error: send failed\n    at send (/Users/example/app/send.js:1:2)';
    maskedErrors({ port }, { home: '/Users/example' }).reportError({ error, context: { operation: 'job.run' } });
    expect((seen[0]!.error as Error).stack).toContain('Error: send failed\n    at send (~/app/send.js:1:2)\n'
        + 'Caused by: AggregateError: all attempts failed\n');
    expect((seen[0]!.error as Error).stack).toContain('Caused by: TypeError [ECONNREFUSED]: refused for [REDACTED:email]\n'
        + '    at connect (~/app/net.js:5:6)\nCaused by: Error: gave up');
});

it('gives an outside export the type, code, masked message and masked stack', () => {
    const { port, seen } = sink();
    const spans: unknown[] = [];
    let running = false;
    const exporter: ObservabilityPort = { ...port,
        reportError: input => { expect(running).toBe(true); return port.reportError(input); },
        trackOperation: input => {
            spans.push(input);
            return { run: work => { running = true; try { return work(); } finally { running = false; } },
                end: verdict => { spans.push(verdict); } };
        } };
    const error = Object.assign(new TypeError('no account for person@example.test ' + 'more '.repeat(60)), { code: 'ENOENT' });
    error.stack = 'TypeError: no account\n    at read (/Users/example/app/read.js:1:2)';
    maskedErrors({ port: describedErrors({ port: exporter }) }, { exactSecrets: ['owner-token-value'], home: '/Users/example' })
        .reportError({ error, context: { operation: 'server.http.owner', trace: { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) } } });
    const message = 'no account for [REDACTED:email] ' + 'more '.repeat(60);
    expect(spans).toEqual([{ name: 'error server.http.owner', attributes: { 'om.error': 'TypeError', 'om.code': 'ENOENT',
        'om.trace_id': 'a'.repeat(32), 'exception.message': message.slice(0, 256), 'exception.message.2': message.slice(256),
        'exception.stacktrace': 'TypeError: no account\n    at read (~/app/read.js:1:2)' } }, { outcome: 'TypeError', failed: true }]);
    const [report] = seen;
    expect(report!.context).not.toHaveProperty('trace');
    expect(Reflect.get(report!.error as Error, 'code')).toBe('ENOENT');
});

it('exports an outbound call without the host it went to, and hands its result and error back unchanged', async () => {
    const calls: unknown[] = [];
    const port: ObservabilityPort = { ...createNoopObservabilityPort({}), trackOutboundCall() { throw new Error('The host reached the export'); }, trackOperation: input => {
        calls.push(input);
        return { run: work => work(), end: verdict => { calls.push(verdict); } };
    } };
    const { trackOutboundCall } = hostlessCalls({ port });
    const url = 'https://private-site.example.test:8443/people?email=person@example.test';
    const read = trackOutboundCall({ method: 'GET', url });
    expect(read.run(() => 'page')).toBe('page');
    read.end({ statusCode: 404 });
    const failed = trackOutboundCall({ method: 'POST', url });
    const thrown = new TypeError('could not reach private-site.example.test');
    await expect(failed.run(() => Promise.reject(thrown))).rejects.toBe(thrown);
    failed.end({ error: thrown });
    trackOutboundCall({ method: 'GET', url }).end({});
    const get = { name: 'http.outbound', attributes: { 'http.request.method': 'GET' } };
    expect(calls).toEqual([get, { outcome: '404', failed: true, attributes: { 'http.response.status_code': 404 } },
        { name: 'http.outbound', attributes: { 'http.request.method': 'POST' } }, { outcome: 'TypeError', failed: true },
        get, { outcome: 'completed', failed: false }]);
});

it('writes the error number, step and class of an incident to the server log, never its message or stack', () => {
    const logger = { warn: vi.fn(), error: vi.fn() };
    const { port, seen } = sink();
    const reporter = createErrorReporter({ ids: { newId: () => 'ERR-ABCD-ABCD-ABCD-ABCD' }, clock: { nowMs: () => 0 },
        logger: incidentLog({ logger }), catalog: createErrorCatalog({ sentences: [], scopes: [] }),
        versions: { app: 'fixture', jini: 'fixture' }, observability: port });
    reporter.record({ error: new TypeError('no account for person@example.test'), step: 'Call tool', operation: 'om.tools.invoke' });
    const written = JSON.stringify([logger.warn.mock.calls, logger.error.mock.calls]);
    for (const part of ['ERR-ABCD-ABCD-ABCD-ABCD', 'Call tool', 'TypeError']) expect(written).toContain(part);
    for (const part of ['no account', 'person@', 'trace-error-text']) expect(written).not.toContain(part);
    expect(seen).toHaveLength(1);
});

const refusal = JSON.stringify({ vendorError: { httpStatus: 403, code: 200, message: '(#200) Ad account owner has NOT grant ads permission, '
    + 'refer to https://vendor.example.test/docs#permissions for details.' } });

function savedError({ error }: { error: Error }): Error {
    const { port, seen } = sink();
    maskedErrors({ port }, { exactSecrets: ['owner-token-value'], home: '/Users/example' })
        .reportError({ error, context: { operation: 'job.run' } });
    return seen[0]!.error as Error;
}

it('saves a service refusal as one plain line and keeps the whole reply with the details', () => {
    const error = new Error(refusal);
    error.name = 'JobError';
    delete error.stack;
    const saved = savedError({ error });
    expect(saved.message).toBe('Ad account owner has NOT grant ads permission (403)');
    expect(saved.stack).toBe('Full message: ' + refusal);
});

it.each([
    { text: 'unavailable: {"error":{"message":"Try again later. Contact support.","status":503}}', line: 'unavailable: Try again later (503)' },
    { text: '{"vendorError":{"httpStatus":400,"message":"[redacted]"}}', line: 'The service refused the request (400)' },
    { text: '{"vendorError":{"message":"refused owner-token-value"}}', line: 'refused [REDACTED:exact_secret]' },
    { text: '{"error":{"message":"Nothing to see"}}', line: 'Nothing to see' },
])('shortens a service reply to one line: $line', ({ text, line }) => {
    expect(savedError({ error: new Error(text) }).message).toBe(line);
});

it.each(['Fixture refusal', 'Unexpected {brace', '{"count":2}'])('leaves other error text as it is: %s', text => {
    expect(savedError({ error: new Error(text) }).message).toBe(text);
});

it('cuts a very long reply line after masking it', () => {
    const saved = savedError({ error: new Error(JSON.stringify({ error: { message: 'word '.repeat(100) } })) });
    expect(saved.message).toHaveLength(160);
    expect(saved.message.endsWith('…')).toBe(true);
});

it('masks a reply message before cutting it, so no part of a secret is left on the plain line', () => {
    const { port, seen } = sink();
    maskedErrors({ port }, { exactSecrets: ['fixture-head. fixture-tail'] }).reportError({
        error: new Error(JSON.stringify({ error: { message: 'refused fixture-head. fixture-tail for this account' } })),
        context: { operation: 'job.run' },
    });
    expect((seen[0]!.error as Error).message).toBe('refused [REDACTED:exact_secret] for this account');
});
