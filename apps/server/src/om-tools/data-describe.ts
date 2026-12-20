import { z } from 'zod';
import type { Outcome } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import { fitsToolOutput } from '../om-tool-schema.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from './service-definition.js';

export const dataDescribeToolName = 'om_data_describe';

const nameSchema = z.string().min(1).max(128);
const columnSchema = z.strictObject({ name: nameSchema, type: z.string().max(128), notNull: z.literal(true).optional(), primaryKey: z.literal(true).optional() });
/** One foreign key column; `to` is written `table.column`. */
const linkSchema = z.strictObject({ column: nameSchema, to: z.string().max(258) });
const tableSchema = z.strictObject({ name: nameSchema, rowCount: z.number().int().nonnegative(), internal: z.literal(true).optional(),
    columns: z.array(columnSchema).max(2000), links: z.array(linkSchema).max(2000) });
const collectionFieldSchema = z.strictObject({ name: nameSchema, kind: z.string().max(64),
    required: z.literal(true).optional(), queryable: z.literal(true).optional() });
const collectionSchema = z.strictObject({ key: nameSchema, label: z.string().max(256),
    status: z.enum(['active', 'deprecated', 'tombstone']), entries: z.number().int().nonnegative(),
    fields: z.array(collectionFieldSchema).max(2000) });
export const dataModelSchema = z.strictObject({ engine: z.literal('sqlite'), tables: z.array(tableSchema).max(1000),
    collections: z.array(collectionSchema).max(1000).optional() });
export type DataModel = z.infer<typeof dataModelSchema>;
export type DataModelTable = z.infer<typeof tableSchema>;
export type DataModelCollection = z.infer<typeof collectionSchema>;

const inputSchema = z.strictObject({ tables: z.array(nameSchema).min(1).max(200).optional().describe('Exact table names to include. Omit for the full data model.') });

/** Schema-only Collections projection; entry contents never cross this port. */
export interface CollectionSchemaReader {
    describe(): Promise<Outcome<readonly DataModelCollection[]>>;
}

/** Narrow read-only port: schema and row counts of the app database, never row contents. */
export interface DataSchemaReader {
    describe(required: { tables?: readonly string[] }): Promise<Outcome<DataModel>>;
}

const description = `Read database tables, columns, relationships and row counts.
Use when: You need to explain how Open Marketing stores its records or how tables and Collections are related.
Don't use when: You are looking for the records inside a Collection — use collections_entry_list instead.
Arguments: Pass specific table names to narrow a large result. Tables marked internal hold migration bookkeeping.
Returns: Table columns, foreign-key links and counts, plus Collection fields and entry counts. Use tables to draw the schema with assistant_render_ui.
Side effects: None; read-only.
Fails when: The table selection is invalid or the full response cannot fit and needs narrowing (invalid_input).`;

/** Read-only data-model tool. No approval card: it reads schema metadata and counts only.
 * @complexity O(1) declaration; one reader call bounded by the 64 KiB tool output limit.
 */
export function dataDescribeDefinitions(required: { reader?: DataSchemaReader }): OmToolDefinition[] {
    const reader = required.reader;
    if (!reader) return [];
    const definition = { ...serviceDefinition({ name: dataDescribeToolName, capability: 'Database tables, columns, links and row counts (data model)',
        policy: 'read', schema: inputSchema, outputSchema: dataModelSchema,
        async invoke({ value }) {
            const model = await reader.describe(value);
            if (model.ok && !fitsToolOutput({ value: model.value }))
                return localFailure({ code: 'invalid_input', message: 'The data model is too large for one result; pass tables to narrow it' });
            return model;
        } }),
        search: { keywords: ['database schema', 'tables', 'columns', 'relationships', 'data model'],
            queries: ['What tables are in the app and how are they connected?', 'Can you show me the database structure?'] } };
    return [{ ...definition, description }];
}
