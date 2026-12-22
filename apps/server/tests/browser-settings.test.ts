import { readFileSync } from 'node:fs';
import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { browserSettingsSuite, postingAccountSuite } from '@open-marketing/browser/testing';
import { createSqliteFixture } from '@open-marketing/om-db/testing';
import type { BrowserDriverDescriptor, CallContext } from '@open-marketing/contracts';
import { createOmTools, type OmTools } from '../src/om-tools.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { backendValues, bindBrowser, createOwnerBrowserSettings } from '../src/composition/browser.js';
import { browserToolDefinitions } from '../src/browser-tools.js';
import { createOwnerPostingAccounts } from '../src/composition/browser-settings.js';

const closeFixtures: (() => void)[] = [];
afterEach(() => { for (const close of closeFixtures.splice(0)) close(); });
function ownerSettingsDb() {
    const { native, close } = createSqliteFixture({ migrations: [readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8')] });
    closeFixtures.push(close);
    onTestFinished(() => expect(native.open).toBe(false));
    const scope = { ownerId: 'owner', workspaceId: 'workspace' };
    return bindServerDatabase({ native, observer: { observe() {} },
        context: { scope, principal: { kind: 'owner', ownerId: scope.ownerId }, correlationId: 'browser', traceId: 'browser' } }).workspace;
}

browserSettingsSuite({ name: 'om_owner_settings browser settings', create: async () => createOwnerBrowserSettings({ db: ownerSettingsDb() }) });
postingAccountSuite({ name: 'om_owner_settings posting accounts', create: () => createOwnerPostingAccounts({ db: ownerSettingsDb() }) });

it('changes one saved account only after owner approval and verifies subsequent posts against it', async () => {
    const db = ownerSettingsDb();
    const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'browser', traceId: 'browser' };
    const agent: CallContext = { ...context, runId: 'run', principal: { kind: 'agent', agentInstanceId: 'instance', runId: 'run' } };
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    const clock = { now: () => 1000 };
    const ids = { next: () => crypto.randomUUID() };
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids, audit: { record: unavailable }, media: { uploadImage: unavailable, readImage: unavailable } });
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const tools = createOmTools({ clock, confirmations, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }),
        definitions: async input => ({ ok: true, value: await browserToolDefinitions({ ...input, browser: browser.tools }) }) });
    const accounts = createOwnerPostingAccounts({ db });
    const origin = 'https://social.example';
    const other = { context, origin: 'https://other.example' };
    const old = { handle: '@old', label: 'Old' };
    const replacement = { handle: '@new', label: 'New' };
    const change = { name: 'om_browser_posting_account_set', operationId: 'replace', input: { origin, account: replacement } };
    const approver = { kind: 'local_token' as const, ownerId: 'owner', deviceId: 'device', tokenId: 'token' };
    const check = ({ observedAccount, operationId }: { observedAccount: typeof old | null; operationId: string }) => tools.dispatch({ context: agent,
        call: { name: 'om_post_guard', operationId, input: { origin, observedAccount, destination: 'Feed', content: 'Post text', media: [] } } });
    try {
        await accounts.saveFirst({ context, origin, account: old });
        await accounts.saveFirst({ ...other, account: old });
        const scheduled: CallContext = { ...context, principal: { kind: 'service', serviceId: 'fixture' } };
        expect(await tools.dispatch({ context: scheduled, call: { ...change, operationId: 'scheduled' } }))
            .toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await tools.dispatch({ context: agent, call: change })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(await accounts.get({ context, origin })).toEqual({ ok: true, value: old });
        const card = await tools.card({ context, operationId: change.operationId });
        if (!card.ok || !card.value) throw new Error('Missing account settings approval');
        expect(card.value.allowedChoices).toEqual(['allow', 'cancel']);
        expect(card.value.arguments).toMatchObject({ input: change.input });
        const { cardId, argumentsDigest } = card.value;
        expect(await tools.answer({ context, approver, response: { cardId, argumentsDigest, operationId: change.operationId, choice: 'allow' } })).toMatchObject({ ok: true });
        await vi.waitFor(async () => expect(await tools.operation({ context, operationId: change.operationId })).toMatchObject({ value: { status: 'completed' } }));
        expect(await check({ observedAccount: replacement, operationId: 'new-post' })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(await check({ observedAccount: old, operationId: 'old-post' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await check({ observedAccount: null, operationId: 'unknown-account' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await accounts.get(other)).toEqual({ ok: true, value: old });
        expect(await browser.handleRequest({ context, request: { method: 'GET', path: '/api/browser/state' } }))
            .toMatchObject({ body: { ok: true, value: { postingAccounts: { [origin]: replacement } } } });
        const operationId = 'remove';
        expect(await tools.dispatch({ context, call: { ...change, operationId, input: { origin, account: null } } }))
            .toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(await accounts.get({ context, origin })).toEqual({ ok: true, value: replacement });
        const removal = await tools.card({ context, operationId });
        if (!removal.ok || !removal.value) throw new Error('Missing account removal approval');
        expect(await tools.answer({ context, approver, response: { operationId, cardId: removal.value.cardId,
            argumentsDigest: removal.value.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        expect(await accounts.get({ context, origin })).toEqual({ ok: true, value: null });
        expect(await accounts.get(other)).toEqual({ ok: true, value: old });
    } finally {
        await tools.dispose({});
        await browser.dispose();
    }
});

const descriptor: BrowserDriverDescriptor = { id: 'example_browser', label: 'Example', module: 'x/dist/index.mjs', export: 'createBrowserBackend', contract: 1, hostPorts: ['openChannel'],
    settings: { fields: [{ name: 'companionPath', label: 'Companion', kind: 'string', required: true },
        { name: 'browser', label: 'Browser', kind: 'enum', values: ['chrome', 'firefox'], default: 'chrome' }, { name: 'profile', label: 'Profile', kind: 'string' }] } };

it('checks owner backend values against the declared fields and applies defaults', () => {
    expect(backendValues({ descriptor, input: { companionPath: '/opt/c.mjs', profile: '' } })).toEqual({ ok: true, value: { companionPath: '/opt/c.mjs', browser: 'chrome' } });
    expect(backendValues({ descriptor, input: {} })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(backendValues({ descriptor, input: { companionPath: '/opt/c.mjs', browser: 'safari' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});

it('saves explicit backend settings offline, probes live switches, and only returns saved values to the owner', async () => {
    const db = ownerSettingsDb();
    const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'browser', traceId: 'browser' };
    const agent: CallContext = { ...context, runId: 'run', principal: { kind: 'agent', agentInstanceId: 'instance', runId: 'run' } };
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    const item = { pluginId: 'fixture', label: descriptor.label };
    let connected = false;
    const probe = vi.fn(async () => connected ? { ok: true as const, value: { tabs: [] } } : unavailable());
    const create = vi.fn(() => ({ tabs: probe, capabilities() {}, stop: unavailable, look: unavailable, act: unavailable,
        handoff: unavailable, async dispose() {} }));
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'id' }, audit: { record: unavailable }, media: { uploadImage: unavailable, readImage: unavailable },
        agentTask: () => ({ ok: true, value: 'fixture-conversation' }),
        plugins: { browserDriver: async input => input.pluginId === item.pluginId
            ? { ok: true, value: { descriptor, create, revision: 'fixture' } } : unavailable(),
            browserDrivers: async () => ({ ok: true, value: { items: [item] } }) } });
    try {
        await db.query({ text: 'INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)', values: ['owner', 'workspace', 'browser.backend:fixture', '{"companionPath":"/private/owner/companion"}'] });
        const definitions = await browserToolDefinitions({ context, browser: browser.tools });
        const call = ({ who, name, input }: { who: CallContext; name: string; input: unknown }) => definitions.find(definition => definition.name === name)!.invoke({ context: who, input });
        const form = { ...item, id: descriptor.id, fields: descriptor.settings.fields };
        expect(await call({ who: agent, name: 'om_browser_state', input: {} })).toMatchObject({ ok: true, value: { settings: { backendPluginId: 'browser-playwright' } } });
        expect(await call({ who: agent, name: 'om_browser_backends_list', input: {} })).toEqual({ ok: true, value: { items: [item] } });
        expect(await call({ who: agent, name: 'om_browser_backend_get', input: { pluginId: 'fixture' } })).toEqual({ ok: true, value: form });
        expect(await call({ who: context, name: 'om_browser_backend_get', input: { pluginId: 'fixture' } })).toEqual({ ok: true, value: { ...form, values: { companionPath: '/private/owner/companion' } } });
        expect(create).not.toHaveBeenCalled();
        const change = { op: 'set_backend', backendPluginId: 'fixture' };
        expect(await call({ who: agent, name: 'om_browser_settings', input: change })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        expect(await call({ who: agent, name: 'om_browser_state', input: {} })).toMatchObject({ ok: true, value: { settings: { backendPluginId: 'browser-playwright' } } });
        expect(await call({ who: agent, name: 'om_browser_settings', input: { ...change, values: { companionPath: '/new/path' } } }))
            .toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await call({ who: agent, name: 'om_browser_settings', input: { ...change, values: { browser: 'firefox' } } }))
            .toMatchObject({ ok: true, value: { backendPluginId: 'fixture' } });
        expect(await call({ who: context, name: 'om_browser_backend_get', input: { pluginId: 'fixture' } }))
            .toEqual({ ok: true, value: { ...form, values: { companionPath: '/private/owner/companion', browser: 'firefox' } } });
        expect(probe).toHaveBeenCalledTimes(1);
        connected = true;
        expect(await call({ who: agent, name: 'om_browser_settings', input: change })).toMatchObject({ ok: true, value: { backendPluginId: 'fixture' } });
        expect(probe).toHaveBeenCalledTimes(2);
    } finally { await browser.dispose(); }
});

it.each([
    { installation: 'installed', saved: false, expected: 'ainsep-browser', reason: 'AINSEP' },
    { installation: 'unavailable', saved: false, expected: 'browser-playwright', reason: 'fallback' },
    { installation: 'installed', saved: true, expected: 'browser-playwright', reason: 'owner' },
])('reports $expected when the companion is $installation and the owner choice is $saved', async ({ installation, saved, expected, reason }) => {
    const db = ownerSettingsDb();
    const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'browser', traceId: 'browser' };
    const agent: CallContext = { ...context, runId: 'run', principal: { kind: 'agent', agentInstanceId: 'instance', runId: 'run' } };
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    const create = () => ({ tabs: async () => ({ ok: true, value: { tabs: [] } }), capabilities() {}, stop: unavailable,
        look: unavailable, act: unavailable, handoff: unavailable, async dispose() {} });
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'id' }, audit: { record: unavailable },
        media: { uploadImage: unavailable, readImage: unavailable }, agentTask: () => ({ ok: true, value: 'conversation' }),
        plugins: { browserDriver: async ({ pluginId }) => ({ ok: true, value: { revision: 'fixture', create,
            descriptor: { ...descriptor, settings: { fields: [] } },
            ...(pluginId === 'ainsep-browser' && { probe: () => installation }) } }) } });
    try {
        if (saved) expect(await browser.handleRequest({ context, request: { method: 'POST', path: '/api/browser/backend',
            body: { backendPluginId: 'browser-playwright', values: {} } } })).toMatchObject({ status: 200 });
        const definitions = await browserToolDefinitions({ context: agent, browser: browser.tools });
        const state = definitions.find(definition => definition.name === 'om_browser_state')!;
        expect(await state.invoke({ context: agent, input: {} })).toMatchObject({ ok: true,
            value: { effectiveBackend: { backendPluginId: expected, reason: expect.stringContaining(reason) } } });
    } finally { await browser.dispose(); }
});

it.each([
    { installation: 'installed', missing: [], coordinates: true },
    { installation: 'missing', missing: [], coordinates: false },
])('declares the browser tools without starting the companion when it is $installation', async ({ installation, coordinates }) => {
    const db = ownerSettingsDb();
    const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'agent', agentInstanceId: 'instance', runId: 'run' }, runId: 'run', correlationId: 'browser', traceId: 'browser' };
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    let started = 0;
    const declared = ({ companion }: { companion: boolean }) => ({ contract: 1 as const, label: companion ? 'Companion' : 'Fallback', missing: companion ? ['popups' as const] : [],
        upload: 'host_files' as const, download: 'host_folder' as const, approvesActionsItself: companion,
        optional: { coordinates: companion, profiles: false, script: false, devtools: false, dragDrop: companion, resize: false, recording: false, batch: false } });
    const create = ({ companion }: { companion: boolean }) => () => ({ tabs: async () => { if (companion) started++; return { ok: true, value: { tabs: [] } }; },
        capabilities: () => declared({ companion }), stop: unavailable, look: unavailable, act: unavailable, handoff: unavailable, async dispose() {} });
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'id' }, audit: { record: unavailable },
        media: { uploadImage: unavailable, readImage: unavailable }, agentTask: () => ({ ok: true, value: 'conversation' }),
        plugins: { browserDriver: async ({ pluginId }) => ({ ok: true, value: { revision: 'fixture', create: create({ companion: pluginId === 'ainsep-browser' }),
            descriptor: { ...descriptor, settings: { fields: [] } },
            ...(pluginId === 'ainsep-browser' && { probe: () => installation }) } }) } });
    try {
        await browserToolDefinitions({ context, browser: browser.tools });
        expect(await browser.tools.capabilities({ context })).toMatchObject({ ok: true,
            value: { label: 'Fallback', missing: [], optional: { coordinates, dragDrop: coordinates } } });
        expect(started).toBe(0);
    } finally { await browser.dispose(); }
});

