import { describe, expect, it } from 'vitest';
import { createSqliteAnalysis } from '@jini-ai/agent-plugins/spreadsheets/sqlite';
import { createDuckDbAnalysis } from '@jini-ai/agent-plugins/spreadsheets/duckdb';

const table = { columns: [{ id: 'c1', name: 'v', type: 'number' as const }], data: { c1: [null, 3, 2] }, rowCount: 3 };
const query = 'SELECT v AS x, v AS x FROM sheet ORDER BY v NULLS FIRST';

for (const engine of ['sqlite', 'duckdb'] as const) describe(engine, () => {
    it('pages nulls and duplicate labels, enforces limits and reports an absent optional peer', async () => {
        const adapter = engine === 'sqlite' ? createSqliteAnalysis() : createDuckDbAnalysis();
        const page = ({ limit, offset = 0 }: { limit: number; offset?: number }) =>
            adapter.query({ table, query, limit, offset, signal: new AbortController().signal });
        const first = await page({ limit: 2 });
        if (engine === 'duckdb' && !first.ok && process.env.SPREADSHEET_SQL_ENGINE !== 'duckdb') {
            expect(first.code).toBe('duckdb_unavailable');
            return;
        }
        const duplicate = engine === 'sqlite' ? 'x_1' : 'x:1';
        expect(first).toEqual({ ok: true, value: { columns: ['x', duplicate], truncated: true, nextOffset: 2,
            rows: [{ x: null, [duplicate]: null }, { x: 2, [duplicate]: 2 }] } });
        expect(await page({ limit: 2, offset: 2 })).toMatchObject({ ok: true, value: { rows: [{ x: 3, [duplicate]: 3 }], truncated: false } });
        expect(await page({ limit: 0 })).toMatchObject({ ok: false });
    });
});
