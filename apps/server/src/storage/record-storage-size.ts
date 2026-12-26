import { z } from 'zod';
import {
    defaultRecordTableLimitMb, defaultRecordTotalLimitMb, retentionTableSchema, storageTableSchema,
    type DiagnosticRetentionSettings, type RecordStorageView, type RetentionTable, type SqlSession,
} from '@open-marketing/contracts';

type Size = Pick<RecordStorageView, 'databaseBytes' | 'reusableBytes' | 'tables' | 'recordsBytes'>;
export type RecordLimits = { tableBytes: number; totalBytes: number };
type LimitSettings = Pick<DiagnosticRetentionSettings, 'recordTableLimitMb' | 'recordTotalLimitMb'>;

export function recordLimits({ settings }: { settings: LimitSettings }): RecordLimits {
    return { tableBytes: (settings.recordTableLimitMb ?? defaultRecordTableLimitMb) * 1_000_000,
        totalBytes: (settings.recordTotalLimitMb ?? defaultRecordTotalLimitMb) * 1_000_000 };
}

const bytes = z.number().int().nonnegative();
const databaseSize = z.object({ databaseBytes: bytes, reusableBytes: bytes });
const sizeRow = z.object({ name: storageTableSchema, bytes });

async function measureTables({ session }: { session: SqlSession }): Promise<Size['tables']> {
    try {
        const { rows } = await session.query({ text: `SELECT s.tbl_name AS name,SUM(d.pgsize) AS bytes
            FROM sqlite_schema s CROSS JOIN dbstat d ON d.name=s.name
            WHERE d.aggregate=1 AND s.tbl_name IN (SELECT value FROM json_each($1))
            GROUP BY s.tbl_name`, values: [JSON.stringify(storageTableSchema.options)] });
        const allocated = new Map(sizeRow.array().parse(rows).map(row => [row.name, row.bytes]));
        return storageTableSchema.options.map(name => ({ name, bytes: allocated.get(name) ?? 0 }));
    } catch {
        // Alternate SQLite builds may omit dbstat. Age cleanup still works, and no size-driven deletion is attempted.
        return null;
    }
}

export async function measureRecordStorage({ session }: { session: SqlSession }): Promise<Size> {
    const { rows } = await session.query({ text: `SELECT page_count*page_size AS "databaseBytes", freelist_count*page_size AS "reusableBytes"
        FROM pragma_page_count(),pragma_page_size(),pragma_freelist_count()`, values: [] });
    const tables = await measureTables({ session });
    const recordsBytes = tables?.reduce((total, row) =>
        total + (retentionTableSchema.safeParse(row.name).success ? row.bytes : 0), 0) ?? null;
    return { ...databaseSize.parse(rows[0]), tables, recordsBytes };
}

export function storagePressure({ size, limits }: { size: Size; limits: RecordLimits }) {
    const tables: RetentionTable[] = [];
    let excessBytes = Math.max(0, (size.recordsBytes ?? 0) - limits.totalBytes);
    const total = excessBytes > 0;
    for (const row of size.tables ?? []) {
        if (row.bytes <= limits.tableBytes) continue;
        const name = retentionTableSchema.safeParse(row.name);
        if (!name.success) continue;
        tables.push(name.data);
        excessBytes = Math.max(excessBytes, row.bytes - limits.tableBytes);
    }
    return { tables, total, excessBytes };
}
