import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createFixture } from './boot-fixture.js';

it.each(['development', 'production'])('applies tool faults only in development (%s)', async mode => {
    const fixture = await createFixture({});
    try {
        const fault = 'om_workspace_current:unavailable,om_workspace_language_set:conflict';
        const result = await fixture.start({ env: { NODE_ENV: mode, OM_FAULT: fault } });
        if (!result.ok) throw new Error(result.error.message);
        const origin = new URL(result.value.studioUrl).origin;
        const launched = await fetch(result.value.studioUrl, { redirect: 'manual' });
        const cookie = launched.headers.get('set-cookie')!.split(';')[0];
        const call = async ({ name, input }: { name: string; input: Record<string, unknown> }) => {
            const response = await fetch(origin + '/api/tools/call', {
                method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
                body: JSON.stringify({ name, input, operationId: randomUUID() }),
            });
            return response.json();
        };
        const workspace = await call({ name: 'om_workspace_current', input: {} });
        const update = await call({ name: 'om_workspace_language_set', input: { locale: 'es' } });
        const saved = await call({ name: 'om_workspace_language_get', input: {} });
        if (mode === 'development') {
            expect(workspace).toMatchObject({ ok: false, error: { code: 'unavailable' } });
            expect(update).toMatchObject({ ok: false, error: { code: 'conflict' } });
            expect(saved).toMatchObject({ ok: true, value: { status: 'completed', output: { locale: 'en' } } });
        } else {
            expect(workspace).toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(update).toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(saved).toMatchObject({ ok: true, value: { status: 'completed', output: { locale: 'es' } } });
        }
    } finally { await fixture.close(); }
}, 60000);
