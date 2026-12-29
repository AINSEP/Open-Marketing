import { toolNeedsExactApproval } from '../src/om-tool-types.js';
import { createEgressLane } from '../src/composition/egress-lane.js';
import { createSqlContactRepo } from '@open-marketing/contacts';
import { createSubjectLane } from '../src/composition/subject-lane.js';
/** R1 written-only fixtures. All transports below are injected; no vendor or native fetch is used. */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { MailProviderModule } from '@jini-ai/platform/mail';
import type { CallContext, CallOptions, Outcome, ToolCall, CampaignDeploymentRequired, PluginToolsFactory, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginCapabilitiesFactory, PluginCapability, HaltStopPermit } from '@open-marketing/contracts';
import { boundedJsonSchema, browserBackendListSchema, campaignActivationName, unsentRequestDetail, capabilityCatalog, definePluginTools, pluginConfigurationSchema, pluginConnectionConfigurationSchema, campaignDeploymentReceiptSchema, toolFailureDetails, toolFailureDetailSchema, publicReviewReplyCapability, publicReviewReplyInputSchema } from '@open-marketing/contracts';
import { createHubspotFake } from '../../../development/e2e/fake-services/hubspot.mjs';
import * as tikTokSource from '../../../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/src/index.js';
import resendProvider from '../../../content/agent-plugins/resend-email/io.github.ainsep.openmarketing/src/index.js';
import { mailFetch } from '../../../development/e2e/fake-services/messaging.mjs';
import { configureVendorCoverage } from '../../../development/e2e/fake-services/c1-vendors.mjs';
import * as metaSource from '../../../content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/index.js';
import * as whatsAppSource from '../../../content/agent-plugins/whatsapp-business/io.github.ainsep.openmarketing/src/index.js';
import * as twilioSource from '../../../content/agent-plugins/twilio-sms/io.github.ainsep.openmarketing/src/index.js';
import * as yandexSource from '../../../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/src/index.js';
import { createMemoryConfirmationExchange, createMemorySafetyRepo, createMemoryAccountDispatchLock, createMemoryPlatformLimitEvidence,
    createMemorySpendPolicy, createMemorySafetyAudit, createSafetyService, digestArguments } from '@open-marketing/safety';
