import { SqlContentTypeRepo } from '@jini-ai/cms/content-types/sql';
import { createSqliteCollectionIndexProvisioner } from '../src/collections/indexes.js';
/** Collections: Jini's content-type and entry tools bound to one workspace, with an OM-owned
 * reviewed entry deletion. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { createSqliteFixture } from '@open-marketing/om-db/testing';
import type { CollectionsHost } from '../src/collections/types.js';
import { createMemoryCollectionsHost } from '../src/collections/memory.js';
import { createSqlCollectionsHost } from '../src/collections/sql.js';
import { collectionsDefinitions } from '../src/om-tools/collections.js';

const workspaceId = 'workspace-one';
const context: CallContext = { scope: { ownerId: 'owner-one', workspaceId },
    principal: { kind: 'owner', ownerId: 'owner-one' }, correlationId: 'collections-correlation', traceId: 'collections-trace' };
const now = 1_792_000_000_000;

function counters() {
    let value = 0;
    return { clock: { now: () => now }, ids: { next: () => 'id-' + (++value) } };
}

const influencerFields = [{ name: 'name', kind: 'text', required: true, queryable: true },
    { name: 'handle', kind: 'text', required: false, queryable: false }] as const;

function tool({ host, name }: { host: CollectionsHost; name: string }) {
    const found = host.tools.find(candidate => candidate.name === name);
    if (!found) throw new Error('Missing collections tool ' + name);
    return found;
}

async function defineInfluencers(host: CollectionsHost) {
    return tool({ host, name: 'collections_content_type_define' }).invoke({ context,
        input: { key: 'influencers', label: 'Influencers', fields: influencerFields } });
}

function entryInput(required: { slug: string; name: string; handle: string }) {
    return { type: 'influencers', slug: required.slug, title: required.name,
        fieldsJson: { ext: { site: { name: required.name, handle: required.handle } } } };
}

it('defines a type, adds, lists, updates and deletes entries in one workspace', async () => {
    const { clock, ids } = counters();
    const collections = createMemoryCollectionsHost({ workspaceId, clock, ids });

    const defined = await defineInfluencers(collections);
    expect(defined.ok && defined.value).toMatchObject({ contentType: { key: 'influencers', status: 'active', version: 1 } });

    const create = tool({ host: collections, name: 'collections_entry_create' });
    const first = await create.invoke({ context, input: entryInput({ slug: 'ada', name: 'Ada', handle: '@ada' }) });
    const second = await create.invoke({ context, input: entryInput({ slug: 'grace', name: 'Grace', handle: '@grace' }) });
    expect(first.ok && second.ok).toBe(true);

    const list = tool({ host: collections, name: 'collections_entry_list' });
    const listed = await list.invoke({ context, input: { type: 'influencers' } });
    expect(listed.ok && (listed.value as { items: unknown[] }).items).toHaveLength(2);

    const created = (first.ok ? first.value : undefined) as { entry: { id: string; version: number } };
    const updated = await tool({ host: collections, name: 'collections_entry_update' }).invoke({ context,
        input: { id: created.entry.id, expectedVersion: created.entry.version, title: 'Ada Lovelace' } });
    expect(updated.ok && updated.value).toMatchObject({ entry: { id: created.entry.id, title: 'Ada Lovelace', version: 2 } });

    const remove = tool({ host: collections, name: 'collections_entry_delete' });
    const stale = await remove.invoke({ context, input: { id: created.entry.id, expectedVersion: created.entry.version } });
    expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } });

    const reviewed = await remove.review!({ context, input: { id: created.entry.id, expectedVersion: 2 } });
    expect(reviewed.ok && reviewed.value).toMatchObject({ name: 'Ada Lovelace', kind: 'Collection entry (influencers)' });
    const deleted = await remove.invoke({ context, input: { id: created.entry.id, expectedVersion: 2 } });
    expect(deleted).toEqual({ ok: true, value: { id: created.entry.id, deleted: true } });

    const remaining = await list.invoke({ context, input: { type: 'influencers' } });
    expect(remaining.ok && (remaining.value as { items: { slug: string }[] }).items.map(entry => entry.slug)).toEqual(['grace']);

    const described = await collections.describe();
    expect(described.ok && described.value).toMatchObject([{ key: 'influencers', label: 'Influencers', status: 'active', entries: 1,
        fields: [{ name: 'name', kind: 'text', required: true, queryable: true }, { name: 'handle', kind: 'text' }] }]);
    expect(collections.events().map(event => event.name)).toEqual(expect.arrayContaining(['entry.created', 'entry.updated']));
    expect(collections.events().every(event => event.workspaceId === workspaceId)).toBe(true);
});

it('refuses a call context from another workspace', async () => {
    const { clock, ids } = counters();
    const collections = createMemoryCollectionsHost({ workspaceId, clock, ids });
    const foreign: CallContext = { ...context, scope: { ...context.scope, workspaceId: 'workspace-two' } };
    const listed = await tool({ host: collections, name: 'collections_entry_list' }).invoke({ context: foreign, input: {} });
    expect(listed).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const defined = await tool({ host: collections, name: 'collections_content_type_define' }).invoke({ context: foreign,
        input: { key: 'influencers', label: 'Influencers', fields: influencerFields } });
    expect(defined).toMatchObject({ ok: false, error: { code: 'forbidden' } });
});

it('classifies deletion as destructive and listing as read', () => {
    const { clock, ids } = counters();
    const definitions = collectionsDefinitions({ collections: createMemoryCollectionsHost({ workspaceId, clock, ids }) });
    expect(definitions.find(definition => definition.name === 'collections_entry_delete')).toMatchObject({ policy: 'destructive', effects: ['destructive'] });
    expect(definitions.find(definition => definition.name === 'collections_entry_list')).toMatchObject({ policy: 'read', effects: ['read'] });
    expect(definitions.find(definition => definition.name === 'collections_content_type_tombstone')).toMatchObject({ policy: 'write' });
    expect(definitions.find(definition => definition.name === 'collections_content_type_list')?.inputSchema).toBeDefined();
});

it('persists collections across host instances and isolates workspaces', async () => {
    const migration = readFileSync(new URL('../migrations/0012_collections.sql', import.meta.url), 'utf8');
    const fixture = createSqliteFixture({ migrations: [migration] });
    try {
        const { clock, ids } = counters();
        const first = createSqlCollectionsHost({ kernel: fixture.kernel, workspaceId, clock, ids });
        const defined = await defineInfluencers(first);
        expect(defined.ok).toBe(true);
        const created = await tool({ host: first, name: 'collections_entry_create' }).invoke({ context, input: entryInput({ slug: 'ada', name: 'Ada', handle: '@ada' }) });
        expect(created.ok).toBe(true);
        const entry = (created.ok ? created.value : undefined) as { entry: { id: string; version: number } };

        const reopened = createSqlCollectionsHost({ kernel: fixture.kernel, workspaceId, clock, ids });
        const listed = await tool({ host: reopened, name: 'collections_entry_list' }).invoke({ context, input: {} });
        expect(listed.ok && (listed.value as { items: { id: string }[] }).items.map(item => item.id)).toEqual([entry.entry.id]);

        const otherContext: CallContext = { ...context, scope: { ...context.scope, workspaceId: 'workspace-two' } };
        const other = createSqlCollectionsHost({ kernel: fixture.kernel, workspaceId: 'workspace-two', clock, ids });
        const otherList = await tool({ host: other, name: 'collections_entry_list' }).invoke({ context: otherContext, input: {} });
        expect(otherList.ok && (otherList.value as { items: unknown[] }).items).toHaveLength(0);
        const otherTypes = await other.describe();
        expect(otherTypes.ok && otherTypes.value).toHaveLength(0);

        const removed = await tool({ host: reopened, name: 'collections_entry_delete' }).invoke({ context, input: { id: entry.entry.id, expectedVersion: entry.entry.version } });
        expect(removed).toEqual({ ok: true, value: { id: entry.entry.id, deleted: true } });
        const after = await tool({ host: reopened, name: 'collections_entry_list' }).invoke({ context, input: {} });
        expect(after.ok && (after.value as { items: unknown[] }).items).toHaveLength(0);

        const events = await fixture.database.transaction({ work: ({ session }) => session.query({ text: 'SELECT name FROM om_collection_events ORDER BY seq' }) });
        expect(events.rows.map(row => row.name)).toEqual(expect.arrayContaining(['entry.created']));
    } finally { fixture.close(); }
});

it('rebuilds only queryable field indexes and removes them on teardown', async () => {
    const migration = readFileSync(new URL('../migrations/0012_collections.sql', import.meta.url), 'utf8');
    const fixture = createSqliteFixture({ migrations: [migration] });
    const { kernel, native } = fixture;
    try {
        const collections = createSqlCollectionsHost({ kernel, workspaceId, ...counters() });
        expect(await defineInfluencers(collections)).toMatchObject({ ok: true });
        const contentTypes = new SqlContentTypeRepo({ kernel,
            tables: { contentTypes: 'om_content_types', revisions: 'om_content_type_revisions' }, declaredOwners: {} });
        const indexes = createSqliteCollectionIndexProvisioner({ kernel, contentTypes, entriesTable: 'om_collection_entries' });
        const scope = { workspaceId, contentTypeKey: 'influencers' };
        const fields = () => native.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND sql LIKE '%json_extract%'").pluck().all();
        expect(fields()).toEqual([expect.stringContaining('$.ext.site.name')]);
        await indexes.applyFieldIndexTransitions({ ...scope, transitions: [{ action: 'teardown', fieldName: 'name' }] });
        expect(fields()).toEqual([]);
        await indexes.applyFieldIndexTransitions({ ...scope, transitions: [
            { action: 'reprovision', fieldName: 'name' }, { action: 'provision', fieldName: 'handle' },
        ] });
        expect(fields()).toEqual([expect.stringContaining('$.ext.site.name')]);
        await indexes.tearDownAllIndexesForContentType(scope);
        expect(fields()).toEqual([]);
    } finally { fixture.close(); }
});

it('reviews only the current entry and rejects an obsolete delete revision', async () => {
    const collections = createMemoryCollectionsHost({ workspaceId, ...counters() });
    expect(await defineInfluencers(collections)).toMatchObject({ ok: true });
    const created = await tool({ host: collections, name: 'collections_entry_create' })
        .invoke({ context, input: entryInput({ slug: 'sample', name: 'Sample', handle: '@sample' }) });
    if (!created.ok) throw new Error(created.error.message);
    const { entry } = created.value as { entry: { id: string; version: number } };
    const remove = collectionsDefinitions({ collections }).find(item => item.name === 'collections_entry_delete')!;
    const request = { context, input: { id: entry.id, expectedVersion: entry.version } };
    expect(await remove.prepareReview?.({ context, input: {} })).toMatchObject({ error: { code: 'invalid_input' } });
    expect(await remove.prepareReview?.(request)).toMatchObject({ value: { reviewFacts: expect.arrayContaining([{ label: 'Name', value: 'Sample' }]) } });
    expect(await remove.invoke({ context, input: { id: entry.id, expectedVersion: entry.version + 1 } })).toMatchObject({ error: { code: 'conflict' } });
    expect(await remove.invoke(request)).toMatchObject({ value: { id: entry.id, deleted: true } });
    expect(await remove.prepareReview?.(request)).toMatchObject({ ok: false });
});
