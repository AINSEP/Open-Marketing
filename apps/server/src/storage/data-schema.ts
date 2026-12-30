/** SQLite adapter for the read-only data-model tool. Reads sqlite_master and PRAGMA table functions
 * through the server's autocommit read lease; it never selects row contents. */
import type { SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { z } from 'zod';
import type { CollectionSchemaReader, DataModel, DataModelTable, DataSchemaReader } from '../om-tools/data-describe.js';
import { localFailure } from '../composition/local-auth.js';

const tableRows = z.array(z.strictObject({ name: z.string() }));
const columnRows = z.array(z.strictObject({ name: z.string(), type: z.string(), not_null: z.number(), pk: z.number() }));
const linkRows = z.array(z.strictObject({ table: z.string(), from: z.string(), to: z.string().nullable() }));
const countRows = z.tuple([z.strictObject({ n: z.number().int().nonnegative() })]);

type Columns = z.infer<typeof columnRows>;
type Links = z.infer<typeof linkRows>;
type RawTable = { name: string; columns: Columns; links: Links; rowCount: number };

/** Migration ledgers are bookkeeping, not business data. */
function isInternal(required: { name: string }): boolean {
    return /(^|_)migrations$/u.test(required.name);
}

function quoteIdentifier(required: { name: string }): string {
    return '"' + required.name.replaceAll('"', '""') + '"';
}

async function readTable(required: { session: SqlSession; name: string }): Promise<RawTable> {
    const { session, name } = required;
    const columns = columnRows.parse((await session.query({ text: 'SELECT name, type, "notnull" AS not_null, pk FROM pragma_table_info($1) ORDER BY cid', values: [name] })).rows);
    const links = linkRows.parse((await session.query({ text: 'SELECT "table", "from", "to" FROM pragma_foreign_key_list($1) ORDER BY id, seq', values: [name] })).rows);
    const [count] = countRows.parse((await session.query({ text: 'SELECT count(*) AS n FROM ' + quoteIdentifier({ name }) })).rows);
    return { name, columns, links, rowCount: count.n };
}

/** A foreign key without a named parent column refers to the parent's primary key. */
function linkTarget(required: { link: Links[number]; primaryKeys: ReadonlyMap<string, string> }): string {
    const { link } = required;
    return link.table + '.' + (link.to ?? required.primaryKeys.get(link.table) ?? 'rowid');
}

function shapeTable(required: { table: RawTable; primaryKeys: ReadonlyMap<string, string> }): DataModelTable {
    const { table, primaryKeys } = required;
    return { name: table.name, rowCount: table.rowCount, ...(isInternal(table) ? { internal: true as const } : {}),
        columns: table.columns.map(column => ({ name: column.name, type: column.type,
            ...(column.not_null ? { notNull: true as const } : {}), ...(column.pk ? { primaryKey: true as const } : {}) })),
        links: table.links.map(link => ({ column: link.from, to: linkTarget({ link, primaryKeys }) })) };
}

/** Tables sorted by name; SQLite's own sqlite_* tables are left out. Collections are read after
 * the table transaction releases the SQLite lane, never inside it.
 * @complexity O(t) queries for t tables, each PRAGMA bounded by that table's columns/keys; count(*) is O(rows).
 */
export function createSqliteDataSchemaReader(required: { reads: UnitOfWork; collections?: CollectionSchemaReader }): DataSchemaReader {
    return { async describe({ tables }) {
        try {
            const model = await required.reads.transaction({ work: ({ session }) => readModel({ session, tables }) });
            if (!required.collections) return { ok: true, value: model };
            const collections = await required.collections.describe();
            return collections.ok ? { ok: true, value: { ...model, collections: [...collections.value] } } : { ok: false, error: collections.error };
        }
        catch { return localFailure({ message: 'The database schema could not be read' }); }
    } };
}

async function readModel(required: { session: SqlSession; tables?: readonly string[] }): Promise<DataModel> {
    const { session, tables } = required;
    const listed = tableRows.parse((await session.query({ text: "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name" })).rows);
    const wanted = tables ? new Set(tables) : null;
    const raw: RawTable[] = [];
    for (const { name } of listed) if (!wanted || wanted.has(name)) raw.push(await readTable({ session, name }));
    const primaryKeys = new Map(raw.flatMap(table => table.columns.filter(column => column.pk === 1).map(column => [table.name, column.name] as const)));
    return { engine: 'sqlite', tables: raw.map(table => shapeTable({ table, primaryKeys })) };
}