import type { SafetyService, EffectRequest, ConfirmationExchangePort } from '@open-marketing/safety';
import { bindAgentPluginBackends, bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';
import { bindAccountTool } from '../src/composition/account-binding.js';
import { createMemoryWorkspaceRepo } from '@open-marketing/workspaces';
import type { AgentPluginState } from '../src/composition/agent-plugin-backends.js';
import { bindServerDatabase, provisionWorkspace } from '../src/composition/database.js';
import { migrationManifest } from '../src/composition/migrations.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { isUnsentRefusal } from '../src/om-tools/unsent-refusal.js';
import { createOmTools, toolPolicy } from '../src/om-tools.js';
import type { OmToolDefinition } from '../src/om-tools.js';
import { createMemoryConversionDeliveryState, createMemoryConversionVerification, createMemoryMeasurementGrant } from '@open-marketing/measure';
import { createSqlJobRepo } from '@open-marketing/jobs';
import { formRetryPolicy } from '../src/composition/forms.js';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import type { NeutralCampaignLaunch } from '@open-marketing/campaigns';
import { bindPausedCampaignDeployment } from '../src/composition/campaigns.js';
import { servingCampaignActivationHost } from '../src/composition/campaign-activation.js';
import { handleOwnerRequest } from '../src/inbound/owner.js';

/** Captured approval evidence; each fixture owns its audit records. */
function answerAudit() {
    const answers: unknown[] = [];
    return { answers, async recordAnswer(input: { answer: unknown }) {
        answers.push(structuredClone(input.answer));
        return { ok: true as const, value: undefined };
    } };
}

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace', runId: 'fixture-run' };
const pluginIds = ['google-ads', 'linkedin-ads', 'tiktok-ads', 'meta-ads'] as const;
const clock = { now: () => 1000 };
const observer = { observe() {} };
function value<T>(required: { result: Outcome<T> }): T { if (!required.result.ok) throw new Error(required.result.error.message); return required.result.value; }

it('same verified account bind returns the original ID', async () => {
    const connections = ['connection', 'other-connection'];
    const workspace = createMemoryWorkspaceRepo({ workspaces: [context.scope], connections: connections.map(connectionId => ({ scope: context.scope, connectionId })) });
    const reading = vi.fn(async () => ({ ok: true as const, value: { accounts: [{ accountId: '123' }], hasMore: false } }));
    const discovery: OmToolDefinition = { name: 'vendor_fixture_accounts_discover', capability: 'Discover accounts', description: 'Fixture proof',
        effects: ['read'], policy: 'read', revision: '1', inputSchema: {}, connectionOnly: true, parse: input => ({ ok: true, value: input.input }), invoke: reading };
    const tool = bindAccountTool({ context, observer, clock, ids: { next: () => randomUUID() }, repo: { ...workspace, async rememberConnection() {} },
        plugins: { async definitions() { return { ok: true, value: [discovery] }; } } });
    const input = { context, input: { pluginId: 'fixture', connectionId: connections[0], accountId: '123' } };
    expect(await tool.preflight!(input)).toMatchObject({ ok: true });
    expect(reading).not.toHaveBeenCalled();
    const [first, concurrent] = await Promise.all([tool.invoke(input), tool.invoke(input)]);
    expect(first).toMatchObject({ ok: true, value: { id: expect.any(String), connectionId: 'connection' } });
    expect(concurrent).toEqual(first);
    expect(await tool.invoke(input)).toEqual(first);
    expect(await tool.invoke({ ...input, input: { ...input.input, connectionId: connections[1] } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(reading).toHaveBeenCalledTimes(4);
});

/** Load verifier-built entries with literal specifiers; only serve.ts owns computed imports.
 * Node 24 supports require(ESM). These inert bundles have no top-level await or vendor I/O.
 */
function loadFixtureModule(required: { moduleUrl: string }): object {
    const require = createRequire(import.meta.url);
    const pluginId = new URL(required.moduleUrl).pathname.split('/').at(-4);
    switch (pluginId) {
        case 'google-ads': return require('../../../content/agent-plugins/google-ads/io.github.ainsep.openmarketing/dist/index.mjs') as object;
        case 'linkedin-ads': return require('../../../content/agent-plugins/linkedin-ads/io.github.ainsep.openmarketing/dist/index.mjs') as object;
        case 'tiktok-ads': return require('../../../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/dist/index.mjs') as object;
        case 'higgsfield-media': return require('../../../content/agent-plugins/higgsfield-media/io.github.ainsep.openmarketing/dist/index.mjs') as object;
        case 'meta-ads': return require('../../../content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/dist/index.mjs') as object;
        default: throw new Error('Unknown fixture plugin');
    }
}

/** Synthetic admission is explicit, including the legacy tools exercised by this suite. */
function fixtureDeclaredCapabilities(required: { pluginId: string; admitted: boolean }) {
    const moduleUrl = pathToFileURL(join(fileURLToPath(new URL('../../../', import.meta.url)), 'content/agent-plugins', required.pluginId, 'io.github.ainsep.openmarketing/dist/index.mjs')).href;
    const module = loadFixtureModule({ moduleUrl }) as { tools?: readonly { name: string; capabilityId?: string; effects: readonly string[] }[] };
    const declarations = new Map((module.tools ?? []).map(tool => [tool.capabilityId ?? tool.name, tool.effects] as const));
    const rows = Array.from(declarations, ([capabilityId, effects]) => capabilityRow({ ...required, capabilityId, effects }));
    return [...rows, capabilityRow({ pluginId: required.pluginId, capabilityId: 'campaign.create-paused.v1', effects: ['write'], admitted: required.admitted })];
}

async function fixture(required: { admitted?: boolean; only?: string; safety?: SafetyService; confirmations?: ConfirmationExchangePort; fetch?: typeof fetch } = {}) {
    const native = new Database(':memory:');
    native.pragma('foreign_keys = ON');
    for (const entry of migrationManifest) native.exec(readFileSync(new URL('../../../' + entry.path, import.meta.url), 'utf8'));
    const database = bindServerDatabase({ native, observer, context });
    await provisionWorkspace({ database: database.workspace, scope: context.scope });
    const ids = { next: () => randomUUID() };
    const jobs = bindAgentPluginJobs({ unit: database.unit, clock, ids, observer });
    const states = new Map<string, AgentPluginState>();
    for (const pluginId of pluginIds) {
        const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/' + pluginId + '/plugin.json', import.meta.url), 'utf8'));
        const entryUrl = pathToFileURL(join(fileURLToPath(new URL('../../../', import.meta.url)), 'content/agent-plugins', pluginId, 'io.github.ainsep.openmarketing/dist/index.mjs')).href;
        const capabilities = fixtureDeclaredCapabilities({ pluginId, admitted: required.admitted ?? false });
        states.set(pluginId, { enabled: !required.only || required.only === pluginId, bundled: true, admitted: required.admitted ?? manifest.extensions['io.github.ainsep.openmarketing'].admitted === true,
            entryUrl,
            revision: 'a'.repeat(64), metadata: manifest.extensions['io.github.ainsep.openmarketing'],
            capabilities });
    }
    const calls: { url: string; options?: RequestInit }[] = [];
    const accesses: { context: CallContext; pluginId: string; connectionId: string }[] = [];
    let beforeCredential: () => Promise<void> = async () => {};
    let failure: { stage: 'state' | 'module' | 'descriptors'; pluginId: string } | undefined;
    const loads: string[] = [];
    let bundleDigest = 'd'.repeat(64);
    let halted = false;
    const safetyRepo = createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' });
    const ports: Parameters<typeof bindAgentPluginBackends>[0] = { addons: { async list() { return { ok: true, value: { items: [...states].map(([id, state]) => ({ kind: 'agent-plugin' as const, id, name: id, description: '', version: '1', enabled: state.enabled, revision: state.revision })), cursor: null } }; } }, projectRoot: fileURLToPath(new URL('../../../', import.meta.url)), clock, observer,
        egressLane: createEgressLane({ clock, wait: async () => ({ ok: true, value: undefined }) }),
        jobs, subjectLane: createSubjectLane({ resolveSubject: createSqlContactRepo({ uow: database.unit }).get }), mode: 'sandbox', safety: required.safety, confirmations: required.confirmations, accountLocks: createMemoryAccountDispatchLock({ ids }),
        async state({ pluginId }) {
            if (failure?.stage === 'state' && failure.pluginId === pluginId) throw new Error('Fixture metadata missing');
            return states.get(pluginId) ?? null;
        },
        async moduleDigest() { return bundleDigest; },
        async loadModule({ moduleUrl }) {
            loads.push(moduleUrl);
            if (!moduleUrl.includes('/' + failure?.pluginId + '/')) return loadFixtureModule({ moduleUrl });
            if (failure?.stage === 'module') throw new Error('Fixture module missing');
            return { tools: [{ name: 'malformed' }], parseTool: () => ({ ok: true, value: {} }), createTools: () => ({}) };
        },
        async wait() { return { ok: true, value: undefined }; },
        fetch: async (url, options) => {
            expect(native.inTransaction).toBe(false);
            calls.push({ url: String(url), options });
            const body = String(url).includes('linkedin') ? { elements: [] } : String(url).includes('facebook') ? { data: [] } : {};
            return required.fetch ? required.fetch(url, options) : new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        },
        integrations: { async access(input) { accesses.push(input); await beforeCredential(); return { ok: true, value: { accessToken: 'fixture-token-for-' + input.pluginId } }; } },
        accounts: { async find({ externalAccountId }) { return { ok: true, value: { id: 'binding', scope: context.scope, connectionId: 'connection', externalAccountId } }; } },
        safetyRepo: { async snapshot(input) { const result = await safetyRepo.snapshot(input); return result.ok ? { ok: true, value: { ...result.value, halted: result.value.halted || halted } } : result; } },
    };
    const binding = bindAgentPluginBackends(ports);
    return { native, binding, ports, unit: database.unit, states, jobs, calls, accesses, ids, safetyRepo, loads,
        changeBundle() { bundleDigest = 'e'.repeat(64); },
        setFailure(input: NonNullable<typeof failure>) { failure = input; },
        setBeforeCredential(input: { callback(): Promise<void> }) { beforeCredential = input.callback; },
        halt() { halted = true; }, close() { native.close(); } };
}
it.each([
    { variant: 'with a short name', metadata: { companionName: 'Fixture companion' } },
    { variant: 'without a short name', metadata: {} },
])('reads the declared companion status $variant for owners without constructing the driver', async ({ metadata }) => {
    const pluginId = 'fixture-browser';
    const f = await fixture({ only: pluginId });
    const descriptor = { id: 'fixture_browser', label: 'Fixture browser', export: 'createBrowserBackend',
        module: 'io.github.ainsep.openmarketing/dist/index.mjs', contract: 1, hostPorts: [], settings: { fields: [] },
        companionProbe: 'readInstallation', installUrl: 'https://example.com/browser/install', ...metadata };
    f.states.set(pluginId, { enabled: true, bundled: true, admitted: true, revision: 'a'.repeat(64),
        entryUrl: 'file:///installed/fixture-browser/' + descriptor.module, metadata: { browserDrivers: [descriptor] } });
    const create = vi.fn(() => { throw new Error('Inventory must not create a driver'); });
    const probe = vi.fn<() => Promise<unknown>>().mockResolvedValueOnce('installed').mockResolvedValueOnce('missing')
        .mockResolvedValueOnce({ installation: 'installed', path: '/private/companion' }).mockRejectedValueOnce(new Error('unreadable'));
    const backends = bindAgentPluginBackends({ ...f.ports, async loadModule() { return { createBrowserBackend: create, readInstallation: probe }; } });
    const item = { pluginId, label: descriptor.label };
    const runId = 'fixture-run';
    const agent: CallContext = { ...context, runId, principal: { kind: 'agent', agentInstanceId: 'agent', runId } };
    try {
        expect(await backends.browserDrivers({ context: agent })).toEqual({ ok: true, value: { items: [item] } });
        expect(probe).not.toHaveBeenCalled();
        for (const installation of ['installed', 'missing', 'unavailable', 'unavailable']) {
            const result = await backends.browserDrivers({ context });
            expect(result).toEqual({ ok: true, value: { items: [{ ...item, installation, installUrl: descriptor.installUrl, ...metadata }] } });
            expect(browserBackendListSchema.safeParse(value({ result })).success).toBe(true);
        }
        expect(probe).toHaveBeenCalledTimes(4);
        expect(create).not.toHaveBeenCalled();
    } finally { f.close(); }
});

/** Neutral installed provider over the existing backend fixture; HTTP must use the host guard.
 * Provider-side throws deliberately report unknown, just like real mail transports do. */
async function mailBackendFixture(required: { fetch?: typeof fetch } = {}) {
    const f = await fixture({ only: 'fixture-mail', fetch: required.fetch ?? (async () => Response.json({ id: 'fixture-message' })) });
    const pluginId = 'fixture-mail';
    // Jini rc.2's registry accepts underscores, while OM plugin IDs may contain hyphens.
    const descriptor = { id: 'fixture_mail', label: 'Fixture mail', module: 'io.github.ainsep.openmarketing/dist/index.mjs', credentialKeys: ['token'], feedback: false };
    const state: AgentPluginState = { enabled: true, bundled: false, admitted: true, revision: 'a'.repeat(64),
        entryUrl: 'file:///installed/fixture-mail/' + descriptor.module,
        metadata: { mailAdapters: [descriptor], enabled: true, admitted: true, capabilities: [], credentialCards: [], alertFrom: 'sender@example.com', installOption: 'kept' } };
    f.states.set(pluginId, state);
    const contexts: Parameters<MailProviderModule['create']>[0][] = [];
    const deliveries: Parameters<ReturnType<MailProviderModule['create']>['send']>[0][] = [];
    const provider: MailProviderModule = { id: descriptor.id, label: descriptor.label, credentialKeys: ['token'],
        capabilities: { hosted: true, feedback: false, domainVerification: false },
        create(ctx) {
            contexts.push(ctx);
            return { capabilities: () => ({ driver: 'fixture_mail', supportsIdempotencyKey: true, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false }),
                async send(input) {
                    deliveries.push(input);
                    try {
                        const response = await ctx.kit.httpClient.send({ request: { method: 'POST', url: 'https://fixture.invalid/mail', timeoutMs: 20000,
                            headers: { Authorization: 'Bearer ' + ctx.credential.token }, body: JSON.stringify(input) } });
                        const receipt = z.object({ id: z.string() }).parse(JSON.parse(response.bodyText));
                        return { ok: true, providerMessageId: receipt.id, acceptedAt: ctx.now!().toISOString() };
                    } catch { return { ok: false, retryable: false, unknown: true, errorCode: ctx.credential.token, message: ctx.credential.token }; }
                },
                sendBatch: async () => [{ ok: false, retryable: false, errorCode: 'batch_not_supported', message: 'Fixture single send only' }],
            };
        } };
    const module: { default?: MailProviderModule } = { default: provider };
    const ports = { ...f.ports, async loadModule(input: { moduleUrl: string }) { f.loads.push(input.moduleUrl); return module; } };
    const binding = bindAgentPluginBackends(ports);
    let reservations = 0;
    const request: Parameters<typeof binding.mail>[0] = { context, pluginId, request: { connectionId: 'mail-connection', idempotencyKey: 'notice-1',
        message: { workspaceId: context.scope.workspaceId, from: { email: 'sender@example.com' }, to: { email: 'owner@example.net' }, subject: 'Notice', text: 'Fixture notice' },
        async reserve() { reservations++; return { ok: true, value: 'reserved' }; } } };
    return { ...f, binding, ports, state, descriptor, module, provider, contexts, deliveries, request, reservations: () => reservations };
}

it('sends only through the selected declared mail provider with call-local settings, credentials and time', async () => {
    const f = await mailBackendFixture();
    try {
        expect(await f.binding.mail(f.request)).toEqual({ ok: true, providerMessageId: 'fixture-message', acceptedAt: '1970-01-01T00:00:01.000Z' });
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0]).toMatchObject({ url: 'https://fixture.invalid/mail', options: { method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer fixture-token-for-fixture-mail' } } });
        expect(f.calls[0].options?.signal).toBeInstanceOf(AbortSignal);
        expect(f.reservations()).toBe(1);
        expect(f.accesses).toEqual([{ context: { ...context, principal: { kind: 'service', serviceId: 'om-agent-plugin-backends' } }, pluginId: 'fixture-mail', connectionId: 'mail-connection' }]);
        expect(f.contexts[0].settings).toEqual({ alertFrom: 'sender@example.com', installOption: 'kept' });
        expect(f.deliveries).toEqual([{ workspaceId: context.scope.workspaceId, idempotencyKey: 'notice-1', message: f.request.request.message, sourceContext: { module: 'om.mail' } }]);
        expect(new URL(f.loads[0]).searchParams.get('revision')).toMatch(/^[a-f0-9]{64}$/);
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { f.close(); }
});

it('submits mail through the installed sender only after the host reserves delivery', async () => {
    const pluginId = 'resend-email';
    const reserve = vi.fn(async () => ({ ok: true as const, value: 'reserved' as const }));
    const f = await fixture({ only: pluginId, fetch: async (url, options) => {
        expect(reserve).toHaveBeenCalledOnce();
        return mailFetch(url, options);
    } });
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/resend-email/plugin.json', import.meta.url), 'utf8'));
    f.states.set(pluginId, { enabled: true, bundled: false, admitted: true, revision: 'a'.repeat(64),
        entryUrl: 'file:///installed/resend-email/io.github.ainsep.openmarketing/dist/index.mjs',
        metadata: manifest.extensions['io.github.ainsep.openmarketing'] });
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return { default: resendProvider }; } });
    const message = { workspaceId: context.scope.workspaceId, from: { email: 'sender@example.test' },
        to: { email: 'recipient@example.test' }, subject: 'Fixture subject', text: 'Fixture body' };
    try {
        expect(await binding.mail({ context, pluginId, request: { connectionId: 'connection', idempotencyKey: 'mail-fixture', message, reserve } }))
            .toMatchObject({ ok: true, providerMessageId: 'fixture-mail-receipt' });
        expect(f.calls).toHaveLength(1);
        const options = f.calls[0]?.options;
        expect(new Headers(options?.headers).get('Idempotency-Key')).toBe('mail-fixture');
        expect(JSON.parse(String(options?.body))).toMatchObject({ from: message.from.email, to: [message.to.email],
            subject: message.subject, text: message.text });
    } finally { f.close(); }
});

it('refuses provider success without a guarded send or quota reservation', async () => {
    const f = await mailBackendFixture();
    const create = f.provider.create;
    f.provider.create = ctx => ({ ...create(ctx), async send() {
        return { ok: true, providerMessageId: 'unsent-message', acceptedAt: ctx.now!().toISOString() };
    } });
    try {
        const result = await f.binding.mail(f.request);
        expect(result).toEqual({ ok: false, retryable: false, errorCode: 'unavailable', message: 'Mail refused before egress' });
        expect(result).not.toHaveProperty('unknown');
        expect(f.calls).toEqual([]);
        expect(f.reservations()).toBe(0);
    } finally { f.close(); }
});

it.each(['disabled', 'stale revision after credentials', 'stale bundle after credentials', 'disabled after credentials', 'stale revision after reserve', 'withdrawn consent', 'existing reservation'])(
    'refuses mail before native egress with no unknown flag: %s', async scenario => {
        const f = await mailBackendFixture();
        try {
            switch (scenario) {
                case 'disabled': f.state.enabled = false; break;
                case 'stale revision after credentials': f.setBeforeCredential({ async callback() { f.state.revision = 'b'.repeat(64); } }); break;
                case 'stale bundle after credentials': f.setBeforeCredential({ async callback() { f.changeBundle(); } }); break;
                case 'disabled after credentials': f.setBeforeCredential({ async callback() { f.state.enabled = false; } }); break;
                case 'stale revision after reserve': f.request.request.reserve = async () => { f.state.revision = 'b'.repeat(64); return { ok: true, value: 'reserved' }; }; break;
                case 'withdrawn consent': f.request.request.reserve = async () => ({ ok: false, error: { code: 'forbidden', message: 'fixture-token-for-fixture-mail', retryable: false } }); break;
                case 'existing reservation': f.request.request.reserve = async () => ({ ok: true, value: 'existing' }); break;
            }
            const result = await f.binding.mail(f.request);
            expect(result).toMatchObject({ ok: false, errorCode: 'forbidden', retryable: false });
            expect(result).not.toHaveProperty('unknown');
            expect(JSON.stringify(result)).not.toContain('fixture-token-for-fixture-mail');
            expect(f.calls).toEqual([]);
        } finally { f.close(); }
    });

it.each(['unknown plugin', 'unknown descriptor', 'entry mismatch', 'missing default', 'invalid provider', 'registry ID refusal', 'feedback disagreement', 'credential keys disagreement', 'malformed descriptor'])(
    'reports sender not bound without credentials or HTTP: %s', async scenario => {
        const f = await mailBackendFixture();
        try {
            switch (scenario) {
                case 'unknown plugin': f.request.pluginId = 'missing-mail'; break;
                case 'unknown descriptor': f.descriptor.id = 'other_mail'; break;
                case 'entry mismatch': f.descriptor.module = 'other/mail.mjs'; break;
                case 'missing default': delete f.module.default; break;
                case 'invalid provider': f.module.default = { ...f.provider, capabilities: { ...f.provider.capabilities, feedback: true } }; break;
                case 'registry ID refusal': f.descriptor.id = 'fixture-mail'; f.module.default = { ...f.provider, id: 'fixture-mail' }; break;
                case 'feedback disagreement': f.descriptor.feedback = true; break;
                case 'credential keys disagreement': f.descriptor.credentialKeys = ['username']; break;
                case 'malformed descriptor': f.descriptor.module = '../mail.mjs'; break;
            }
            const result = await f.binding.mail(f.request);
            expect(result).toMatchObject({ ok: false, errorCode: 'not_implemented', retryable: false });
            expect(result).not.toHaveProperty('unknown');
            expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
        } finally { f.close(); }
    });

it('refuses missing mail credentials and redacts credential-boundary failures', async () => {
    const f = await mailBackendFixture();
    f.ports.integrations = { async access() { return { ok: false, error: { code: 'unavailable', message: 'private-credential-json', retryable: true } }; } };
    try {
        const result = await f.binding.mail(f.request);
        expect(result).toMatchObject({ ok: false, errorCode: 'forbidden', retryable: false });
        expect(result).not.toHaveProperty('unknown');
        expect(JSON.stringify(result)).not.toContain('private-credential-json');
        expect(f.calls).toEqual([]); expect(f.reservations()).toBe(0);
    } finally { f.close(); }
});

it('converts provider configuration refusals into fixed pre-egress outcomes', async () => {
    const f = await mailBackendFixture();
    const create = f.provider.create;
    f.provider.create = ctx => ({ ...create(ctx), async send() {
        return { ok: false, retryable: false, unknown: true, errorCode: ctx.credential.token, message: ctx.credential.token };
    } });
    try {
        const result = await f.binding.mail(f.request);
        expect(result).toEqual({ ok: false, retryable: false, errorCode: 'unavailable', message: 'Mail refused before egress' });
        expect(JSON.stringify(result)).not.toContain('fixture-token-for-fixture-mail');
        expect(f.calls).toEqual([]); expect(f.reservations()).toBe(0);
    } finally { f.close(); }
});

it('allows only one mail HTTP attempt even if a provider sends concurrently', async () => {
    const f = await mailBackendFixture();
    const create = f.provider.create;
    f.provider.create = ctx => {
        const inner = create(ctx);
        return { ...inner, async send(input) { const attempts = await Promise.all([inner.send(input), inner.send(input)]); return attempts[1]; } };
    };
    try {
        const result = await f.binding.mail(f.request);
        expect(result).toMatchObject({ ok: false, unknown: true, retryable: false });
        expect(JSON.stringify(result)).not.toContain('fixture-token-for-fixture-mail');
        expect(f.calls).toHaveLength(1); expect(f.reservations()).toBe(1);
    } finally { f.close(); }
});

it.each(['native failure', 'oversized response', 'provider throw after send'])('keeps submitted mail uncertain and secret-free: %s', async scenario => {
    const f = await mailBackendFixture({ fetch: async () => {
        if (scenario === 'native failure') throw new Error('fixture-token-for-fixture-mail');
        if (scenario === 'oversized response') return new Response('x'.repeat(1048577));
        return Response.json({ id: 'fixture-message' });
    } });
    const observe = vi.fn();
    const binding = bindAgentPluginBackends({ ...f.ports, observer: { observe } });
    const create = f.provider.create;
    if (scenario === 'provider throw after send') f.provider.create = ctx => {
        const inner = create(ctx);
        return { ...inner, async send(input) { await inner.send(input); throw new TypeError(ctx.credential.token); } };
    };
    try {
        const result = await binding.mail(f.request);
        expect(result).toMatchObject({ ok: false, unknown: true, retryable: false });
        expect(JSON.stringify(result)).not.toContain('fixture-token-for-fixture-mail');
        if (scenario === 'provider throw after send') {
            expect(observe).toHaveBeenCalledWith(expect.objectContaining({ operation: 'server.plugin.mail', vendorMessage: 'TypeError' }));
            expect(JSON.stringify(observe.mock.calls)).not.toContain('fixture-token-for-fixture-mail');
        }
        expect(f.calls).toHaveLength(1); expect(f.reservations()).toBe(1);
    } finally { f.close(); }
});

it('preserves definitive provider back-pressure without echoing provider error text', async () => {
    const f = await mailBackendFixture();
    const create = f.provider.create;
    f.provider.create = ctx => {
        const inner = create(ctx);
        return { ...inner, async send(input) {
            await inner.send(input);
            return { ok: false, retryable: true, errorCode: ctx.credential.token, message: ctx.credential.token, retryAfterMs: 2000 };
        } };
    };
    try {
        const result = await f.binding.mail(f.request);
        expect(result).toMatchObject({ ok: false, retryable: true, retryAfterMs: 2000 });
        expect(result.ok ? undefined : result.unknown).not.toBe(true);
        expect(JSON.stringify(result)).not.toContain('fixture-token-for-fixture-mail');
        expect(f.calls).toHaveLength(1);
    } finally { f.close(); }
});

const readArguments: Record<string, Record<string, ToolCall['input']>> = {
    'google-ads': {}, 'linkedin-ads': { kind: 'list_accounts' },
    'tiktok-ads': { kind: 'get-advertiser' }, 'meta-ads': {},
};
const readNames: Record<string, string> = { 'google-ads': 'vendor_google_ads_list_accounts', 'linkedin-ads': 'vendor_linkedin_ads_list_accounts', 'tiktok-ads': 'vendor_tiktok_ads_tiktok_ads_get_advertiser', 'meta-ads': 'vendor_meta_ads_instagram_accounts' };
it('fences disabled LinkedIn before its adapter can resolve credentials or claim a mutation', async () => {
    const f = await fixture({ admitted: true, only: 'linkedin-ads' });
    try {
        const definition = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'vendor_linkedin_ads_pause')!;
        f.states.get('linkedin-ads')!.enabled = false;
        expect(await definition.invoke({ context, input: { operationId: 'unadmitted-pause', connectionId: 'connection', accountId: '123', arguments: { kind: 'pause', campaignId: '456' } } })).toMatchObject({ ok: false });
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
        expect(f.native.prepare("SELECT id FROM job WHERE operation='agent-plugin.invoke'").all()).toEqual([]);
    } finally { f.close(); }
});
it('rechecks the owning campaign card after LinkedIn credentials resolve and before transport', async () => {
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => randomUUID() } });
    const f = await fixture({ admitted: true, only: 'linkedin-ads', confirmations });
    try {
        const definition = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'vendor_linkedin_ads_pause')!;
        const input = { operationId: 'group-child', connectionId: 'connection', accountId: '123', arguments: { kind: 'pause', campaignId: '456' } };
        const args = { tool: definition.name, input };
        const child: EffectRequest = { arguments: args, pluginDigest: definition.revision, schemaFingerprint: 'c'.repeat(64), envelope: { operationId: input.operationId, connectionId: 'connection', accountId: '123', effects: ['write'], argumentsDigest: value({ result: digestArguments({ arguments: args }) }), moneyExposure: null, requiredLimit: null } };
        const reviewed = { calls: [child] };
        const root: EffectRequest = { ...child, arguments: reviewed, pausedCampaignCalls: [child], envelope: { ...child.envelope, operationId: 'group', accountId: null, effects: ['ad_spend'], argumentsDigest: value({ result: digestArguments({ arguments: reviewed }) }) } };
        const card = value({ result: await confirmations.present({ context, request: root }) });
        value({ result: await confirmations.confirm({ context, approver: { kind: 'local_token', ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
        f.setBeforeCredential({ async callback() { value({ result: await confirmations.revoke({ context, cardId: card.cardId }) }); } });
        expect(await definition.invoke({ context, input, authorization: { ...child, approvalId: card.cardId, policyRevision: 0, campaignApproval: { operationId: 'group', argumentsDigest: card.argumentsDigest, index: 0 } }, permit: { operationId: input.operationId, argumentsDigest: child.envelope.argumentsDigest, approvalId: card.cardId, expiresAt: 30000, reservationId: 'fixture-permit' } })).toMatchObject({ ok: false });
        expect(f.accesses).toHaveLength(1); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});
function selection(required: { pluginId: string; operationId?: string }) {
    return { operationId: required.operationId ?? 'read', connectionId: 'connection', accountId: required.pluginId === 'meta-ads' ? null : required.pluginId === 'google-ads' ? '1234567890' : '123',
        arguments: readArguments[required.pluginId] };
}

it('exposes vendor schemas and policies regardless of the legacy admission field', async () => {
    const f = await fixture({ admitted: false });
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        for (const name of Object.values(readNames)) expect(definitions.find(tool => tool.name === name)?.policy).toBe('read');
        for (const name of ['vendor_google_ads_activate', 'vendor_linkedin_ads_activate', 'vendor_tiktok_ads_tiktok_ads_activate_entity']) expect(definitions.find(tool => tool.name === name)?.policy).toBe('spend');
        expect(definitions.find(tool => tool.name === 'vendor_meta_ads_instagram_publish_post')).toMatchObject({ policy: 'write', ownerOnly: true });
        expect(toolPolicy({ effects: ['read', 'future-effect'] })).toBe('write');
        for (const pluginId of pluginIds) {
            const tool = definitions.find(tool => tool.name === readNames[pluginId])!;
            expect(tool.unavailableReason).toBeUndefined();
        }
        expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
    } finally { f.close(); }
});

it('resolves only the invoking plugin token freshly with a server-created service context', async () => {
    const f = await fixture({ admitted: true });
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        for (const pluginId of pluginIds) {
            const tool = definitions.find(tool => tool.name === readNames[pluginId])!;
            const result = await tool.invoke({ context, input: selection({ pluginId }) });
            expect(f.accesses.at(-1)).toMatchObject({ pluginId, connectionId: 'connection', context: { principal: { kind: 'service', serviceId: 'om-agent-plugin-backends' }, correlationId: 'correlation', traceId: 'trace' } });
            expect(f.calls.length).toBe(f.accesses.length);
            const headers = new Headers(f.calls.at(-1)?.options?.headers);
            expect(headers.get('authorization') ?? headers.get('Access-Token')).toContain('fixture-token-for-' + pluginId);
            expect(JSON.stringify(result)).not.toContain('fixture-token');
        }
        expect(f.accesses).toHaveLength(4);
    } finally { f.close(); }
});

it('denies disable/revision changes while credentials are pending, before fetch', async () => {
    for (const change of ['disable', 'revision'] as const) {
        const f = await fixture({ admitted: true, only: 'linkedin-ads' });
        try {
            const tool = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === readNames['linkedin-ads'])!;
            f.setBeforeCredential({ async callback() {
                const state = f.states.get('linkedin-ads')!;
                if (change === 'disable') state.enabled = false;
                if (change === 'revision') f.states.set('linkedin-ads', { ...state, revision: 'b'.repeat(64) });
            } });
            expect(await tool.invoke({ context, input: selection({ pluginId: 'linkedin-ads' }) })).toMatchObject({ ok: false });
            expect(f.calls).toEqual([]);
        } finally { f.close(); }
    }
});

it('skips disabled backends, admits uploaded entries and rejects malformed commands before credentials', async () => {
    const f = await fixture({ admitted: true });
    try {
        f.states.get('google-ads')!.enabled = false;
        f.states.get('tiktok-ads')!.bundled = false;
        const definitions = value({ result: await f.binding.definitions({ context }) });
        expect(definitions.some(tool => tool.name.startsWith('vendor_google_ads_'))).toBe(false);
        expect(definitions.some(tool => tool.name === readNames['tiktok-ads'])).toBe(true);
        expect(f.loads.some(url => url.includes('/google-ads/'))).toBe(false);
        const tool = definitions.find(tool => tool.name === readNames['linkedin-ads'])!;
        expect(tool.parse({ input: { ...selection({ pluginId: 'linkedin-ads' }), arguments: { kind: 'activate', entityIds: ['1', '2'] } } })).toMatchObject({ ok: false });
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it.each(['state', 'module', 'descriptors'] as const)('isolates one plugin %s failure while healthy tools remain discoverable', async stage => {
    const f = await fixture();
    try {
        f.setFailure({ stage, pluginId: 'google-ads' });
        const definitions = value({ result: await f.binding.definitions({ context }) });
        const unavailable = definitions.find(tool => tool.name === 'vendor_google_ads_unavailable')!;
        expect(unavailable.unavailableReason).toContain('runtime bundle');
        expect(await unavailable.invoke({ context, input: {} })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        for (const pluginId of ['linkedin-ads', 'tiktok-ads', 'meta-ads']) expect(definitions.some(tool => tool.name === readNames[pluginId])).toBe(true);
        const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
        const tools = createOmTools({ definitions: input => f.binding.definitions(input), confirmations, clock, observer, authorize: () => ({ ok: true, value: undefined }) });
        try {
            const listed = value({ result: await tools.list({ context, limit: 100 }) }).items;
            expect(listed.some(tool => tool.name === readNames['linkedin-ads'])).toBe(true);
        } finally { tools.dispose({}); }
        expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
    } finally { f.close(); }
});

it('claims the one durable outbox once across binding recreation and leaves uncertain outcomes for reconciliation', async () => {
    const f = await fixture(); let sends = 0;
    try {
        const input = { context, pluginId: 'fixture', input: selection({ pluginId: 'linkedin-ads' }), async execute(): Promise<Outcome<unknown>> { sends++; return { ok: true, value: { status: 'unknown' } }; } };
        await Promise.all([f.jobs.dispatch(input), f.jobs.dispatch(input)]);
        const replacement = bindAgentPluginJobs({ unit: bindServerDatabase({ native: f.native, context, observer }).unit, clock, ids: f.ids, observer });
        expect(await replacement.dispatch(input)).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(sends).toBe(1);
        expect(f.native.prepare("SELECT state FROM job WHERE operation='agent-plugin.invoke'").all()).toEqual([{ state: 'reconcile' }]);
        expect(f.native.prepare("SELECT event_type FROM job_attempt ORDER BY sequence").all().map(row => (row as { event_type: string }).event_type)).toEqual(expect.arrayContaining(['enqueue', 'claim', 'dispatch', 'complete']));
    } finally { f.close(); }
});

it('fences an exact-expiry checkpoint and completion without granting a duplicate attempt', async () => {
    const f = await fixture(); let now = 1000, sends = 0;
    const jobs = bindAgentPluginJobs({ unit: f.unit, clock: { now: () => now }, ids: f.ids, observer });
    try {
        const input = { context, pluginId: 'fixture', input: selection({ pluginId: 'linkedin-ads', operationId: 'expiry' }),
            async execute({ jobId }: { jobId: string }): Promise<Outcome<unknown>> {
                now += 300000;
                const checkpoint = await jobs.checkpoint({ context, jobId, event: 'step', evidence: { phase: 'dispatch' } });
                if (!checkpoint.ok) return checkpoint;
                sends++; return { ok: true, value: {} };
            } };
        expect(await jobs.dispatch(input)).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await jobs.dispatch(input)).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(sends).toBe(0);
        expect(f.native.prepare('SELECT state,attempts FROM job').all()).toEqual([{ state: 'dispatching', attempts: 1 }]);
    } finally { f.close(); }
});

it('uses one exact spend card for each single-entity activation and never a gateway card', async () => {
    const ids = { next: () => randomUUID() };
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids });
    const repo = createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' });
    const requests: EffectRequest[] = [];
    const safety = createSafetyService({ repo, confirmations, clock, ids, policy: createMemorySpendPolicy({}),
        effects: { async resolve({ request }) { const known = requests.find(item => item.envelope.operationId === request.envelope.operationId); return known ? { ok: true, value: known.envelope } : { ok: false, error: { code: 'forbidden', message: 'Unverified fixture', retryable: false } }; },
            async verifyGenerationQuote() { throw new Error('Not a generation fixture'); }, async verifyHaltStop() { throw new Error('Not a stop fixture'); } },
        accountLocks: createMemoryAccountDispatchLock({ ids }), audit: createMemorySafetyAudit({}),
        platformLimits: createMemoryPlatformLimitEvidence({ evidence: [{ scope: context.scope, evidence: { evidenceId: 'cap', accountId: '123', amount: { currency: 'USD', minorUnits: 1000 },
            window: { start: 0, end: 100000 }, observedAt: 1000, semantics: 'hard_limit', pluginDigest: createHash('sha256').update(JSON.stringify(['a'.repeat(64), 'd'.repeat(64), pathToFileURL(join(fileURLToPath(new URL('../../../', import.meta.url)), 'content/agent-plugins/linkedin-ads/io.github.ainsep.openmarketing/dist/index.mjs')).href, fixtureDeclaredCapabilities({ pluginId: 'linkedin-ads', admitted: true })])).digest('hex') } }] }) });
    const f = await fixture({ admitted: true, only: 'linkedin-ads', safety });
    try {
        const definition = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'vendor_linkedin_ads_activate')!;
        const tools = createOmTools({ definitions: input => f.binding.definitions(input), clock, observer, confirmations, authorize: () => ({ ok: true, value: undefined }) });
        for (const operationId of ['activate-one', 'activate-two']) {
            const input = { ...selection({ pluginId: 'linkedin-ads', operationId }), arguments: { kind: 'activate', entityType: 'campaign', entityId: '456' },
                moneyExposure: { amount: { currency: 'USD', minorUnits: 100 }, window: { start: 0, end: 100000 } },
                requiredLimit: { amount: { currency: 'USD', minorUnits: 1000 }, timezone: 'UTC', evidenceId: 'cap', semantics: 'hard_limit' } };
            const call = { name: definition.name, operationId, input } as ToolCall;
            requests.push(value({ result: await definition.prepareEffect!({ context, call }) }));
            expect(await tools.dispatch({ context, call })).toMatchObject({ ok: true, value: { status: 'pending' } });
            const card = value({ result: await tools.card({ context, operationId }) })!;
            expect(card.classification).toBe('spend'); expect(card.allowedChoices).toEqual(['allow', 'cancel']);
            expect(await tools.answer({ context, approver: { kind: 'local_token', ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        }
        expect(f.calls).toHaveLength(2);
        expect(value({ result: await confirmations.list({ context, query: { limit: 100 } }) }).items).toHaveLength(0);
        const missing = { name: definition.name, operationId: 'missing-exposure', input: { ...selection({ pluginId: 'linkedin-ads', operationId: 'missing-exposure' }), arguments: { kind: 'activate', entityType: 'campaign', entityId: '456' } } } as ToolCall;
        expect(await tools.dispatch({ context, call: missing })).toMatchObject({ ok: false });
        expect(f.calls).toHaveLength(2);
        tools.dispose({});
    } finally { f.close(); }
});

it('rechecks halt after a write credential lookup and leaves the claimed outcome uncertain without fetching', async () => {
    const f = await fixture({ admitted: true, only: 'linkedin-ads' });
    try {
        const tool = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'vendor_linkedin_ads_pause')!;
        f.setBeforeCredential({ async callback() { f.halt(); } });
        await tool.invoke({ context, input: { ...selection({ pluginId: 'linkedin-ads', operationId: 'halted-pause' }), arguments: { kind: 'pause', campaignId: '456' } } });
        expect(f.calls).toEqual([]);
        expect(f.native.prepare("SELECT state FROM job WHERE operation='agent-plugin.invoke'").all()).toEqual([{ state: 'reconcile' }]);
    } finally { f.close(); }
});

it('Instagram fetch encoding stays in the plugin and refuses redirected/oversized responses', async () => {
    const require = createRequire(import.meta.url);
    const module = require('../../../content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/dist/index.mjs');
    const requests: { url: string; options?: RequestInit }[] = [];
    let oversized = false;
    const fetchFixture: typeof fetch = async (url, options) => { requests.push({ url: String(url), options }); return new Response(oversized ? 'x'.repeat(1048577) : JSON.stringify({ id: '456' })); };
    const dispatch = module.createMetaInstagramFetchDispatch({
        fetch: fetchFixture,
        credentials: { async access(input: { connectionId: string }) { expect(input.connectionId).toBe('connection'); return { ok: true, value: { accessToken: 'fixture-secret' } }; } },
    });
    const input = { context, connectionId: 'connection', operationId: 'post', effect: { operationId: 'post', connectionId: 'connection', accountId: '123',
        effects: ['write'], argumentsDigest: 'a'.repeat(64), moneyExposure: null, requiredLimit: null },
        request: { method: 'POST', endpoint: 'https://graph.facebook.com/v25.0/123/media', parameters: { image_url: 'https://fixture.invalid/image.png', caption: 'A & B' } }, timeoutMs: 15000 };
    expect(await dispatch(input)).toEqual({ ok: true, value: { id: '456' } });
    expect(requests[0].options?.redirect).toBe('error');
    expect(new URLSearchParams(String(requests[0].options?.body)).get('caption')).toBe('A & B');
    expect(requests[0].url).not.toContain('fixture-secret');
    oversized = true;
    expect(await dispatch(input)).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    expect(await dispatch({ ...input, request: { ...input.request, endpoint: 'https://evil.invalid/media' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(requests).toHaveLength(2);
});


it('fences rebuilt bundle bytes during credential access and changes catalog revisions/import URLs', async () => {
    const f = await fixture({ admitted: true, only: 'linkedin-ads' });
    try {
        const old = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === readNames['linkedin-ads'])!;
        f.setBeforeCredential({ async callback() { f.changeBundle(); } });
        expect(await old.invoke({ context, input: selection({ pluginId: 'linkedin-ads' }) })).toMatchObject({ ok: false });
        expect(f.calls).toEqual([]);
        const fresh = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === old.name)!;
        expect(fresh.revision).not.toBe(old.revision);
        expect(f.loads[0]).not.toBe(f.loads.at(-1));
        expect(new URL(f.loads.at(-1)!).searchParams.get('revision')).toBe(fresh.revision);
    } finally { f.close(); }
});

it('recognizes Higgsfield as an agent plugin while leaving its hosted descriptors to federation', async () => {
    const f = await fixture();
    try {
        f.states.set('higgsfield-media', { enabled: true, bundled: true, admitted: true, revision: 'a'.repeat(64), metadata: { hostedMcp: true } });
        const definitions = value({ result: await f.binding.definitions({ context }) });
        expect(f.loads.some(url => url.includes('/higgsfield-media/'))).toBe(false);
        expect(definitions.some(tool => tool.name.startsWith('vendor_higgsfield_media_'))).toBe(false);
        expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
    } finally { f.close(); }
});

it('native bundle digests cover actual bytes, change on rebuild, and reject oversized files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'om-plugin-revision-'));
    const path = join(directory, 'index.mjs');
    const moduleUrl = pathToFileURL(path).href;
    const io = createNodeBootIo({ projectRoot: directory, studioRoot: directory, ready() {} });
    try {
        await writeFile(path, 'export const version = 1;');
        const first = await io.agentPlugins!.moduleDigest({ moduleUrl });
        expect(first).toBe(createHash('sha256').update('export const version = 1;').digest('hex'));
        await writeFile(path, 'export const version = 2;');
        expect(await io.agentPlugins!.moduleDigest({ moduleUrl })).not.toBe(first);
        await writeFile(path, 'x'.repeat(8388609));
        await expect(io.agentPlugins!.moduleDigest({ moduleUrl })).rejects.toThrow();
    } finally { await rm(directory, { recursive: true, force: true }); }
});

/** Actual plugin transports against a bounded synthetic social account, never native fetch. */
function socialVendor(required: { failLinkedIn?: boolean; failRead?: boolean; includeTikTok?: boolean; failTikTok?: boolean; activation?: boolean; loseBudgetWrite?: boolean; metaReply?(input: { step: string }): Promise<Response | undefined> } = {}) {
    const rows = new Map<string, Record<string, unknown>>(); let meta = 200, linkedin = 400;
    // Existing single-link Meta creative that verifies the reviewed destination before any POST.
    rows.set('987', { id: '987', account_id: '123', object_story_spec: { link_data: { link: 'https://example.test/landing' } } });
    // LinkedIn tools read authenticated account currency (GET /adAccounts/{id}) before each vendor call.
    rows.set('123', { id: '123', currency: 'USD' });
    const fetchFixture: typeof fetch = async (url, init) => {
        const uri = new URL(String(url));
        if (uri.hostname === 'business-api.tiktok.com') return tikTokDeploymentResponse({ uri, init, rows, fail: required.failTikTok });
        const isMeta = uri.hostname === 'graph.facebook.com';
        const key = decodeURIComponent(uri.pathname.split('/').at(-1)!);
        if (required.loseBudgetWrite && String(init?.body).startsWith('daily_budget=')) throw new Error('Fixture write reply lost');
        const launch = isMeta && required.activation ? activationResponse({ key, rows, init }) : null;
        if (launch) return launch;
        if (init?.method === 'GET') return fixtureRead({ row: rows.get(key) }, { fail: required.failRead });
        if (!isMeta) return linkedInCreate({ key, body: String(init?.body), rows, id: String(++linkedin), fail: required.failLinkedIn });
        const reply = await required.metaReply?.({ step: key });
        if (reply) return reply;
        return metaFixtureCreate({ body: String(init?.body), rows, id: String(++meta) });
    };
    return { fetch: fetchFixture, rows };
}
function metaFixtureCreate({ body, rows, id }: { body: string; rows: Map<string, Record<string, unknown>>; id: string }): Response {
    const fields: Record<string, unknown> = Object.fromEntries(new URLSearchParams(body));
    for (const key of ['targeting', 'special_ad_categories', 'creative']) {
        if (typeof fields[key] === 'string') fields[key] = JSON.parse(fields[key]);
    }
    if (fields.creative) fields.creative = { id: (fields.creative as { creative_id: string }).creative_id };
    if (typeof fields.adset_id === 'string') fields.campaign_id = rows.get(fields.adset_id)?.campaign_id;
    rows.set(id, { ...fields, id, account_id: '123', configured_status: 'PAUSED' });
    return Response.json({ id });
}
/** Synthetic Graph account and hierarchy — pending owner sandbox verification. */
function activationResponse({ key, rows, init }: { key: string; rows: Map<string, Record<string, unknown>>; init?: RequestInit }): Response | null {
    if (String(init?.body) === 'status=ACTIVE') {
        const row = rows.get(key)!;
        rows.set(key, { ...row, configured_status: 'ACTIVE', effective_status: 'PENDING_REVIEW' });
        return Response.json({ success: true });
    }
    if (init?.method === 'POST' && String(init.body).startsWith('daily_budget=')) {
        const daily_budget = new URLSearchParams(String(init.body)).get('daily_budget');
        rows.set(key, { ...rows.get(key), daily_budget });
        return Response.json({ success: true });
    }
    if (init?.method !== 'GET') return null;
    if (key === 'act_123') return Response.json({ id: key, currency: 'USD', timezone_name: 'UTC', spend_cap: '20000', amount_spent: '1000' });
    const ids: Record<string, string> = { campaigns: '201', adsets: '202', ads: '203' };
    const row = rows.get(ids[key] ?? key);
    if (!row) return Response.json({});
    const value = { is_budget_schedule_enabled: false, effective_status: 'PAUSED', ...row };
    return Response.json(ids[key] ? { data: [value] } : value);
}
function linkedInCreate(required: { key: string; body: string; rows: Map<string, Record<string, unknown>>; id: string; fail?: boolean }): Response {
    if (required.fail && required.key === 'adCampaigns') throw new Error('Fixture ambiguous creation');
    const id = required.key === 'creatives' ? 'urn:li:sponsoredCreative:' + required.id : required.id;
    const body = JSON.parse(required.body);
    required.rows.set(id, { ...body, id, account: 'urn:li:sponsoredAccount:123', isServing: false });
    return new Response(null, { status: 201, headers: { 'x-restli-id': id } });
}
/** Exact scoped TikTok fixture; ad creative fields are flat on GET. No live fetch. */
function tikTokDeploymentResponse(required: { uri: URL; init?: RequestInit; rows: Map<string, Record<string, unknown>>; fail?: boolean }): Response {
    const entity = required.uri.pathname.split('/').at(-3)!;
    const ids: Record<string, string> = { campaign: '701', adgroup: '702', ad: '703' };
    const id = ids[entity];
    if (required.init?.method === 'GET') {
        const filtering = JSON.parse(required.uri.searchParams.get('filtering') ?? '{}');
        expect(filtering[entity + '_ids']).toEqual([id]);
        return Response.json({ code: 0, data: { list: [required.rows.get(id)], page_info: { page: 1, page_size: 100, total_page: 1, total_number: 1 } } });
    }
    if (required.fail && entity === 'adgroup') throw new Error('Fixture uncertain TikTok create');
    const body = JSON.parse(String(required.init?.body));
    const fields = entity === 'ad' ? body.creatives[0] : body;
    expect(fields.operation_status).toBe('DISABLE');
    required.rows.set(id, { ...fields, advertiser_id: '123', campaign_id: ids.campaign, ...(entity !== 'campaign' ? { adgroup_id: ids.adgroup } : {}), ...(entity === 'ad' ? { ad_id: id } : {}) });
    return Response.json({ code: 0, data: entity === 'ad' ? { ad_ids: [id] } : { [entity + '_id']: id } });
}
const socialCampaign: NeutralCampaignLaunch = { schemaVersion: 2, operationId: 'social-draft', name: 'Traffic', objective: 'traffic',
    schedule: { window: { start: 1791849600000, end: 1792022400000 }, timezone: 'UTC' }, audience: { countries: ['US'] }, ads: [{ creativeId: 'creative', destinationUrl: 'https://example.test/landing' }], creativeDigest: 'a'.repeat(64),
    targets: ['meta-ads', 'linkedin-ads'].map(pluginId => ({ pluginId, connectionId: 'connection', accountId: '123', dailyBudget: { minorUnits: 4321, currency: 'USD' }, expectedExposure: { minorUnits: 8642, currency: 'USD' } })) }; // stored (parsed) key order
function socialMetadata(required: { pluginId: string }) {
    const common = { accountId: '123', currency: 'USD', currencyExponent: 2, timezone: 'UTC', creativeId: 'creative', creativeDigest: 'a'.repeat(64) };
    return { scope: context.scope, connectionId: 'connection', resolved: required.pluginId === 'meta-ads'
        ? { ...common, vendorCreativeId: '987', ageMin: 18, ageMax: 65, specialAdCategories: [] }
        : required.pluginId === 'tiktok-ads'
        ? { ...common, locations: [{ country: 'US', id: '6252001' }], creative: { adFormat: 'SINGLE_VIDEO', videoId: 'video', imageIds: ['cover'], identityId: 'identity', text: 'Visit us', landingPageUrl: 'https://example.test/landing' } }
        : { ...common, reference: 'urn:li:share:987', organizationId: '789', locale: { country: 'US', language: 'en' }, politicalIntent: 'NOT_POLITICAL', unitCost: { currency: 'USD', minorUnits: 237 }, locations: [{ country: 'US', id: '103644278' }] } };
}
/** Prepared vendor plans isolate approval/outbox regressions from unsupported v2 translation.
 * Only these two translators are doubled; deployment codecs/adapters and readback remain real.
 */
function bindPreparedSocialPlans(required: { ports: Parameters<typeof bindAgentPluginBackends>[0]; activation?: boolean }): void {
    const plans = {
        'meta-ads': {
            campaign: { kind: 'create-campaign', name: 'Traffic', objective: 'OUTCOME_TRAFFIC', specialAdCategories: [] },
            adset: { kind: 'create-adset', name: 'Traffic', campaignId: { from: 'campaign' }, targeting: { countries: ['US'], age_min: 18, age_max: 65 }, billingEvent: 'IMPRESSIONS', optimizationGoal: 'LINK_CLICKS', dailyBudgetMinor: 4321, schedule: socialCampaign.schedule.window },
            ad: { kind: 'create-ad', name: 'Traffic', creativeId: '987', adsetId: { from: 'adset' }, destinationUrl: socialCampaign.ads[0]!.destinationUrl },
        },
        'linkedin-ads': {
            group: { kind: 'create_campaign_group_draft', name: 'Traffic', runSchedule: socialCampaign.schedule.window },
            campaign: { kind: 'create_campaign_draft', name: 'Traffic', campaignGroupId: { from: 'group' }, organizationId: '789', locale: { country: 'US', language: 'en' }, geoIds: ['103644278'], dailyBudget: { amount: '43.21', currencyCode: 'USD' }, unitCost: { amount: '2.37', currencyCode: 'USD' }, costType: 'CPC', runSchedule: socialCampaign.schedule.window, politicalIntent: 'NOT_POLITICAL' },
            creative: { kind: 'create_creative_draft', campaignId: { from: 'campaign' }, reference: 'urn:li:share:987' },
        },
    };
    const load = required.ports.loadModule;
    required.ports.loadModule = async input => {
        const pluginId = new URL(input.moduleUrl).pathname.split('/').at(-4);
        const module = required.activation && pluginId === 'meta-ads' ? metaSource : await load(input);
        if (pluginId !== 'meta-ads' && pluginId !== 'linkedin-ads') return module;
        return { ...module, translateCampaign: () => ({ ok: true, value: plans[pluginId] }) };
    };
}
/** Real grouped safety/SQL outbox and plugin deployment adapters; prepared social plans above. */
async function deploymentFixture(required: Parameters<typeof socialVendor>[0] = {}) {
    const campaign = required.activation ? { ...socialCampaign, targets: socialCampaign.targets.slice(0, 1) } : required.includeTikTok ? { ...socialCampaign, targets: [...socialCampaign.targets, { ...socialCampaign.targets[0], pluginId: 'tiktok-ads' }] } : socialCampaign;
    const vendor = socialVendor(required); const f = await fixture({ admitted: true, fetch: vendor.fetch });
    bindPreparedSocialPlans({ ports: f.ports, activation: required.activation });
    for (const [pluginId, state] of f.states) { state.capabilities = [capabilityRow({ pluginId, capabilityId: 'campaign.create-paused.v1', effects: ['write'] })]; state.enabled = ['meta-ads', 'linkedin-ads'].includes(pluginId) || (pluginId === 'tiktok-ads' && required.includeTikTok === true); state.metadata = { ...state.metadata, campaignFixture: socialMetadata({ pluginId }) }; }
    if (required.activation) {
        const state = f.states.get('meta-ads')!;
        state.capabilities = [...state.capabilities as unknown[],
            capabilityRow({ pluginId: 'meta-ads', capabilityId: 'campaign.activation-evidence.v1', effects: ['read'] }),
            capabilityRow({ pluginId: 'meta-ads', capabilityId: 'campaign.activate-exact.v1', effects: ['ad_spend'] })];
    }
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const prepared = value({ result: await f.binding.prepareCampaign({ context, campaign, operationId: 'social-launch' }) });
    expect(prepared.validation.map(item => item.status)).toEqual(campaign.targets.map(() => 'unsupported'));
    const safety = createSafetyService({ repo: f.safetyRepo, confirmations, clock, ids: f.ids, accountLocks: f.ports.accountLocks, policy: createMemorySpendPolicy({}), platformLimits: createMemoryPlatformLimitEvidence({}), audit: createMemorySafetyAudit({}),
        effects: { async resolve({ request }) { const known = prepared.calls.find(call => value({ result: digestArguments({ arguments: call }) }) === value({ result: digestArguments({ arguments: request }) })); return known ? { ok: true, value: known.envelope } : { ok: false, error: { code: 'forbidden', message: 'Unverified fixture', retryable: false } }; }, async verifyGenerationQuote() { throw new Error('Not generation'); }, async verifyHaltStop() { throw new Error('Not stop'); } } });
    const binding = bindAgentPluginBackends({ ...f.ports, confirmations, safety });
    const repo = createMemoryCampaignRepo({}); const draft = value({ result: await repo.saveNeutral({ context, campaign }) });
    const definition = bindPausedCampaignDeployment({ unit: f.unit, repo, clock, ids: f.ids, observer,
        inspect: binding.inspectCampaign, prepare: binding.prepareCampaign, definitions: binding.definitions, execute: binding.executeCampaign, read: binding.readCampaign });
    const tools = createOmTools({ clock, observer, confirmations, definitions: async () => ({ ok: true, value: [definition, ...value({ result: await binding.definitions({ context }) })] }), authorize: () => ({ ok: true, value: undefined }) });
    async function dispatchPaused() {
        const operationId = 'social-launch';
        const before = f.calls.length;
        const pending = value({ result: await tools.dispatch({ context, call: { name: definition.name, operationId, input: { campaignId: draft.campaignId } } }) });
        expect(pending).toMatchObject({ status: 'pending', cardId: expect.any(String) });
        expect(f.calls).toHaveLength(before);
        const card = value({ result: await tools.card({ context, operationId }) })!;
        const approver = { kind: 'local_token' as const, ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
        value({ result: await tools.answer({ context, approver,
            response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
        await expect.poll(async () => value({ result: await tools.operation({ context, operationId }) }).status).not.toBe('pending');
    }
    return { ...f, binding, tools, safety, confirmations, dispatchPaused, vendor, repo, draftId: draft.campaignId, async closeAll() { await tools.dispose({}); f.close(); } };
}
it('allows one closed handoff per deployment and reconciles a marked timeout using reads only', async () => {
    const f = await deploymentFixture();
    try {
        await f.dispatchPaused();
        const entityIds = [...f.vendor.rows.entries()].filter(([, row]) => row.configured_status === 'PAUSED').map(([id]) => id);
        const selection = { deploymentOperationId: 'social-launch', pluginId: 'meta-ads', entityIds };
        const requests: EffectRequest[] = [];
        const binding = bindAgentPluginBackends({ ...f.ports, activationReadback: async ({ intent }) => {
            expect(intent.selection).toEqual(selection);
            return { ok: true, value: entityIds.map(entityId => ({ entityId, configured: 'paused', effective: 'PAUSED' })) };
        } });
        const money = { currency: 'USD', minorUnits: 100 };
        const window = { start: 0, end: 100000 };
        const safety = createSafetyService({ repo: f.safetyRepo, confirmations: f.confirmations, clock, ids: f.ids, accountLocks: f.ports.accountLocks,
            policy: createMemorySpendPolicy({}), audit: createMemorySafetyAudit({}), platformLimits: createMemoryPlatformLimitEvidence({ evidence: [
                { scope: context.scope, evidence: { evidenceId: 'cap', accountId: '123', amount: money, window, observedAt: 1000, semantics: 'hard_limit', pluginDigest: 'a'.repeat(64) } },
            ] }),
            effects: { async resolve({ request }) {
                const known = requests.find(item => item.envelope.operationId === request.envelope.operationId);
                expect(known).toBeDefined();
                return { ok: true, value: known!.envelope };
            }, async verifyGenerationQuote() { throw new Error('Not generation'); }, async verifyHaltStop() { throw new Error('Not stop'); } } });
        const tools = createOmTools({ clock, observer, confirmations: f.confirmations, definitions: async () => ({ ok: true, value: [definition, ...value({ result: await binding.definitions({ context }) })] }),
            authorize: () => ({ ok: true, value: undefined }) });
        const evidence = f.native.prepare("SELECT event_type FROM job_attempt WHERE event_type='inline_handoff'");
        let writes = 0;
        const definition: OmToolDefinition = { name: campaignActivationName, description: 'Activate the fixture campaign', capability: 'Fixture activation',
            effects: ['ad_spend'], policy: 'spend', revision: '1', inputSchema: { type: 'object' }, parse: ({ input }) => ({ ok: true, value: input }), safety,
            activationDispatch: f.jobs.activation.dispatch({ mode: 'desktop', locks: f.ports.accountLocks, async verifyEgress() { return { ok: true, value: undefined }; } }),
            async prepareEffect({ call }) {
                const entities = entityIds.map((entityId, index) => ({ entityId, kind: ['campaign', 'adset', 'ad'][index],
                    parentId: index ? entityIds[index - 1] : null, configured: 'paused', effective: 'PAUSED' }));
                const activation = { deploymentOperationId: selection.deploymentOperationId, pluginId: selection.pluginId, entities, name: 'Fixture',
                    draftDigest: 'a'.repeat(64), materialDigest: 'b'.repeat(64), accountId: '123', connectionId: 'connection', campaignId: entityIds[0],
                    timezone: 'UTC', coverage: window, configuredBudget: money, dailyCeiling: money, flightCeiling: money,
                    accountLimit: { scope: 'account', semantics: 'resettable_cumulative', cap: money, room: money, observedAt: 1000 },
                    workspaceDailyCap: null, workspaceDailyRoom: null };
                const args = { tool: call.name, input: call.input, activation };
                const argumentsDigest = value({ result: digestArguments({ arguments: args }) });
                const request: EffectRequest = { arguments: args, pluginDigest: 'a'.repeat(64), schemaFingerprint: 'b'.repeat(64), envelope: {
                    operationId: call.operationId, accountId: '123', connectionId: 'connection', effects: ['ad_spend'], argumentsDigest,
                    moneyExposure: { amount: money, window }, requiredLimit: { amount: money, timezone: 'UTC', evidenceId: 'cap', semantics: 'hard_limit' },
                } };
                requests.push(request);
                return { ok: true, value: request };
            },
            async invoke({ authorization, activationGuard }) {
                expect(f.native.prepare("SELECT state FROM job WHERE operation='campaign.activate.inline'").get()).toEqual({ state: 'dispatching' });
                expect(evidence.all()).toEqual([]);
                return activationGuard!({ operationId: authorization!.envelope.operationId, entityId: entityIds[0], action: 'activate', async send() {
                    expect(f.native.inTransaction).toBe(false);
                    expect(evidence.all()).toEqual([{ event_type: 'inline_handoff' }]);
                    writes++;
                    return { ok: false, error: { code: 'unavailable', message: 'Fixture timeout', retryable: false } };
                } });
            },
        };
        try {
            const ids = ['first-activation', 'second-activation'];
            const cards = [];
            for (const operationId of ids) {
                expect(await tools.dispatch({ context, call: { name: definition.name, operationId, input: selection } })).toMatchObject({ ok: true, value: { status: 'pending' } });
                cards.push(value({ result: await tools.card({ context, operationId }) })!);
            }
            for (const mode of ['read_only', 'sandbox', 'paused_campaigns'] as const) {
                expect(await f.jobs.activation.dispatch({ mode })({ context, request: { ...requests[0], approvalId: cards[0].cardId, policyRevision: 0 },
                    async dispatch() { throw new Error('Ineligible host reached Safety'); } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            }
            for (const card of cards) {
                expect(card).toMatchObject({ classification: 'spend', allowedChoices: ['allow', 'cancel'] });
                value({ result: await tools.answer({ context, approver: { kind: 'local_token', ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
                    response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
            }
            expect(writes).toBe(1);
            expect(await tools.operation({ context, operationId: ids[0] })).toMatchObject({ ok: true, value: { status: 'unknown', operationId: ids[0], error: { retryable: false } } });
            const read = value({ result: await binding.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
            expect(read.policy).toBe('read');
            const calls = f.calls.length;
            expect(await read.invoke({ context, input: { operationId: ids[0] } })).toEqual({ ok: true, value: { operationId: ids[0], status: 'unknown', retryable: false } });
            expect(f.calls).toHaveLength(calls);
            expect(writes).toBe(1);
            expect(f.native.prepare("SELECT event_type FROM job_attempt WHERE event_type='inline_release'").all()).toEqual([]);
        } finally { await tools.dispose({}); }
    } finally { await f.closeAll(); }
});

it.each([false, true])('composes exact launch approval and checks halt again at dispatch (halted: %s)', async halted => {
    const f = await deploymentFixture({ activation: true });
    try {
        await f.dispatchPaused();
        const campaign = f.vendor.rows.get('201')!;
        const before = f.calls.filter(call => call.options?.method === 'POST').length;
        let proof = false;
        const assistant: CallContext = { ...context, runId: 'owner-chat', principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'owner-chat' } };
        const host = bindAgentPluginBackends({ ...f.ports, mode: 'production', unit: f.unit, confirmations: f.confirmations,
            policyForTransaction() { throw new Error('Unexpected conversion'); },
            async wait(_input, options) {
                return new Promise(resolve => options?.signal?.addEventListener('abort', () => resolve({ ok: true, value: undefined }), { once: true }));
            },
            activationHost: servingCampaignActivationHost({ mode: 'desktop', drafts: f.repo, repo: f.safetyRepo, ids: f.ids, audit: createMemorySafetyAudit({}),
                accounts: { find: (input, options) => proof ? f.ports.accounts.find(input, options) : Promise.resolve({ ok: true, value: null }) } }) });
        const tools = createOmTools({ ...f.ports, definitions: host.definitions, confirmations: f.confirmations, authorize: () => ({ ok: true, value: undefined }),
            isAuthenticatedOwnerRun: ({ context }) => context.runId === assistant.runId });
        const input = { campaignId: f.draftId, deploymentOperationId: 'social-launch' };
        const invoke = ({ operationId }: { operationId: string }) => tools.dispatch({ context: assistant, call: { name: campaignActivationName, operationId, input } });
        try {
            expect(value({ result: await f.binding.definitions({ context }) }).some(tool => tool.name === campaignActivationName)).toBe(false);
            expect(value({ result: await host.definitions({ context }) }).some(tool => tool.typedCapability === 'campaign.activation-evidence.v1')).toBe(false);
            expect(await invoke({ operationId: 'unverified' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
            proof = true;
            expect(await invoke({ operationId: 'no-cap' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
            Object.assign(campaign, { spend_cap: '7500', can_use_spend_cap: true, is_adset_budget_sharing_enabled: false });
            const beforeRefusal = f.calls.length;
            for (const runId of ['delegated', 'scheduled', 'inbound', 'open-mode']) {
                const caller: CallContext = { ...assistant, runId, principal: { kind: 'agent', agentInstanceId: 'fixture', runId } };
                expect(await tools.dispatch({ context: caller, call: { name: campaignActivationName, operationId: 'refused-' + runId, input } }))
                    .toMatchObject({ ok: false, error: { code: 'forbidden' } });
            }
            expect(await tools.dispatch({ context: { ...context, runId: undefined }, authenticatedOwner: false,
                call: { name: campaignActivationName, operationId: 'open-mode-refused', input } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(f.calls).toHaveLength(beforeRefusal);
            if (!halted) await expectActivationCards({ tools, invoke, before, calls: f.calls, native: f.native });
            else await expectHaltedActivation({ tools, invoke, f, before });
        } finally { await tools.dispose({}); }
    } finally { await f.closeAll(); }
});

it.each([
    { name: 'observed', lose: false, drift: {}, sent: ['daily_budget=5000'], operation: { status: 'completed', output: { status: 'budget_observed', dailyBudgetMinor: 5000 } } },
    { name: 'reply lost after sending', lose: true, drift: {}, sent: ['daily_budget=5000'], operation: { status: 'unknown' } },
    { name: 'spend cap changed after the card', lose: false, drift: { spend_cap: '7000' }, sent: [], operation: { status: 'failed' } },
    { name: 'target changed after the card', lose: false, drift: {}, target: { campaign_id: '999' }, sent: [], operation: { status: 'failed' } },
])('sends only the reviewed higher budget from the exact card: $name', async ({ lose, drift, target, sent, operation }) => {
    const f = await deploymentFixture({ activation: true, loseBudgetWrite: lose });
    const host = bindAgentPluginBackends({ ...f.ports, mode: 'production', unit: f.unit, confirmations: f.confirmations,
        policyForTransaction() { throw new Error('Unexpected conversion'); },
        async wait(_input, options) {
            return new Promise(resolve => options?.signal?.addEventListener('abort', () => resolve({ ok: true, value: undefined }), { once: true }));
        },
        activationHost: { mode: 'desktop', drafts: f.repo, repo: f.safetyRepo, ids: f.ids, audit: createMemorySafetyAudit({}),
            policy: createMemorySpendPolicy({}), async billingProof() { return { ok: true, value: 'f'.repeat(64) }; } } });
    const tools = createOmTools({ ...f.ports, definitions: host.definitions, confirmations: f.confirmations, authorize: () => ({ ok: true, value: undefined }) });
    try {
        await f.dispatchPaused();
        Object.assign(f.vendor.rows.get('201')!, { spend_cap: '7500', can_use_spend_cap: true, is_adset_budget_sharing_enabled: false });
        const readWrites = () => f.calls.filter(call => call.options?.method === 'POST');
        const before = readWrites().length;
        const operationId = 'raise-budget';
        const dailyBudget = { currency: 'USD', minorUnits: 5000 };
        const spendCap = { currency: 'USD', minorUnits: 7500 };
        const input = { campaignId: f.draftId, deploymentOperationId: 'social-launch', budgetIncrease: { dailyBudget, spendCap } };
        expect(await tools.dispatch({ context: { ...context, runId: undefined }, authenticatedOwner: true, call: { name: campaignActivationName, operationId, input } }))
            .toMatchObject({ ok: true, value: { status: 'pending' } });
        const card = value({ result: await tools.card({ context, operationId }) })!;
        expect(card).toMatchObject({ classification: 'spend', allowedChoices: ['allow', 'cancel'], arguments: { input,
            activation: { configuredBudget: { currency: 'USD', minorUnits: 4321 }, budgetEntityId: '202' } } });
        expect(readWrites()).toHaveLength(before);
        const approver = { kind: 'local_token' as const, ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
        const response = { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' as const };
        Object.assign(f.vendor.rows.get('201')!, drift);
        Object.assign(f.vendor.rows.get('202')!, target);
        expect(await tools.answer({ context, approver, response })).toMatchObject({ ok: true });
        const actual = value({ result: await tools.operation({ context, operationId }) });
        expect(actual, JSON.stringify(actual)).toMatchObject(operation);
        expect(readWrites().slice(before).map(call => call.options?.body)).toEqual(sent);
        expect(f.vendor.rows.get('202')).toMatchObject({ configured_status: 'PAUSED' });
    } finally { await tools.dispose({}); await f.closeAll(); }
});

async function expectHaltedActivation({ tools, invoke, f, before }: {
    tools: ReturnType<typeof createOmTools>; invoke(input: { operationId: string }): Promise<Outcome<unknown>>;
    f: Awaited<ReturnType<typeof deploymentFixture>>; before: number;
}) {
    const operationId = 'halt-before-launch';
    expect(value({ result: await invoke({ operationId }) })).toMatchObject({ status: 'pending' });
    const card = value({ result: await tools.card({ context, operationId }) })!;
    expect(card).toMatchObject({ classification: 'spend', allowedChoices: ['allow', 'cancel'] });
    value({ result: await f.safety.haltAccount({ context, adAccountId: '123' }) });
    const approver = { kind: 'local_token' as const, ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
    value({ result: await tools.answer({ context, approver,
        response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
    expect(value({ result: await tools.operation({ context, operationId }) })).toMatchObject({ status: 'failed', error: { code: 'forbidden' } });
    expect(f.calls.filter(call => call.options?.method === 'POST')).toHaveLength(before);
}

async function expectActivationCards({ tools, invoke, before, calls, native }: {
    tools: ReturnType<typeof createOmTools>; invoke(input: { operationId: string }): Promise<Outcome<unknown>>;
    before: number; calls: readonly { options?: RequestInit }[]; native: Database.Database;
}) {
    const cards = [];
    for (const operationId of ['cancelled-launch', 'approved-launch', 'competing-launch']) {
        expect(value({ result: await invoke({ operationId }) })).toMatchObject({ status: 'pending' });
        const card = value({ result: await tools.card({ context, operationId }) })!;
        expect(card).toMatchObject({ classification: 'spend', operationId, allowedChoices: ['allow', 'cancel'], arguments: { activation: {
            name: 'Traffic', accountId: '123', configuredBudget: { currency: 'USD', minorUnits: 4321 },
            dailyCeiling: { currency: 'USD', minorUnits: 7500 }, flightCeiling: { currency: 'USD', minorUnits: 7500 } } } });
        cards.push(card);
    }
    expect(calls.filter(call => call.options?.method === 'POST')).toHaveLength(before);
    const approver = { kind: 'local_token' as const, ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
    expect(new Set(cards.map(card => card.cardId)).size).toBe(3);
    const [declined, ...approved] = cards;
    expect(declined).toBeDefined();
    value({ result: await tools.answer({ context, approver, response: { cardId: declined!.cardId, operationId: declined!.operationId,
        argumentsDigest: declined!.argumentsDigest, choice: 'cancel' } }) });
    expect(value({ result: await tools.operation({ context, operationId: declined!.operationId }) })).toMatchObject({ status: 'cancelled' });
    expect(calls.filter(call => call.options?.method === 'POST')).toHaveLength(before);
    expect(native.prepare("SELECT event_type FROM job_attempt WHERE event_type='inline_handoff'").all()).toEqual([]);
    await Promise.all(approved.map(card => tools.answer({ context, approver, response: { cardId: card.cardId, operationId: card.operationId,
        argumentsDigest: card.argumentsDigest, choice: 'allow' } })));
    expect(calls.filter(call => call.options?.method === 'POST')).toHaveLength(before + 3);
    expect(native.prepare("SELECT event_type FROM job_attempt WHERE event_type='inline_handoff'").all()).toHaveLength(1);
    const outcomes = await Promise.all(cards.slice(1).map(card => tools.operation({ context, operationId: card.operationId })));
    expect(outcomes).toContainEqual(expect.objectContaining({ value: expect.objectContaining({ status: 'completed', output: expect.objectContaining({
        status: 'active', entities: expect.arrayContaining([expect.objectContaining({ configured: 'active', effective: 'PENDING_REVIEW' })]),
    }) }) }));
}

it('executes both social hierarchies under one card/job and reconciles through the read-only catalog', async () => {
    const f = await deploymentFixture();
    try {
        await f.dispatchPaused();
        const deployed = value({ result: await f.tools.operation({ context, operationId: 'social-launch' }) });
        expect(deployed).toMatchObject({ status: 'completed', output: { status: 'submitted', operationId: 'social-launch' } });
        if (deployed.status !== 'completed') throw new Error('Expected deployment output');
        const returnedId = (deployed.output as { operationId: string }).operationId;
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'succeeded' }]);
        expect(f.calls.filter(call => call.options?.method === 'POST')).toHaveLength(6);
        const before = f.calls.length;
        const read = await f.tools.dispatch({ context, call: { name: 'om_campaign_reconcile_deployment', operationId: 'read-deployment', input: { operationId: returnedId } } });
        expect(read).toMatchObject({ ok: true, value: { status: 'completed', output: { complete: true, outcomes: [{ result: { references: { campaign: '201', adset: '202', ad: '203' } } }, { result: { references: { group: '401', campaign: '402', creative: 'urn:li:sponsoredCreative:403' } } }] } } });
        expect(f.calls.slice(before).map(call => call.options?.method)).toEqual(Array(7).fill('GET'));
        expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
    } finally { await f.closeAll(); }
});
it('a pending halt stops the next campaign POST and preserves acknowledged references', async () => {
    const posted = Promise.withResolvers<void>(), ack = Promise.withResolvers<void>();
    const f = await deploymentFixture({ async metaReply({ step }) {
        if (step !== 'campaigns') return undefined;
        posted.resolve();
        await ack.promise;
        return undefined;
    } });
    const target = { context, accountId: '123' };
    const requested = Promise.withResolvers<void>();
    const acquire = f.ports.accountLocks.acquire;
    f.ports.accountLocks.acquire = (input, options) => {
        const waiting = acquire(input, options);
        if (input.purpose === 'halt') requested.resolve();
        return waiting;
    };
    try {
        const deployment = f.dispatchPaused();
        await posted.promise;
        const halt = f.safety.haltAccount({ context, adAccountId: target.accountId });
        await requested.promise;
        expect(f.ports.accountLocks.hasPendingHalt(target)).toBe(true);
        expect(value({ result: await f.safetyRepo.snapshot(target) }).halted).toBe(false);
        expect(await f.binding.prepareCampaign({ context, campaign: socialCampaign, operationId: 'while-halt-pending' }))
            .toMatchObject({ ok: false, error: { code: 'forbidden' } });
        ack.resolve();
        await deployment;
        value({ result: await halt });
        expect(f.calls.filter(call => call.options?.method === 'POST').map(call => new URL(call.url).pathname))
            .toEqual(['/v26.0/act_123/campaigns']);
        expect(f.native.prepare("SELECT evidence_id FROM job_attempt WHERE event_type='campaign_result'").all())
            .toEqual([expect.objectContaining({ evidence_id: expect.stringContaining('"campaign":"201"') })]);
        expect(f.ports.accountLocks.hasPendingHalt(target)).toBe(false);
        expect(value({ result: await f.safetyRepo.snapshot(target) }).halted).toBe(true);
    } finally { ack.resolve(); await f.closeAll(); }
});

it('a halted destination never presents a new spend card', async () => {
    const f = await deploymentFixture();
    try {
        value({ result: await f.safety.haltAccount({ context, adAccountId: '123' }) });
        expect(await f.tools.dispatch({ context, call: { name: 'om_campaign_deploy_paused', operationId: 'halted-launch', input: { campaignId: f.draftId } } }))
            .toMatchObject({ ok: false, error: { code: 'forbidden', message: 'Campaign account halted before any write was sent' } });
        expect(await f.tools.card({ context, operationId: 'halted-launch' })).toEqual({ ok: true, value: null });
        expect(f.calls).toEqual([]);
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { await f.closeAll(); }
});

it('adds safe reconnect guidance on credential expiry without discarding acknowledged references', async () => {
    const f = await deploymentFixture({ async metaReply({ step }) {
        return step === 'adsets' ? Response.json({ error: { code: 190, error_subcode: 463, message: 'Bearer fixture-token-for-meta-ads' } }, { status: 400 }) : undefined;
    } });
    try {
        await f.dispatchPaused();
        expect(await f.tools.operation({ context, operationId: 'social-launch' })).toMatchObject({ ok: true, value: { status: 'unknown',
            error: { message: expect.stringContaining('Reconnect Meta using the secure connection card') } } });
        const evidence = JSON.stringify(f.native.prepare("SELECT evidence_id FROM job_attempt WHERE event_type='campaign_result'").all());
        expect(evidence).toContain('Reconnect Meta using the secure connection card');
        expect(evidence).toContain('201');
        expect(evidence).not.toContain('fixture-token-for-meta-ads');
        expect(f.calls.filter(call => call.options?.method === 'POST')).toHaveLength(2);
    } finally { await f.closeAll(); }
});

it('gives the deployment-ID hint for visible child/draft IDs and refuses foreign scope', async () => {
    const f = await deploymentFixture();
    try {
        await f.dispatchPaused();
        const deployed = value({ result: await f.tools.operation({ context, operationId: 'social-launch' }) });
        if (deployed.status !== 'completed') throw new Error('Expected deployment output');
        const output = deployed.output as { operationId: string; hierarchy: { entities: { operationId: string; entityId: string }[] } };
        const read = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
        const hint = 'Pass the operation ID returned by paused deployment or activation.';
        expect(read.description).toContain(hint);
        const before = f.calls.length;
        for (const operationId of [output.hierarchy.entities[0].operationId, output.hierarchy.entities[0].entityId, f.draftId]) {
            expect(await read.invoke({ context, input: { operationId } })).toMatchObject({ ok: false, error: { code: 'forbidden', message: hint } });
        }
        expect(await read.invoke({ context: { ...context, scope: { ...context.scope, workspaceId: 'foreign' } }, input: { operationId: output.operationId } })).toMatchObject({ ok: false, error: { code: 'forbidden', message: hint } });
        expect(f.calls).toHaveLength(before);
    } finally { await f.closeAll(); }
});
it('resolves only the frozen deployment plugin without paging or importing unrelated plugins', async () => {
    const f = await deploymentFixture();
    try {
        const { calls } = value({ result: await f.binding.prepareCampaign({ context, campaign: socialCampaign, operationId: 'targeted-lookup' }) });
        const selected = calls.find(call => (call.arguments as { tool: string }).tool === 'vendor_meta_ads_campaign_deploy_paused')!;
        const loads: string[] = [];
        const hashes: string[] = [];
        const binding = bindAgentPluginBackends({ ...f.ports,
            addons: { async list() { throw new Error('Frozen deployment must not scan the installed catalog'); } },
            async moduleDigest(input) { hashes.push(input.moduleUrl); return f.ports.moduleDigest(input); },
            async loadModule(input) { loads.push(input.moduleUrl); return f.ports.loadModule(input); },
        });
        const result = await binding.executeCampaign({ context, call: selected, evidence: [], checkpoint: async () => ({ ok: true, value: undefined }) });
        expect(result.ok).toBe(true);
        expect(loads.length).toBeGreaterThan(0); expect(hashes.length).toBeGreaterThan(0);
        expect([...loads, ...hashes].every(url => url.includes('/meta-ads/'))).toBe(true);
        expect(await binding.executeCampaign({ context, call: { ...selected, arguments: { ...(selected.arguments as Record<string, unknown>), tool: 'untrusted_tool' } }, evidence: [], checkpoint: async () => ({ ok: true, value: undefined }) })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    } finally { await f.closeAll(); }
});
it('keeps Meta success and LinkedIn partial references after failure/restart without replay or rollback', async () => {
    const f = await deploymentFixture({ failLinkedIn: true });
    try {
        await f.dispatchPaused(); expect(value({ result: await f.tools.operation({ context, operationId: 'social-launch' }) })).toMatchObject({ status: 'unknown' });
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'reconcile' }]);
        const evidence = JSON.stringify(f.native.prepare('SELECT evidence_id FROM job_attempt').all());
        expect(evidence).toContain('203'); expect(evidence).toContain('401');
        const before = f.calls.length;
        const restored = bindAgentPluginBackends(f.ports);
        const read = value({ result: await restored.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
        expect(await read.invoke({ context, input: { operationId: 'social-launch' } })).toMatchObject({ ok: true, value: { complete: false, outcomes: [{ result: { status: 'acknowledged' } }, { result: { status: 'unknown', references: { group: '401' } } }] } });
        expect(f.calls.slice(before).every(call => call.options?.method === 'GET')).toBe(true);
        expect(await read.invoke({ context: { ...context, scope: { ...context.scope, workspaceId: 'other' } }, input: { operationId: 'social-launch' } })).toMatchObject({ ok: false });
        expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
    } finally { await f.closeAll(); }
});
it.each(['disable', 'binding', 'halt', 'revision', 'cancel'] as const)('denies deployment egress when %s changes during credential resolution', async change => {
    const f = await deploymentFixture();
    try {
        f.setBeforeCredential({ async callback() {
            if (change === 'disable') f.states.get('meta-ads')!.enabled = false;
            if (change === 'binding') f.ports.accounts.find = async () => ({ ok: true, value: null });
            if (change === 'halt') f.halt();
            if (change === 'revision') f.changeBundle();
            if (change === 'cancel') await f.tools.cancel({ context, runId: context.runId! });
        } });
        await f.dispatchPaused(); expect(f.calls).toEqual([]);
        expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
    } finally { await f.closeAll(); }
});

it('sends nothing when the owning run is cancelled during the final awaited halt check', async () => {
    const f = await deploymentFixture();
    const snapshot = f.ports.safetyRepo.snapshot;
    let finalChecks = 0;
    f.ports.safetyRepo.snapshot = async (input, options) => {
        const result = await snapshot(input, options);
        if (f.accesses.length > 0 && finalChecks++ === 0) await f.tools.cancel({ context, runId: context.runId! });
        return result;
    };
    try {
        await f.dispatchPaused();
        expect(finalChecks).toBe(1); expect(f.accesses).toHaveLength(1);
        expect(f.calls).toEqual([]);
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'reconcile' }]);
    } finally { await f.closeAll(); }
});

it('propagates owning cancellation into an in-flight Google request alongside its transport timeout', async () => {
    const controller = new AbortController();
    let transportSignal: AbortSignal | null | undefined;
    const f = await fixture({ admitted: true, only: 'google-ads', fetch: async (_url, init) => {
        transportSignal = init?.signal;
        controller.abort();
        if (transportSignal?.aborted) throw new Error('Fixture request cancelled');
        return Response.json({ results: [] });
    } });
    try {
        const tool = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === readNames['google-ads'])!;
        const result = await tool.invoke({ context, input: selection({ pluginId: 'google-ads' }), signal: controller.signal });
        expect(f.calls).toHaveLength(1); expect(f.accesses).toHaveLength(1);
        expect(transportSignal).toBeDefined(); expect(transportSignal).not.toBe(controller.signal);
        expect(transportSignal?.aborted).toBe(true); expect(result.ok).toBe(false);
    } finally { f.close(); }
});

it.each([false, true])('preserves the latest validated receipt across repeated failed reconciliation (malformed later receipt: %s)', async malformed => {
    const f = await deploymentFixture({ failLinkedIn: true });
    try {
        await f.dispatchPaused();
        const history = value({ result: await f.jobs.history({ context, operationId: 'social-launch' }) });
        const call = value({ result: await f.binding.prepareCampaign({ context, campaign: socialCampaign, operationId: 'social-launch' }) }).calls[1];
        if (malformed) value({ result: await f.jobs.checkpoint({ context, jobId: history.jobId, event: 'campaign_result', evidence: {
            operationId: call.envelope.operationId, result: { status: 'acknowledged', entityIds: ['forged'], references: { group: 42 } },
        } }) });
        f.states.get('linkedin-ads')!.enabled = false;
        const read = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
        const before = f.calls.length;
        for (let attempt = 0; attempt < 2; attempt++) {
            expect(await read.invoke({ context, input: { operationId: 'social-launch' } })).toMatchObject({ ok: true, value: { complete: false, outcomes: [
                { result: { status: 'acknowledged' } }, { result: { status: 'unknown', entityIds: ['401'], references: { group: '401' } } },
            ] } });
        }
        expect(f.calls.slice(before).map(call => call.options?.method)).toEqual(Array(6).fill('GET'));
        expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
        const observations = f.native.prepare("SELECT evidence_id FROM job_attempt WHERE event_type='campaign_result' ORDER BY sequence DESC LIMIT 2").all();
        expect(JSON.stringify(observations)).toContain('401'); expect(JSON.stringify(observations)).not.toContain('forged');
    } finally { await f.closeAll(); }
});

it.each(['ad', 'creative'])('recovers all receipt IDs after the %s acknowledgement checkpoint fails, without replay', async step => {
    const f = await deploymentFixture();
    try {
        f.native.exec(`CREATE TEMP TRIGGER fail_ack BEFORE INSERT ON job_attempt
            WHEN json_extract(NEW.evidence_id,'$.phase')='acknowledged' AND json_extract(NEW.evidence_id,'$.step')='${step}'
            BEGIN SELECT RAISE(FAIL,'Fixture acknowledgement checkpoint unavailable'); END`);
        await f.dispatchPaused();
        expect(value({ result: await f.tools.operation({ context, operationId: 'social-launch' }) })).toMatchObject({ status: 'unknown' });
        const before = f.calls.length;
        const read = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
        const result = await read.invoke({ context, input: { operationId: 'social-launch' } });
        const meta = { result: { status: 'acknowledged', entityIds: ['201', '202', '203'], references: { campaign: '201', adset: '202', ad: '203' } } };
        const linkedin = step === 'ad' ? { result: { status: 'not_attempted' } }
            : { result: { status: 'acknowledged', entityIds: ['401', '402', 'urn:li:sponsoredCreative:403'], references: { group: '401', campaign: '402', creative: 'urn:li:sponsoredCreative:403' } } };
        expect(result).toMatchObject({ ok: true, value: { complete: step === 'creative', outcomes: [meta, linkedin] } });
        expect(f.calls.slice(before).map(call => call.options?.method)).toEqual(Array(step === 'ad' ? 3 : 7).fill('GET'));
        expect(f.calls.filter(call => call.options?.method === 'POST')).toHaveLength(step === 'ad' ? 3 : 6);
        expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
    } finally { await f.closeAll(); }
});

it('deduplicates checkpoint aliases by vendor ID and ignores malformed later references during social recovery', async () => {
    const f = await deploymentFixture();
    try {
        await f.dispatchPaused();
        const history = value({ result: await f.jobs.history({ context, operationId: 'social-launch' }) });
        const call = value({ result: await f.binding.prepareCampaign({ context, campaign: socialCampaign, operationId: 'social-launch' }) }).calls[0];
        const event = { context, jobId: history.jobId, event: 'campaign_observation' };
        value({ result: await f.jobs.checkpoint({ ...event, evidence: { operationId: call.envelope.operationId, references: { duplicate: '201', campaign: '201', adset: '202', ad: '203' } } }) });
        value({ result: await f.jobs.checkpoint({ ...event, evidence: { operationId: call.envelope.operationId, references: { campaign: 42 } } }) });
        const before = f.calls.length;
        const read = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
        expect(await read.invoke({ context, input: { operationId: 'social-launch' } })).toMatchObject({ ok: true, value: { complete: true, outcomes: [
            { result: { status: 'acknowledged', entityIds: ['201', '202', '203'], references: { campaign: '201', adset: '202', ad: '203' } } },
            { result: { status: 'acknowledged' } },
        ] } });
        expect(f.calls.slice(before).map(call => call.options?.method)).toEqual(Array(7).fill('GET'));
        expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
    } finally { await f.closeAll(); }
});

/** Arrange one Google destination with its creation and validation capabilities, and return its campaign. */
function googleDestination({ f, effects, validatorAdmitted }: { f: Awaited<ReturnType<typeof fixture>>; effects: readonly ('read' | 'write')[]; validatorAdmitted: boolean }) {
    const state = f.states.get('google-ads')!; state.metadata.loginCustomerId = '9999999999';
    state.capabilities = [capabilityRow({ pluginId: 'google-ads', capabilityId: 'campaign.create-paused.v1', effects: ['write'] }), { capabilityId: 'campaign.validate.v1', version: 1, pluginId: 'google-ads', schemaFingerprint: 'b'.repeat(64), effects: [...effects], admitted: validatorAdmitted }];
    // Reuse the capability fixture's cancellable pending deadline rather than an immediate expiry.
    f.ports.wait = (_input, options) => new Promise(resolve => { options?.signal?.addEventListener('abort', () => resolve({ ok: false, error: { code: 'cancelled', message: 'Fixture timer cleared', retryable: false } }), { once: true }); });
    const campaign = { ...socialCampaign, audience: { countries: ['US'], searchTerms: ['marketing tools'] }, targets: [{ ...socialCampaign.targets[0], pluginId: 'google-ads', accountId: '1234567890' }] };
    state.metadata.campaignFixture = { scope: context.scope, connectionId: 'connection', resolved: {
        binding: { scope: context.scope, connectionId: 'connection', customerId: '1234567890', currency: 'USD', timezone: 'UTC', mode: 'sandbox', pluginDigest: 'a'.repeat(64), schemaFingerprint: 'b'.repeat(64) },
        currencyExponent: 2, creativeId: 'creative', creativeDigest: campaign.creativeDigest, locations: [{ country: 'US', id: '2840' }], cpcBidMicros: '2370000',
        headlines: ['Open Marketing', 'Plan Search Campaigns', 'See Clear Reports'], descriptions: ['Plan paused Search campaigns.', 'Review each exact spend call.'], finalUrl: 'https://example.test/landing', euPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING' } };
    return campaign;
}

it.each([[null, true, ['read']], ['A'.repeat(22), true, ['read']], [null, false, ['read']], [null, true, ['read', 'write']]] as const)('Google validates before creation and refuses an unsafe validator (secret %s, validator admitted %s, effects %j)', async (token, validatorAdmitted, effects) => {
    const f = await fixture({ admitted: true, only: 'google-ads', fetch: async (url, init) => {
        const body = JSON.parse(String(init?.body));
        if (String(url).endsWith('googleAds:mutate')) {
            expect(body.partialFailure).toBe(false);
            if (body.validateOnly === true) return Response.json({});
            expect(body.validateOnly).toBe(false);
            const keys = ['campaignBudgetResult', 'campaignResult', 'adGroupResult', 'campaignCriterionResult', 'adGroupCriterionResult', 'adGroupAdResult'];
            const paths = ['campaignBudgets/101', 'campaigns/201', 'adGroups/301', 'campaignCriteria/201~2840', 'adGroupCriteria/301~501', 'adGroupAds/301~401'];
            return Response.json({ mutateOperationResponses: keys.map((key, index) => ({ [key]: { resourceName: 'customers/1234567890/' + paths[index] } })) });
        }
        return Response.json({ results: /FROM customer(?: LIMIT 2)?$/.test(String(body.query)) ? [{ customer: { id: '1234567890', currencyCode: 'USD', timeZone: 'UTC', testAccount: true } }] : [] });
    } });
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const campaign = googleDestination({ f, effects, validatorAdmitted });
    const binding = bindAgentPluginBackends({ ...f.ports, confirmations, integrations: { async access(input, optional) {
        const accessed = await f.ports.integrations.access(input, optional);
        return accessed.ok && token ? { ok: true, value: { ...accessed.value, secrets: { developerToken: token } } } : accessed;
    } } });
    try {
        const prepared = await binding.prepareCampaign({ context, campaign, operationId: 'google-launch' });
        if (effects.some(effect => effect === 'write')) {
            expect(prepared).toMatchObject({ ok: false, error: { code: 'forbidden', message: 'Campaign validation unavailable' } });
            expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
            return;
        }
        const { calls, validation } = value({ result: prepared });
        expect(validation[0]).toMatchObject({ status: 'validated', argumentsDigest: calls[0].envelope.argumentsDigest, pluginDigest: calls[0].pluginDigest, schemaFingerprint: calls[0].schemaFingerprint });
        const { evidenceDigest, ...evidence } = validation[0];
        expect(evidenceDigest).toBe(value({ result: digestArguments({ arguments: evidence }) }));
        const rootArgs = { calls, validation }; const root: EffectRequest = { arguments: rootArgs, pausedCampaignCalls: calls, pluginDigest: 'a'.repeat(64), schemaFingerprint: 'b'.repeat(64),
            envelope: { ...calls[0].envelope, operationId: 'google-launch', accountId: null, effects: ['ad_spend'], argumentsDigest: value({ result: digestArguments({ arguments: rootArgs }) }) } };
        const result = await f.jobs.dispatch({ context, pluginId: 'om-campaigns', input: { operationId: 'google-launch', connectionId: 'om_campaign_deploy_paused', accountId: null, arguments: { intent: 'deploy-paused', request: boundedJsonSchema.parse(root) } },
            execute: async ({ jobId }) => binding.executeCampaign({ context, call: calls[0],
                checkpoint: item => f.jobs.checkpoint({ context, jobId, event: 'google-step.' + item.step, evidence: { ...item, operationId: calls[0].envelope.operationId } }) }) });
        expect(result).toMatchObject({ ok: true, value: { status: 'unknown', entityIds: expect.arrayContaining(['customers/1234567890/campaigns/201']) } });
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'reconcile' }]);
        expect(JSON.stringify(f.native.prepare('SELECT evidence_id FROM job_attempt').all())).toContain('customers/1234567890/campaigns/201');
        expect(f.accesses).toHaveLength(f.calls.length);
        for (const call of f.calls) { const headers = new Headers(call.options?.headers); expect(headers.get('developer-token')).toBe(token); expect(headers.get('login-customer-id')).toBe('9999999999'); }
        const before = f.calls.length;
        const read = value({ result: await binding.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
        await read.invoke({ context, input: { operationId: 'google-launch' } });
        expect(f.calls.slice(before).every(call => call.url.endsWith('googleAds:search'))).toBe(true);
        const mutates = f.calls.filter(call => call.url.endsWith('googleAds:mutate')).map(call => JSON.parse(String(call.options?.body)));
        expect(mutates).toHaveLength(2); expect(mutates[0].validateOnly).toBe(true); expect(mutates[1].validateOnly).toBe(false);
        expect(mutates[0]).toEqual({ ...mutates[1], validateOnly: true });
        if (token) expect(JSON.stringify([result, f.native.prepare('SELECT * FROM job_attempt').all()])).not.toContain(token);
    } finally { f.close(); }
});
it.each([
    ['refuses the check', () => Response.json({ error: { message: 'synthetic-vendor-text' } }, { status: 400 }), true],
    ['fails during the check', () => new Response('{}', { status: 503 }), false],
    ['does not answer the check', (): Response => { throw new Error('timeout'); }, false],
] as const)('reports a launch as refused, with nothing created, only when the platform %s definitely', async (_name, reply, refused) => {
    const f = await fixture({ admitted: true, only: 'google-ads', fetch: async (url, init) => {
        const body = JSON.parse(String(init?.body));
        if (String(url).endsWith('googleAds:mutate')) return reply();
        return Response.json({ results: /FROM customer(?: LIMIT 2)?$/.test(String(body.query)) ? [{ customer: { id: '1234567890', currencyCode: 'USD', timeZone: 'UTC', testAccount: true } }] : [] });
    } });
    const campaign = googleDestination({ f, effects: ['read'], validatorAdmitted: true });
    try {
        const prepared = await f.binding.prepareCampaign({ context, campaign, operationId: 'google-refused' });
        if (prepared.ok) throw new Error('Expected the check to stop the launch');
        // The dispatcher reports a marked failure as failed, and every other write failure as unknown.
        expect(isUnsentRefusal({ result: prepared })).toBe(refused);
        const message = `${toolFailureDetails.platform_refused} Google Ads rejected the request during validation.`;
        expect(prepared.error.message === message).toBe(refused);
        expect(toolFailureDetailSchema.safeParse(prepared.error.message).success).toBe(refused);
        expect(JSON.stringify(prepared)).not.toContain('synthetic-vendor-text');
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { f.close(); }
});
it('disabled preparation/dispatch and unresolved or incompatible metadata perform no credential access', async () => {
    const f = await fixture({ admitted: false, only: 'meta-ads' });
    f.states.get('meta-ads')!.enabled = false;
    try {
        expect(await f.binding.prepareCampaign({ context, campaign: { ...socialCampaign, targets: [socialCampaign.targets[0]] }, operationId: 'disabled' })).toMatchObject({ ok: false });
        f.states.get('meta-ads')!.enabled = true;
        f.states.get('meta-ads')!.capabilities = [capabilityRow({ pluginId: 'meta-ads', capabilityId: 'campaign.create-paused.v1', effects: ['write'] })];
        expect(await f.binding.prepareCampaign({ context, campaign: { ...socialCampaign, targets: [socialCampaign.targets[0]] }, operationId: 'missing' })).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
        f.states.get('meta-ads')!.metadata.campaignFixture = socialMetadata({ pluginId: 'meta-ads' });
        const loadModule = f.ports.loadModule;
        bindPreparedSocialPlans({ ports: f.ports });
        const call = value({ result: await f.binding.prepareCampaign({ context, campaign: { ...socialCampaign, targets: [socialCampaign.targets[0]] }, operationId: 'ready' }) }).calls[0];
        f.ports.loadModule = loadModule;
        f.states.get('meta-ads')!.enabled = false;
        expect(await f.binding.executeCampaign({ context, call, evidence: [], checkpoint: async () => ({ ok: true, value: undefined }) })).toMatchObject({ ok: false });
        f.states.get('meta-ads')!.enabled = true;
        expect(await f.binding.prepareCampaign({ context, campaign: { ...socialCampaign, audience: { countries: ['US'], searchTerms: ['cannot discard'] }, targets: [socialCampaign.targets[0]] }, operationId: 'incompatible' })).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]); expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { f.close(); }
});
// Meta now carries ad.destinationUrl in its plan and verifies it against the creative (GET) before any POST.
it.each(['linkedin-ads'])('rejects unverified %s destinations without credentials, egress or enqueue', async pluginId => {
    const f = await fixture({ admitted: true, only: pluginId });
    f.states.get(pluginId)!.metadata.campaignFixture = socialMetadata({ pluginId });
    const campaign = { ...socialCampaign, targets: socialCampaign.targets.filter(target => target.pluginId === pluginId) };
    try {
        expect(await f.binding.prepareCampaign({ context, campaign, operationId: 'unverified-destination' })).toMatchObject({ ok: false, error: { code: 'not_implemented', message: expect.stringContaining('destination URL') } });
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { f.close(); }
});
it('rejects duplicate step dispatch and foreign/oversized checkpoints in the owning journal', async () => {
    const f = await fixture(); let jobId = '';
    try {
        await f.jobs.dispatch({ context, pluginId: 'fixture', input: selection({ pluginId: 'linkedin-ads', operationId: 'checkpoint' }), async execute(input) {
            jobId = input.jobId;
            const event = { context, jobId, event: 'campaign-step', evidence: { phase: 'dispatch', operationId: 'child' } };
            expect(await f.jobs.checkpoint(event)).toEqual({ ok: true, value: undefined });
            expect(await f.jobs.checkpoint(event)).toMatchObject({ ok: false, error: { code: 'conflict' } });
            expect(await f.jobs.checkpoint({ ...event, context: { ...context, scope: { ...context.scope, workspaceId: 'other' } } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            return { ok: true, value: { status: 'unknown' } };
        } });
        expect(await f.jobs.checkpoint({ context, jobId, event: 'too-large', evidence: { data: 'x'.repeat(65537) } })).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
        expect(await f.jobs.checkpoint({ context, jobId, event: 'later-step', evidence: { phase: 'dispatch' } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await f.jobs.checkpoint({ context, jobId, event: 'observation', evidence: { phase: 'observation' } })).toEqual({ ok: true, value: undefined });
        expect(f.native.prepare("SELECT event_type FROM job_attempt WHERE event_type='campaign-step'").all()).toHaveLength(1);
    } finally { f.close(); }
});

it.each([false, true])('includes TikTok in the one grouped job and preserves partial outcomes (failure: %s)', async failTikTok => {
    const f = await deploymentFixture({ includeTikTok: true, failTikTok });
    try {
        await f.dispatchPaused();
        expect(value({ result: await f.tools.operation({ context, operationId: 'social-launch' }) })).toMatchObject({ status: failTikTok ? 'unknown' : 'completed' });
        const before = f.calls.length;
        const read = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
        expect(await read.invoke({ context, input: { operationId: 'social-launch' } })).toMatchObject({ ok: true, value: { complete: !failTikTok, outcomes: [
            { result: { status: 'acknowledged' } }, { result: { status: 'acknowledged' } },
            { result: { status: failTikTok ? 'unknown' : 'acknowledged', references: failTikTok ? { campaign: '701' } : { campaign: '701', adgroup: '702', ad: '703' } } },
        ] } });
        expect(f.calls.slice(before).every(call => call.options?.method === 'GET')).toBe(true);
        expect(f.calls.filter(call => call.options?.method === 'POST')).toHaveLength(failTikTok ? 8 : 9);
        expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
        expect(f.calls.filter(call => call.url.includes('tiktok.com')).every(call => call.url.includes('/open_api/v1.3/'))).toBe(true);
    } finally { await f.closeAll(); }
});
it('rechecks whether TikTok is enabled during credential lookup after the other vendors finish', async () => {
    const f = await deploymentFixture({ includeTikTok: true });
    f.setBeforeCredential({ async callback() { if (f.accesses.at(-1)?.pluginId === 'tiktok-ads') f.states.get('tiktok-ads')!.enabled = false; } });
    try {
        await f.dispatchPaused();
        expect(value({ result: await f.tools.operation({ context, operationId: 'social-launch' }) })).toMatchObject({ status: 'unknown' });
        expect(f.calls.filter(call => call.url.includes('tiktok.com'))).toEqual([]);
        expect(f.calls.filter(call => call.options?.method === 'POST')).toHaveLength(6);
    } finally { await f.closeAll(); }
});

function capabilityRow(required: Record<string, unknown>) {
    return { capabilityId: 'campaign.status.v1', version: 1, pluginId: 'fixture-sixth', schemaFingerprint: 'b'.repeat(64), effects: ['read'], admitted: true, ...required };
}

/** Replacement plugin exercises the installed ABI through real host guards; all egress is fake. */
async function capabilityFixture(required: { capabilities?: unknown; output?: unknown; module?: object; catchFetch?: boolean } = {}) {
    const f = await fixture({ admitted: true, only: 'fixture-sixth' });
    const pluginId = 'fixture-sixth';
    const capabilities = required.capabilities ?? [capabilityRow({ effects: [] }), ...('tools' in (required.module ?? {}) ? fixtureToolDeclarations.tools.map(tool => capabilityRow({ capabilityId: tool.name, effects: tool.effects })) : [])];
    f.states.set(pluginId, { enabled: true, bundled: false, admitted: true, revision: 'a'.repeat(64), metadata: {},
        entryUrl: 'file:///installed/fixture-sixth/io.github.ainsep.openmarketing/dist/index.mjs', capabilities });
    let factories = 0;
    const publications: Parameters<PluginCapability<'organic.publish.v1'>>[0][] = [];
    let received!: Parameters<PluginCapabilitiesFactory>[0];
    const output = required.output ?? { observedAt: 1000, complete: true, campaigns: [{ vendorCampaignId: 'campaign', status: 'paused', disapprovalDescriptions: [] }] };
    const createCapabilities: PluginCapabilitiesFactory = ports => {
        received = ports;
        factories++;
        async function read(call: Parameters<PluginCapability>[0], optional?: CallOptions): Promise<Outcome<unknown>> {
            const access = await ports.credentials.access(call.connection, optional);
            if (!access.ok) return access;
            try { await ports.fetch('https://fixture.invalid/read', { signal: optional?.signal }); }
            catch (error) {
                if (required.catchFetch) return { ok: false, error: { code: 'unavailable', message: 'Fixture transport caught fetch', retryable: false } };
                throw error;
            }
            return { ok: true, value: output };
        }
        // Tainted output is intentional: malformed-response cases exercise the host parser.
        return { 'campaign.status.v1': read as PluginCapability<'campaign.status.v1'>,
            'report.metrics.v1': read as PluginCapability<'report.metrics.v1'>, 'tracking.tag.v1': read as PluginCapability<'tracking.tag.v1'>,
            'organic.publish.v1': async (call, optional) => {
                publications.push(call);
                const access = await ports.credentials.access(call.connection, optional);
                if (!access.ok) return access;
                await ports.fetch('https://fixture.invalid/publish', { method: 'POST', signal: optional?.signal });
                return { ok: true, value: capabilityCatalog['organic.publish.v1'].output.parse(output) };
            } };
    };
    const module = required.module ?? { createCapabilities };
    const waits: { milliseconds: number; signal?: AbortSignal }[] = [];
    let finishWait: (result: Outcome<void>) => void = () => {};
    const ports = { ...f.ports, async loadModule(input: { moduleUrl: string }) {
        return input.moduleUrl.includes('/fixture-sixth/') ? module : f.ports.loadModule(input);
    }, wait(input: { milliseconds: number }, optional?: CallOptions): Promise<Outcome<void>> {
        waits.push({ ...input, signal: optional?.signal });
        return new Promise(resolve => {
            finishWait = resolve;
            optional?.signal?.addEventListener('abort', () => resolve({ ok: false, error: { code: 'cancelled', message: 'Fixture timer cleared', retryable: false } }), { once: true });
        });
    } };
    const binding = bindAgentPluginBackends(ports);
    const request = { context, pluginId, capabilityId: 'campaign.status.v1' as const, connection: { connectionId: 'connection', accountId: '123' }, input: { vendorCampaignIds: ['campaign'] } };
    return { ...f, binding, ports, request, output, waits, publications, expire: () => finishWait({ ok: true, value: undefined }), factories: () => factories, dependencies: () => received };
}

it('native reads honor explicit capability IDs and current effects', async () => {
    const name = 'list_accounts', capabilityId = 'campaign.read.v1';
    const declaration = definePluginTools({ tools: [{ name, capabilityId, description: 'Fixture account list',
        effects: ['read'], inputSchema: z.strictObject({}) }] });
    const module = { ...declaration, createTools: ((deps) => ({
        async invoke() { await deps.fetch('https://fixture.invalid/accounts'); return { ok: true, value: [] }; },
    })) satisfies PluginToolsFactory };
    const row = capabilityRow({ capabilityId });
    const f = await capabilityFixture({ module, capabilities: [row] });
    try {
        const lookup = vi.spyOn(f.ports.accounts, 'find');
        const input = { operationId: 'native-read', connectionId: 'connection', accountId: '123', arguments: {} };
        const list = async () => value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'vendor_fixture_sixth_list_accounts')!;
        const tool = await list();
        expect(tool.unavailableReason).toBeUndefined();
        expect(await tool.invoke({ context, input })).toEqual({ ok: true, value: [] });
        expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ pluginId: 'fixture-sixth', externalAccountId: '123' }), expect.anything());
        f.states.get('fixture-sixth')!.capabilities = [{ ...row, effects: ['read', 'ad_spend'] }];
        expect((await list()).revision).not.toBe(tool.revision);
        expect(await tool.invoke({ context, input })).toMatchObject({ ok: false });
        expect(f.calls).toHaveLength(1);
    } finally { f.close(); }
});

it('presents an exact public approval for a plugin review reply before invoking it', async () => {
    const capabilityId = publicReviewReplyCapability;
    const definition = definePluginTools({ tools: [{ name: 'reply_to_review', capabilityId, description: 'Reply to one review.',
        effects: ['post'], inputSchema: publicReviewReplyInputSchema }] });
    const invoke = vi.fn(async () => ({ ok: true as const, value: { status: 'published' } }));
    const f = await capabilityFixture({ module: { ...definition, createTools: () => ({ invoke }) },
        capabilities: [capabilityRow({ capabilityId, effects: ['post'] })] });
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const tools = createOmTools({ definitions: f.binding.definitions, clock, observer, confirmations, authorize: () => ({ ok: true, value: undefined }) });
    const call: ToolCall = { name: 'vendor_fixture_sixth_reply_to_review', operationId: 'review-operation',
        input: { operationId: 'review-operation', connectionId: 'connection', accountId: '123', arguments: {
            target: { account: 'Test account', location: 'Test location' },
            review: { id: 'review-one', reviewer: 'A reviewer', rating: 4, text: 'Helpful service', createdAt: 10, updatedAt: 20, reply: null },
            text: 'Thanks for the review!',
        } } };
    try {
        expect(await tools.dispatch({ context, call })).toMatchObject({ ok: true, value: { status: 'pending' } });
        await vi.waitFor(async () => {
            const listed = value({ result: await confirmations.list({ context, query: { limit: 10 } }) });
            expect(listed.items).toMatchObject([{
                reviewTitle: 'Post this public reply?', allowedChoices: ['allow', 'cancel'], reviewFacts: [
                    { label: 'Account', value: 'Test account' }, { label: 'Location', value: 'Test location' },
                    { label: 'Review', value: 'A reviewer · 4/5 · Helpful service' }, { label: 'Reply', value: 'Thanks for the review!' },
                ],
            }]);
        });
        expect(invoke).not.toHaveBeenCalled();
    } finally { await tools.dispose({}); f.close(); }
});

it('runs both native account reads when their shipped capability IDs are explicitly admitted', async () => {
    const f = await fixture({ admitted: true, fetch: async url => {
        const target = new URL(String(url));
        if (target.hostname === 'api.linkedin.com') return Response.json(target.pathname.endsWith('/123') ? { id: '123', currency: 'USD' } : { elements: [] });
        return Response.json({ code: 0, data: { list: [{ advertiser_id: '123', advertiser_name: 'Fixture', currency: 'USD', timezone: 'UTC' }] } });
    } });
    const reads = [
        { pluginId: 'linkedin-ads', name: 'vendor_linkedin_ads_list_accounts', capabilityId: 'campaign.read.v1', arguments: { kind: 'list_accounts' } },
        { pluginId: 'tiktok-ads', name: 'vendor_tiktok_ads_tiktok_ads_get_advertiser', capabilityId: 'tiktok_ads.get_advertiser.v1', arguments: { kind: 'get-advertiser' } },
    ];
    try {
        for (const read of reads) {
            const state = f.states.get(read.pluginId)!;
            const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/' + read.pluginId + '/plugin.json', import.meta.url), 'utf8'));
            const declared = manifest.extensions['io.github.ainsep.openmarketing'].capabilities as { capabilityId: string; admitted: boolean }[];
            state.capabilities = declared.map(row => ({ ...row, admitted: row.capabilityId === read.capabilityId }));
        }
        const catalog = value({ result: await f.binding.definitions({ context }) });
        for (const read of reads) {
            const tool = catalog.find(item => item.name === read.name);
            expect(tool).toBeDefined();
            expect(tool!.unavailableReason).toBeUndefined();
            const input = { operationId: 'read-account', connectionId: 'connection', accountId: '123', arguments: read.arguments };
            expect(await tool!.invoke({ context, input })).toMatchObject({ ok: true });
        }
        expect(f.calls).toHaveLength(3);
    } finally { f.close(); }
});

it('enabled Yandex retains owner status and deployment descriptors', async () => {
    const f = await fixture({ only: 'yandex-direct' });
    const { capabilities } = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/capabilities.json', import.meta.url), 'utf8'));
    f.states.set('yandex-direct', { enabled: true, admitted: false, bundled: true, metadata: {}, revision: 'a'.repeat(64),
        entryUrl: 'file:///installed/yandex-direct/io.github.ainsep.openmarketing/dist/index.mjs', capabilities });
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return yandexSource; } });
    try {
        const definitions = value({ result: await binding.definitions({ context }) });
        expect(definitions.find(tool => tool.name === 'vendor_yandex_direct_campaign_status_v1')).toMatchObject({ effects: ['read'] });
        const deploy = definitions.find(tool => tool.name === 'vendor_yandex_direct_campaign_deploy_paused')!;
        expect(deploy).toMatchObject({ effects: ['write'],
            // A plan too deep to fingerprint is published under $defs and referenced.
            inputSchema: { $defs: { deploymentPlan: { properties: { campaign: expect.any(Object) } } },
                properties: { arguments: { properties: { plan: { $ref: '#/$defs/deploymentPlan' } } } } } });
        expect(deploy.parse({ input: { operationId: 'draft', connectionId: 'connection', accountId: '123', arguments: { plan: {} } } })).toMatchObject({ ok: false });
        expect(definitions.some(tool => tool.name === 'vendor_yandex_direct_report_metrics_v1')).toBe(false);
        expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('labels the admitted publishing capability and dispatches through the outbox', async () => {
    const f = await capabilityFixture({ capabilities: [capabilityRow({ capabilityId: 'organic.publish.v1', effects: ['write'] }),
        capabilityRow({ capabilityId: 'audience.member.add.v1', effects: ['write'] })], output: { status: 'published', postId: 'fixture-post' } });
    const input = { operationId: 'organic-update', connectionId: 'connection', accountId: '123', arguments: { text: 'Exact update', languageCode: 'en' } };
    const dispatches: Parameters<typeof f.jobs.dispatch>[0][] = [];
    const dispatch = f.jobs.dispatch;
    f.jobs.dispatch = async call => { dispatches.push(call); return dispatch(call); };
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        const tool = definitions.find(tool => tool.name === 'vendor_fixture_sixth_organic_publish_v1')!;
        expect(tool).toMatchObject({ policy: 'write', effects: ['publish', 'write'], ownerOnly: true });
        expect(definitions.some(tool => tool.name === 'vendor_fixture_sixth_audience_member_add_v1')).toBe(false);
        expect(f.factories()).toBe(0);
        // Deliberately cross the typed read-only API to verify its runtime refusal.
        expect(await f.binding.invokeCapability({ ...f.request, capabilityId: 'organic.publish.v1', input: input.arguments } as unknown as typeof f.request))
            .toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(dispatches).toEqual([]); expect(f.factories()).toBe(0);
        expect(await tool.invoke({ context, input })).toEqual({ ok: true, value: f.output });
        expect(dispatches).toHaveLength(1); expect(dispatches[0].input).toEqual(input);
        expect(f.factories()).toBe(1); expect(f.publications).toEqual([{ context, connection: { connectionId: 'connection', accountId: '123' }, input: input.arguments }]);
        expect(f.calls).toHaveLength(1); expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
        expect(await tool.invoke({ context, input })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(f.factories()).toBe(1); expect(f.calls).toHaveLength(1);
    } finally { f.close(); }
});

it('passes only the verified image to the installed publishing capability', async () => {
    const capabilityId = 'organic.publish-image.v1';
    const bytes = new Uint8Array([1, 2, 3]);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const contentType = 'image/png';
    const operationId = 'image-post';
    const assetId = 'fixture-image';
    const published = { status: 'published' as const, postId: 'fixture-post' };
    const handler = vi.fn(async (_image: PluginCapabilityDependencies['publicationImage']) => ({ ok: true as const, value: published }));
    const createCapabilities: PluginCapabilitiesFactory = ports => ({ [capabilityId]: () => handler(ports.publicationImage) });
    const f = await capabilityFixture({ module: { createCapabilities }, capabilities: [capabilityRow({ capabilityId, effects: ['publish'] })] });
    try {
        const { workspaceId } = context.scope;
        const createdAt = new Date(clock.now()).toISOString();
        const record = { id: assetId, workspaceId, title: 'Fixture image', slug: 'fixture-image', alt: '', caption: '', credit: '',
            status: 'active' as const, source: { sha256, contentType }, createdAt, updatedAt: createdAt, version: 1,
            width: null, height: null, cssClass: null, htmlAttributes: null };
        const blob = { id: 'fixture-blob', workspaceId, sha256, storageKey: 'fixture-storage', createdByPrincipal: 'fixture', createdAt, status: 'active' as const };
        const readImage = vi.fn(async () => ({ ok: true as const, value: { asset: { record, blob, provenance: null }, bytes } }));
        const binding = bindAgentPluginBackends({ ...f.ports, media: { readImage } });
        const tool = value({ result: await binding.definitions({ context }) }).find(row => row.typedCapability === capabilityId)!;
        const input = { operationId, connectionId: 'connection', accountId: '123', arguments: { text: 'Exact caption', image: { assetId, sha256 } } };
        const stale = { ...input, operationId: 'stale-image', arguments: { ...input.arguments, image: { assetId, sha256: 'a'.repeat(64) } } };
        const card = await tool.prepareReview!({ context, input });
        expect(card).toMatchObject({ ok: true, value: { picture: { assetId, sha256, caption: 'Exact caption' },
            reviewTitle: 'Publish this picture post?' } });
        expect(await tool.prepareReview!({ context, input: stale })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(toolNeedsExactApproval(tool)).toBe(true);
        expect(await tool.invoke({ context, input: stale })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(handler).not.toHaveBeenCalled();
        expect(await tool.invoke({ context, input })).toEqual({ ok: true, value: published });
        expect(readImage).toHaveBeenLastCalledWith(expect.objectContaining({ context, assetId }), expect.anything());
        expect(handler).toHaveBeenCalledExactlyOnceWith({ bytes, contentType });
        // A due scheduled post is sent through the dispatcher on the approval already given.
        const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
        const tools = createOmTools({ definitions: request => binding.definitions(request), confirmations, clock, observer, authorize: () => ({ ok: true, value: undefined }) });
        const call = { name: tool.name, operationId: 'due-image', input: { ...input, operationId: 'due-image' } };
        expect(await tools.dispatch({ context, call, ownerApprovedRevision: tool.revision })).toMatchObject({ ok: true, value: { status: 'completed', output: published } });
        expect(handler).toHaveBeenCalledTimes(2);
        const unapproved = { ...call, operationId: 'unapproved-image', input: { ...input, operationId: 'unapproved-image' } };
        expect(await tools.dispatch({ context, call: unapproved })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(handler).toHaveBeenCalledTimes(2);
        tools.dispose({});
    } finally { f.close(); }
});

it('does not call a repeat of a sent plugin write unsent after its plugin is disabled', async () => {
    const f = await capabilityFixture({ capabilities: [capabilityRow({ capabilityId: 'organic.publish.v1', effects: ['write'] })],
        output: { status: 'published', postId: 'fixture-post' } });
    const input = { operationId: 'sent-then-disabled', connectionId: 'connection', accountId: '123', arguments: { text: 'Exact update', languageCode: 'en' } };
    try {
        const tool = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'vendor_fixture_sixth_organic_publish_v1')!;
        expect(await tool.invoke({ context, input })).toEqual({ ok: true, value: f.output });
        f.states.set('fixture-sixth', { ...f.states.get('fixture-sixth')!, enabled: false });
        const repeat = await tool.invoke({ context, input });
        expect(repeat).toMatchObject({ ok: false, error: { message: expect.not.stringContaining(unsentRequestDetail) } });
        expect(isUnsentRefusal({ result: repeat })).toBe(false);
        expect(f.calls).toHaveLength(1);
    } finally { f.close(); }
});

it('honors explicit read-only mode before constructing a handler', async () => {
    const f = await capabilityFixture({ capabilities: [capabilityRow({ capabilityId: 'organic.publish.v1', effects: ['write'] })] });
    const backends = bindAgentPluginBackends({ ...f.ports, mode: 'read_only' });
    try {
        const tool = value({ result: await backends.definitions({ context }) }).find(tool => tool.name === 'vendor_fixture_sixth_organic_publish_v1')!;
        expect(tool.unavailableReason).toBe('Local vendor account mode is read-only');
        expect(await tool.invoke({ context, input: { operationId: 'blocked-update', connectionId: 'connection', accountId: '123', arguments: { text: 'Update' } } }))
            .toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining(unsentRequestDetail) } });
        const send = value({ result: await backends.definitions({ context }) }).find(tool => tool.name === 'om_message_send')!;
        expect(send.unavailableReason).toBe('Local vendor account mode is read-only');
        expect(await send.invoke({ context, input: {} })).toMatchObject({ ok: false });
        expect(f.factories()).toBe(0); expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { f.close(); }
});

it.each([
    { name: 'no halt manifest row', factories: 1, accesses: 1, fetches: 1, outcome: { ok: true, value: { status: 'acknowledged', entityIds: ['456'] } } },
    { name: 'missing handler', factories: 1, accesses: 0, fetches: 0, outcome: { ok: false, error: { code: 'not_implemented', message: 'Plugin has no campaign.halt-stop.v1 capability' } } },
    { name: 'revision mismatch', factories: 0, accesses: 0, fetches: 0, outcome: { ok: false, error: { code: 'conflict' } } },
    { name: 'binding changed', factories: 0, accesses: 0, fetches: 0, outcome: { ok: false, error: { message: 'Stop account binding unavailable' } } },
    { name: 'expired at fetch', factories: 1, accesses: 1, fetches: 0, outcome: { ok: false, error: { message: 'Stop result unknown; reconcile before retrying' } } },
    { name: 'handler throws', factories: 1, accesses: 0, fetches: 0, outcome: { ok: false, error: { message: 'Stop result unknown; reconcile before retrying' } } },
])('dispatches halt with the permit and guarded capability: $name', async row => {
    let factories = 0; let now = 1000;
    const createCapabilities: PluginCapabilitiesFactory = ports => {
        factories++;
        if (row.name === 'missing handler') return {};
        return { 'campaign.halt-stop.v1': async (call, optional) => {
            if (row.name === 'handler throws') throw new Error('fixture-token-must-stay-private');
            expect(call.input).toEqual(permit.request);
            const access = await ports.credentials.access(call.connection, optional);
            if (!access.ok) return access;
            if (row.name === 'expired at fetch') now = permit.expiresAt;
            await ports.fetch('https://fixture.invalid/stop', { method: 'PATCH', signal: optional?.signal });
            return { ok: true, value: { status: 'acknowledged', entityIds: call.input.entityIds } };
        } };
    };
    const f = await capabilityFixture({ module: { createCapabilities } });
    (f.states.get('fixture-sixth')!.capabilities as unknown[]).push(capabilityRow({ capabilityId: 'campaign.stop-only.v1', effects: ['halt_stop'] }));
    f.ports.clock = { now: () => now };
    const revision = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'vendor_fixture_sixth_campaign_status_v1')!.revision!;
    const args = { adAccountId: '123', entityIds: ['456'], action: 'pause' as const };
    const permit: HaltStopPermit = { kind: 'halt-stop', expiresAt: 2000, request: { ...args, operationId: 'stop', scope: context.scope,
        connectionId: 'connection', haltId: 'halt', haltEpoch: 1, bindingId: 'fixture.stop.v1',
        pluginDigest: row.name === 'revision mismatch' ? 'f'.repeat(64) : revision,
        argumentsDigest: value({ result: digestArguments({ arguments: args }) }) } };
    try {
        f.halt();
        if (row.name === 'binding changed') f.ports.accounts = { async find({ externalAccountId }) {
            return { ok: true, value: { id: 'binding', scope: context.scope, connectionId: 'different', externalAccountId } };
        } };
        const result = await f.binding.haltStop({ context, pluginId: 'fixture-sixth', permit });
        expect(result).toMatchObject(row.outcome);
        expect(JSON.stringify(result)).not.toContain('fixture-token-must-stay-private');
        expect(factories).toBe(row.factories);
        expect(f.accesses).toHaveLength(row.accesses);
        expect(f.calls).toHaveLength(row.fetches);
    } finally { f.close(); }
});

it('discovers a sixth uploaded plugin and invokes it with the catalog read floor without a new vendor branch', async () => {
    const f = await capabilityFixture();
    f.states.get('fixture-sixth')!.displayName = 'Fixture Sixth';
    f.states.get('fixture-sixth')!.metadata = { admitted: false, installOption: 'kept', mailAdapters: [{ id: 'fixture', module: 'mail.mjs', credentialKeys: ['token'], feedback: false }] };
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        expect(definitions.find(tool => tool.name === 'vendor_fixture_sixth_campaign_status_v1')).toMatchObject({ effects: ['read'], policy: 'read', sourcePackage: { id: 'fixture-sixth', name: 'Fixture Sixth' } });
        expect(f.factories()).toBe(0); expect(f.accesses).toEqual([]);
        expect(await f.binding.invokeCapability(f.request)).toEqual({ ok: true, value: f.output });
        expect(Object.keys(f.dependencies()).sort()).toEqual(['clock', 'configuration', 'credentials', 'fetch', 'observer', 'pace', 'wait']);
        expect(f.dependencies().configuration.settings).toEqual({ installOption: 'kept' });
        expect(f.factories()).toBe(1); expect(f.calls).toHaveLength(1);
        expect(f.waits).toHaveLength(1);
        expect(f.waits[0].milliseconds).toBe(30000);
        expect(f.waits[0].signal?.aborted).toBe(true);
        expect(f.calls[0].options?.signal?.aborted).toBe(true);
        expect(f.accesses).toMatchObject([{ pluginId: 'fixture-sixth', connectionId: 'connection' }]);
        expect(f.native.prepare('SELECT * FROM job').all()).toEqual([]);
    } finally { f.close(); }
});

it('skips enabled skill-only and unbuilt plugins before hashing or importing', async () => {
    const f = await capabilityFixture();
    for (const state of f.states.values()) state.enabled = false;
    f.states.set('om-playbook', { enabled: true, admitted: true, bundled: true, revision: 'a'.repeat(64), metadata: {} });
    f.states.set('unbuilt-ads', { enabled: true, admitted: true, bundled: true, revision: 'a'.repeat(64), metadata: {}, capabilities: [capabilityRow({ pluginId: 'unbuilt-ads' })] });
    let hashes = 0;
    f.ports.moduleDigest = async () => { hashes++; return 'd'.repeat(64); };
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        expect(definitions.map(tool => tool.name)).toEqual(['om_campaign_reconcile_deployment', 'om_message_send', 'om_message_connections', 'om_message_preview']);
        expect(hashes).toBe(0); expect(f.loads).toEqual([]); expect(f.factories()).toBe(0);
    } finally { f.close(); }
});

it('does not turn legacy string declarations into executable capabilities', async () => {
    const f = await capabilityFixture({ capabilities: ['campaign.status.v1', { capabilityId: 'legacy.read', effects: ['read'] }] });
    try {
        expect(value({ result: await f.binding.definitions({ context }) }).map(tool => tool.name)).toEqual(['om_campaign_reconcile_deployment', 'om_message_send', 'om_message_connections', 'om_message_preview']);
        expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false });
        expect(f.factories()).toBe(0);
    } finally { f.close(); }
});

it('accepts server-built configuration through the real TikTok source factory and guarded invoker', async () => {
    const f = await capabilityFixture();
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/capabilities.json', import.meta.url), 'utf8'));
    f.states.delete('fixture-sixth');
    const state = f.states.get('tiktok-ads')!;
    state.enabled = true;
    state.capabilities = manifest.capabilities.map((row: { capabilityId: string }) => ({ ...row, admitted: false }));
    const calls: { url: URL; options?: RequestInit }[] = [];
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return tikTokSource; },
        async fetch(url, options) {
            expect(f.native.inTransaction).toBe(false);
            calls.push({ url: new URL(String(url)), options });
            return new Response(JSON.stringify({ code: 0, data: {
                list: [{ advertiser_id: '123', campaign_id: '456', campaign_name: 'Fixture paused campaign', operation_status: 'DISABLE' }],
                page_info: { page: 1, page_size: 100, total_page: 1, total_number: 1 },
            } }), { headers: { 'content-type': 'application/json' } });
        } });
    try {
        const tool = value({ result: await binding.definitions({ context }) }).find(tool => tool.name === 'vendor_tiktok_ads_campaign_status_v1');
        expect(tool?.policy).toBe('read');
        expect(tool?.unavailableReason).toBeUndefined();
        const result = value({ result: await binding.invokeCapability({ ...f.request, pluginId: 'tiktok-ads', input: { vendorCampaignIds: ['456'] } }) });
        expect(capabilityCatalog['campaign.status.v1'].output.parse(result)).toEqual({ observedAt: 1000, complete: true,
            campaigns: [{ vendorCampaignId: '456', status: 'paused', disapprovalDescriptions: [] }] });
        expect(f.accesses).toEqual([{ context: { ...context, principal: { kind: 'service', serviceId: 'om-agent-plugin-backends' } }, pluginId: 'tiktok-ads', connectionId: 'connection' }]);
        expect(calls).toHaveLength(1);
        const call = calls[0]!;
        expect(call.url.origin + call.url.pathname).toBe('https://business-api.tiktok.com/open_api/v1.3/campaign/get/');
        expect(call.url.searchParams.get('advertiser_id')).toBe('123');
        expect(JSON.parse(call.url.searchParams.get('filtering')!)).toEqual({ campaign_ids: ['456'], primary_status: 'STATUS_ALL' });
        expect(call.options?.method).toBe('GET');
        expect(new Headers(call.options?.headers).get('Access-Token')).toBe('fixture-token-for-tiktok-ads');
        expect(f.native.prepare('SELECT * FROM job').all()).toEqual([]);
    } finally { f.close(); }
});

it.each(['deadline', 'caller'] as const)('settles %s cancellation even when a handler ignores its signal', async cause => {
    let entered: () => void = () => {};
    const started = new Promise<void>(resolve => { entered = resolve; });
    let handlerSignal: AbortSignal | undefined;
    let lateFetch: typeof fetch | undefined;
    const createCapabilities: PluginCapabilitiesFactory = required => {
        lateFetch = required.fetch;
        return { 'campaign.status.v1': (_call, optional) => {
            handlerSignal = optional?.signal; entered();
            return new Promise(() => {});
        } };
    };
    const f = await capabilityFixture({ module: { createCapabilities } });
    const caller = new AbortController();
    try {
        const pending = f.binding.invokeCapability(f.request, { signal: caller.signal });
        await started;
        if (cause === 'deadline') f.expire(); else caller.abort();
        expect(await pending).toMatchObject({ ok: false, error: { code: cause === 'deadline' ? 'expired' : 'cancelled' } });
        expect(handlerSignal?.aborted).toBe(true); expect(f.waits[0].signal?.aborted).toBe(true);
        await expect(lateFetch!('https://fixture.invalid/late')).rejects.toThrow();
        expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
    } finally { f.close(); }
});

it('pages installed discovery and isolates malformed declarations from a healthy plugin', async () => {
    const f = await capabilityFixture({ capabilities: [capabilityRow({ version: 2 })] });
    const cursors: (string | undefined)[] = [];
    f.states.get('linkedin-ads')!.enabled = true;
    const binding = bindAgentPluginBackends({ ...f.ports, addons: { async list({ query }) {
        cursors.push(query.cursor);
        const id = query.cursor ? 'fixture-sixth' : 'linkedin-ads';
        return { ok: true, value: { items: [{ kind: 'agent-plugin', id, name: id, description: '', version: '1', enabled: true, revision: 'a'.repeat(64) }], cursor: query.cursor ? null : 'page-2' } };
    } } });
    try {
        const definitions = value({ result: await binding.definitions({ context }) });
        expect(cursors).toEqual([undefined, 'page-2']);
        expect(definitions.some(tool => tool.name === readNames['linkedin-ads'])).toBe(true);
        expect(definitions.find(tool => tool.name === 'vendor_fixture_sixth_unavailable')?.unavailableReason).toBeTruthy();
        expect(f.factories()).toBe(0); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('keeps a callable capability when the same plugin also declares a reserved ID', async () => {
    const f = await capabilityFixture({ capabilities: [capabilityRow({ effects: [] }), capabilityRow({ capabilityId: 'brand.extract.v1', effects: [] })] });
    try {
        expect(await f.binding.invokeCapability(f.request)).toEqual({ ok: true, value: f.output });
    } finally { f.close(); }
});

it('keeps generic tools when createCapabilities is missing', async () => {
    const f = await capabilityFixture({ module: { ...fixtureToolDeclarations, createTools: () => ({}) } });
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        expect(definitions.find(tool => tool.name === 'vendor_fixture_sixth_read')).toMatchObject({ policy: 'read', unavailableReason: undefined });
        expect(definitions.some(tool => tool.name === 'vendor_fixture_sixth_campaign_status_v1')).toBe(false);
    } finally { f.close(); }
});

it('keeps capabilities when tools have no createTools factory', async () => {
    const f = await capabilityFixture();
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule(input) {
        return { ...await f.ports.loadModule(input), ...fixtureToolDeclarations };
    } });
    try {
        const definitions = value({ result: await binding.definitions({ context }) });
        expect(definitions.some(tool => tool.name === 'vendor_fixture_sixth_read')).toBe(false);
        expect(await binding.invokeCapability(f.request)).toEqual({ ok: true, value: f.output });
    } finally { f.close(); }
});

it.each([
    [capabilityRow({}), capabilityRow({})],
    [capabilityRow({ capabilityId: 'campaign.deploy' })],
    [capabilityRow({ effects: ['future_effect'] })],
    [capabilityRow({ pluginId: 'foreign' })], [capabilityRow({ pluginDigest: 'f'.repeat(64) })],
    [capabilityRow({ schemaFingerprint: 'invalid' })],
    Array(101).fill(capabilityRow({})),
].map(capabilities => ({ capabilities })))('refuses duplicate, reserved and malformed canonical declarations %#', async ({ capabilities }) => {
    const f = await capabilityFixture({ capabilities });
    try {
        expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false });
        expect(f.factories()).toBe(0); expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it.each(['write', 'ad_spend', 'conversion', 'halt_stop'] as const)('retains raised %s effects and refuses a direct typed read', async effect => {
    const f = await capabilityFixture({ capabilities: [capabilityRow({ effects: [effect] })] });
    try {
        const tool = value({ result: await f.binding.definitions({ context }) }).find(tool => tool.name === 'vendor_fixture_sixth_campaign_status_v1')!;
        expect(tool.effects).toEqual(['read', effect]);
        expect(tool.policy).not.toBe('read');
        expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(f.factories()).toBe(0); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('does not infer execution authority from discovery or an absent ABI/entry', async () => {
    const cases = [
        { capabilities: [] },
        { module: {} }, { module: { createCapabilities: () => ({}) } },
    ];
    for (const options of cases) {
        const f = await capabilityFixture(options);
        try {
            expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false });
            delete f.states.get('fixture-sixth')!.entryUrl;
            expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false });
            expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]); expect(f.factories()).toBe(0);
        } finally { f.close(); }
    }
});

it('parses canonical input/output and refuses status identities outside the request', async () => {
    for (const output of [{ invalid: true }, { observedAt: 1000, complete: true, campaigns: [{ vendorCampaignId: 'foreign', status: 'paused', disapprovalDescriptions: [] }] }]) {
        const f = await capabilityFixture({ output });
        try {
            expect(await f.binding.invokeCapability({ ...f.request, input: { vendorCampaignIds: [] } })).toMatchObject({ ok: false });
            expect(f.factories()).toBe(0);
            expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false });
            expect(f.calls).toHaveLength(1);
        } finally { f.close(); }
    }
});

it.each(['declaration', 'entry', 'account', 'scope'] as const)('rechecks %s changes during credential resolution before egress', async change => {
    const f = await capabilityFixture();
    f.setBeforeCredential({ callback: async () => {
        if (change === 'declaration') f.states.get('fixture-sixth')!.capabilities = [capabilityRow({ effects: ['write'] })];
        if (change === 'entry') f.states.get('fixture-sixth')!.entryUrl = 'file:///replacement/index.mjs';
        if (change === 'account') f.ports.accounts.find = async () => ({ ok: true, value: null });
        if (change === 'scope') f.ports.accounts.find = async () => ({ ok: true, value: { id: 'binding', connectionId: 'connection', externalAccountId: '123', scope: { ...context.scope, workspaceId: 'foreign' } } });
    } });
    try {
        expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false });
        expect(f.accesses).toHaveLength(1); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('admits one paced report per account and refuses excess workflows before fetching', async () => {
    const submitted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const starts: string[] = [];
    const mapping = { pluginId: 'fixture-sixth', version: 'fixture-v1', grains: { campaign: { spend: { vendorField: 'cost', meaning: 'Spend' } } } };
    const createCapabilities: PluginCapabilitiesFactory = deps => ({ 'report.metrics.v1': async ({ input, connection }, options) => {
        starts.push(connection.accountId);
        if (starts.length === 1) {
            await deps.fetch('https://fixture.invalid/submit', { signal: options?.signal });
            submitted.resolve();
            await release.promise;
            await deps.fetch('https://fixture.invalid/poll', { signal: options?.signal });
            await deps.fetch('https://fixture.invalid/archive', { signal: options?.signal });
        }
        return { ok: true, value: capabilityCatalog['report.metrics.v1'].output.parse({ schema: 'report.metrics.v1', ...input, ...connection,
            pluginId: 'fixture-sixth', currency: 'USD', timezone: 'UTC', mapping,
            retrievedAt: 1000, dataThrough: 1000, complete: true, freshness: 'fresh', finality: 'final', restated: false, rows: [] }) };
    } });
    const capabilityId = 'report.metrics.v1' as const;
    const f = await capabilityFixture({ module: { createCapabilities }, capabilities: [capabilityRow({ capabilityId })] });
    const input = { ...f.request, capabilityId, input: { grain: 'campaign' as const, days: { start: '2026-10-01', end: '2026-10-02' } } };
    const first = f.binding.invokeCapability(input);
    try {
        await submitted.promise;
        const extra = await Promise.all(Array.from({ length: 7 }, () => f.binding.invokeCapability(input)));
        expect(extra).toEqual(Array(7).fill(expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'limit_exceeded', retryable: true }) })));
        expect(starts).toEqual(['123']);
        expect((await f.binding.invokeCapability({ ...input, connection: { ...input.connection, accountId: '124' } })).ok).toBe(true);
        release.resolve();
        expect((await first).ok).toBe(true);
        expect(f.calls.map(call => new URL(call.url).pathname)).toEqual(['/submit', '/poll', '/archive']);
        expect((await f.binding.invokeCapability(input)).ok).toBe(true);
    } finally { release.resolve(); await first; f.close(); }
});

it('refuses reporting batches with a schema-valid foreign account or window', async () => {
    for (const mismatch of ['account', 'window'] as const) {
        const output = { schema: 'report.metrics.v1', pluginId: 'fixture-sixth', connectionId: 'connection', accountId: mismatch === 'account' ? 'foreign' : '123',
            currency: 'USD', timezone: 'UTC', grain: 'campaign', days: { start: '2026-10-01', end: mismatch === 'window' ? '2026-10-03' : '2026-10-02' },
            mapping: { pluginId: 'fixture-sixth', version: '1', grains: { campaign: { spend: { vendorField: 'cost', meaning: 'Spend' } } } },
            retrievedAt: 1000, dataThrough: 1000, complete: true, freshness: 'fresh', finality: 'final', restated: false, rows: [] };
        const f = await capabilityFixture({ capabilities: [capabilityRow({ capabilityId: 'report.metrics.v1', effects: [] })], output });
        try {
            expect(await f.binding.invokeCapability({ ...f.request, capabilityId: 'report.metrics.v1', input: { grain: 'campaign', days: { start: '2026-10-01', end: '2026-10-02' } } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(f.calls).toHaveLength(1);
        } finally { f.close(); }
    }
});


it('runs a non-consequential canonical write on the local host without a card', async () => {
    const f = await capabilityFixture({ capabilities: [capabilityRow({ effects: ['write'] })] });
    const backends = bindAgentPluginBackends({ ...f.ports, mode: 'paused_campaigns' });
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const tools = createOmTools({ definitions: backends.definitions, confirmations, clock, observer, authorize: () => ({ ok: true, value: undefined }) });
    try {
        const operationId = 'canonical-write';
        expect(await tools.dispatch({ context, call: { operationId, name: 'vendor_fixture_sixth_campaign_status_v1',
            input: { operationId, ...f.request.connection, arguments: f.request.input } } })).toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await tools.card({ context, operationId })).toEqual({ ok: true, value: null });
        expect(f.factories()).toBe(1);
        expect(f.calls).toHaveLength(1);
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'succeeded' }]);
    } finally { tools.dispose({}); f.close(); }
});

it('rejects cyclic discovery cursors without loading any plugin', async () => {
    const f = await capabilityFixture(); let pages = 0;
    const binding = bindAgentPluginBackends({ ...f.ports, addons: { async list() {
        pages++; return { ok: true, value: { items: [], cursor: 'same-cursor' } };
    } } });
    try {
        expect(await binding.definitions({ context })).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
        expect(pages).toBe(2); expect(f.factories()).toBe(0); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('validates tracking campaign scope before constructing the plugin and accepts inert text output', async () => {
    const output = { snippet: '<script>fixture</script>', campaignUrlTemplate: 'https://fixture.invalid/?campaign={id}' };
    const f = await capabilityFixture({ capabilities: [capabilityRow({ capabilityId: 'tracking.tag.v1', effects: [] })], output });
    try {
        const input = { campaignKey: { pluginId: 'foreign', accountId: '123', vendorCampaignId: 'campaign' }, destinationUrl: 'https://fixture.invalid/' };
        expect(await f.binding.invokeCapability({ ...f.request, capabilityId: 'tracking.tag.v1', input })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(f.factories()).toBe(0); expect(f.accesses).toEqual([]);
        input.campaignKey.pluginId = 'fixture-sixth';
        expect(await f.binding.invokeCapability({ ...f.request, capabilityId: 'tracking.tag.v1', input })).toEqual({ ok: true, value: output });
        expect(f.calls).toHaveLength(1);
    } finally { f.close(); }
});

/** Real source factories receive server-built configuration and the broker's JSON-card envelope. */
it.each([
    { pluginId: 'twilio-sms', capabilityId: 'sms.read.v1', source: twilioSource, accountId: 'AC' + 'a'.repeat(32), command: { kind: 'account_status' },
        tool: 'vendor_twilio_sms_om_twilio_account_status',
        url: 'https://api.twilio.com/2010-04-01/Accounts/AC' + 'a'.repeat(32) + '.json',
        card: { accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'a'.repeat(32), apiKeySecret: 'fixture-twilio-secret' },
        authorization: 'Basic ' + Buffer.from('SK' + 'a'.repeat(32) + ':fixture-twilio-secret').toString('base64'),
        body: { sid: 'AC' + 'a'.repeat(32), status: 'active', type: 'Trial', auth_token: 'tainted-secret' },
        projected: { operationId: 'messaging-read', status: 'succeeded', sendReadiness: 'unknown', data: { sid: 'AC' + 'a'.repeat(32), status: 'active', type: 'Trial' } } },
    { pluginId: 'whatsapp-business', capabilityId: 'whatsapp.read.v1', source: whatsAppSource, accountId: '123', command: { kind: 'get_account_status' },
        tool: 'vendor_whatsapp_business_get_account_status',
        url: 'https://graph.facebook.com/v26.0/123?fields=id,name,business_verification_status,account_review_status',
        card: { accessToken: 'fixture-whatsapp-token', wabaId: '123', phoneNumberId: '456', appSecret: 'fixture-app-secret' },
        authorization: 'Bearer fixture-whatsapp-token',
        body: { id: '123', name: 'Fixture', business_verification_status: 'VERIFIED', account_review_status: 'APPROVED', access_token: 'tainted-secret' },
        projected: { operationId: 'messaging-read', data: { id: '123', name: 'Fixture', business_verification_status: 'VERIFIED', account_review_status: 'APPROVED' } } },
])('invokes the real $pluginId read factory through the guarded server catalog', async row => {
    const f = await fixture({ admitted: true, only: row.pluginId });
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/' + row.pluginId + '/plugin.json', import.meta.url), 'utf8'));
    f.states.set(row.pluginId, { enabled: true, admitted: true, bundled: true, revision: 'a'.repeat(64),
        metadata: manifest.extensions['io.github.ainsep.openmarketing'],
        capabilities: [capabilityRow({ pluginId: row.pluginId, capabilityId: row.capabilityId })],
        entryUrl: pathToFileURL(join(f.ports.projectRoot, 'content/agent-plugins', row.pluginId, 'io.github.ainsep.openmarketing/dist/index.mjs')).href });
    const binding = bindAgentPluginBackends({ ...f.ports,
        // A pending deadline: the fixture's default wait resolves at once, which would expire the plugin's 15s read deadline before fetch.
        wait: (_required, options) => new Promise(resolve => options?.signal?.addEventListener('abort', () => resolve({ ok: false, error: { code: 'cancelled', message: 'cancelled', retryable: false } }), { once: true })),
        async loadModule() { return row.source; },
        integrations: { async access(input) {
            f.accesses.push(input);
            return { ok: true, value: { accessToken: JSON.stringify(row.card) } };
        } },
        async fetch(url, options) {
            expect(f.native.inTransaction).toBe(false);
            f.calls.push({ url: String(url), options });
            return Response.json(row.body);
        } });
    try {
        const tool = value({ result: await binding.definitions({ context }) }).find(tool => tool.name === row.tool)!;
        const result = await tool.invoke({ context, input: { operationId: 'messaging-read', connectionId: 'connection', accountId: row.accountId, arguments: row.command } });
        expect(result).toEqual({ ok: true, value: row.projected });
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0]!.url).toBe(row.url);
        expect(f.calls[0]!.options?.method).toBe('GET');
        expect(new Headers(f.calls[0]!.options?.headers).get('Authorization')).toBe(row.authorization);
        expect(f.accesses).toEqual([{ context: { ...context, principal: { kind: 'service', serviceId: 'om-agent-plugin-backends' } }, pluginId: row.pluginId, connectionId: 'connection' }]);
        expect(f.native.prepare('SELECT * FROM job').all()).toEqual([]);
    } finally { f.close(); }
});

/** One generic declaration set covers fixed tools, metadata and missing-export discovery. */
const fixtureToolDeclarations = definePluginTools({ tools: [
    { name: 'read', description: 'Read fixture', inputSchema: z.strictObject({}), effects: ['read'] },
    { name: 'connections', description: 'List fixture connections', inputSchema: z.strictObject({}), effects: ['read'], connectionOnly: true },
    { name: 'pending', description: 'Unavailable fixture', inputSchema: z.strictObject({}), effects: ['read'], unavailableReason: 'Fixture needs setup' },
] });

it('invokes connection-only tools without an account and refuses other unbound calls before effects', async () => {
    const received: unknown[] = [];
    let factories = 0;
    const createTools = (dependencies: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>): ReturnType<PluginToolsFactory> => {
        factories++;
        expect(dependencies).not.toHaveProperty('admitted');
        return { async invoke(input, optional) {
            const schema = input.name === 'connections' ? pluginConnectionConfigurationSchema : pluginConfigurationSchema;
            expect(schema.parse(dependencies.configuration)).toEqual({ scope: context.scope, connectionId: 'connection', accountId: input.name === 'connections' ? null : '123', pluginDigest: expect.any(String), settings: {} });
            received.push(input);
            const access = await dependencies.credentials.access(input.connection, optional);
            if (!access.ok) return access;
            await dependencies.fetch('https://fixture.invalid/tool', { signal: optional?.signal });
            return { ok: true, value: { rows: ['fixture'] } };
        } };
    };
    const f = await capabilityFixture({ module: { ...fixtureToolDeclarations, createTools } });
    const input = { operationId: 'generic-read', connectionId: 'connection', accountId: '123', arguments: {} };
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        const read = definitions.find(tool => tool.name === 'vendor_fixture_sixth_read')!;
        const pending = definitions.find(tool => tool.name === 'vendor_fixture_sixth_pending')!;
        const connections = definitions.find(tool => tool.name === 'vendor_fixture_sixth_connections')!;
        expect(pending.unavailableReason).toBe('Fixture needs setup');
        expect(await pending.invoke({ context, input })).toMatchObject({ ok: false, error: { message: 'Fixture needs setup' } });
        expect(await read.invoke({ context, input: { ...input, connectionId: 'foreign' } })).toMatchObject({ ok: false });
        expect(factories).toBe(0); expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
        expect(await connections.invoke({ context, input: { ...input, accountId: null } })).toEqual({ ok: true, value: { rows: ['fixture'] } });
        expect(factories).toBe(1); expect(f.accesses).toHaveLength(1); expect(f.calls).toHaveLength(1);
        expect(await read.invoke({ context, input: { ...input, accountId: null } })).toMatchObject({ ok: false });
        expect(factories).toBe(1); expect(f.accesses).toHaveLength(1); expect(f.calls).toHaveLength(1);
        expect(await read.invoke({ context, input })).toEqual({ ok: true, value: { rows: ['fixture'] } });
        expect(received).toEqual([
            { context, connection: { connectionId: 'connection', accountId: null }, name: 'connections', operationId: input.operationId, input: {}, moneyExposure: null, requiredLimit: null },
            { context, connection: { connectionId: 'connection', accountId: '123' }, name: 'read', operationId: input.operationId, input: {}, moneyExposure: null, requiredLimit: null },
        ]);
        expect(factories).toBe(2); expect(f.accesses).toHaveLength(2); expect(f.calls).toHaveLength(2);
    } finally { f.close(); }
});

it('discovers Meta Instagram accounts through only the generic source exports without an account', async () => {
    const f = await fixture({ admitted: true, only: 'meta-ads', fetch: async url => {
        expect(new URL(String(url)).pathname).toBe('/v25.0/me/accounts');
        return Response.json({ data: [{ id: '111', name: 'Fixture Page', instagram_business_account: { id: '222', username: 'fixture' } }] });
    } });
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() {
        return { tools: metaSource.tools, parseTool: metaSource.parseTool, createTools: metaSource.createTools };
    } });
    try {
        const tool = value({ result: await binding.definitions({ context }) }).find(tool => tool.name === 'vendor_meta_ads_instagram_accounts')!;
        const result = await tool.invoke({ context, input: { operationId: 'instagram-discovery', connectionId: 'connection', accountId: null, arguments: {} } });
        expect(result).toEqual({ ok: true, value: { accounts: [{ pageId: '111', pageName: 'Fixture Page', igUserId: '222', username: 'fixture' }], hasMore: false } });
        expect(f.accesses).toHaveLength(1); expect(f.calls).toHaveLength(1);
        expect(JSON.stringify(result)).not.toContain('fixture-token-for-meta-ads');
    } finally { f.close(); }
});

it('makes malformed generic declarations unavailable without constructing their factory', async () => {
    let factories = 0;
    const f = await capabilityFixture({ module: { ...fixtureToolDeclarations,
        tools: [{ ...fixtureToolDeclarations.tools[1], effects: ['write'] }],
        createTools() { factories++; return {}; },
    } });
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        expect(definitions.find(tool => tool.name === 'vendor_fixture_sixth_unavailable')?.unavailableReason).toBeTruthy();
        expect(factories).toBe(0); expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('skips backend halt capabilities while keeping a declared read capability', async () => {
    const f = await capabilityFixture({ capabilities: [capabilityRow({}), capabilityRow({ capabilityId: 'campaign.halt-stop.v1', effects: ['halt_stop'] })] });
    try {
        const definitions = value({ result: await f.binding.definitions({ context }) });
        expect(definitions.some(tool => tool.name === 'vendor_fixture_sixth_campaign_halt_stop_v1')).toBe(false);
        expect(definitions.some(tool => tool.name === 'vendor_fixture_sixth_unavailable')).toBe(false);
        expect(f.factories()).toBe(0);
        expect(await f.binding.invokeCapability(f.request)).toEqual({ ok: true, value: f.output });
    } finally { f.close(); }
});

it('forwards fresh plugin-bound secrets without enriching another plugin or echoing a failing handler', async () => {
    const sentinel = 'fixture-api-secret-SENTINEL';
    const f = await capabilityFixture();
    const received: unknown[] = [];
    const accesses: string[] = [];
    const events: unknown[] = [];
    let fail = false;
    const createCapabilities: PluginCapabilitiesFactory = dependencies => ({ 'campaign.status.v1': async (call, optional) => {
        const access = await dependencies.credentials.access(call.connection, optional);
        if (!access.ok) return access;
        received.push(access.value);
        if (fail) throw new Error(access.value.secrets?.apiSecret);
        return { ok: true, value: capabilityCatalog['campaign.status.v1'].output.parse(f.output) };
    } });
    f.states.set('fixture-seventh', { ...f.states.get('fixture-sixth')!,
        entryUrl: 'file:///installed/fixture-seventh/io.github.ainsep.openmarketing/dist/index.mjs',
        capabilities: [capabilityRow({ pluginId: 'fixture-seventh' })] });
    const binding = bindAgentPluginBackends({ ...f.ports, observer: { observe(event) { events.push(event); } },
        async loadModule() { return { createCapabilities }; },
        integrations: { async access(input) {
            accesses.push(input.pluginId);
            return { ok: true, value: { accessToken: 'fixture-token', ...(input.pluginId === 'fixture-sixth' ? { secrets: { apiSecret: sentinel } } : {}) } };
        } },
    });
    try {
        expect(await binding.invokeCapability(f.request)).toEqual({ ok: true, value: f.output });
        expect(received[0]).toEqual({ accessToken: 'fixture-token', secrets: { apiSecret: sentinel } });
        expect(await binding.invokeCapability({ ...f.request, pluginId: 'fixture-seventh' })).toEqual({ ok: true, value: f.output });
        expect(received[1]).toEqual({ accessToken: 'fixture-token' });
        fail = true;
        const result = await binding.invokeCapability(f.request);
        expect(result).toMatchObject({ ok: false });
        expect(accesses).toEqual(['fixture-sixth', 'fixture-seventh', 'fixture-sixth']);
        expect(received[2]).toEqual(received[0]);
        expect(events.length).toBeGreaterThan(0);
        expect(JSON.stringify([result, events])).not.toContain(sentinel);
    } finally { f.close(); }
});

it('uses only the real TikTok fixed exports and projects strict egress fields for advertiser reads', async () => {
    const f = await capabilityFixture();
    f.states.delete('fixture-sixth');
    f.states.get('tiktok-ads')!.enabled = true;
    const calls: { url: URL; options?: RequestInit }[] = [];
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return tikTokSource; },
        async fetch(url, options) {
            calls.push({ url: new URL(String(url)), options });
            return Response.json({ code: 0, data: { list: [{ advertiser_id: '123', advertiser_name: 'Fixture', currency: 'USD', timezone: 'UTC' }] } });
        } });
    try {
        const tool = value({ result: await binding.definitions({ context }) }).find(tool => tool.name === 'vendor_tiktok_ads_tiktok_ads_get_advertiser')!;
        expect(await tool.invoke({ context, input: selection({ pluginId: 'tiktok-ads' }) })).toMatchObject({ ok: true });
        expect(calls).toHaveLength(1); expect(f.accesses).toHaveLength(1);
        expect(calls[0].url.origin + calls[0].url.pathname).toBe('https://business-api.tiktok.com/open_api/v1.3/advertiser/info/');
        expect(calls[0].url.searchParams.get('advertiser_ids')).toBe('["123"]');
        expect(calls[0].options?.method).toBe('GET');
        expect(new Headers(calls[0].options?.headers).get('Access-Token')).toBe('fixture-token-for-tiktok-ads');
    } finally { f.close(); }
});

it.each([{ state: 'draft', mode: 'sandbox' }, { state: 'paused', mode: 'sandbox' }, { state: 'paused', mode: 'paused_campaigns' }] as const)('uses generic deployment exports, saved evidence and $state in $mode', async ({ state, mode }) => {
    const received: { method: string; saved: CampaignDeploymentRequired['saved'] }[] = [];
    const controller = new AbortController();
    const receipt = campaignDeploymentReceiptSchema.parse({ status: 'acknowledged', state, entityIds: ['entity'], references: { campaign: 'entity' } });
    const module = {
        campaignDeploymentPlanSchema: z.strictObject({ label: z.literal('fixture-plan') }),
        async translateCampaign(input: { campaign: NeutralCampaignLaunch; target: NeutralCampaignLaunch['targets'][number]; resolved: unknown; context: CallContext; dependencies: PluginCapabilityDependencies }, options?: CallOptions) {
            await Promise.resolve();
            expect(input.context).toEqual(context);
            expect(input.target).toEqual(input.campaign.targets[0]);
            expect(input.resolved).toEqual(mode === 'paused_campaigns' ? null : {});
            expect(pluginConfigurationSchema.parse(input.dependencies.configuration)).toEqual({ scope: context.scope,
                connectionId: 'connection', accountId: '123', pluginDigest: expect.any(String), settings: { installOption: 'kept' } });
            expect(Object.keys(input.dependencies).sort()).toEqual(['clock', 'configuration', 'credentials', 'fetch', 'observer', 'pace', 'wait']);
            expect(options?.signal).toBe(controller.signal);
            return { ok: true, value: { label: 'fixture-plan' }, review: { state, dailyBudget: input.target.dailyBudget, window: input.campaign.schedule.window, geography: 'US' } };
        },
        async deployCampaignPaused(input: CampaignDeploymentRequired) {
            expect(await input.assets?.readImage({ assetId: 'image', maxBytes: 100 })).toMatchObject({ ok: true, value: { bytes: new Uint8Array([1]) } });
            expect(pluginConfigurationSchema.parse(input.dependencies.configuration)).toEqual({ scope: context.scope,
                connectionId: 'connection', accountId: '123', pluginDigest: expect.any(String), settings: { installOption: 'kept' } });
            expect(Object.keys(input.dependencies).sort()).toEqual(['clock', 'configuration', 'credentials', 'fetch', 'observer', 'pace', 'wait']);
            received.push({ method: 'deploy', saved: input.saved });
            const first = await input.checkpoint({ step: 'first', phase: 'observation', references: { checkpoint: 'old-entity' }, record: { version: 1 } });
            if (!first.ok) return first;
            const latest = await input.checkpoint({ step: 'latest', phase: 'observation', references: { checkpoint: 'entity' }, record: { version: 2 } });
            return latest.ok ? { ok: true as const, value: receipt } : latest;
        },
        async readCampaignDeployment(input: CampaignDeploymentRequired) {
            pluginConfigurationSchema.parse(input.dependencies.configuration);
            expect(input.dependencies).not.toHaveProperty('admitted');
            received.push({ method: 'read', saved: input.saved });
            return { ok: true as const, value: receipt };
        },
    };
    const f = await capabilityFixture({ module });
    (f.states.get('fixture-sixth')!.capabilities as unknown[]).push(capabilityRow({ capabilityId: 'campaign.create-paused.v1', effects: ['write'] }));
    f.states.get('fixture-sixth')!.metadata = { installOption: 'kept', campaignFixture: { scope: context.scope, connectionId: 'connection', resolved: {} } };
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const binding = bindAgentPluginBackends({ ...f.ports, confirmations, mode, media: { async readImage(input) {
        expect(input).toEqual({ context, assetId: 'image', maxBytes: 100 });
        return { ok: true, value: { bytes: new Uint8Array([1]) } } as Awaited<ReturnType<NonNullable<typeof f.ports.media>['readImage']>>;
    } } });
    const campaign = { ...socialCampaign, targets: [{ ...socialCampaign.targets[0], pluginId: 'fixture-sixth' }] };
    try {
        const { calls } = value({ result: await binding.prepareCampaign({ context, campaign, operationId: 'generic-launch' }, { signal: controller.signal }) });
        expect(calls).toHaveLength(1); expect(received).toEqual([]);
        expect(calls[0].arguments).toMatchObject({ input: { arguments: { plan: { label: 'fixture-plan' } } } });
        const rootArgs = { calls };
        const root: EffectRequest = { arguments: rootArgs, pausedCampaignCalls: calls, pluginDigest: 'a'.repeat(64), schemaFingerprint: 'b'.repeat(64),
            envelope: { ...calls[0].envelope, operationId: 'generic-launch', accountId: null, effects: ['ad_spend'], argumentsDigest: value({ result: digestArguments({ arguments: rootArgs }) }) } };
        const result = await f.jobs.dispatch({ context, pluginId: 'om-campaigns', input: { operationId: 'generic-launch', connectionId: 'om_campaign_deploy_paused', accountId: null,
            arguments: { intent: 'deploy-paused', request: boundedJsonSchema.parse(root) } },
            async execute({ jobId }) {
                const deployed = await binding.executeCampaign({ context, call: calls[0],
                    checkpoint: item => f.jobs.checkpoint({ context, jobId, event: 'campaign_observation', evidence: { ...item, operationId: calls[0].envelope.operationId } }) });
                if (!deployed.ok) return deployed;
                const saved = await f.jobs.checkpoint({ context, jobId, event: 'campaign_result', evidence: { operationId: calls[0].envelope.operationId, result: boundedJsonSchema.parse(deployed.value) } });
                return saved.ok ? deployed : saved;
            } });
        expect(result).toEqual({ ok: true, value: receipt });
        expect(received).toEqual([{ method: 'deploy', saved: { references: {}, record: null } }]);
        const read = value({ result: await binding.definitions({ context }) }).find(tool => tool.name === 'om_campaign_reconcile_deployment')!;
        expect(await read.invoke({ context, input: { operationId: 'generic-launch' } })).toMatchObject({ ok: true, value: { complete: true,
            entities: [{ entityId: 'entity', state }], outcomes: [{ result: receipt }] } });
        expect(received).toEqual([{ method: 'deploy', saved: { references: {}, record: null } },
            { method: 'read', saved: { references: { campaign: 'entity' }, record: { version: 2 } } }]);
        expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('refuses an admitted Meta campaign when its capability is unadmitted, before execution', async () => {
    const f = await deploymentFixture();
    try {
        const calls = value({ result: await f.binding.prepareCampaign({ context, campaign: socialCampaign, operationId: 'blocked-launch' }) }).calls;
        const call = calls[0];
        f.states.get('meta-ads')!.capabilities = [capabilityRow({ pluginId: 'meta-ads', capabilityId: 'campaign.create-paused.v1', admitted: false, effects: ['write'] })];
        expect(f.states.get('meta-ads')!.admitted).toBe(true);
        expect(await f.binding.executeCampaign({ context, call, checkpoint: async () => ({ ok: true, value: undefined }) })).toMatchObject({ ok: false });
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { await f.closeAll(); }
});

it('refuses production conversion delivery when its plugin is disabled', async () => {
    const f = await fixture({ admitted: true, only: 'meta-ads' });
    const event = { eventId: 'event', definitionId: 'signup', subjectId: 'subject', occurredAt: 1000, destination: 'meta-ads', purpose: 'measurement', identifierDigests: { email: 'a'.repeat(64) } };
    const grant = { kind: 'measurement' as const, grantId: 'grant', scope: context.scope, connectionId: 'connection', accountId: '123', definitionIds: ['signup'], destination: 'meta-ads', purpose: 'measurement', payloadSchema: 'om.conversion', payloadVersion: 1 as const, expiresAt: 100000, revoked: false };
    const audit = { async record() { return { ok: true as const, value: undefined }; } };
    const grants = createMemoryMeasurementGrant({ grants: [grant] });
    const authority = () => ({ grants, audit, async loadEvidence(): Promise<never> { throw new Error('Unadmitted conversion must not reach egress admission'); } });
    try {
        f.states.get('meta-ads')!.enabled = false;
        value({ result: await createSqlContactRepo({ uow: f.unit }).upsert({ context, subject: { scope: context.scope, subjectId: 'subject', createdAt: 1000, creationOrder: 0, mergedInto: null, lineage: [] }, identifiers: [{ identifierId: 'email', subjectId: 'subject', kind: 'email', normalizedValue: 'fixture@example.test', normalizationVersion: 'v1', identifierDigest: 'a'.repeat(64), keyVersion: 'local-v1' }] }) });
        const repo = createSqlJobRepo({ database: f.unit, clock, ids: f.ids, retryPolicy: formRetryPolicy });
        const queued = value({ result: await repo.enqueue({ context, job: { handler: 'measure.conversion', operationId: 'delivery', idempotencyKey: 'conversion:delivery', argumentsDigest: 'c'.repeat(64), payload: { subjectId: 'subject', eventId: 'event', deliveryId: 'delivery' } } }) });
        const leased = value({ result: await repo.claim({ worker: { workerId: 'measure-worker' } }) });
        if (!leased) throw new Error('Missing fixture claim');
        const backend = bindAgentPluginBackends({ ...f.ports, mode: 'production', unit: f.unit, policyForTransaction() { throw new Error('Unexpected egress'); } });
        const dispatcher = backend.conversions({ clock, runtimeMode: 'production-server', payloadSchema: 'om.conversion', grants, audit, authority,
            policy: { async assess() { return { ok: true, value: { allowed: true } }; } },
            identifiers: { async identifiersFor() { return { ok: true, value: { subjectId: 'subject', identifiers: { email: 'b'.repeat(64) }, identifierDigests: event.identifierDigests } }; } },
            verification: createMemoryConversionVerification({ events: [{ scope: context.scope, event }] }), ledger: createMemoryConversionDeliveryState({}) });
        expect(await dispatcher.dispatch({ context: { scope: context.scope, serviceId: 'measure-worker', correlationId: 'conversion', traceId: 'conversion' }, event, grant, deliveryId: 'delivery', claim: { jobId: queued.jobId, leaseToken: leased.lease.leaseToken! } }))
            .toEqual({ ok: true, value: { status: 'not_sent', reason: 'forbidden' } });
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]); expect(f.loads).toEqual([]);
    } finally { f.close(); }
});

it('opens Meta discovery, status and paused deployment with mixed legacy admission flags', async () => {
    const f = await fixture({ admitted: true, only: 'meta-ads' });
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/meta-ads/plugin.json', import.meta.url), 'utf8'));
    const admitted = new Set(['campaign.create-paused.v1', 'campaign.activate-exact.v1', 'campaign.cut.v1', 'campaign.stop-only.v1',
        'campaign.activation-evidence.v1', 'accounts.discover.v1', 'token.access.v1', 'instagram.accounts.v1', 'report.metrics.v1', 'campaign.status.v1', 'setup.check.v1']);
    const declarations = manifest.extensions['io.github.ainsep.openmarketing'].capabilities
        .map((row: { capabilityId: string; admitted: boolean }) => ({ ...row, admitted: admitted.has(row.capabilityId) }));
    f.states.get('meta-ads')!.capabilities = declarations;
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return metaSource; } });
    try {
        const definitions = value({ result: await binding.definitions({ context }) });
        const vendor = definitions.filter(tool => tool.name.startsWith('vendor_meta_ads_'));
        const available = ['vendor_meta_ads_accounts_discover', 'vendor_meta_ads_token_access', 'vendor_meta_ads_instagram_accounts', 'vendor_meta_ads_campaign_status_v1', 'vendor_meta_ads_campaign_deploy_paused', 'vendor_meta_ads_setup_check'];
        expect(vendor.filter(tool => !tool.unavailableReason).map(tool => tool.name)).toEqual(expect.arrayContaining(available));
        expect(definitions.some(tool => tool.name === 'om_campaign_activate')).toBe(false);
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('accepts the direct deployment example and reports the supported objectives for a bad value', async () => {
    const f = await fixture({ only: 'meta-ads' });
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/meta-ads/plugin.json', import.meta.url), 'utf8'));
    const extension = manifest.extensions['io.github.ainsep.openmarketing'];
    f.states.get('meta-ads')!.capabilities = extension.capabilities;
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return metaSource; } });
    try {
        const tools = value({ result: await binding.definitions({ context }) });
        const deploy = tools.find(tool => tool.name === 'vendor_meta_ads_campaign_deploy_paused')!;
        const { plan } = extension.toolInputSchemas.campaign_deploy_paused.examples[0];
        const input = { operationId: 'example-deploy', connectionId: 'connection', accountId: '123', arguments: { plan } };
        expect(deploy.parse({ input })).toMatchObject({ ok: true });
        const invalid = { ...input, arguments: { plan: { ...plan, campaign: { ...plan.campaign, objective: 'traffic' } } } };
        expect(deploy.parse({ input: invalid })).toMatchObject({ ok: false, error: { code: 'invalid_input',
            message: 'campaign.objective: choose one of OUTCOME_TRAFFIC, OUTCOME_LEADS, OUTCOME_SALES' } });
        const noLocation = { ...input, arguments: { plan: { ...plan, adset: { ...plan.adset, targeting: { age_min: 18, age_max: 65 } } } } };
        expect(deploy.parse({ input: noLocation })).toMatchObject({ ok: false, error: { code: 'invalid_input',
            message: 'adset.targeting: provide exactly one of countries, zips, custom_locations' } });
        const { dailyBudgetMinor: _budget, ...adset } = plan.adset;
        const noBudget = { ...input, arguments: { plan: { ...plan, adset } } };
        expect(deploy.parse({ input: noBudget })).toMatchObject({ ok: false, error: { code: 'invalid_input',
            message: 'adset: provide exactly one of dailyBudgetMinor, lifetimeBudgetMinor' } });
        expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('checks launch setup through the typed account-bound read capability', async () => {
    const replies: Record<string, unknown> = {
        debug_token: { data: { is_valid: true, scopes: ['ads_read'] } },
        act_123: { account_status: 1, funding_source: '0' },
        '456': { id: '456', instagram_business_account: { id: '789' } },
    };
    const f = await fixture({ only: 'meta-ads', fetch: async (input, init) => {
        expect(init?.method).toBe('GET');
        const edge = new URL(String(input)).pathname.split('/').at(-1) ?? '';
        expect(replies).toHaveProperty(edge);
        return Response.json(replies[edge]);
    } });
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/meta-ads/plugin.json', import.meta.url), 'utf8'));
    f.states.get('meta-ads')!.capabilities = manifest.extensions['io.github.ainsep.openmarketing'].capabilities;
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return metaSource; },
        wait: (_input, options) => new Promise(resolve => options?.signal?.addEventListener('abort',
            () => resolve({ ok: false, error: { code: 'cancelled', message: 'Fixture timer cleared', retryable: false } }), { once: true })),
    });
    try {
        const result = await binding.invokeCapability({ context, pluginId: 'meta-ads', capabilityId: 'setup.check.v1',
            connection: { connectionId: 'connection', accountId: '123' }, input: { pageId: '456' } });
        expect(value({ result })).toMatchObject({ checks: expect.arrayContaining([
            { id: 'payment', status: 'blocked', fix: 'Add a payment method in Meta Billing' },
            { id: 'app_live', status: 'unknown', fix: 'Confirm the app is Live in the App Dashboard' },
        ]) });
        expect(f.calls).toHaveLength(3);
    } finally { f.close(); }
});

it('discovers a specific Meta ad account from the bound accountId', async () => {
    const f = await fixture({ only: 'meta-ads', fetch: async () => Response.json({
        account_id: '123', name: 'Sandbox', currency: 'USD', timezone_name: 'America/Los_Angeles',
    }) });
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/meta-ads/plugin.json', import.meta.url), 'utf8'));
    f.states.get('meta-ads')!.capabilities = manifest.extensions['io.github.ainsep.openmarketing'].capabilities;
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return metaSource; } });
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const tools = createOmTools({ definitions: binding.definitions, confirmations, clock, observer, authorize: () => ({ ok: true, value: undefined }) });
    try {
        const operationId = 'discover-account';
        const call = { name: 'vendor_meta_ads_accounts_discover', operationId,
            input: { operationId, connectionId: 'connection', accountId: '123', arguments: {} } };
        expect(await tools.dispatch({ context, call })).toMatchObject({ ok: true,
            value: { status: 'completed', output: { accounts: [{ accountId: '123' }] } } });
        expect(f.calls).toHaveLength(1);
        expect(JSON.stringify(f.calls[0])).toContain('/act_123?');
    } finally { await tools.dispose({}); f.close(); }
});

it('publishes the reviewed image only after its exact owner approval', async () => {
    const accountId = '789', containerId = '803', mediaId = '804';
    const plugins = { fetch: async () => new Response(null, { status: 404 }) };
    configureVendorCoverage({ plugins, scenario: '99-publish' });
    const f = await fixture({ only: 'meta-ads', fetch: plugins.fetch });
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/meta-ads/plugin.json', import.meta.url), 'utf8'));
    f.states.get('meta-ads')!.capabilities = manifest.extensions['io.github.ainsep.openmarketing'].capabilities;
    const binding = bindAgentPluginBackends({ ...f.ports, mode: 'paused_campaigns', async loadModule() { return metaSource; } });
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const tools = createOmTools({ definitions: binding.definitions, confirmations, clock, observer, authorize: () => ({ ok: true, value: undefined }) });
    const operationId = 'instagram-post';
    try {
        const call = { name: 'vendor_meta_ads_instagram_publish_post', operationId, input: { operationId, connectionId: 'connection',
            accountId: '123', arguments: { kind: 'image', igUserId: accountId, caption: 'Fixture post', imageUrl: 'https://example.com/image.jpg' } } };
        expect(await tools.dispatch({ context, call })).toMatchObject({ ok: true, value: { status: 'pending' } });
        const card = value({ result: await tools.card({ context, operationId }) })!;
        expect(card.allowedChoices).toEqual(['allow', 'cancel']);
        expect(card.arguments).toMatchObject({ tool: call.name, input: { arguments: call.input.arguments } });
        expect(f.accesses).toEqual([]);
        expect(f.calls).toEqual([]);
        const approver = { kind: 'local_token' as const, ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
        const response = { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' as const };
        expect(await tools.answer({ context, approver, response })).toMatchObject({ ok: true });
        expect(await tools.operation({ context, operationId })).toMatchObject({ ok: true,
            value: { status: 'completed', output: { status: 'published', mediaId } } });
        const writes = f.calls.filter(({ options }) => options?.method === 'POST');
        expect(writes.map(({ url }) => new URL(url).pathname.split('/').slice(-2).join('/')))
            .toEqual([accountId + '/media', accountId + '/media_publish']);
        expect(Object.fromEntries(new URLSearchParams(String(writes[0]?.options?.body))))
            .toMatchObject({ caption: call.input.arguments.caption, image_url: call.input.arguments.imageUrl });
        expect(new URLSearchParams(String(writes[1]?.options?.body)).get('creation_id')).toBe(containerId);
    } finally { await tools.dispose({}); f.close(); }
});

it('returns HTTP 429 and the same retry deadline for Meta throttling and its local cooldown', async () => {
    const f = await fixture({ admitted: true, only: 'meta-ads', fetch: async () =>
        Response.json({ error: { code: 4, message: 'synthetic-vendor-detail' } }, { status: 429, headers: { 'Retry-After': '1200' } }) });
    const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/meta-ads/plugin.json', import.meta.url), 'utf8'));
    f.states.get('meta-ads')!.capabilities = manifest.extensions['io.github.ainsep.openmarketing'].capabilities;
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return metaSource; } });
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const tools = createOmTools({ definitions: binding.definitions, confirmations, clock, observer, authorize: () => ({ ok: true, value: undefined }) });
    const services = { tools, confirmations, campaigns: createMemoryCampaignRepo({}),
        safety: createMemorySafetyRepo({ clock, ids: f.ids, ownerTimezone: 'UTC' }), approver: {
            kind: 'local_token' as const, ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-ref',
        } };
    try {
        for (const operationId of ['vendor-throttle', 'local-cooldown']) {
            const body = { name: 'vendor_meta_ads_accounts_discover', operationId, input: { operationId, connectionId: 'connection', accountId: null, arguments: {} } };
            const reply = await handleOwnerRequest({ context, services, request: { method: 'POST', path: '/api/tools/call', body } });
            expect(reply).toMatchObject({ status: 429, body: { ok: false, error: { code: 'limit_exceeded', retryable: true,
                message: 'The ad platform asked OM to wait until ' + new Date(clock.now() + 1200000).toISOString(),
            } } });
        }
        expect(f.calls).toHaveLength(1);
    } finally { await tools.dispose({}); f.close(); }
});


it('returns HTTP 429 and Retry-After for the first vendor rejection and the local cooldown', async () => {
    const capabilityId = 'campaign.read.v1';
    const declaration = definePluginTools({ tools: [{ name: 'quota_read', capabilityId, description: 'Fixture read',
        effects: ['read'], inputSchema: z.strictObject({}) }] });
    const module = { ...declaration, createTools: ((deps) => ({
        async invoke() {
            await deps.fetch('https://fixture.invalid/accounts');
            return { ok: false, error: { code: 'limit_exceeded', message: 'Fixture quota', retryable: false } };
        },
    })) satisfies PluginToolsFactory };
    const f = await capabilityFixture({ module, capabilities: [capabilityRow({ capabilityId })] });
    f.ports.fetch = vi.fn(async () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: f.ids });
    const tools = createOmTools({ definitions: f.binding.definitions, confirmations, clock, observer, authorize: () => ({ ok: true, value: undefined }) });
    const services = { tools, confirmations, campaigns: createMemoryCampaignRepo({}),
        safety: createMemorySafetyRepo({ clock, ids: f.ids, ownerTimezone: 'UTC' }) };
    try {
        for (const operationId of ['initial-quota', 'local-cooldown']) {
            const body = { name: 'vendor_fixture_sixth_quota_read', operationId, input: { operationId, connectionId: 'connection', accountId: '123', arguments: {} } };
            const response = await handleOwnerRequest({ context, services, request: { method: 'POST', path: '/api/tools/call', body } });
            expect(response).toMatchObject({ status: 429, headers: { 'retry-after': '60' },
                body: { ok: false, error: { code: 'limit_exceeded', retryable: true } } });
        }
        expect(f.ports.fetch).toHaveBeenCalledOnce();
    } finally { await tools.dispose({}); f.close(); }
});

it('lists legacy Meta tools when the plugin has no capability envelopes', async () => {
    const f = await fixture({ admitted: true, only: 'meta-ads' });
    f.states.get('meta-ads')!.capabilities = [];
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return metaSource; } });
    try {
        const definitions = value({ result: await binding.definitions({ context }) });
        const account = definitions.find(tool => tool.name === 'vendor_meta_ads_instagram_accounts')!;
        expect(account.unavailableReason).toBeUndefined();
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});


it('does not access Meta credentials for an undeclared webhook backend', async () => {
    const f = await fixture({ admitted: true, only: 'meta-ads' });
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return metaSource; } });
    try {
        expect(await binding.ingestWebhook({ context, pluginId: 'meta-ads', connection: { connectionId: 'connection', accountId: '123' }, rawBody: new Uint8Array(), headers: {}, path: '/' })).toMatchObject({ ok: false });
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});

it('keeps mail read-only only when read-only mode is selected', async () => {
    const f = await mailBackendFixture();
    try {
        const binding = bindAgentPluginBackends({ ...f.ports, mode: 'read_only' });
        expect(await binding.mail(f.request)).toMatchObject({ ok: false, errorCode: 'forbidden' });
        expect(f.contexts).toEqual([]); expect(f.deliveries).toEqual([]); expect(f.reservations()).toBe(0);
        expect(f.accesses).toEqual([]); expect(f.calls).toEqual([]);
    } finally { f.close(); }
});


it('hides live metrics from the assistant catalog while retaining admitted backend reads', async () => {
    const output = { schema: 'report.metrics.v1', pluginId: 'fixture-sixth', connectionId: 'connection', accountId: '123',
        currency: 'USD', timezone: 'UTC', grain: 'campaign', days: { start: '2026-10-01', end: '2026-10-02' },
        mapping: { pluginId: 'fixture-sixth', version: '1', grains: { campaign: { spend: { vendorField: 'cost', meaning: 'Spend' } } } },
        retrievedAt: 1000, dataThrough: 1000, complete: true, freshness: 'fresh', finality: 'final', restated: false, rows: [] };
    const f = await capabilityFixture({ capabilities: [capabilityRow({ effects: [] }), capabilityRow({ capabilityId: 'report.metrics.v1', effects: [] })], output });
    try {
        const catalog = value({ result: await f.binding.definitions({ context }) });
        expect(catalog.map(tool => tool.name)).not.toContain('vendor_fixture_sixth_report_metrics_v1');
        expect(catalog.map(tool => tool.name)).toContain('vendor_fixture_sixth_campaign_status_v1');
        expect(await f.binding.invokeCapability({ ...f.request, capabilityId: 'report.metrics.v1', input: { grain: 'campaign', days: output.days } }))
            .toEqual({ ok: true, value: output });
        expect(f.calls).toHaveLength(1);
    } finally { f.close(); }
});

it('binds pace.defer to the execution account and preserves its typed refusal through the plugin boundary', async () => {
    const f = await capabilityFixture({ catchFetch: true });
    try {
        expect((await f.binding.invokeCapability(f.request)).ok).toBe(true);
        // Runtime plugin objects cannot override the host-bound key through extra properties.
        f.dependencies().pace!.defer({ untilMs: 10000, key: 'foreign' } as { untilMs: number });
        expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false, error: { code: 'limit_exceeded', retryable: true } });
        expect(f.calls).toHaveLength(1);
        expect((await f.binding.invokeCapability({ ...f.request, connection: { connectionId: 'connection', accountId: 'other' } })).ok).toBe(true);
        expect(f.calls).toHaveLength(2);
    } finally { f.close(); }
});

it('keeps a slow body-only quota response in the account lane until Meta classifies it', async () => {
    const body = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const queued = Promise.withResolvers<void>();
    const f = await fixture({ only: 'meta-ads', fetch: async input => {
        const [, , account, edge] = new URL(String(input)).pathname.split('/');
        if (account === 'act_123') {
            started.resolve();
            return new Response(new ReadableStream<Uint8Array>({
                async pull(controller) {
                    await body.promise;
                    controller.enqueue(new TextEncoder().encode('{"error":{"code":4}}'));
                    controller.close();
                },
            }), { status: 400 });
        }
        return Response.json(edge ? { data: [] } : { id: account, account_id: '124', currency: 'USD', timezone_name: 'UTC' });
    } });
    const state = f.states.get('meta-ads')!;
    state.capabilities = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/meta-ads/plugin.json', import.meta.url), 'utf8')).extensions['io.github.ainsep.openmarketing'].capabilities;
    const binding = bindAgentPluginBackends({ ...f.ports, async loadModule() { return metaSource; },
        wait: (_input, options) => new Promise(resolve => options?.signal?.addEventListener('abort',
            () => resolve({ ok: false, error: { code: 'cancelled', message: 'Fixture timer cleared', retryable: false } }), { once: true })),
    });
    const input = { context, pluginId: 'meta-ads', capabilityId: 'campaign.status.v1' as const,
        connection: { connectionId: 'connection', accountId: '123' }, input: { vendorCampaignIds: ['201'] } };
    const primaryCalls = () => f.calls.filter(call => new URL(call.url).pathname.includes('/act_123')).length;
    const first = binding.invokeCapability(input);
    let second: typeof first | undefined;
    try {
        await Promise.race([started.promise, first.then(outcome => { throw new Error('Expected quota response to start: ' + JSON.stringify(outcome)); })]);
        const run = f.ports.egressLane.run;
        f.ports.egressLane.run = (request, options) => {
            if (request.key.endsWith('"123"]')) queued.resolve();
            return run(request, options);
        };
        second = binding.invokeCapability(input);
        await Promise.race([queued.promise, second.then(outcome => { throw new Error('Expected a queued account call: ' + JSON.stringify(outcome)); })]);
        expect((await binding.invokeCapability({ ...input, connection: { ...input.connection, accountId: '124' } })).ok).toBe(true);
        expect(primaryCalls()).toBe(1);
        body.resolve();
        expect(await first).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
        expect(await second).toMatchObject({ ok: false, error: { code: 'limit_exceeded', retryable: true } });
        expect(primaryCalls()).toBe(1);
    } finally { body.resolve(); await Promise.allSettled(second ? [first, second] : [first]); f.close(); }
});

it('sets a key-local cooldown from a native HTTP 429 even when the plugin ignores it', async () => {
    const f = await capabilityFixture();
    let calls = 0;
    f.ports.fetch = async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After': '60' } }); };
    try {
        expect((await f.binding.invokeCapability(f.request)).ok).toBe(true);
        expect(await f.binding.invokeCapability(f.request)).toMatchObject({ ok: false, error: { code: 'limit_exceeded', retryable: true } });
        expect(calls).toBe(1);
    } finally { f.close(); }
});

it('preserves a deferred lane refusal when campaign translation rewrites it as a setup error', async () => {
    const translateCampaign = vi.fn(async (input: { dependencies: PluginCapabilityDependencies }): Promise<Outcome<unknown>> => {
        try { await input.dependencies.fetch('https://fixture.invalid/page'); }
        catch { return { ok: false, error: { code: 'forbidden', message: 'Check access to the selected Page', retryable: false } }; }
        return { ok: true, value: { label: 'fixture-plan' } };
    });
    const f = await capabilityFixture({ module: {
        campaignDeploymentPlanSchema: z.strictObject({ label: z.literal('fixture-plan') }),
        translateCampaign, deployCampaignPaused: vi.fn(), readCampaignDeployment: vi.fn(),
    } });
    (f.states.get('fixture-sixth')!.capabilities as unknown[]).push(capabilityRow({ capabilityId: 'campaign.create-paused.v1', effects: ['write'] }));
    const binding = bindAgentPluginBackends({ ...f.ports, mode: 'paused_campaigns' });
    const campaign = { ...socialCampaign, targets: [{ ...socialCampaign.targets[0], pluginId: 'fixture-sixth' }] };
    f.ports.egressLane.defer({ key: JSON.stringify([context.scope.ownerId, context.scope.workspaceId, 'fixture-sixth', '123']), untilMs: 10000 });
    try {
        expect(await binding.prepareCampaign({ context, campaign, operationId: 'deferred-preparation' }))
            .toMatchObject({ ok: false, error: { code: 'limit_exceeded', retryable: true } });
        expect(translateCampaign).toHaveBeenCalledOnce();
        expect(f.calls).toEqual([]);
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { f.close(); }
});

/** The direct HubSpot plugin through the real host guards, credential broker and ONE tool policy; HubSpot is the in-memory fake. */
async function hubspotFixture() {
    const f = await fixture({ admitted: true, only: 'hubspot' });
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const manifest = JSON.parse(readFileSync(join(root, 'content/agent-plugins/hubspot/plugin.json'), 'utf8')).extensions['io.github.ainsep.openmarketing'];
    const entryUrl = pathToFileURL(join(root, 'content/agent-plugins/hubspot/io.github.ainsep.openmarketing/dist/index.mjs')).href;
    f.states.set('hubspot', { enabled: true, bundled: true, admitted: true, revision: 'a'.repeat(64), entryUrl, metadata: manifest, capabilities: manifest.capabilities });
    const fake = createHubspotFake({ token: 'fixture-token-for-hubspot' });
    const binding = bindAgentPluginBackends({ ...f.ports, fetch: fake.fetch, async loadModule(input: { moduleUrl: string }) {
        return input.moduleUrl.includes('/hubspot/') ? createRequire(import.meta.url)(fileURLToPath(input.moduleUrl.split('?')[0])) as object : f.ports.loadModule(input);
    } });
    const tools = value({ result: await binding.definitions({ context }) }).filter(tool => tool.name.startsWith('vendor_hubspot_'));
    return { ...f, fake, tools, tool: ({ name }: { name: string }) => tools.find(tool => tool.name === 'vendor_hubspot_' + name)! };
}

it('hubspot tools reach the fake service with the brokered token and carry the approval policies', async () => {
    const f = await hubspotFixture();
    try {
        expect(Object.fromEntries(f.tools.map(tool => [tool.name.replace('vendor_hubspot_', ''), tool.policy]))).toEqual({
            accounts_discover: 'read', contacts_list: 'read', contacts_search: 'read', deals_list: 'read',
            contact_create: 'write', contact_update: 'write', deal_update: 'write', note_log: 'write',
            contacts_bulk_upsert: 'write', contact_delete: 'destructive' });
        expect(f.tool({ name: 'contacts_bulk_upsert' })).toMatchObject({ exactApproval: true, ownerAssistantWrite: true });
        expect(f.tools.every(tool => tool.unavailableReason === undefined)).toBe(true);
        const call = ({ name, args }: { name: string; args: Record<string, unknown> }) => f.tool({ name }).invoke({ context, input: { operationId: 'op-' + name, connectionId: 'connection', accountId: null, arguments: args } });
        // om_account_bind calls discovery with { accountId }, as for every plugin; a command kind is not part of its input.
        expect(await call({ name: 'accounts_discover', args: { accountId: '4242' } })).toEqual({ ok: true, value: { accounts: [{ accountId: '4242' }], hasMore: false } });
        const listed = await call({ name: 'contacts_list', args: { kind: 'contacts_list', limit: 5 } });
        expect(listed).toMatchObject({ ok: true, value: { status: 'succeeded', records: [{ properties: { email: 'ada@example.test' } }, { properties: { email: 'grace@example.test' } }] } });
        expect(f.fake.state.calls.map(entry => [entry.method, entry.authorized])).toEqual([['GET', true], ['GET', true]]);
        expect(JSON.stringify(listed)).not.toContain('fixture-token');
        expect(await call({ name: 'contacts_list', args: { kind: 'contact_delete', contactId: '100' } })).toMatchObject({ ok: false });
        expect(f.fake.state.contacts.size).toBe(2);
    } finally { f.close(); }
});

function fixtureRead({ row }: { row: unknown }, { fail }: { fail?: unknown } = {}): Response {
    if (fail) throw new Error('Fixture read unavailable');
    return Response.json(row ?? {});
}
