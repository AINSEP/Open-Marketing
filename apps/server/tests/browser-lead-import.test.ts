import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindBrowserLeadImport, leadRowsSchema } from '../src/composition/browser-lead-import.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const other = { ...context, scope: { ...context.scope, workspaceId: 'other' } };
const riley = { name: 'Riley', source: 'Directory', email: 'riley@example.test' };
const pat = { name: 'Pat', source: 'Directory', email: 'pat@example.test' };
const manifest = { context, rows: [riley, pat, pat], tag: 'December' };

function fixture() {
    let clock = 1000;
    const importRow = vi.fn<Parameters<typeof bindBrowserLeadImport>[0]['manual']['importRow']>()
        .mockResolvedValue({ ok: true, value: { lead: null } });
    const importer = bindBrowserLeadImport({ manual: {
        async inspect(input) {
            return { ok: true, value: { exists: input.row.email === riley.email, roots: [],
                identifiers: [{ kind: 'email', raw: input.row.email ?? '' }] } };
        },
        importRow, now: () => clock, previewSignature: input =>
            createHmac('sha256', 'fixture').update(JSON.stringify([input.context.scope, input.manifest])).digest('hex'),
    } });
    return { importer, importRow, expire: () => { clock += 15 * 60_000; } };
}
async function preview({ importer }: Pick<ReturnType<typeof fixture>, 'importer'>) {
    const result = await importer.previewRows(manifest);
    if (!result.ok) throw new Error('Expected preview fixture');
    return result.value;
}

it('stages only distinct new rows without writes and rechecks existing identities at commit', async () => {
    const f = fixture();
    const result = await preview(f);
    expect(result).toMatchObject({ rows: 3, new: 1, consent: 'unknown' });
    expect(f.importRow).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('@example.test');
    const committed = await f.importer.commitRows({ ...manifest, previewToken: result.previewToken, operationId: 'import' });
    expect(committed).toMatchObject({ ok: true, value: { added: 0, skipped: 3, rejected: [] } });
    expect(f.importRow).toHaveBeenCalledOnce();
    expect(f.importRow.mock.calls[0][0]).toMatchObject({ row: { ...pat, consent: 'unknown' }, tag: 'December' });
});

it('does not commit a modified row list, tag, foreign workspace, or expired preview', async () => {
    const f = fixture();
    const { previewToken } = await preview(f);
    const commit = { ...manifest, previewToken, operationId: 'import' };
    for (const patch of [{ tag: 'Different' }, { context: other }, { rows: [{ ...pat, source: 'Different' }] }]) {
        expect(await f.importer.commitRows({ ...commit, ...patch })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    f.expire();
    expect(await f.importer.commitRows(commit)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.importRow).not.toHaveBeenCalled();
});

it('rejects a name without an identity and any consent claim on a browser row independently', () => {
    expect(leadRowsSchema.safeParse({ tag: manifest.tag, rows: [{ name: 'Pat', source: 'Directory' }] }).success).toBe(false);
    expect(leadRowsSchema.safeParse({ tag: manifest.tag, rows: [{ ...pat, consent: 'reported_granted' }] }).success).toBe(false);
});

it('carries a preview of a thousand rows through to commit', async () => {
    const f = fixture();
    const rows = Array.from({ length: 1000 }, (_, index) => ({ name: 'Lead ' + index, source: 'Directory', email: 'lead' + index + '@example.test' }));
    const batch = { context, rows, tag: 'December' };
    const result = await f.importer.previewRows(batch);
    if (!result.ok) throw new Error('Expected preview fixture');
    expect(await f.importer.commitRows({ ...batch, previewToken: result.value.previewToken, operationId: 'import' }))
        .toMatchObject({ ok: true, value: { skipped: 1000, rejected: [] } });
    expect(f.importRow).toHaveBeenCalledTimes(1000);
});
