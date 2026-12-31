import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createFixture } from './boot-fixture.js';

it('imports a local spreadsheet into Media and returns its original bytes', async () => {
    const fixture = await createFixture({});
    try {
        const started = await fixture.start({});
        if (!started.ok) throw new Error(started.error.message);
        const { studioUrl } = started.value;
        const { origin } = new URL(studioUrl);
        const launch = await fetch(studioUrl, { redirect: 'manual' });
        const cookie = launch.headers.get('set-cookie')?.split(';')[0] ?? '';
        const path = join(fixture.directory, 'March 春.csv');
        const csv = 'Name,Orders\r\nTulips,12\r\n';
        await writeFile(path, csv);
        const response = await fetch(origin + '/api/tools/call', {
            method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'media_import_file', input: { path }, operationId: randomUUID() }),
        });
        const result = await response.json();
        expect(result).toMatchObject({ ok: true, value: { status: 'completed', output: { assetId: expect.any(String) } } });
        const saved = await fetch(origin + '/api/media/' + result.value.output.assetId + '/content', { headers: { cookie } });
        expect(await saved.text()).toBe(csv);
    } finally { await fixture.close(); }
}, 30_000);
