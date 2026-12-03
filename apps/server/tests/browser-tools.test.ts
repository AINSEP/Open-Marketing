import { expect, it } from 'vitest';
import { createBrowserService, createMemoryBrowserSettings } from '@open-marketing/browser';
import type { CallContext } from '@open-marketing/contracts';
import { browserToolDefinitions } from '../src/browser-tools.js';
import type { BrowserToolBinding } from '../src/browser-tools.js';

const scope = { ownerId: 'owner', workspaceId: 'workspace' };
const owner: CallContext = { scope, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'c', traceId: 't' };
const cron = { ...owner, principal: { kind: 'service', serviceId: 'cron' } } as unknown as CallContext;
const unavailable = { ok: false as const, error: { code: 'unavailable' as const, message: 'Pick a browser in Settings → Browser', retryable: false } };

function fixture(optional: { chooseBackend?: BrowserToolBinding['chooseBackend'] } = {}) {
    const settings = createMemoryBrowserSettings();
    const service = createBrowserService({ settings, digest: () => 'digest',
        backends: { resolve: async () => unavailable },
        audit: { record: async () => ({ ok: true, value: undefined }) },
        files: { save: async () => unavailable, localPath: async () => unavailable } });
    const browser: BrowserToolBinding = { service, capabilities: async () => unavailable, ...(optional.chooseBackend ? { chooseBackend: optional.chooseBackend } : {}) };
    return { settings, browser };
}
async function tool(required: { browser: BrowserToolBinding; name: string }) {
    const definitions = await browserToolDefinitions({ context: owner, browser: required.browser });
    const found = definitions.find(definition => definition.name === required.name);
    if (!found) throw new Error('missing ' + required.name);
    return found;
}

it('lists stop and settings as usable even before a backend is picked', async () => {
    const definitions = await browserToolDefinitions({ context: owner, browser: fixture().browser });
    expect(definitions.map(definition => definition.name)).toEqual(['om_browser_tabs', 'om_browser_look', 'om_browser_act', 'om_browser_commit', 'om_browser_handoff', 'om_browser_stop', 'om_browser_settings']);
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

it('acts as the owner once the dispatcher has the owner approval for an assistant call', async () => {
    const f = fixture();
    const agent: CallContext = { ...owner, runId: 'run', principal: { kind: 'agent', runId: 'run', agentInstanceId: 'instance' } };
    const settings = await tool({ browser: f.browser, name: 'om_browser_settings' });
    expect(await settings.invoke({ context: agent, input: { op: 'set_site', url: 'https://example.com', mode: 'read' } })).toMatchObject({ ok: true });
    expect(f.settings.current().sites).toEqual({ 'https://example.com': 'read' });
});
