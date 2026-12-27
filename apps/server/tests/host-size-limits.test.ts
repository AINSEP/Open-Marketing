import { expect, it } from 'vitest';
import { chatDocumentMaxBytes, type CallContext } from '@open-marketing/contracts';
import { leadImportSchema } from '../src/composition/lead-import.js';
import { leadRowsSchema } from '../src/composition/browser-lead-import.js';
import { readByteLimit } from '../src/composition/host-limits.js';
import { mediaDefinitions } from '../src/om-tools/media.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'c', traceId: 't' };
type Deps = Parameters<typeof mediaDefinitions>[0];

it('takes more than a hundred lead rows in one call', () => {
    const rows = Array.from({ length: 500 }, (_, index) => ({ name: 'Lead ' + index, source: 'list', email: 'lead' + index + '@example.test' }));
    expect(leadImportSchema.safeParse({ rows }).success).toBe(true);
    expect(leadRowsSchema.safeParse({ rows: rows.map(({ name, source, email }) => ({ name, source, email })), tag: 'imported' }).success).toBe(true);
});

it.each([{ host: undefined, expected: chatDocumentMaxBytes }, { host: 500_000_000, expected: 500_000_000 }])(
    'reads a local import up to $expected bytes', async ({ host, expected }) => {
        const asked: number[] = [];
        const readLocalImport: Deps['readLocalImport'] = async input => { asked.push(input.maxBytes); return { ok: false, error: { code: 'unavailable', message: 'stop', retryable: false } }; };
        const tool = mediaDefinitions({ media: {} as NonNullable<Deps['media']>, readLocalImport, localImportMaxBytes: host })
            .find(item => item.name === 'media_import_file')!;
        await tool.invoke({ context, input: { path: '/tmp/clip.mp4' } });
        expect(asked).toEqual([expected]);
    });

it('reads a host byte limit only when it is a positive whole number', () => {
    expect(readByteLimit({ value: '2000000' })).toBe(2_000_000);
    for (const value of [undefined, '', '0', '-1', '1.5', 'lots']) expect(readByteLimit({ value })).toBeUndefined();
});

it('lists a hundred media items a page', () => {
    const list = mediaDefinitions({ media: {} as NonNullable<Deps['media']> }).find(item => item.name === 'om_media_list')!;
    expect(list.parse({ input: { limit: 100 } }).ok).toBe(true);
    expect(list.parse({ input: { limit: 101 } }).ok).toBe(false);
});