it('shows the owner which browser the automatic choice uses', async () => {
    const db = ownerSettingsDb();
    const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'browser', traceId: 'browser' };
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    const create = () => ({ tabs: async () => ({ ok: true, value: { tabs: [] } }), capabilities() {}, stop: unavailable,
        look: unavailable, act: unavailable, handoff: unavailable, async dispose() {} });
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'id' }, audit: { record: unavailable },
        media: { uploadImage: unavailable, readImage: unavailable },
        plugins: { browserDriver: async ({ pluginId }) => ({ ok: true, value: { revision: 'fixture', create,
            descriptor: { ...descriptor, settings: { fields: [] } },
            ...(pluginId === 'ainsep-browser' && { probe: () => 'installed' }) } }) } });
    try {
        const response = await browser.handleRequest({ context, request: { method: 'GET', path: '/api/browser/state' } });
        expect(JSON.stringify(response)).toContain('AINSEP is connected');
    } finally { await browser.dispose(); }
});

it('uses Playwright within two seconds while AINSEP is installed but not connected, and notices a later connection', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const db = ownerSettingsDb();
    const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'browser', traceId: 'browser' };
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    let time = 0;
    let connected = false;
    let checks = 0;
    // A closed Chrome: the companion's answer never arrives.
    const tabs = async () => { checks++; return connected ? { ok: true, value: { tabs: [] } } : new Promise<never>(() => {}); };
    const create = () => ({ tabs, capabilities() {}, stop: unavailable, look: unavailable, act: unavailable, handoff: unavailable, async dispose() {} });
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'id' }, clock: { now: () => time }, audit: { record: unavailable },
        media: { uploadImage: unavailable, readImage: unavailable },
        plugins: { browserDriver: async ({ pluginId }) => ({ ok: true, value: { revision: 'fixture', create,
            descriptor: { ...descriptor, settings: { fields: [] } },
            ...(pluginId === 'ainsep-browser' && { probe: () => 'installed' }) } }) } });
    const chosen = () => browser.tools.effectiveBackend!({ context: owner, settings: { backendPluginId: 'browser-playwright', stopped: false, sites: {} } });
    try {
        let settled: string | null | undefined;
        const first = chosen().then(result => { settled = result.backendPluginId; });
        await vi.advanceTimersByTimeAsync(2_000);
        expect(settled).toBe('browser-playwright');
        await first;
        connected = true;
        time = 29_999;
        expect(await chosen()).toMatchObject({ backendPluginId: 'browser-playwright' });
        expect(checks).toBe(1);
        time = 30_000;
        expect(await chosen()).toMatchObject({ backendPluginId: 'ainsep-browser' });
    } finally { await browser.dispose(); }
});

