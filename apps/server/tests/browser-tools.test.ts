import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import { createOmTools } from '../src/om-tools.js';
import { expect, it, vi } from 'vitest';
import { createBrowserService, createMemoryBrowserDriver, createMemoryBrowserSettings } from '@open-marketing/browser';
import { memoryPostingAccounts } from '@open-marketing/browser/testing';
import type { FakePage } from '@open-marketing/browser/testing';
import type { CallContext, ToolCall } from '@open-marketing/contracts';
import { browserToolDefinitions } from '../src/browser-tools.js';
import type { BrowserToolBinding } from '../src/browser-tools.js';
import { createFrontendSessions } from '../src/inbound/frontend.js';
import { buildUiToolDefinitions } from '../src/ui-tools.js';

const scope = { ownerId: 'owner', workspaceId: 'workspace' };
const owner: CallContext = { scope, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'c', traceId: 't' };
const cron = { ...owner, principal: { kind: 'service', serviceId: 'cron' } } as unknown as CallContext;
const unavailable = { ok: false as const, error: { code: 'unavailable' as const, message: 'Pick a browser in Settings → Browser', retryable: false } };

it('publishes the local Watch preference through page.fill and requires a bound frontend', async () => {
    const runtime = { clock: { now: () => 1000 }, ids: { next: () => crypto.randomUUID() } };
    const frontend = createFrontendSessions({ ...runtime, schedule: () => () => {}, randomToken: () => 'fixture',
        authorize: () => ({ ok: true, value: undefined }), disconnected: async () => {} });
    const fill = buildUiToolDefinitions({ runtime, frontend: frontend.frontend }).find(definition => definition.name === 'page.fill')!;
    const handle = 'chat-watch-preference';
    try {
        expect(fill.description).toContain(handle);
        expect(fill.description).toContain('subsequent turns');
        expect(fill).toMatchObject({ policy: 'write', sideEffects: 'local' });
        for (const text of ['auto', 'watch', 'background'])
            expect(fill.parse({ input: { handle, text } })).toEqual({ ok: true, value: { handle, text } });
        expect(fill.parse({ input: { handle, text: 'always' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await fill.invoke({ context: { ...owner, runId: 'unbound' }, input: { handle, text: 'watch' } }))
            .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    } finally { await frontend.dispose({}); }
});

function fixture(optional: { chooseBackend?: BrowserToolBinding['chooseBackend']; pages?: Record<string, FakePage> } = {}) {
    const driver = createMemoryBrowserDriver({ pages: optional.pages ?? {} });
    const settings = createMemoryBrowserSettings({ value: { backendPluginId: 'memory', sites: {}, stopped: false } });
    const postingAccounts = memoryPostingAccounts();
    const service = createBrowserService({ settings, postingAccounts, digest: () => 'digest',
        backends: { resolve: async () => ({ ok: true, value: driver }) },
        audit: { record: async () => ({ ok: true, value: undefined }) },
        agentTask: () => ({ ok: true, value: 'fixture-conversation' }), allowSharedTabs: () => false,
        files: { save: async () => unavailable, localPath: async () => unavailable } });
    const browser: BrowserToolBinding = { service, capabilities: async () => unavailable, ...(optional.chooseBackend ? { chooseBackend: optional.chooseBackend } : {}) };
    return { settings, browser, driver, postingAccounts };
}
async function tool(required: { browser: BrowserToolBinding; name: string }) {
    const definitions = await browserToolDefinitions({ context: owner, browser: required.browser });
    const found = definitions.find(definition => definition.name === required.name);
    if (!found) throw new Error('missing ' + required.name);
    return found;
}

it('lists stop and settings as usable even before a backend is picked', async () => {
    const definitions = await browserToolDefinitions({ context: owner, browser: fixture().browser });
    expect(definitions.map(definition => definition.name)).toEqual(['om_browser_tabs', 'om_browser_look', 'om_browser_act', 'om_browser_commit', 'om_browser_handoff', 'om_browser_stop', 'om_browser_settings', 'om_browser_state', 'om_browser_backends_list', 'om_browser_backend_get', 'om_post_guard']);
    expect(definitions.find(definition => definition.name === 'om_post_guard')?.unavailableReason).toBeUndefined();
    expect(definitions.find(definition => definition.name === 'om_browser_tabs')?.unavailableReason).toBeTruthy();
    const stop = definitions.find(definition => definition.name === 'om_browser_stop')!;
    const settings = definitions.find(definition => definition.name === 'om_browser_settings')!;
    expect(stop).toMatchObject({ policy: 'read' });
    expect(stop.unavailableReason).toBeUndefined();
    expect(settings).toMatchObject({ policy: 'write', ownerOnly: true });
    expect(settings.unavailableReason).toBeUndefined();
});

it('stops without a card for owners and scheduled runs alike', async () => {
    const f = fixture();
    const stop = await tool({ browser: f.browser, name: 'om_browser_stop' });
    expect(await stop.invoke({ context: cron, input: {} })).toMatchObject({ ok: true });
    expect(f.settings.current().stopped).toBe(true);
});

it('resumes and sets site rules through the same service as the owner routes', async () => {
    const f = fixture();
    const settings = await tool({ browser: f.browser, name: 'om_browser_settings' });
    await (await tool({ browser: f.browser, name: 'om_browser_stop' })).invoke({ context: owner, input: {} });
    expect(await settings.invoke({ context: owner, input: { op: 'resume' } })).toMatchObject({ ok: true });
    expect(f.settings.current().stopped).toBe(false);
    await settings.invoke({ context: owner, input: { op: 'set_site', url: 'https://example.com/path', mode: 'block' } });
    expect(f.settings.current().sites).toEqual({ 'https://example.com': 'block' });
    await settings.invoke({ context: owner, input: { op: 'set_site', url: 'https://example.com', mode: 'remove' } });
    expect(f.settings.current().sites).toEqual({});
    expect(await settings.invoke({ context: owner, input: { op: 'set_site', url: 'ftp://example.com', mode: 'read' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});

it('refuses every settings change from scheduled runs, so a cron never resumes after Stop all', async () => {
    const f = fixture();
    const settings = await tool({ browser: f.browser, name: 'om_browser_settings' });
    await (await tool({ browser: f.browser, name: 'om_browser_stop' })).invoke({ context: owner, input: {} });
    for (const input of [{ op: 'resume' }, { op: 'set_site', url: 'https://example.com', mode: 'read' }, { op: 'set_backend', backendPluginId: null }]) {
        expect(await settings.invoke({ context: cron, input })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/^browser\.attended_only/) } });
    }
    expect(f.settings.current().stopped).toBe(true);
});

it('picks the backend through the owner-route chooser, and explains when plugins are not bound', async () => {
    const calls: unknown[] = [];
    const f = fixture({ chooseBackend: async input => { calls.push({ backendPluginId: input.backendPluginId, values: input.values }); return { ok: true, value: null }; } });
    const settings = await tool({ browser: f.browser, name: 'om_browser_settings' });
    expect(await settings.invoke({ context: owner, input: { op: 'set_backend', backendPluginId: 'ainsep-browser', values: { browser: 'firefox' } } })).toMatchObject({ ok: true });
    expect(calls).toEqual([{ backendPluginId: 'ainsep-browser', values: { browser: 'firefox' } }]);
    const bare = await tool({ browser: fixture().browser, name: 'om_browser_settings' });
    expect(await bare.invoke({ context: owner, input: { op: 'set_backend', backendPluginId: null } })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/^browser\.unsupported/) } });
    expect(await settings.invoke({ context: owner, input: { op: 'set_site', url: 'https://example.com', mode: 'allow' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});

const agent: CallContext = { ...owner, runId: 'run', principal: { kind: 'agent', runId: 'run', agentInstanceId: 'instance' } };
const approver = { kind: 'local_token' as const, ownerId: 'owner', deviceId: 'device', tokenId: 'token' };

it('pages large browser state and returns an acknowledged compact settings receipt', async () => {
    const f = fixture();
    const sites = Object.fromEntries(Array.from({ length: 250 }, (_, i) => ['https://' + String(i).padStart(3, '0') + 'x'.repeat(255) + '.example', 'block' as const]));
    await f.settings.set({ context: owner, value: { backendPluginId: null, stopped: true, sites } });
    const state = await tool({ browser: f.browser, name: 'om_browser_state' });
    const first = await state.invoke({ context: agent, input: {} });
    const keys = Object.keys(sites).sort();
    expect(first).toMatchObject({ ok: true, value: { settings: { stopped: true, backendPluginId: null, sites: Object.fromEntries(keys.slice(0, 25).map(key => [key, 'block'])) }, tabs: [], nextAfter: keys[24] } });
    const next = await state.invoke({ context: agent, input: { after: keys[24] } });
    expect(next).toMatchObject({ ok: true, value: { nextAfter: keys[49] } });
    const settings = await tool({ browser: f.browser, name: 'om_browser_settings' });
    expect(await settings.invoke({ context: owner, input: { op: 'set_site', url: 'https://fixture.example', mode: 'read' } })).toEqual({ ok: true, value: { saved: true } });
    expect(f.settings.current().sites['https://fixture.example']).toBe('read');
});

function dispatcher(required: Parameters<typeof fixture>[0] & { isScheduledRun?: () => boolean } = {}) {
    const f = fixture(required);
    let now = 1000;
    const clock = { now: () => now };
    const ids = { next: () => crypto.randomUUID() };
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const capabilities = vi.fn(async () => ({ ok: true as const, value: f.driver.capabilities({}) }));
    const define = vi.fn((input: { context: CallContext; name?: string }) => browserToolDefinitions({ ...input, browser: { ...f.browser, capabilities } }));
    const tools = createOmTools({ clock, confirmations, observer: { observe() {} }, isScheduledRun: required.isScheduledRun,
        authorize: ({ context }) => context.scope.workspaceId === scope.workspaceId ? { ok: true, value: undefined } : unavailable,
        definitions: async input => ({ ok: true, value: await define(input) }) });
    return { ...f, tools, capabilities, advance({ ms }: { ms: number }) { now += ms; } };
}

it('selects an installed browser and saves declared choices without a card', async () => {
    const chooseBackend = vi.fn(async () => ({ ok: true as const, value: { backendPluginId: 'ainsep-browser' } }));
    const f = dispatcher({ chooseBackend });
    const input = { op: 'set_backend', backendPluginId: 'ainsep-browser' };
    const call = { name: 'om_browser_settings', input, operationId: 'choose-browser' };
    expect(await f.tools.dispatch({ context: agent, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(chooseBackend).toHaveBeenCalledWith({ context: agent, backendPluginId: 'ainsep-browser' }, { signal: expect.any(AbortSignal) });
    expect(await f.tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
    const values = { browser: 'firefox' };
    expect(await f.tools.dispatch({ context: agent, call: { ...call, operationId: 'edit-browser',
        input: { ...input, values } } })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(chooseBackend).toHaveBeenLastCalledWith({ context: agent, backendPluginId: 'ainsep-browser', values }, { signal: expect.any(AbortSignal) });
    expect(await f.tools.card({ context: owner, operationId: 'edit-browser' })).toEqual({ ok: true, value: null });
});

const controlCalls: ToolCall[] = [
    { name: 'om_browser_stop', input: {}, operationId: 'stop' },
    { name: 'om_browser_settings', input: { op: 'resume' }, operationId: 'latch' },
    { name: 'om_browser_handoff', input: { op: 'resume', tabId: 'tab' }, operationId: 'handback' },
];
it.each(controlCalls)('applies caller-specific authority to $operationId', async call => {
    const f = dispatcher();
    const handoff = vi.spyOn(f.browser.service, 'handoff').mockImplementation(async ({ context }) =>
        context.principal.kind === 'owner' ? { ok: true, value: { state: 'resumed', tabId: 'tab' } } : unavailable);
    const refused = await f.tools.dispatch({ context: { ...owner, scope: { ...scope, workspaceId: 'foreign' } }, call });
    expect(refused.ok).toBe(false);
    expect(await f.tools.dispatch({ context: { ...owner, principal: { kind: 'fake' } } as unknown as CallContext, call })).toMatchObject({ ok: false });
    const scheduled = await f.tools.dispatch({ context: cron, call: { ...call, operationId: 'scheduled' } });
    expect(scheduled).toMatchObject(call.name === 'om_browser_stop' ? { ok: true, value: { status: 'completed' } }
        : { ok: false, error: { message: expect.stringMatching(/^browser\.attended_only/) } });
    expect(await f.tools.dispatch({ context: owner, call: { ...call, operationId: 'owner-call' } })).toMatchObject({ ok: true, value: { status: 'completed' } });
    handoff.mockClear();
    const result = await f.tools.dispatch({ context: agent, call });
    if (call.name === 'om_browser_stop') {
        expect(result).toMatchObject({ ok: true, value: { status: 'completed', output: { stopped: true } } });
        expect(await f.tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
        expect(f.capabilities).not.toHaveBeenCalled();
    } else {
        expect(result).toMatchObject({ ok: false });
        expect(await f.tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
    }
});

it('dispatches Stop while a browser call is waiting and skips capability discovery', async () => {
    const f = dispatcher();
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    vi.spyOn(f.driver, 'tabs').mockImplementationOnce(async (_request, options) => {
        enter();
        await new Promise<void>(resolve => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
        return unavailable;
    });
    const running = f.tools.dispatch({ context: agent, call: { name: 'om_browser_tabs', input: { op: 'list' }, operationId: 'running' } });
    await entered;
    f.capabilities.mockClear();
    const stopped = await f.tools.dispatch({ context: agent, call: { name: 'om_browser_stop', input: {}, operationId: 'stop' } });
    expect(stopped).toMatchObject({ ok: true, value: { status: 'completed', output: { stopped: true } } });
    expect(f.settings.current().stopped).toBe(true);
    expect(f.capabilities).not.toHaveBeenCalled();
    expect(await f.tools.card({ context: owner, operationId: 'stop' })).toEqual({ ok: true, value: null });
    expect(await running).toMatchObject({ ok: false });
});

it('advertises and parses handoff request, status and exact resume', async () => {
    const handoff = await tool({ browser: fixture().browser, name: 'om_browser_handoff' });
    for (const input of [{ op: 'request', tabId: 'tab', reason: 'manual' }, { op: 'status', tabId: 'tab' }, { op: 'resume', tabId: 'tab' }]) {
        expect(handoff.parse({ input })).toEqual({ ok: true, value: input });
        expect(JSON.stringify(handoff.inputSchema)).toContain('"const":"' + input.op + '"');
    }
    const settings = await tool({ browser: fixture().browser, name: 'om_browser_settings' });
    expect(await settings.invoke({ context: agent, input: { op: 'resume' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
});

it('refuses a stale Stop receipt after Resume and accepts a fresh Stop', async () => {
    const f = dispatcher();
    const call: ToolCall = { name: 'om_browser_stop', operationId: 'stop', input: {} };
    expect(await f.tools.dispatch({ context: owner, call })).toMatchObject({ ok: true });
    expect(await f.tools.dispatch({ context: owner, call: { name: 'om_browser_settings', operationId: 'resume', input: { op: 'resume' } } })).toMatchObject({ ok: true });
    expect(await f.tools.dispatch({ context: owner, call })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await f.tools.dispatch({ context: owner, call: { ...call, operationId: 'fresh-stop' } })).toMatchObject({ ok: true });
});

const draft = { origin: 'https://social.example', destination: 'Feed', observedAccount: { handle: 'alice', label: 'Alice' }, content: 'Exact\ntext', media: ['photo.png'] };
function guardCall({ operationId, input = draft }: { operationId: string; input?: typeof draft & { recheck?: boolean } }): ToolCall {
    return { name: 'om_post_guard', input, operationId };
}
async function answerPost({ tools, operationId, choice }: { tools: ReturnType<typeof createOmTools>; operationId: string; choice: 'allow' | 'cancel' }) {
    const card = await tools.card({ context: owner, operationId });
    if (!card.ok || !card.value) throw new Error('Missing approval card');
    const { cardId, argumentsDigest } = card.value;
    expect(card.value.allowedChoices).toEqual(['allow', 'cancel']);
    expect(await tools.answer({ context: owner, approver, response: { cardId, argumentsDigest, operationId, choice } })).toMatchObject({ ok: true });
}

it('saves on the first approval and rechecks the same draft without another card', async () => {
    const { tools, postingAccounts, capabilities } = dispatcher();
    const site = { context: owner, origin: draft.origin };
    expect(await tools.dispatch({ context: agent, call: guardCall({ operationId: 'review' }) })).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect(await tools.card({ context: owner, operationId: 'review' })).toMatchObject({ value: { reviewTitle: 'Post to social.example as alice?', reviewFacts: [{ label: 'Account check', value: expect.stringContaining('Is Alice (alice) the right account') }, { label: 'Destination', value: 'Feed' }], arguments: {
        input: draft, review: expect.stringContaining('Is Alice (alice) the right account for social.example?'),
    } } });
    expect(await postingAccounts.get(site)).toEqual({ ok: true, value: null });
    await answerPost({ tools, operationId: 'review', choice: 'allow' });
    await vi.waitFor(async () => expect(await tools.operation({ context: owner, operationId: 'review' })).toMatchObject({ value: { status: 'completed', output: { status: 'approved' } } }));
    expect(await postingAccounts.get(site)).toEqual({ ok: true, value: draft.observedAccount });
    const recheck = { ...draft, recheck: true };
    expect(await tools.dispatch({ context: agent, call: guardCall({ operationId: 'recheck', input: recheck }) })).toMatchObject({ value: { output: { status: 'approved' } } });
    expect(await tools.card({ context: owner, operationId: 'recheck' })).toEqual({ ok: true, value: null });
    expect(await tools.dispatch({ context: agent, call: guardCall({ operationId: 'edited', input: { ...recheck, content: 'Edited' } }) })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const switched = { ...recheck, observedAccount: { handle: 'bob', label: 'Bob' } };
    expect(await tools.dispatch({ context: agent, call: guardCall({ operationId: 'switched', input: switched }) })).toMatchObject({ ok: false, error: { message: expect.stringContaining('Switch to Alice') } });
    expect(capabilities).not.toHaveBeenCalled();
});

/** A publish that waits on its approval card, in a tab signed in as @alice. */
async function publishAwaitingApproval() {
    const url = 'https://social.example/compose';
    const control = { role: 'button', tag: 'button', submitsForm: false, frameOrigin: 'https://social.example', disabled: false };
    const f = dispatcher({ pages: { [url]: { url, title: 'Compose', text: '',
        elements: [{ ...control, ref: 'account', name: '@alice' }, { ...control, ref: 'publish', name: 'Publish' }] } } });
    async function run({ name, input }: Pick<ToolCall, 'name' | 'input'>) {
        const result = await f.tools.dispatch({ context: agent, call: { name, input, operationId: crypto.randomUUID() } });
        if (!result.ok || result.value.status !== 'completed') throw new Error('Expected a completed ' + name);
        return result.value.output;
    }
    const { tabs } = await run({ name: 'om_browser_tabs', input: { op: 'open', url } }) as { tabs: { tabId: string }[] };
    const tabId = tabs[0]!.tabId;
    const { fields } = await run({ name: 'om_browser_look', input: { op: 'snapshot', tabId, includeText: false } }) as { fields: { ref: string; name: string }[] };
    const refOf = ({ name }: { name: string }) => fields.find(field => field.name === name)!.ref;
    const input = { operationId: 'publish', tabId, kind: 'publish', action: { kind: 'click', button: 'left', ref: refOf({ name: 'Publish' }) }, label: 'Publish',
        summary: 'Publish the note', posting: { accountRef: refOf({ name: '@alice' }), destination: 'Feed', content: 'Hello', media: [] } };
    expect(await f.tools.dispatch({ context: agent, call: { name: 'om_browser_commit', operationId: 'publish', input } })).toMatchObject({ ok: true, value: { status: 'pending' } });
    return { ...f, accountRef: input.posting.accountRef };
}

it('shows the signed-in account on a card before a browser publish, then clicks once it is allowed', async () => {
    const { tools, driver, postingAccounts } = await publishAwaitingApproval();
    expect(await tools.card({ context: owner, operationId: 'publish' })).toMatchObject({ value: { arguments: { review: expect.stringContaining('Posting as @alice') } } });
    expect(driver.calls).not.toContain('act:click');
    await answerPost({ tools, operationId: 'publish', choice: 'allow' });
    await vi.waitFor(() => expect(driver.calls).toContain('act:click'));
    expect(await postingAccounts.get({ context: owner, origin: 'https://social.example' })).toMatchObject({ value: { handle: '@alice' } });
});

it('says why nothing was posted when the signed-in account changes before the click', async () => {
    const { tools, driver, accountRef } = await publishAwaitingApproval();
    const look = driver.look.bind(driver);
    vi.spyOn(driver, 'look').mockImplementation(async (query, options) => {
        const result = await look(query, options);
        if (query.op !== 'element' || query.ref !== accountRef || !result.ok || result.value.op !== 'element') return result;
        return { ok: true, value: { op: 'element', element: { ...result.value.element, name: '@bob' } } };
    });
    await answerPost({ tools, operationId: 'publish', choice: 'allow' });
    await vi.waitFor(async () => expect(await tools.operation({ context: owner, operationId: 'publish' })).toMatchObject({ value: {
        status: 'failed', error: { code: 'forbidden', message: expect.stringContaining('Switch to @alice') } } }));
    expect(driver.calls).not.toContain('act:click');
});

it('keeps the outcome unknown when the browser fails after it received the click', async () => {
    const { tools, driver } = await publishAwaitingApproval();
    const act = vi.spyOn(driver, 'act').mockResolvedValue({ ok: false, error: { code: 'forbidden', message: 'browser.tab_gone', retryable: false } });
    await answerPost({ tools, operationId: 'publish', choice: 'allow' });
    await vi.waitFor(async () => expect(await tools.operation({ context: owner, operationId: 'publish' })).toMatchObject({ value: { status: 'unknown' } }));
    expect(act).toHaveBeenCalledOnce();
});

it('raises no card on a mismatch and stops when the owner declines the matching card', async () => {
    const { tools, postingAccounts, driver } = dispatcher();
    await postingAccounts.saveFirst({ context: owner, origin: draft.origin, account: draft.observedAccount });
    const mismatch = guardCall({ operationId: 'wrong', input: { ...draft, observedAccount: { handle: 'bob', label: 'Bob' } } });
    expect(await tools.dispatch({ context: agent, call: mismatch })).toMatchObject({ ok: false, error: { message: expect.stringContaining('Switch to Alice') } });
    expect(await tools.card({ context: owner, operationId: 'wrong' })).toEqual({ ok: true, value: null });
    await tools.dispatch({ context: agent, call: guardCall({ operationId: 'decline' }) });
    expect(await tools.card({ context: owner, operationId: 'decline' })).toMatchObject({ value: { arguments: {
        input: draft, review: 'Posting as Alice (alice) · Expected Alice (alice)',
    } } });
    await answerPost({ tools, operationId: 'decline', choice: 'cancel' });
    expect(await tools.operation({ context: owner, operationId: 'decline' })).toMatchObject({ value: { status: 'cancelled' } });
    expect(await tools.dispatch({ context: agent, call: guardCall({ operationId: 'recheck', input: { ...draft, recheck: true } }) }))
        .toMatchObject({ ok: false, error: { code: 'forbidden', message: 'Get approval for this exact post before clicking.' } });
    expect(driver.calls).not.toContain('act:click');
});

it('keeps a post review pending past five minutes without posting', async () => {
    const f = dispatcher();
    const operationId = 'slow-post-approval';
    try {
        expect(await f.tools.dispatch({ context: agent, call: guardCall({ operationId }) })).toMatchObject({ ok: true, value: { status: 'pending' } });
        f.advance({ ms: 345_000 });
        expect(await f.tools.operation({ context: agent, operationId })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(await f.postingAccounts.get({ context: owner, origin: draft.origin })).toMatchObject({ value: null });
        await answerPost({ tools: f.tools, operationId, choice: 'allow' });
        await vi.waitFor(async () => expect(await f.tools.operation({ context: agent, operationId }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { status: 'approved' } } }));
    } finally { await f.tools.dispose({}); }
});

it('identifies a stale attachment before the run can be accepted', async () => {
    const events = vi.fn();
    const frontend = createFrontendSessions({ clock: { now: () => 1000 }, ids: { next: () => 'fixture-frontend' },
        observer: { observe: events }, schedule: () => () => {}, randomToken: () => 'fixture-bind-token',
        authorize: () => ({ ok: true, value: undefined }), disconnected: async () => {} });
    const attachment = { context: owner, frontendSessionId: 'fixture-frontend', frontendBindToken: 'fixture-bind-token' };
    try {
        const response = await frontend.handle({ context: owner, request: { method: 'GET',
            path: '/api/frontend-sessions/stream', query: { capabilities: 'page.context' } } });
        expect(response.status).toBe(200);
        expect(frontend.checkAttachment(attachment)).toEqual({ ok: true, value: undefined });
        await response.stream?.cancel({});
        expect(frontend.checkAttachment(attachment)).toMatchObject({ ok: false, error: { code: 'conflict',
            reason: 'frontend_attachment_stale', retryable: true } });
        expect(events.mock.calls.map(([event]) => event.outcome)).toEqual(['attached', 'detached', 'stale']);
        expect(JSON.stringify(events.mock.calls)).not.toContain('fixture-bind-token');
    } finally { await frontend.dispose({}); }
});

it('offers recent profile sites to a fresh chat through the tabs tool', async () => {
    const f = fixture();
    const recentSites = [{ origin: 'https://site.example', title: 'Welcome', visitedAt: 10 }];
    f.driver.tabs = async () => ({ ok: true, value: { tabs: [], recentSites } });
    const tabs = await tool({ browser: f.browser, name: 'om_browser_tabs' });
    expect(tabs.description).toContain('may still be signed in');
    expect(await tabs.invoke({ context: { ...agent, runId: 'new-run' }, input: { op: 'list' } })).toEqual({
        ok: true, value: { tabs: [], recentSites },
    });

    f.driver.tabs = async () => ({ ok: true, value: { tabs: [], recentSites: [{ ...recentSites[0], origin: 'https://site.example/path?code=fixture' }] } });
    expect(await tabs.invoke({ context: agent, input: { op: 'list' } })).toEqual({ ok: true, value: { tabs: [] } });
});

it.each([false, true])('keeps message submission reviewed while ordinary forms run in an attended session (scheduled=%s)', async scheduled => {
    const url = 'https://social.example/forms';
    const button = { role: 'button', tag: 'button', submitsForm: true, frameOrigin: 'https://social.example', disabled: false };
    const f = dispatcher({ isScheduledRun: () => scheduled, pages: { [url]: { url, title: 'Forms', text: '',
        elements: [
            { ...button, ref: 'search', name: 'Search', formContext: 'Search products' },
            { ...button, ref: 'message', name: 'Submit', formContext: 'Contact us, message' },
        ] } } });
    try {
        const opened = await f.browser.service.tabs({ context: agent, request: { op: 'open', url } });
        const tabId = opened.ok ? opened.value.tabs.at(-1)!.tabId : '';
        const click = async ({ name }: { name: string }) => {
            const found = await f.browser.service.look({ context: agent, request: { op: 'find', tabId, query: name } });
            const ref = found.ok && found.value.op === 'find' ? found.value.matches[0]!.ref : '';
            return { kind: 'click' as const, ref };
        };
        const search = { operationId: 'search-form', tabId, action: await click({ name: 'Search' }) };
        const result = await f.tools.dispatch({ context: agent, call: { name: 'om_browser_act', operationId: search.operationId, input: search } });
        expect(result).toMatchObject(scheduled ? { ok: false, error: { message: expect.stringMatching(/^browser\.commit_required/) } }
            : { ok: true, value: { status: 'completed' } });
        const message = { operationId: 'message-form', tabId, action: await click({ name: 'Submit' }) };
        expect(await f.tools.dispatch({ context: agent, call: { name: 'om_browser_act', operationId: message.operationId, input: message } }))
            .toMatchObject({ ok: false, error: { message: expect.stringMatching(/^browser\.commit_required/) } });
        const input = { ...message, operationId: 'review-message', kind: 'submit', label: 'Submit', summary: 'Send the contact form message' };
        expect(await f.tools.dispatch({ context: agent, call: { name: 'om_browser_commit', operationId: input.operationId, input } }))
            .toMatchObject({ ok: true, value: { status: 'pending', cardId: expect.any(String) } });
    } finally { await f.tools.dispose({}); }
});

it('lets a scheduled assistant run click, and holds its post and delete for a card', async () => {
    const url = 'https://social.example/compose';
    const button = ({ ref, name }: { ref: string; name: string }) => ({ ref, name, role: 'button', tag: 'button', submitsForm: false, frameOrigin: 'https://social.example', disabled: false });
    const f = dispatcher({ isScheduledRun: () => true, pages: { [url]: { url, title: 'Compose', text: 'Draft', elements: [button({ ref: 'next', name: 'Next' }), button({ ref: 'post', name: 'Post' }), button({ ref: 'delete', name: 'Delete' })] } } });
    const run = async ({ name, operationId, input }: { name: string; operationId: string; input: Record<string, unknown> }) =>
        f.tools.dispatch({ context: agent, call: { name, operationId, input } as ToolCall });
    const opened = await f.browser.service.tabs({ context: agent, request: { op: 'open', url } });
    const tabId = opened.ok ? opened.value.tabs.at(-1)!.tabId : '';
    const ref = async ({ name }: { name: string }) => {
        const found = await f.browser.service.look({ context: agent, request: { op: 'find', tabId, query: name } });
        return found.ok && found.value.op === 'find' ? found.value.matches[0]!.ref : '';
    };
    const sent = () => f.driver.calls.filter(call => call.startsWith('act:'));
    expect(await run({ name: 'om_browser_act', operationId: 'next', input: { operationId: 'next', tabId, action: { kind: 'click', ref: await ref({ name: 'Next' }) } } }))
        .toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(await f.tools.card({ context: owner, operationId: 'next' })).toEqual({ ok: true, value: null });
    expect(sent()).toHaveLength(1);
    expect(await run({ name: 'om_browser_act', operationId: 'post-act', input: { operationId: 'post-act', tabId, action: { kind: 'click', ref: await ref({ name: 'Post' }) } } }))
        .toMatchObject({ ok: false, error: { message: expect.stringMatching(/^browser\.commit_required/) } });
    for (const [kind, label] of [['submit', 'Post'], ['delete', 'Delete']] as const) {
        const operationId = 'commit-' + kind;
        expect(await run({ name: 'om_browser_commit', operationId, input: { operationId, tabId, action: { kind: 'click', ref: await ref({ name: label }) }, kind, label, summary: 'Scheduled ' + kind } }))
            .toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(await f.tools.card({ context: owner, operationId })).toMatchObject({ ok: true, value: { operationId } });
    }
    expect(sent()).toHaveLength(1);
});

it.each([
    { kind: 'spend', label: 'Confirm', scheduled: false },
    { kind: 'spend', label: 'Donate', scheduled: false },
    { kind: 'spend', label: 'Donate', scheduled: true },
    { kind: 'submit', label: 'Boost', scheduled: false },
] as const)('applies spend review to $label ($kind, scheduled=$scheduled)', async ({ kind, label, scheduled }) => {
    const url = 'https://ads.example/manage';
    const f = dispatcher({ isScheduledRun: () => scheduled, pages: { [url]: { url, title: 'Ads', text: 'Draft', elements: [{ ref: 'go', name: label, role: 'button', tag: 'button', submitsForm: false, frameOrigin: 'https://ads.example', disabled: false },
        { ref: 'account', name: '@shop', role: 'button', tag: 'button', submitsForm: false, frameOrigin: 'https://ads.example', disabled: false }] } } });
    const opened = await f.browser.service.tabs({ context: agent, request: { op: 'open', url } });
    const tabId = opened.ok ? opened.value.tabs.at(-1)!.tabId : '';
    const found = await f.browser.service.look({ context: agent, request: { op: 'find', tabId, query: label } });
    const ref = found.ok && found.value.op === 'find' ? found.value.matches[0]!.ref : '';
    const shown = await f.browser.service.look({ context: agent, request: { op: 'find', tabId, query: '@shop' } });
    const account = shown.ok && shown.value.op === 'find' ? shown.value.matches[0]!.ref : '';
    const result = await f.tools.dispatch({ context: agent, call: { name: 'om_browser_commit', operationId: 'spend', input: { operationId: 'spend', tabId, action: { kind: 'click', ref }, kind, label, summary: 'Start the ad',
        posting: { accountRef: account, destination: 'Ad account', content: 'Summer ad', media: [] } } } });
    if (scheduled) {
        expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(/^browser\.needs_user/) } });
        expect(await f.tools.card({ context: owner, operationId: 'spend' })).toEqual({ ok: true, value: null });
        return;
    }
    expect(await f.tools.card({ context: owner, operationId: 'spend' })).toMatchObject({ ok: true, value: { classification: 'spend', allowedChoices: ['allow', 'cancel'] } });
});

it('asks with a spend card when the reviewed click in the owner browser spends money', async () => {
    const f = dispatcher();
    const input = { origin: 'https://ads.example', destination: 'Ad account', observedAccount: { handle: 'shop', label: 'Shop' }, content: 'Boost for $20', media: [], spends: true };
    await f.tools.dispatch({ context: agent, call: { name: 'om_post_guard', operationId: 'guard', input } });
    expect(await f.tools.card({ context: owner, operationId: 'guard' })).toMatchObject({ ok: true, value: { classification: 'spend', allowedChoices: ['allow', 'cancel'] } });
});
