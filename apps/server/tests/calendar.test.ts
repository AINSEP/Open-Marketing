/** Calendar wiring fixtures: a stand-in for the Jini Calendar plugin on OM's real SQLite pool.
 * The real plugin is not published yet (TODO(jini-calendar-release)); these fixtures pin OM's side:
 * one store per owner/workspace, every store call inside OM's open transaction, reviewed refusals,
 * and the owner-only page route that serves only the fragment's declared assets. */
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { toolResultOutputSchema, toolFailureDetailSchema, type CallContext } from '@open-marketing/contracts';
import { bindCalendarTools, type CalendarPlugin } from '../src/composition/calendar.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { calendarDeclarationPath, loadBundledCalendar } from '../src/composition/calendar-package.js';
import { createCalendarPage, handleCalendarPageRequest, type CalendarPageReader } from '../src/inbound/calendar-page.js';
import type { HttpRequest } from '../src/ports.js';

const owner = (required: { ownerId: string; workspaceId: string }): CallContext => ({ scope: required,
    principal: { kind: 'owner', ownerId: required.ownerId }, correlationId: 'calendar-correlation', traceId: 'calendar-trace' });
const context = owner({ ownerId: 'calendar-owner', workspaceId: 'workspace-a' });
const observer = { observe: vi.fn() };
const schema = { type: 'object', properties: { eventId: { type: 'string' } } };
const entries = [
    ['calendar_list_events', 'read', 'tools/list-events.mjs'], ['calendar_get_event', 'read', 'tools/get-event.mjs'],
    ['calendar_create_event', 'write', 'tools/create-event.mjs'], ['calendar_update_event', 'write', 'tools/update-event.mjs'],
    ['calendar_delete_event', 'destructive', 'tools/delete-event.mjs'],
] as const;
const manifest = { schemaVersion: 1, tools: entries.map(([name, effect, module]) => ({ name, description: 'Calendar ' + name + '.', effect, module, inputSchema: schema })) };

type Store = { workspaceId: string; createdInTransaction: boolean; calls: { tool: string; input: unknown; timeZone: string; inTransaction: boolean }[]; reply?: unknown };

/** Stand-in plugin: the store runs a synchronous statement, as the real SQLite store does. */
function pluginFixture(required: { native: Database.Database }) {
    const stores: Store[] = [];
    const modules = Object.fromEntries(entries.map(([name, , module]) => [module, {
        withWorkspace: ({ store, timeZone }: { store: unknown; timeZone: string }) => ({
            invoke: async ({ input }: { input: unknown }) => {
                const target = store as Store;
                required.native.prepare('SELECT 1').get();
                target.calls.push({ tool: name, input, timeZone, inTransaction: required.native.inTransaction });
                return target.reply ?? { event: { id: 'evt-1', title: 'Launch review' } };
            },
        }),
    }]));
    const plugin: CalendarPlugin = { manifest, modules, createSqliteCalendarStore: ({ db, workspaceId }) => {
        const store: Store = { workspaceId, createdInTransaction: (db as Database.Database).inTransaction, calls: [] };
        stores.push(store);
        return store;
    } };
    return { plugin, stores };
}

function bound(required: { filename?: string; plugin?: (input: CalendarPlugin) => CalendarPlugin } = {}) {
    const native = new Database(required.filename ?? ':memory:');
    const fixture = pluginFixture({ native });
    const plugin = required.plugin ? required.plugin(fixture.plugin) : fixture.plugin;
    const database = bindServerDatabase({ native, context, observer });
    return { ...fixture, native, tools: bindCalendarTools({ plugin, db: native, unit: database.unit, timeZone: 'America/New_York' }) };
}

function tool(required: { tools: ReturnType<typeof bound>['tools']; name: string }) {
    if (!required.tools.ok) throw new Error('Calendar tools failed to bind');
    const found = required.tools.value.find(definition => definition.name === required.name);
    if (!found) throw new Error('Missing ' + required.name);
    return found;
}