it('logs a repeated not-connected reason once, without the address in it', async () => {
    const written: string[] = [];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { written.push(String(chunk)); return true; });
    const db = ownerSettingsDb();
    const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'browser', traceId: 'browser' };
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'No relay at ws://127.0.0.1:9/s3cret', retryable: false } });
    let time = 0;
    const create = () => ({ tabs: unavailable, capabilities() {}, stop: unavailable, look: unavailable, act: unavailable, handoff: unavailable, async dispose() {} });
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'id' }, clock: { now: () => time }, audit: { record: unavailable },
        media: { uploadImage: unavailable, readImage: unavailable },
        plugins: { browserDriver: async ({ pluginId }) => ({ ok: true, value: { revision: 'fixture', create,
            descriptor: { ...descriptor, settings: { fields: [] } },
            ...(pluginId === 'ainsep-browser' && { probe: () => 'installed' }) } }) } });
    const chosen = () => browser.tools.effectiveBackend!({ context: owner, settings: { backendPluginId: 'browser-playwright', stopped: false, sites: {} } });
    try {
        await chosen();
        time = 30_000;
        await chosen();
        expect(written).toEqual(['browser.readiness failed: unavailable No relay at ws://[removed]\n']);
    } finally { stderr.mockRestore(); await browser.dispose(); }
});

