import { expect, it, vi } from 'vitest';
import { bindLeadImport, leadImportSchema } from '../src/composition/lead-import.js';

const context = { scope: { kind: 'workspace' }, principal: { kind: 'owner' }, correlationId: 'c', traceId: 't' } as never;
const failure = { ok: false as const, error: { code: 'unavailable', message: 'stop here' } };

function fixture({ names }: { names: Record<string, string> }) {
    const read = vi.fn(async () => failure);
    const importer = bindLeadImport({ manual: {} as never, read: read as never, canRead: async () => true,
        resolveName: async ({ name }) => names[name] });
    return { read, importer };
}

it('accepts a chat attachment by file name as well as by id', () => {
    expect(leadImportSchema.safeParse({ attachmentName: 'new-leads.csv' }).success).toBe(true);
    expect(leadImportSchema.safeParse({}).success).toBe(false);
});

it('imports the file the owner uploaded in chat when the assistant only knows its name', async () => {
    const { read, importer } = fixture({ names: { 'new-leads.csv': 'asset-1' } });
    await importer.importFile({ context, attachmentName: 'new-leads.csv' } as never);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'asset-1' }), undefined);
});

it('names the missing file instead of reporting that it cannot be accessed', async () => {
    const { read, importer } = fixture({ names: {} });
    const result = await importer.importFile({ context, attachmentName: 'nope.csv' } as never);
    expect(read).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('nope.csv') } });
});

it('keeps the contact columns of UTF-16 and semicolon exports', async () => {
    const table = ({ separator }: { separator: string }) => `name${separator}email${separator}source\r\nAna Ruiz${separator}ana@example.test${separator}Google Ads`;
    const files = [Buffer.from(`\uFEFF${table({ separator: '\t' })}`, 'utf16le'), Buffer.from(table({ separator: ';' })), Buffer.from(table({ separator: ',' }))];
    for (const bytes of files) {
        const add = vi.fn(async () => failure);
        const importer = bindLeadImport({ manual: { add } as never, read: vi.fn() as never, canRead: async () => true,
            readLocalImport: (async () => ({ ok: true, value: { name: 'leads.csv', bytes: new Uint8Array(bytes) } })) as never });
        await importer.importPath({ context, path: '/leads.csv', operationId: 'op-1' } as never);
        expect(JSON.stringify(add.mock.calls)).toContain('ana@example.test');
        expect(JSON.stringify(add.mock.calls)).toContain('Google Ads');
    }
});
