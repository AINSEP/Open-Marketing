/** Spreadsheet wiring fixtures: a stand-in for the bundled Spreadsheets plugin. They pin OM's side:
 * one engine per owner/workspace, the attachment reader's authority and file-type checks, and the optional loader. */
import { describe, expect, it, vi } from 'vitest';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { bindSpreadsheetTools, loadBundledSpreadsheets, spreadsheetFileReader, type SpreadsheetFileReader, type SpreadsheetsPlugin } from '../src/composition/spreadsheets.js';

const owner = (required: { ownerId: string; workspaceId: string }): CallContext => ({ scope: required,
    principal: { kind: 'owner', ownerId: required.ownerId }, correlationId: 'sheet-correlation', traceId: 'sheet-trace' });
const context = owner({ ownerId: 'sheet-owner', workspaceId: 'workspace-a' });
const schema = { type: 'object', properties: { table: { type: 'string' } } };

function pluginFixture() {
    const engines: { calls: string[] }[] = [];
    const plugin: SpreadsheetsPlugin = {
        createSpreadsheetEngine: () => { const engine = { calls: [] as string[], tables: () => [] }; engines.push(engine); return engine; },
        tools: [
            { name: 'spreadsheet_load', description: 'Load a CSV.', searchKeywords: ['csv'], inputSchema: schema, needsAttachment: true },
            { name: 'spreadsheet_query', description: 'Query a table.', searchKeywords: ['group by'], inputSchema: schema, needsAttachment: false },
        ],
        async invokeTool({ engine, name, input, readAttachment }) {
            (engine as unknown as { calls: string[] }).calls.push(name);
            if (name === 'spreadsheet_load') {
                const file = await readAttachment(input as { attachmentName?: string });
                return file.ok ? { ok: true, value: file.value } : file;
            }
            return name === 'spreadsheet_query' && (input as { steps?: unknown }).steps === 'bad' ? { ok: false, code: 'too_many_rows', message: 'Too big.' } : { ok: true, value: { rows: [] } };
        },
    };
    return { plugin, engines };
}

describe('spreadsheet tools', () => {
    it('registers om_ read tools with the plugin schema and search keywords', () => {
        const tools = bindSpreadsheetTools({ plugin: pluginFixture().plugin, readFile: async () => ({ ok: true, value: { name: 'a.csv', text: 'x' } }) });
        expect(tools.map(tool => [tool.name, tool.policy, tool.searchKeywords])).toEqual([['om_spreadsheet_load', 'read', ['csv']], ['om_spreadsheet_query', 'read', ['group by']]]);
        expect(tools[0]!.inputSchema).toEqual(schema);
    });

    it('keeps one engine per owner and workspace', async () => {
        const { plugin, engines } = pluginFixture();
        const query = bindSpreadsheetTools({ plugin, readFile: async () => ({ ok: true, value: { name: 'a.csv', text: 'x' } }) })[1]!;
        await query.invoke({ context, input: {} });
        await query.invoke({ context, input: {} });
        await query.invoke({ context: owner({ ownerId: 'sheet-owner', workspaceId: 'workspace-b' }), input: {} });
        expect(engines.map(engine => engine.calls.length)).toEqual([2, 1]);
    });

    it('maps plugin failures to OM errors and passes file text to the plugin', async () => {
        const readFile = vi.fn<SpreadsheetFileReader>(async () => ({ ok: true, value: { name: 'sales.csv', text: 'a,b' } }));
        const [load, query] = bindSpreadsheetTools({ plugin: pluginFixture().plugin, readFile });
        expect(await load!.invoke({ context, input: { attachmentName: 'sales.csv' } })).toEqual({ ok: true, value: { name: 'sales.csv', text: 'a,b' } });
        expect(readFile).toHaveBeenCalledWith(expect.objectContaining({ attachmentName: 'sales.csv' }));
        expect(await query!.invoke({ context, input: { steps: 'bad' } })).toMatchObject({ ok: false, error: { code: 'limit_exceeded', message: 'Too big.' } });
    });
});

function readerFixture(required: { name?: string; kind?: string; allowed?: boolean; bytes?: Uint8Array; resolved?: string }) {
    const canRead = vi.fn(async () => required.allowed ?? true);
    const read = vi.fn(async () => ({ ok: true as const, value: { asset: { record: { originalFilename: required.name ?? 'sales.csv', kind: required.kind ?? 'document' } }, bytes: required.bytes ?? new TextEncoder().encode('a,b\n1,2') } }));
    const resolveName = vi.fn(async () => required.resolved);
    return { canRead, read, reader: spreadsheetFileReader({ read: read as never, canRead, resolveName }) };
}

describe('spreadsheet file reader', () => {
    const failure = (result: Outcome<unknown>) => result.ok ? 'ok' : result.error.code;

    it('reads an attached CSV by id or by name and checks access before and after the read', async () => {
        const { reader, canRead, read } = readerFixture({ resolved: 'att-1' });
        expect(await reader({ context, attachmentName: 'sales.csv' })).toEqual({ ok: true, value: { name: 'sales.csv', text: 'a,b\n1,2' } });
        expect(canRead).toHaveBeenCalledTimes(2);
        expect(read).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'att-1', maxBytes: 10_000_000 }), expect.anything());
    });

    it('refuses unattached, unreadable, wrong-type and non-document files', async () => {
        expect(failure(await readerFixture({}).reader({ context, attachmentName: 'x.csv' }))).toBe('invalid_input');
        expect(failure(await readerFixture({ allowed: false }).reader({ context, attachmentId: 'att-1' }))).toBe('forbidden');
        expect(failure(await readerFixture({ name: 'book.xlsx' }).reader({ context, attachmentId: 'att-1' }))).toBe('invalid_input');
        expect(failure(await readerFixture({ kind: 'image' }).reader({ context, attachmentId: 'att-1' }))).toBe('invalid_input');
    });

    it('falls back to Windows-1252 text for non UTF-8 exports', async () => {
        const result = await readerFixture({ name: 'a.tsv', bytes: Uint8Array.from([0x61, 0x09, 0xe9]) }).reader({ context, attachmentId: 'att-1' });
        expect(result).toEqual({ ok: true, value: { name: 'a.tsv', text: 'a\t\u00e9' } });
    });
});

describe('bundled spreadsheets loader', () => {
    it('is absent until the bundle is built and rejects a module of the wrong shape', async () => {
        const { plugin } = pluginFixture();
        expect(await loadBundledSpreadsheets({ projectRoot: '/repo', exists: async () => false, load: async () => { throw new Error('unreachable'); } })).toBeUndefined();
        const path = '/repo/content/agent-plugins/spreadsheets/io.github.ainsep.openmarketing/dist/index.mjs';
        const exists = vi.fn(async (input: { path: string }) => input.path !== "");
        expect(await loadBundledSpreadsheets({ projectRoot: '/repo', exists, load: async () => ({ ...plugin }) })).toBeDefined();
        expect(exists).toHaveBeenCalledWith({ path });
        expect(await loadBundledSpreadsheets({ projectRoot: '/repo', exists, load: async () => ({}) })).toBeUndefined();
    });
});