it('rejects non-owner browser ingress as forbidden browser.owner_only', async () => {
    const db = ownerSettingsDb();
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'id' },
        audit: { record: unavailable }, media: { uploadImage: unavailable, readImage: unavailable } });
    const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'agent', agentInstanceId: 'instance', runId: 'run' }, correlationId: 'browser', traceId: 'browser' };
    try {
        expect(await browser.handleRequest({ context, request: { method: 'GET', path: '/api/browser/state' } }))
            .toMatchObject({ status: 403, body: { ok: false, error: { code: 'forbidden', message: 'browser.owner_only' } } });
    } finally { await browser.dispose(); }
});

it('cold start: the Browser page state answers without waiting for browser plugin discovery', async () => {
    const db = ownerSettingsDb();
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    const never = new Promise<never>(() => {});
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'id' },
        audit: { record: unavailable }, media: { uploadImage: unavailable, readImage: unavailable },
        plugins: { browserDriver: () => never, browserDrivers: () => never } });
    const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'browser', traceId: 'browser' };
    try {
        expect(await browser.handleRequest({ context, request: { method: 'GET', path: '/api/browser/state' } }))
            .toMatchObject({ status: 200, body: { ok: true, value: { settings: { stopped: false }, tabs: [] } } });
    } finally { await browser.dispose(); }
});