describe('calendar tools', () => {
    it('registers the five plugin tools under om_ names with the manifest effects and schemas', () => {
        const { tools } = bound();
        expect(tools.ok && tools.value.map(definition => [definition.name, definition.policy])).toEqual([
            ['om_calendar_list_events', 'read'], ['om_calendar_get_event', 'read'], ['om_calendar_create_event', 'write'],
            ['om_calendar_update_event', 'write'], ['om_calendar_delete_event', 'destructive']]);
        expect(tool({ tools, name: 'om_calendar_create_event' }).inputSchema).toEqual(schema);
        expect(tool({ tools, name: 'om_calendar_delete_event' }).prepareReview).toBeTypeOf('function');
        expect(tool({ tools, name: 'om_calendar_list_events' }).prepareReview).toBeUndefined();
    });

    it('binds one store per owner and workspace, reuses it, and runs every store call inside the open transaction', async () => {
        const { tools, stores, native } = bound();
        const create = tool({ tools, name: 'om_calendar_create_event' });
        const list = tool({ tools, name: 'om_calendar_list_events' });
        const otherWorkspace = owner({ ownerId: 'calendar-owner', workspaceId: 'workspace-b' });
        expect(await create.invoke({ context, input: { title: 'Launch review' } })).toEqual({ ok: true, value: { event: { id: 'evt-1', title: 'Launch review' } } });
        await list.invoke({ context, input: {} });
        await list.invoke({ context: otherWorkspace, input: {} });
        expect(stores).toHaveLength(2);
        expect(stores[0]!.workspaceId).not.toEqual(stores[1]!.workspaceId);
        expect(stores[0]!.workspaceId).toMatch(/^[a-f0-9]{64}$/);
        expect(stores.every(store => store.createdInTransaction)).toBe(true);
        expect(stores[0]!.calls.map(call => [call.tool, call.timeZone, call.inTransaction])).toEqual([
            ['calendar_create_event', 'America/New_York', true], ['calendar_list_events', 'America/New_York', true]]);
        expect(stores[1]!.calls.map(call => call.tool)).toEqual(['calendar_list_events']);
        expect(native.inTransaction).toBe(false);
    });

    it('maps plugin refusals to specific OM errors that name the plugin code', async () => {
        const { tools, stores } = bound();
        const update = tool({ tools, name: 'om_calendar_update_event' });
        await update.invoke({ context, input: { eventId: 'evt-1' } });
        const cases = [['NOT_FOUND', 'invalid_input'], ['CHANGED', 'conflict'], ['ABORTED', 'cancelled'],
            ['CALENDAR_UNAVAILABLE', 'unavailable'], ['INVALID_RANGE', 'invalid_input'],
            ['CALENDAR_PAGE_UNAVAILABLE', 'unavailable'], ['SOURCE_PREFERENCES_UNAVAILABLE', 'unavailable'],
            ['KIND_PREFERENCES_UNAVAILABLE', 'unavailable']] as const;
        for (const [code, expected] of cases) {
            stores[0]!.reply = { error: code };
            const result = await update.invoke({ context, input: { eventId: 'evt-1' } });
            expect(result).toMatchObject({ ok: false, error: { code: expected, message: expect.stringContaining('(' + code + ')') } });
            expect(toolFailureDetailSchema.safeParse(result.ok ? '' : result.error.message).success).toBe(true);
        }
        stores[0]!.reply = { error: 'EVENT_MISMATCH', message: 'plugin text' };
        expect(await update.invoke({ context, input: { eventId: 'evt-1' } })).toMatchObject({ ok: false,
            error: { code: 'invalid_input', message: expect.stringContaining('currentTitle or currentStart') } });
        stores[0]!.reply = 'not an object';
        expect(await update.invoke({ context, input: {} })).toMatchObject({ ok: false, error: { message: expect.stringContaining('CALENDAR_RESULT_INVALID') } });
    });

    it('returns an empty result when reading a missing event and refuses to review deleting it', async () => {
        const { tools, stores, native } = bound();
        try {
            const get = tool({ tools, name: 'om_calendar_get_event' });
            const input = { eventId: 'evt-1' };
            expect(await get.invoke({ context, input })).toMatchObject({ ok: true, value: { event: { id: 'evt-1' } } });
            stores[0]!.reply = { error: 'NOT_FOUND' };
            expect(await get.invoke({ context, input })).toEqual({ ok: true, value: { found: false } });
            const remove = tool({ tools, name: 'om_calendar_delete_event' });
            expect(await remove.prepareReview!({ context, input })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        } finally { native.close(); }
    });

    it('reviews a delete with the stored event title before the destructive call', async () => {
        const { tools, stores } = bound();
        const remove = tool({ tools, name: 'om_calendar_delete_event' });
        const review = await remove.prepareReview!({ context, input: { eventId: 'evt-1', scope: 'series' } });
        expect(JSON.stringify(review)).toContain('Launch review');
        expect(stores[0]!.calls.map(call => call.tool)).toEqual(['calendar_get_event']);
    });

    it('keeps Calendar tools available with the Jini 0.7.33 manifest fields', () => {
        const toolsWithMetadata = manifest.tools.map(entry => ({ ...entry, purpose: 'Manage the calendar.', metadata: { title: 'Calendar' } }));
        const { tools } = bound({ plugin: plugin => ({ ...plugin, manifest: { ...manifest, tools: toolsWithMetadata } }) });
        expect(tool({ tools, name: 'om_calendar_list_events' }).policy).toBe('read');
    });

    it('rejects oversized or non-object input before reaching the plugin', async () => {
        const { tools, stores } = bound();
        const create = tool({ tools, name: 'om_calendar_create_event' });
        expect(await create.invoke({ context, input: { notes: 'x'.repeat(20_000) } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await create.invoke({ context, input: ['not', 'an', 'object'] })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(stores).toHaveLength(0);
    });

    it('accepts keys a newer Jini manifest adds and carries its search metadata', () => {
        const search = { keywords: 'agenda schedule', queries: ["What's on my calendar today?"] };
        const newer = { ...manifest, tools: manifest.tools.map(entry => ({ ...entry, purpose: 'Calendar.', metadata: { title: 'Calendar', search } })) };
        const { tools } = bound({ plugin: plugin => ({ ...plugin, manifest: newer }) });
        expect(tools.ok).toBe(true);
        expect(tool({ tools, name: 'om_calendar_list_events' })).toMatchObject({ search: { keywords: ['agenda schedule'], queries: search.queries } });
    });

    it('refuses an invalid manifest or a missing tool module with a named error', () => {
        const badEffect = bound({ plugin: plugin => ({ ...plugin, manifest: { ...manifest, tools: [{ ...manifest.tools[0]!, effect: 'spend' }] } }) });
        expect(badEffect.tools).toMatchObject({ ok: false, error: { message: expect.stringContaining('CALENDAR_MANIFEST_INVALID') } });
        const missing = bound({ plugin: plugin => ({ ...plugin, modules: {} }) });
        expect(missing.tools).toMatchObject({ ok: false, error: { message: expect.stringContaining('tools/list-events.mjs') } });
    });
});

const request = (required: { path: string; method?: HttpRequest['method'] }): HttpRequest => ({ method: required.method ?? 'GET', path: required.path, headers: {}, query: {} });

/** Mirrors the Jini reader contract: assets are admitted per verdict object by reading its fragment. */
function readerFixture() {
    const admitted = new WeakMap<object, Set<string>>();
    let verdict: object | undefined = { digest: 'v1' };
    const reads: object[] = [];
    const reader: CalendarPageReader = {
        findVerdict: async () => verdict,
        readFragment: async ({ plugin, entryPath }) => {
            reads.push(plugin);
            admitted.set(plugin, new Set(['ui/calendar.css', 'ui/calendar.js']));
            return { html: '<section class="jini-calendar" data-entry="' + entryPath + '"></section>', assets: ['ui/calendar.css', 'ui/calendar.js'] };
        },
        readAsset: async ({ plugin, assetPath }) => {
            if (!admitted.get(plugin)?.has(assetPath)) throw new Error('Unsafe agent plugin HTML fragment');
            return { body: new TextEncoder().encode('/* ' + assetPath + ' */'), contentType: assetPath.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8' };
        },
    };
    return { reader, reads, setVerdict: (next: { verdict: object | undefined }) => { verdict = next.verdict; } };
}

describe('calendar page route', () => {
    it('serves the fragment with asset URLs and only the declared assets', async () => {
        const fixture = readerFixture();
        const calendar = createCalendarPage({ reader: fixture.reader });
        const page = await handleCalendarPageRequest({ request: request({ path: '/api/addons/v1/calendar-page' }), context, calendar, observer });
        expect(page).toMatchObject({ status: 200, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
            body: { ok: true, value: { html: expect.stringContaining('ui/calendar.html'), assets: ['/api/addons/v1/calendar-assets/ui/calendar.css', '/api/addons/v1/calendar-assets/ui/calendar.js'] } } });
        const asset = await handleCalendarPageRequest({ request: request({ path: '/api/addons/v1/calendar-assets/ui/calendar.js' }), context, calendar, observer });
        expect(asset).toMatchObject({ status: 200, contentType: 'text/javascript; charset=utf-8' });
        expect(Buffer.from(asset.body as Uint8Array).toString('utf8')).toBe('/* ui/calendar.js */');
        for (const path of ['/api/addons/v1/calendar-assets/lib/sqlite-store.js', '/api/addons/v1/calendar-assets/../secret.js', '/api/addons/v1/calendar-assets/ui/calendar.html']) {
            expect(await handleCalendarPageRequest({ request: request({ path }), context, calendar, observer })).toMatchObject({ status: 404 });
        }
    });

    it("tells the page the owner's configured time zone so it shows the same clock as the assistant", async () => {
        const calendar = createCalendarPage({ reader: readerFixture().reader, timeZone: 'America/Los_Angeles' });
        const page = await handleCalendarPageRequest({ request: request({ path: '/api/addons/v1/calendar-page' }), context, calendar, observer });
        expect(page).toMatchObject({ status: 200, body: { ok: true, value: { timeZone: 'America/Los_Angeles' } } });
    });

    it('refuses a non-owner principal, a write method and an inactive plugin', async () => {
        const fixture = readerFixture();
        const calendar = createCalendarPage({ reader: fixture.reader });
        const delegated: CallContext = { ...context, principal: { kind: 'owner', ownerId: 'someone-else' } };
        expect(await handleCalendarPageRequest({ request: request({ path: '/api/addons/v1/calendar-page' }), context: delegated, calendar, observer }))
            .toMatchObject({ status: 403, body: { ok: false, error: { code: 'forbidden' } } });
        expect(await handleCalendarPageRequest({ request: request({ path: '/api/addons/v1/calendar-page', method: 'POST' }), context, calendar, observer }))
            .toMatchObject({ status: 400 });
        fixture.setVerdict({ verdict: undefined });
        expect(await handleCalendarPageRequest({ request: request({ path: '/api/addons/v1/calendar-page' }), context, calendar, observer }))
            .toMatchObject({ status: 404, body: { ok: false, error: { message: expect.stringContaining('Calendar plugin is not active') } } });
    });

    it('reads the fragment again on a new verdict before serving its assets', async () => {
        const fixture = readerFixture();
        const calendar = createCalendarPage({ reader: fixture.reader });
        await handleCalendarPageRequest({ request: request({ path: '/api/addons/v1/calendar-page' }), context, calendar, observer });
        fixture.setVerdict({ verdict: { digest: 'v1' } });
        const asset = await handleCalendarPageRequest({ request: request({ path: '/api/addons/v1/calendar-assets/ui/calendar.css' }), context, calendar, observer });
        expect(asset).toMatchObject({ status: 200, contentType: 'text/css; charset=utf-8' });
        expect(fixture.reads).toHaveLength(2);
        expect(fixture.reads[0]).not.toBe(fixture.reads[1]);
    });
});

describe('bundled calendar loader', () => {
    const root = '/pkg/calendar';
    const loader = (required: { declared: boolean; modules?: Record<string, Record<string, unknown>> }) => {
        const fragment = { readAgentPluginHtmlFragment: vi.fn(), readAgentPluginAsset: vi.fn() };
        const modules: Record<string, Record<string, unknown>> = {
            ...Object.fromEntries(entries.map(([, , module]) => ['file://' + root + '/' + module, { default: { withWorkspace: () => ({ invoke: async () => ({}) }) } }])),
            ['file://' + root + '/lib/sqlite-store.mjs']: { createSqliteCalendarStore: () => ({}) },
            'file:///pkg/dist/html-fragment.js': fragment, ...required.modules,
        };
        const checked: string[] = [];
        return { fragment, input: { projectRoot: '/om',
            exists: async ({ path }: { path: string }) => { checked.push(path); return required.declared; },
            resolve: ({ specifier }: { specifier: string }) => ({ '@jini-ai/agent-plugins/calendar': root + '/plugin.json', '@jini-ai/agent-plugins/html-fragment': '/pkg/dist/html-fragment.js' })[specifier]!,
            readJson: async ({ path }: { path: string }) => { expect(path).toBe(root + '/jini-agent-tools.json'); return manifest; },
            load: async ({ moduleUrl }: { moduleUrl: string }) => { if (!modules[moduleUrl]) throw new Error('missing ' + moduleUrl); return modules[moduleUrl]; } }, checked };
    };

    it('loads nothing unless Open Marketing bundles the Calendar', async () => {
        const { input, checked } = loader({ declared: false });
        expect(await loadBundledCalendar(input)).toBeUndefined();
        expect(checked).toEqual(['/om/' + calendarDeclarationPath]);
    });

    it('builds the boot port from the installed package when declared', async () => {
        const { input, fragment } = loader({ declared: true });
        const calendar = (await loadBundledCalendar(input))!;
        expect(calendar.plugin.manifest).toBe(manifest);
        expect(Object.keys(calendar.plugin.modules)).toEqual(entries.map(([, , module]) => module));
        expect(calendar.page).toEqual({ readFragment: fragment.readAgentPluginHtmlFragment, readAsset: fragment.readAgentPluginAsset });
    });

    it('fails boot for a declared package with a malformed tool module', async () => {
        const { input } = loader({ declared: true, modules: { ['file://' + root + '/tools/get-event.mjs']: { default: {} } } });
        await expect(loadBundledCalendar(input)).rejects.toThrow();
    });
});

import { fileURLToPath } from 'node:url';
import { bundledCalendar } from '../src/composition/serve.js';

it('lists private schedules as read-only points across the DST fold, scoped and end-exclusive', async () => {
    const calendar = await bundledCalendar({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)) });
    const { native, tools } = bound({ filename: '', plugin: () => calendar!.plugin });
    const list = tool({ tools, name: 'om_calendar_list_events' });
    const range = { start: '2026-11-01T05:30:00.000Z', end: '2026-11-01T07:00:00.000Z' };
    const read = () => list.invoke({ context, input: { range } });
    expect(await read()).toMatchObject({ ok: true, value: { unavailableSources: ['scheduled-posts'] } });
    native.exec('CREATE TABLE server_organic_schedule(owner_id,workspace_id,schedule_id,state,payload)');
    const insert = native.prepare("INSERT INTO server_organic_schedule VALUES('calendar-owner',?,?,?,?)");
    const timeZone = 'America/New_York';
    const payload = ({ start }: { start: string }) => JSON.stringify({ scheduledAt: Date.parse(start), timeZone, publisher: 'private-body' });
    const second = '2026-11-01T06:30:00.000Z';
    insert.run('workspace-a', 'first', 'scheduled', payload(range));
    insert.run('workspace-a', 'second', 'scheduled', payload({ start: second }));
    insert.run('workspace-a', 'edge', 'scheduled', payload({ start: range.end }));
    insert.run('workspace-b', 'foreign', 'scheduled', payload(range));
    const result = await read();
    expect(result).toMatchObject({ ok: true, value: { events: [
        { id: 'first', sourceId: 'scheduled-posts', start: range.start, timeZone, readOnly: true },
        { id: 'second', start: second, readOnly: true },
    ] } });
    expect(JSON.stringify(result)).not.toContain('private-body');
    expect(result.ok && toolResultOutputSchema.safeParse(result.value).success).toBe(true);
    native.exec("UPDATE server_organic_schedule SET state='cancelled' WHERE schedule_id='second'");
    native.prepare("UPDATE server_organic_schedule SET payload=? WHERE schedule_id='first'").run(payload({ start: second }));
    expect(await read()).toMatchObject({ value: { events: [{ id: 'first', start: second }] } });
    native.close();
});
