import { expect, it } from 'vitest';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { maskErrorText, savedErrors, typeOnlyErrors } from '../src/observability/error-text.js';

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

it('saves the code, masked message and masked stack on this computer', () => {
    const { port, seen } = sink();
    const error = Object.assign(new TypeError('no account for person@example.test'), { code: 'ENOENT' });
    error.stack = 'TypeError: no account\n    at read (/Users/example/app/read.js:1:2)';
    savedErrors({ port }, { home: '/Users/example' }).reportError({ error, context: { operation: 'server.http.owner' } });
    const [report] = seen;
    const saved = report!.error as Error;
    expect([saved.name, saved.message]).toEqual(['TypeError', 'no account for [REDACTED:email]']);
    expect(saved.stack).toBe('TypeError: no account\n    at read (~/app/read.js:1:2)');
    expect(report!.context.attributes).toEqual({ 'om.error': 'TypeError', 'om.code': 'ENOENT' });
});

it('gives an outside export the type and code, never a message or stack', () => {
    const { port, seen } = sink();
    const context = { operation: 'server.http.owner' };
    typeOnlyErrors({ port }).reportError({ error: Object.assign(new TypeError('message text from a request'), { code: 'timeout' }), context });
    typeOnlyErrors({ port }).reportError({ error: 'plain words from a request', context });
    expect(seen.map(({ error }) => { const sent = error as Error & { code?: string };
        return { message: sent.message, stack: sent.stack, code: sent.code }; }))
        .toEqual([{ message: 'TypeError', stack: undefined, code: 'timeout' }, { message: 'Error', stack: undefined, code: undefined }]);
});
