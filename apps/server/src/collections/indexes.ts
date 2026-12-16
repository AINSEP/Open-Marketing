import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import { sql, type Kysely } from 'kysely';
import {
    buildQueryableFieldIndexName, mapFieldKindToCast, validateIdentifierGrammar,
    type ContentTypeFieldDef, type ContentTypeRepoPort, type IndexProvisionerPort, type TeardownIndexProvisionerPort,
} from '@jini-ai/cms/content-types';

/** The site-owned field namespace entries are stored under (no content type declares another owner). */
const fieldNamespace = '$.ext.site.';

/** Real SQLite DDL for Jini's queryable-field indexes.
 * Field names are grammar-gated before they can reach an index name or JSON path; the CAST token is
 * Jini's fixed lookup, never the caller's kind string.
 * @example const indexes = createSqliteCollectionIndexProvisioner({ kernel, entriesTable, contentTypes });
 * @complexity O(f) DDL statements for f queryable fields; each DDL is one kernel call.
 */
export function createSqliteCollectionIndexProvisioner(required: {
    kernel: StorageKernel<Kysely<unknown>, unknown>;
    entriesTable: string;
    contentTypes: ContentTypeRepoPort;
}): IndexProvisionerPort & TeardownIndexProvisionerPort {
    type Field = { workspaceId: string; contentTypeKey: string; fieldName: string };

    async function create(input: Field & { kind: ContentTypeFieldDef['kind'] }): Promise<void> {
        if (!validateIdentifierGrammar({ value: input.fieldName })) throw new Error('Field name is not indexable');
        const name = await buildQueryableFieldIndexName(input);
        const cast = mapFieldKindToCast({ kind: input.kind });
        const path = fieldNamespace + input.fieldName;
        await required.kernel.run(db => sql`CREATE INDEX IF NOT EXISTS ${sql.id(name)} ON ${sql.id(required.entriesTable)}
            (workspace_id, type, CAST(json_extract(fields_json, ${sql.lit(path)}) AS ${sql.raw(cast)}))`.execute(db));
    }

    async function drop(input: Field): Promise<void> {
        const name = await buildQueryableFieldIndexName(input);
        await required.kernel.run(db => sql`DROP INDEX IF EXISTS ${sql.id(name)}`.execute(db));
    }

    return {
        async provisionIndexesForNewContentType({ workspaceId, contentTypeKey, fields }) {
            for (const field of fields) if (field.queryable) await create({ workspaceId, contentTypeKey, fieldName: field.name, kind: field.kind });
        },
        async applyFieldIndexTransitions({ workspaceId, contentTypeKey, transitions }) {
            const current = await required.contentTypes.findByKey({ workspaceId, key: contentTypeKey });
            for (const transition of transitions) {
                if (transition.action === 'none') continue;
                const base = { workspaceId, contentTypeKey, fieldName: transition.fieldName };
                const field = current?.fields.find(candidate => candidate.name === transition.fieldName);
                if (transition.action !== 'teardown' && field?.queryable) {
                    await drop(base);
                    await create({ ...base, kind: field.kind });
                    continue;
                }
                await drop(base);
            }
        },
        async tearDownAllIndexesForContentType({ workspaceId, contentTypeKey }) {
            const current = await required.contentTypes.findByKey({ workspaceId, key: contentTypeKey });
            for (const field of current?.fields ?? []) if (field.queryable) await drop({ workspaceId, contentTypeKey, fieldName: field.name });
        },
    };
}
