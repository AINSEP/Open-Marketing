/** Regression: the assistant can read OM's own data model (schema + counts), never row contents. */
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { createSqliteDataSchemaReader } from '../src/composition/data-schema.js';
import { dataDescribeDefinitions, dataDescribeToolName } from '../src/om-tools/data-describe.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'data-correlation', traceId: 'data-trace', runId: 'data-run' };
const secret = 'sk-live-SECRET-ROW-VALUE';

function withDatabase(required: { run(input: { native: Database.Database }): Promise<void> }): () => Promise<void> {
    return async () => {
        const directory = mkdtempSync(join(tmpdir(), 'om-data-describe-'));
        const native = new Database(join(directory, 'om.sqlite'));
        try { await required.run({ native }); } finally { native.close(); rmSync(directory, { recursive: true, force: true }); }
    };
}

it('describes tables, columns, links and row counts without returning rows', withDatabase({ async run({ native }) {
    native.exec(`CREATE TABLE om_schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE "z_campaigns" (campaign_id TEXT PRIMARY KEY, name TEXT NOT NULL, api_token TEXT);
        CREATE TABLE a_ads (ad_id TEXT NOT NULL PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES z_campaigns (campaign_id), parent_campaign TEXT REFERENCES z_campaigns, body TEXT);
        INSERT INTO om_schema_migrations VALUES (1, 'init');
        INSERT INTO z_campaigns VALUES ('c1', 'Spring', '${secret}'), ('c2', 'Summer', '${secret}');
        INSERT INTO a_ads VALUES ('a1', 'c1', 'c1', '${secret}'), ('a2', 'c1', NULL, 'x'), ('a3', 'c2', NULL, 'y');
        CREATE TABLE seq_probe (id INTEGER PRIMARY KEY AUTOINCREMENT);`);
    const observer = { observe: () => undefined };
    const database = bindServerDatabase({ native, observer, context });
    const [definition] = dataDescribeDefinitions({ reader: createSqliteDataSchemaReader({ reads: database.reads }) });
    expect(definition).toMatchObject({ name: dataDescribeToolName, policy: 'read', effects: ['read'] });
    expect(definition.description).toContain('assistant_render_ui');
    expect(definition.exactApproval).toBeUndefined();

    const result = await definition.invoke({ context, input: {} });
    expect(result).toEqual({ ok: true, value: { engine: 'sqlite', tables: [
        { name: 'a_ads', rowCount: 3, columns: [
            { name: 'ad_id', type: 'TEXT', notNull: true, primaryKey: true },
            { name: 'campaign_id', type: 'TEXT', notNull: true },
            { name: 'parent_campaign', type: 'TEXT' },
            { name: 'body', type: 'TEXT' }],
        links: [{ column: 'parent_campaign', to: 'z_campaigns.campaign_id' }, { column: 'campaign_id', to: 'z_campaigns.campaign_id' }] },
        { name: 'om_schema_migrations', rowCount: 1, internal: true, columns: [
            { name: 'version', type: 'INTEGER', primaryKey: true }, { name: 'name', type: 'TEXT', notNull: true }], links: [] },
        { name: 'seq_probe', rowCount: 0, columns: [{ name: 'id', type: 'INTEGER', primaryKey: true }], links: [] },
        { name: 'z_campaigns', rowCount: 2, columns: [
            { name: 'campaign_id', type: 'TEXT', primaryKey: true }, { name: 'name', type: 'TEXT', notNull: true }, { name: 'api_token', type: 'TEXT' }], links: [] },
    ] } });
    const json = JSON.stringify(result);
    for (const rowValue of [secret, 'Spring', 'Summer', 'c1', 'a1', 'init']) expect(json).not.toContain(`"${rowValue}"`);
    expect(json).not.toContain('sqlite_sequence');

    const narrowed = await definition.invoke({ context, input: { tables: ['z_campaigns'] } });
    expect(narrowed.ok && narrowed.value).toMatchObject({ tables: [{ name: 'z_campaigns', rowCount: 2 }] });
    expect(narrowed.ok && (narrowed.value as { tables: unknown[] }).tables).toHaveLength(1);

    const withCollections = createSqliteDataSchemaReader({ reads: database.reads, collections: { async describe() {
        return { ok: true, value: [{ key: 'influencers', label: 'Influencers', status: 'active', entries: 2,
            fields: [{ name: 'name', kind: 'text', required: true, queryable: true }, { name: 'handle', kind: 'text' }] }] };
    } } });
    const described = await withCollections.describe({});
    expect(described).toMatchObject({ ok: true, value: { engine: 'sqlite',
        collections: [{ key: 'influencers', label: 'Influencers', status: 'active', entries: 2,
            fields: [{ name: 'name', kind: 'text', required: true, queryable: true }, { name: 'handle', kind: 'text' }] }] } });
} }));

it('lists nothing when no reader is composed', () => {
    expect(dataDescribeDefinitions({})).toEqual([]);
});
