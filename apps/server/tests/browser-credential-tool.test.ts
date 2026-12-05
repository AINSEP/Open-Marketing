import { expect, it, vi } from 'vitest';
import { createBrowserService, createMemoryBrowserDriver, createMemoryBrowserSettings } from '@open-marketing/browser';
import { memoryPostingAccounts } from '@open-marketing/browser/testing';
import { browserRefusal, type BrowserDriver, type CallContext, type CredentialCard, type ObserverEvent } from '@open-marketing/contracts';
import { createCredentialService, createMemoryCredentialAudit, createMemoryCredentialBroker, createMemoryCredentialLock,
    createMemoryCredentialRepo, createMemoryKeyring, createMemoryOAuthClient, createMemorySecretSealer } from '@open-marketing/credentials';
import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import { browserCredentialTool } from '../src/browser-credential-tool.js';
import { browserToolDefinitions } from '../src/browser-tools.js';
import { createIntegrations } from '../src/integrations.js';
import { createOmTools } from '../src/om-tools.js';
import { createMemoryToolOperationStore } from '../src/tool-operations.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'correlation', traceId: 'trace', runId: 'run' };
const agent: CallContext = { ...owner, principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run' } };
const brokerContext: CallContext = { ...owner, principal: { kind: 'service', serviceId: 'fixture' } };
const origin = 'https://acme.example';
const token = 'acme-fixture-secret-canary';
const card: CredentialCard = { pluginId: 'acme-ads', target: 'acme-token', saveTarget: 'acme-ads', actionSupported: true,
    title: 'Acme Ads', label: 'Acme', category: 'Ads', intro: 'Connect Acme Ads.', usedFor: [], helpUrl: origin + '/help',
    helpLabel: 'Help', baseUrl: origin, saveKind: 'api-key', secretFields: [{ name: 'token', label: 'API token', required: true }] };
const call = { name: 'om_browser_capture_credential', operationId: 'capture', input: {
    pluginId: 'acme-ads', tabId: 't1', origin, field: 'token', element: { selector: '#new-token' },
} };
const approver = { kind: 'local_token' as const, ownerId: 'owner', deviceId: 'device', tokenId: 'owner-token' };
const ok = <T>({ value }: { value: T }) => ({ ok: true as const, value });

async function fixture({ missing = false, unsupported = false }: { missing?: boolean; unsupported?: boolean } = {}) {
    const clock = { now: () => 1000 }, ids = { next: () => crypto.randomUUID() };
    const capture = vi.fn<NonNullable<BrowserDriver['captureCredential']>>((input, options) =>
        missing ? Promise.resolve(browserRefusal({ reason: 'stale_ref' })) : input.seal({ values: [token] }, options));
    const driver: BrowserDriver = { ...createMemoryBrowserDriver({ pages: {} }), ...(unsupported ? {} : { captureCredential: capture }) };
    const service = createBrowserService({ settings: createMemoryBrowserSettings({ value: { backendPluginId: 'memory', sites: {}, stopped: false } }),
        backends: { resolve: async () => ok({ value: driver }) }, postingAccounts: memoryPostingAccounts(), digest: () => 'digest', audit: { record: async () => ok({ value: undefined }) },
        files: { save: async () => browserRefusal({ reason: 'unsupported' }), localPath: async () => browserRefusal({ reason: 'unsupported' }) } });
    const events: ObserverEvent[] = [];
    const observer = { observe: (event: ObserverEvent) => { events.push(event); } };
    const repo = createMemoryCredentialRepo({ clock }), audit = createMemoryCredentialAudit({});
    const storage = { repo, audit, locks: createMemoryCredentialLock({}), sealer: createMemorySecretSealer({}) };
    const readCredentialCards = async () => ok({ value: { pluginId: card.pluginId, credentialCards: [card], credentialAssets: {} } });
    const integrations = createIntegrations({ ...storage, readCredentialCards, observer, oauthProviders: new Map(),
        db: { async query() { throw new Error('Fixture uses memory credential storage'); } },
        broker: createMemoryCredentialBroker(storage),
        service: createCredentialService({ ...storage, clock, keyring: createMemoryKeyring({}), oauth: createMemoryOAuthClient({}) }),
    });
    const connect = vi.spyOn(integrations, 'connect');
    const credentialTool = browserCredentialTool({ service, readCredentialCards,
        custody: { ids, integrations: { ...integrations, list: async () => ok({ value: { items: [], cursor: null } }) },
            addons: { setEnabled: async () => ok({ value: { kind: 'agent-plugin', id: card.pluginId, name: 'Acme', description: '', version: '1',
                enabled: true, bundled: true, revision: 'a'.repeat(64), installedAt: 1000, updatedAt: 1000 } }) } },
    });
    const browser = { service, credentialTool, capabilities: async () => ok({ value: driver.capabilities({}) }) };
    const store = createMemoryToolOperationStore({});
    const watch = vi.fn(async () => ok({ value: 'unsent' }));
    const confirmations = createMemoryConfirmationExchange({ clock, ids, recordAnswer: async () => ok({ value: undefined }) });
    const tools = createOmTools({ clock, confirmations, store, watch, observer,
        authorize: () => ok({ value: undefined }), definitions: async input => ok({ value: await browserToolDefinitions({ ...input, browser }) }) });
    const opened = await service.tabs({ context: agent, request: { op: 'open', url: origin } });
    expect(opened).toMatchObject({ value: { tabs: [{ tabId: 't1' }] } });
    return { tools, store, events, connect, capture, watch, integrations, repo, audit };
}

async function decide({ tools, choice }: { tools: Awaited<ReturnType<typeof fixture>>['tools']; choice: 'allow' | 'cancel' }) {
    const pending = await tools.dispatch({ context: agent, call });
    expect(pending).toMatchObject({ value: { status: 'pending' } });
    const review = await tools.card({ context: owner, operationId: call.operationId });
    if (!review.ok || !review.value) throw new Error('Expected the owner approval card');
    expect(review.value.allowedChoices).toEqual(['allow', 'cancel']);
    expect(await tools.answer({ context: owner, approver, response: {
        cardId: review.value.cardId, argumentsDigest: review.value.argumentsDigest, operationId: call.operationId, choice,
    } })).toMatchObject({ ok: true });
    const operation = await tools.operation({ context: owner, operationId: call.operationId });
    return { operation, review, pending };
}

it('saves only through sealed ingress and exposes no credential in the tool output, operation store or events', async () => {
    const f = await fixture();
    try {
        const result = await decide({ tools: f.tools, choice: 'allow' });
        expect(result.operation).toMatchObject({ value: { status: 'completed', output: { saved: true, field: 'token' } } });
        expect(f.watch).not.toHaveBeenCalled();
        expect(f.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            request: { pluginId: card.pluginId, connectionId: card.target, plaintext: token, replace: true },
        }), expect.anything());
        expect(await f.integrations.access({ context: brokerContext, pluginId: card.pluginId, connectionId: card.target }))
            .toMatchObject({ value: { accessToken: token } });
        const sealed = await f.repo.getSecret({ context: brokerContext, connectionId: card.target });
        expect(sealed).toMatchObject({ value: { summary: { pluginId: card.pluginId } } });
        const open = await f.store.loadOpen({ scope: owner.scope });
        expect(JSON.stringify([result, open, f.events, f.audit.entries({}), sealed])).not.toContain(token);
    } finally { await f.tools.dispose({}); }
});

it('returns a clean missing-element result without entering sealed storage', async () => {
    const f = await fixture({ missing: true });
    try {
        const result = await decide({ tools: f.tools, choice: 'allow' });
        expect(result.operation).toMatchObject({ value: { status: 'completed', output: { saved: false, field: 'token' } } });
        expect(f.connect).not.toHaveBeenCalled();
    } finally { await f.tools.dispose({}); }
});

it('does not read or save when the owner declines', async () => {
    const f = await fixture();
    try {
        const result = await decide({ tools: f.tools, choice: 'cancel' });
        expect(result.operation).toMatchObject({ value: { status: 'cancelled' } });
        expect(f.capture).not.toHaveBeenCalled();
        expect(f.connect).not.toHaveBeenCalled();
    } finally { await f.tools.dispose({}); }
});

it('returns unsupported for a backend without secure capture', async () => {
    const f = await fixture({ unsupported: true });
    try {
        const result = await f.tools.dispatch({ context: agent, call });
        expect(result).toMatchObject({ ok: false, error: { message: 'browser.unsupported' } });
        expect(f.connect).not.toHaveBeenCalled();
    } finally { await f.tools.dispose({}); }
});