it('translates legacy controls to exact dispatcher calls using the request signal and idempotency key', async () => {
    const db = ownerSettingsDb();
    const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture port', retryable: false } });
    const browser = bindBrowser({ db, stateRoot: '/unused', env: {}, ids: { next: () => 'generated-id' },
        audit: { record: unavailable }, media: { uploadImage: unavailable, readImage: unavailable } });
    const dispatch = vi.fn<OmTools['dispatch']>(async () => ({ ok: true, value: { status: 'completed', output: null } }));
    const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'browser', traceId: 'browser' };
    const signal = new AbortController().signal;
    const requests = [
        { path: 'stop', call: { name: 'om_browser_stop', input: {} } },
        { path: 'resume', call: { name: 'om_browser_settings', input: { op: 'resume' } } },
        { path: 'handoff', body: { op: 'resume', tabId: 'tab' }, call: { name: 'om_browser_handoff', input: { op: 'resume', tabId: 'tab' } } },
        { path: 'handoff', body: { op: 'take_over', tabId: 'tab' }, call: { name: 'om_browser_handoff', input: { op: 'request', tabId: 'tab', reason: 'manual' } } },
    ];
    try {
        for (const { path, call, body } of requests) {
            expect(await browser.handleRequest({ context, tools: { dispatch },
                request: { method: 'POST', path: '/api/browser/' + path, body, signal, headers: { 'idempotency-key': 'same-id' } } })).toMatchObject({ status: 200 });
            expect(dispatch).toHaveBeenLastCalledWith({ context, signal, call: { ...call, operationId: 'same-id' } });
        }
    } finally { await browser.dispose(); }
});
