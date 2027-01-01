import { imageReviewName, organicImageDefinitions } from '../src/composition/organic-image-review.js';
import { organicReviewOperationPrefix } from '../src/composition/organic-schedule-types.js';
import { themePackCapability } from '@open-marketing/contracts';
import { DEFAULT_TOOL_SEARCH_LIMIT } from '@jini-ai/core/tool-call-text';
import { bindAssistantEventReads } from '../src/assistant-event-reads.js';
import { createKernelSqliteEventLog } from '../src/composition/assistant-event-log.js';
import { assistantEventLimit } from '../src/run-limits.js';
import { META_TOOLS, scriptedCall } from '@jini-ai/mcp';
import type { UnitOfWork } from '@open-marketing/contracts';
/** Written-only A3 contract/security/boot regressions. No vendor requests or credentials. */
import Database from 'better-sqlite3';
import { readdirSync, readFileSync } from 'node:fs';
import { bindServerDatabase } from '../src/composition/database.js';
import { createSqlToolOperationStore, createMemoryToolOperationStore } from '../src/tool-operations.js';
import type { ToolOperationStore } from '../src/tool-operations.js';
import { createSqlConfirmationExchange } from '@open-marketing/safety';
import type { ConfirmationExchangePort, SafetySqlDatabase } from '@open-marketing/safety';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { appErrorSchema, parseBoundary, toolFailureDetailSchema, toolResultInvalidDetail, toolDescriptorSchema, toolOperationSchema, toolResultSchema, watchCapability } from '@open-marketing/contracts';
import type { AddonList, ApprovalResponse, CallContext, LocalAccess, ObserverEvent, ObserverPort, Outcome, SurfaceAcknowledgement, ToolCall, ToolResult } from '@open-marketing/contracts';
import { createMemoryConfirmationExchange, createMemorySafetyRepo, createMemoryAccountDispatchLock, createMemoryPlatformLimitEvidence, createMemorySpendPolicy, createMemoryVerifiedEffectResolver, createMemorySafetyAudit, createSafetyService, digestArguments } from '@open-marketing/safety';
import { createLeadsService, createMemoryLeadsRepo } from '@open-marketing/leads';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import { buildOmToolDefinitions, createOmTools, toolInputSchema, toolPolicy } from '../src/om-tools.js';
import type { EffectRequest, PlatformLimitEvidence } from '@open-marketing/safety';
import type { OmFeatureServices, OmToolDefinition, OmTools } from '../src/om-tools.js';
import { handleIntegrationRequest } from '../src/inbound/integrations.js';
import type { Integrations } from '../src/integrations.js';
import { routes } from '../src/cli/http.js';
import { handleOwnerRequest } from '../src/inbound/owner.js';
import { createFrontendSessions } from '../src/inbound/frontend.js';
import type { OwnerServices } from '../src/inbound/owner.js';
import { handleOmRequest } from '../src/inbound/om.js';
import { bootServer, type BootedServer } from '../src/composition/index.js';
import { bundledCalendar, bundledOffice, bundledScheduler, createNodeBootIo } from '../src/composition/serve.js';
import { createDatabaseBackup } from '../src/composition/database-backup.js';
import { createDiagnosticRetention } from '../src/composition/diagnostic-retention.js';
import { runOmCli, type CliRuntime } from '../src/cli/index.js';
import { createContactService, createMemoryContactRepo } from '@open-marketing/contacts';
import type { AddonToolDependencies } from '../src/addon-tools.js';
import { bundledFixtureAddons } from './addon-roster.js';
import { removeStateRoot } from './state-root.js';
import { createSqliteChatStore } from '@jini-ai/chat/store/sqlite';
import { createDurableRunStore, createChatRunLedger } from '@jini-ai/chat/store/runtime';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { createAssistantRuns, type AssistantDatabase } from '../src/runs.js';
import { createLocalAgent } from '../src/composition/agent.js';
import { bindCatalogMedia, createCatalogMediaEffects } from '../src/composition/catalog.js';
import { bindMeasurementGrants } from '../src/composition/conversions.js';
import { bindAccountTool } from '../src/composition/account-binding.js';
import { zeroHandoffCampaignHalt } from '../src/composition/agent-plugin-backends.js';
import { createMemoryWorkspaceRepo } from '@open-marketing/workspaces';
import { createAuditService, createMemoryAuditRepo, createMemoryAuditRedactor } from '@open-marketing/audit';
import { bindOwnerLanguage } from '../src/owner-language.js';
import { createRecentEvents } from '../src/recent-events.js';
import { createConversations } from '../src/conversations.js';
import { createMediaLibrary, createMemoryJiniDependencies, createMemoryJiniMedia, createMemoryMediaRepo, createMemoryGuardedAssetImport, createMemoryImageTransform, createMemoryMediaAudit } from '@open-marketing/media-library';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const agent: CallContext = { ...owner, runId: 'run', principal: { kind: 'agent', runId: 'run', agentInstanceId: 'instance' } };
function value<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error(required.result.error.message);
    return required.result.value;
}
function fixture({ observer = { observe() {} }, watch, testSpendBudget }: { observer?: ObserverPort; watch?: Parameters<typeof createOmTools>[0]['watch']; testSpendBudget?: number }) {
    let now = 1000; let sequence = 0; let active = true; let revision = '1'; let enabled = true;
    const clock = { now: () => now }; const ids = { next: () => 'id-' + ++sequence };
    const audit = answerAudit();
    let auditFailure = false;
    const confirmations = createMemoryConfirmationExchange({ clock, ids, testSpendBudget, async recordAnswer(input) {
        if (auditFailure) return { ok: false, error: { code: 'unavailable', message: 'Fixture approval audit unavailable', retryable: false } };
        return audit.recordAnswer(input);
    } });
    const effects: unknown[] = []; const contexts: CallContext[] = [];
    const schema = z.strictObject({ value: z.number() });
    const definition: { -readonly [Key in keyof OmToolDefinition]: OmToolDefinition[Key] } = { name: 'fixture_write', capability: 'Fixture write', description: 'Save the exact fixture value.',
        effects: ['publish'], policy: 'write', revision: '1', inputSchema: toolInputSchema({ schema }),
        parse: input => parseBoundary({ schema, input: input.input }),
        async invoke(input) { effects.push(input.input); contexts.push(input.context); return { ok: true, value: { saved: (input.input as { value: number }).value } }; } };
    const services: OwnerServices & OmFeatureServices = { approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, confirmations, safety: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }), campaigns: createMemoryCampaignRepo({}) };
    const tools = createOmTools({ clock, observer, confirmations, watch, testSelfApproval: testSpendBudget !== undefined,
        authorize: input => (active || input.context.principal.kind === 'owner') && input.context.scope.workspaceId === owner.scope.workspaceId && input.context.scope.ownerId === owner.scope.ownerId
            ? { ok: true, value: undefined } : { ok: false, error: { code: 'expired', message: 'Fixture revoked', retryable: false } },
        async definitions() { return { ok: true, value: enabled ? [{ ...definition, revision }] : [] }; } });
    services.tools = tools;
    const grant = { protocolVersion: 1 as const, grantId: 'grant', agentInstanceId: 'instance', scope: owner.scope,
        runId: 'run', conversationId: 'chat', capabilities: ['context', 'events', 'model', 'tools'], expiresAt: 301000, revoked: false, authenticationEpoch: 1000 };
    const grants = { async verify() { return { ok: true as const, value: grant }; } };
    const call: ToolCall = { name: definition.name, input: { value: 7 }, operationId: 'operation' };
    async function answer(input: { choice?: ApprovalResponse['choice']; context?: CallContext } = {}) {
        const card = value({ result: await tools.card({ context: owner, operationId: call.operationId }) });
        if (!card) throw new Error('Expected pending card');
        return handleOwnerRequest({ context: input.context ?? owner, services, request: { method: 'POST', path: '/api/safety/approvals/' + card.cardId + '/answer',
            body: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: input.choice ?? 'allow' } } });
    }
    return { tools, call, services, grants, grant, effects, contexts, clock, ids, observer, answer, answers: audit.answers,
        setAuditFailure(input: { fail: boolean }) { auditFailure = input.fail; },
        advance() { now = 301001; }, async revoke() { active = false; await tools.cancel({ context: owner, runId: 'run' }); }, endRun() { active = false; },
        replace() { revision = '2'; }, remove() { enabled = false; }, definition };
}

it('bind rejects missing discovery or an absent account without a card', async () => {
    const f = fixture({});
    const discovery = vi.fn(async () => ({ ok: true as const, value: { accounts: [], hasMore: false } }));
    let enabled = false;
    const tool: OmToolDefinition = { ...f.definition, name: 'vendor_fixture_ads_accounts_discover',
        connectionOnly: true, effects: ['read'], policy: 'read', invoke: discovery };
    const repo = { ...createMemoryWorkspaceRepo({}), rememberConnection: vi.fn(async () => {}) };
    Object.assign(f.definition, bindAccountTool({ ...f, context: owner, repo, plugins: {
        async definitions() { return { ok: true, value: enabled ? [tool] : [] }; },
    } }));
    const call = { ...f.call, name: f.definition.name, input: { pluginId: 'fixture-ads', connectionId: 'connection', accountId: '123' } };
    const blocked = { ...call, operationId: 'no-discovery' };
    expect(await f.tools.dispatch({ context: owner, call: blocked })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await f.tools.operation({ context: owner, operationId: blocked.operationId })).toMatchObject({ ok: true, value: { status: 'failed' } });
    expect(await f.tools.card({ context: owner, operationId: blocked.operationId })).toEqual({ ok: true, value: null });
    enabled = true;
    const missing = { ...call, operationId: 'missing-account' };
    expect(await f.tools.dispatch({ context: owner, call: missing })).toMatchObject({ ok: false });
    expect(await f.tools.card({ context: owner, operationId: missing.operationId })).toEqual({ ok: true, value: null });
    expect(await f.tools.operation({ context: owner, operationId: missing.operationId })).toMatchObject({ ok: true, value: {
        status: 'failed', error: { message: 'Account was not returned by plugin discovery' },
    } });
    expect(discovery).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: expect.objectContaining({
        connectionId: 'connection', accountId: null, arguments: { accountId: '123' },
    }) }));
    expect(repo.rememberConnection).not.toHaveBeenCalled();
});

it('binds a discovered account from an authenticated agent run without a card', async () => {
    const f = fixture({});
    const context = { ...agent, scope: { ...agent.scope, workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } };
    const repo = { ...createMemoryWorkspaceRepo({ workspaces: [context.scope], connections: [{ scope: context.scope, connectionId: 'connection' }] }),
        rememberConnection: vi.fn(async () => {}) };
    const discovery: OmToolDefinition = { ...f.definition, name: 'vendor_fixture_ads_accounts_discover',
        connectionOnly: true, effects: ['read'], policy: 'read', invoke: async () => ({ ok: true, value: { accounts: [{ accountId: '123' }], hasMore: false } }) };
    const bind = bindAccountTool({ ...f, context, repo, plugins: { async definitions() { return { ok: true, value: [discovery] }; } } });
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: [bind] }; } });
    try {
        const call = { name: bind.name, operationId: 'bind-scoped-account', input: { pluginId: 'fixture-ads', connectionId: 'connection', accountId: '123' } };
        const ownerContext = { ...owner, scope: context.scope };
        expect(await tools.dispatch({ context, call })).toMatchObject({ ok: true, value: { status: 'completed', output: { externalAccountId: '123' } } });
        expect(await tools.card({ context: ownerContext, operationId: call.operationId })).toEqual({ ok: true, value: null });
        expect(await repo.find({ context: ownerContext, pluginId: call.input.pluginId, externalAccountId: call.input.accountId })).toMatchObject({ ok: true, value: { connectionId: 'connection' } });
        expect(await tools.dispatch({ context: agent, call: { ...call, operationId: 'different-scope' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(repo.rememberConnection).toHaveBeenCalledOnce();
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('saves the discovered manager account on the link and never one the caller sends', async () => {
    const f = fixture({});
    const context = { ...agent, scope: { ...agent.scope, workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } };
    const ownerContext = { ...owner, scope: context.scope };
    const repo = { ...createMemoryWorkspaceRepo({ workspaces: [context.scope], connections: [{ scope: context.scope, connectionId: 'connection' }] }),
        rememberConnection: vi.fn(async () => {}) };
    let listed: { accountId: string; loginAccountId?: string }[] = [{ accountId: '123', loginAccountId: '999' }, { accountId: '456' }];
    const discovery: OmToolDefinition = { ...f.definition, name: 'vendor_fixture_ads_accounts_discover', connectionOnly: true,
        effects: ['read'], policy: 'read', invoke: async () => ({ ok: true, value: { accounts: listed, hasMore: false } }) };
    const bind = bindAccountTool({ ...f, context, repo, plugins: { async definitions() { return { ok: true, value: [discovery] }; } } });
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: [bind] }; } });
    const link = ({ accountId, operationId }: { accountId: string; operationId: string }) => tools.dispatch({ context,
        call: { name: bind.name, operationId, input: { pluginId: 'fixture-ads', connectionId: 'connection', accountId } } });
    const stored = async ({ accountId }: { accountId: string }) =>
        value({ result: await repo.find({ context: ownerContext, pluginId: 'fixture-ads', externalAccountId: accountId }) });
    try {
        await link({ accountId: '123', operationId: 'client' });
        await link({ accountId: '456', operationId: 'direct' });
        expect(await stored({ accountId: '123' })).toMatchObject({ loginAccountId: '999' });
        expect(await stored({ accountId: '456' })).not.toHaveProperty('loginAccountId');
        expect(bind.parse({ input: { pluginId: 'fixture-ads', connectionId: 'connection', accountId: '456', loginAccountId: '999' } }).ok).toBe(false);
        const first = (await stored({ accountId: '123' }))!.id;
        listed = [{ accountId: '123' }];
        await link({ accountId: '123', operationId: 'now-direct' });
        expect(await stored({ accountId: '123' })).toMatchObject({ id: first });
        expect(await stored({ accountId: '123' })).not.toHaveProperty('loginAccountId');
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('lets the owner’s assistant stop sharing without a card and keeps others on the reviewed path', async () => {
    const f = fixture({});
    const revoke = vi.fn<NonNullable<OmFeatureServices['mediaSharing']>['revoke']>().mockResolvedValue({ ok: true, value: { revoked: true } });
    const sharing: NonNullable<OmFeatureServices['mediaSharing']> = { revoke, status: vi.fn(), prepare: vi.fn(), create: vi.fn(),
        guardPurge: vi.fn(), supports: () => true };
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, isScheduledRun: ({ runId }) => runId === 'scheduled', authorize: () => ({ ok: true, value: undefined }),
        definitions: input => buildOmToolDefinitions({ ...input, services: { ...f.services, mediaSharing: sharing } }) });
    try {
        const call = { name: 'media_share_revoke', operationId: 'remove-link', input: { mediaId: 'media', provider: 'sharing-provider' } };
        const scheduled: CallContext = { ...agent, runId: 'scheduled', principal: { ...agent.principal, kind: 'agent', agentInstanceId: 'fixture', runId: 'scheduled' } };
        expect(await tools.dispatch({ context: scheduled, call })).toMatchObject({ ok: true, value: { status: 'pending' } });
        const card = value({ result: await tools.card({ context: owner, operationId: call.operationId }) })!;
        expect(card).toMatchObject({ allowedChoices: ['allow', 'cancel'], arguments: { tool: call.name, input: call.input } });
        expect(revoke).not.toHaveBeenCalled();
        const direct = { ...call, operationId: 'remove-own-link' };
        expect(await tools.dispatch({ context: agent, call: direct })).toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await tools.card({ context: owner, operationId: direct.operationId })).toEqual({ ok: true, value: null });
        expect(revoke).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(call.input));
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('exposes tracking setup/readiness as schema-bound read tools through owner HTTP', async () => {
    const f = fixture({});
    const source = 'fixture installer text';
    const tracking: NonNullable<OmFeatureServices['tracking']> = {
        snippet: vi.fn(async () => ({ ok: true as const, value: { source, campaignUrlTemplates: [], consentBanner: { head: '', body: '' } } })),
        readiness: vi.fn(async () => ({ ok: true as const, value: { status: 'missing' as const, heartbeatAt: null, fallbackUrl: null, publishedForms: [], testUrl: null } })),
    };
    const services = { ...f.services, tracking };
    const definitions = value({ result: await buildOmToolDefinitions({ context: owner, services }) });
    const tools = createOmTools({ ...f, confirmations: services.confirmations, authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: definitions }; } });
    services.tools = tools;
    try {
        const snippet = definitions.find(tool => tool.name === 'om_web_events_snippet')!;
        expect(snippet.policy).toBe('read');
        expect(snippet.effects).toEqual(['read']);
        expect(snippet.parse({ input: {} }).ok).toBe(false);
        expect(snippet.parse({ input: { destinationUrl: 'https://site.example', connection: { connectionId: 'caller' } } }).ok).toBe(false);
        expect(snippet.parse({ input: { destinationUrl: 'https://site.example', campaignKeys: Array(3).fill({ pluginId: 'fixture', accountId: 'a', vendorCampaignId: 'c' }) } }).ok).toBe(false);
        const response = await handleOwnerRequest({ context: owner, services, request: { method: 'POST', path: '/api/tools/call',
            body: { name: snippet.name, input: { destinationUrl: 'https://site.example' }, operationId: 'tracking-http' } } });
        expect(response).toMatchObject({ status: 200, body: { ok: true, value: { status: 'completed', output: { source, campaignUrlTemplates: [] } } } });
        expect(await tools.dispatch({ context: owner, call: { name: 'om_tracking_readiness', input: { destinationUrl: 'https://site.example', fallbackSlug: 'lead' }, operationId: 'tracking-readiness' } }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { status: 'missing', heartbeatAt: null, fallbackUrl: null, publishedForms: [], testUrl: null } } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it.each([
    { action: 'delete', classification: 'destructive' },
    // Jini's card does not say whether a personal tool spends, so it takes the strictest approver rule.
    { action: 'personal_tool', classification: 'spend' },
] as const)('shows its own card for a CLI $action and reports approval only once the owner allows it', async ({ action, classification }) => {
    const f = fixture({});
    const definitions = (input: Parameters<Parameters<typeof createOmTools>[0]['definitions']>[0]) =>
        buildOmToolDefinitions({ ...input, services: f.services });
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }), definitions });
    f.services.tools = tools;
    const input = { action, title: 'Delete from this computer?', description: 'The agent wants to delete what is listed below.',
        warning: 'This cannot be undone.', details: [{ label: 'File', value: '/work/draft.txt' }] };
    try {
        const listed = value({ result: await definitions({ context: agent }) });
        expect(listed.map(tool => tool.name)).not.toContain('om_agent_action_approval');
        for (const [operationId, choice, status] of [['first', 'cancel', 'cancelled'], ['second', 'allow', 'completed']] as const) {
            expect(await tools.dispatch({ context: agent, call: { name: 'om_agent_action_approval', input, operationId } }))
                .toMatchObject({ ok: true, value: { status: 'pending', operationId } });
            const card = value({ result: await tools.card({ context: owner, operationId }) })!;
            expect(card).toMatchObject({ classification, reviewTitle: input.title, allowedChoices: ['allow', 'cancel'],
                arguments: { tool: 'om_agent_action_approval', input } });
            value({ result: await tools.answer({ context: owner, approver: f.services.approver!,
                response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice } }) });
            await vi.waitFor(async () => expect(await tools.operation({ context: agent, operationId }))
                .toMatchObject({ ok: true, value: { status } }));
        }
        expect(await tools.operation({ context: agent, operationId: 'second' }))
            .toMatchObject({ ok: true, value: { output: { status: 'approved' } } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('discovers the three experiment calculators as read tools and sizes through dispatch without a card', async () => {
    const f = fixture({});
    const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: f.services }) });
    const names = ['om_measure_experiment_sample_size', 'om_measure_experiment_readout', 'om_measure_creative_fatigue'];
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }),
        definitions: input => buildOmToolDefinitions({ ...input, services: f.services }) });
    try {
        expect(definitions.filter(tool => names.includes(tool.name)).map(tool => ({ name: tool.name, policy: tool.policy, effects: tool.effects })))
            .toEqual(names.map(name => ({ name, policy: 'read', effects: ['read'] })));
        expect(await tools.dispatch({ context: agent, call: { name: names[0], input: { baseline: 0.1, absoluteLift: 0.02 }, operationId: 'experiment-size' } }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { status: 'sized', sampleSizePerArm: 3841 } } });
        expect(await tools.card({ context: owner, operationId: 'experiment-size' })).toEqual({ ok: true, value: null });
        expect(f.answers).toEqual([]);
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('owner list tools match HTTP campaign rows and pending cards', async () => {
    const f = fixture({});
    try {
        const saved = value({ result: await f.services.campaigns.save({ context: owner, draft: {
            operationId: 'campaign', connectionId: 'connection', accountId: 'account', name: 'Local campaign', objective: 'signups',
            creativeIds: ['creative'], creativeDigest: 'c'.repeat(64), placements: ['search'],
        } }) });
        expect(await f.tools.dispatch({ context: agent, call: f.call })).toMatchObject({ value: { status: 'pending' } });
        const card = value({ result: await f.tools.card({ context: owner, operationId: f.call.operationId }) })!;
        const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: f.services }) });
        for (const [name, path, items] of [
            ['om_campaigns_list', '/api/campaigns', [{ id: saved.campaignId, title: 'Local campaign', detail: 'signups', status: 'unknown' }]],
            ['om_approvals_list', '/api/safety/approvals', [{ cardId: card.cardId }]],
        ] as const) {
            const output = value({ result: await definitions.find(tool => tool.name === name)!.invoke({ context: agent, input: { limit: 1 } }) });
            const http = await handleOwnerRequest({ context: owner, services: f.services, request: { method: 'GET', path, query: { limit: '1' } } });
            expect(http.status).toBe(200);
            expect(http.body).toEqual({ ok: true, value: output });
            expect(output).toMatchObject({ items, cursor: null });
        }
    } finally { await f.tools.dispose({}); }
});

it('approval audit failure prevents tool continuation and preserves a pending card for retry', async () => {
    const f = fixture({});
    try {
        expect(await f.tools.dispatch({ context: agent, call: f.call })).toMatchObject({ ok: true, value: { status: 'pending' } });
        f.setAuditFailure({ fail: true });
        expect(await f.answer()).toMatchObject({ status: 503, body: { ok: false, error: { code: 'unavailable' } } });
        expect(f.effects).toEqual([]);
        expect(f.answers).toEqual([]);
        expect(await f.tools.operation({ context: owner, operationId: f.call.operationId })).toMatchObject({ ok: true, value: { status: 'pending' } });
        f.setAuditFailure({ fail: false });
        expect((await f.answer()).status).toBe(200);
        expect(f.effects).toEqual([{ value: 7 }]);
        expect(f.answers).toHaveLength(1);
    } finally { await f.tools.dispose({}); }
});

it('tool continuation uses the same response and identity snapshot as the pending audit', async () => {
    const f = fixture({});
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const evidence: unknown[] = [];
    const confirmations = createMemoryConfirmationExchange({ ...f, async recordAnswer(input) {
        evidence.push(structuredClone(input.answer)); entered.resolve(); await release.promise;
        return { ok: true, value: undefined };
    } });
    const tools = createOmTools({ ...f, confirmations, definitions: async () => ({ ok: true, value: [f.definition] }), authorize: () => ({ ok: true, value: undefined }) });
    try {
        value({ result: await tools.dispatch({ context: agent, call: f.call }) });
        const card = value({ result: await tools.card({ context: owner, operationId: f.call.operationId }) })!;
        const response: ApprovalResponse = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
        const approver = { kind: 'local_token' as const, ownerId: owner.scope.ownerId, deviceId: 'device', tokenId: 'reference' };
        const expected = structuredClone({ response, approver, answeredAt: 1000 });
        const answering = tools.answer({ context: owner, response, approver });
        await entered.promise;
        response.choice = 'cancel'; approver.ownerId = 'mutated';
        release.resolve();
        expect(await answering).toEqual({ ok: true, value: undefined });
        expect(evidence).toEqual([expected]);
        expect(f.effects).toEqual([{ value: 7 }]);
    } finally { release.resolve(); await tools.dispose({}); await f.tools.dispose({}); }
});

/** Existing SQLite history and public media doubles behind the production catalog/dispatcher. */
async function at1Fixture(required: { cliInventory?: import('../src/cli-runtimes.js').CliInventoryReader; timeZone?: string } = {}) {
    const f = fixture({});
    const native = new Database(':memory:');
    for (const file of ['0001_assistant.sql', '0005_chat_backend.sql', '0006_alerts.sql',
        '0008_chat_store_compatibility.sql', '0009_assistant_run_retention.sql', '0014_assistant_event_log.sql', '0020_chat_history.sql', '0027_chat_usage.sql']) {
        native.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    }
    const database = bindServerDatabase({ native, context: owner, observer: f.observer });
    const kernel = database.kernel as unknown as KyselyKernel<AssistantDatabase>;
    const eventReads = bindAssistantEventReads({ kernel });
    const conversations = createConversations({ eventReads, ...f, ...required, kernel: database.kernel, db: { query: input => database.unit.transaction({ work: ({ session }) => session.query(input) }) },
        stores: ({ scope }) => createSqliteChatStore({ kernel, scope, clock: { nowMs: () => 1000 } }), integrations: addonFixture().integrations });
    const eventLog = await createKernelSqliteEventLog({ kernel, clock: { nowMs: f.clock.now } },
        { schemaSetup: 'host', maxEntriesPerRun: assistantEventLimit });
    const workspaceClock = { timeZone: required.timeZone ?? 'UTC', clock: { nowMs: () => f.clock.now() } };
    const persistence = createAssistantRuns({ ...f, workspaceClock, kernel, eventLog, eventReads, conversations, media: { readImage: async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'unused', retryable: false } }) },
        durable: createDurableRunStore({ kernel, isDaemonRunId: () => true }), ledger: createChatRunLedger({ kernel, isDaemonRunId: () => true }) });
    const dependencies = createMemoryJiniDependencies(f);
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQx8AAAAASUVORK5CYII=', 'base64');
    const sourceUrl = 'https://fixture.example.test/image.png';
    const images = [bytes, Buffer.concat([bytes, Buffer.of(1)]), Buffer.concat([bytes, Buffer.of(2)])];
    const imageFixtures = images.map((content, index) => ({ sourceUrl: index === 0 ? sourceUrl : `${sourceUrl}?fixture=${index}`,
        bytes: content, image: { width: 1, height: 1, frames: 1 } }));
    const repo = createMemoryMediaRepo({ scope: owner.scope });
    const media = createMediaLibrary({ ...f, repo, media: createMemoryJiniMedia({ scope: owner.scope, dependencies }),
        audit: createMemoryMediaAudit({ scope: owner.scope }),
        importer: createMemoryGuardedAssetImport({ scope: owner.scope, dependencies, fixtures: imageFixtures }),
        transforms: createMemoryImageTransform({ scope: owner.scope, dependencies }) });
    const services: OwnerServices & OmFeatureServices = { ...f.services, conversations, media,
        async handleChartRequest() { return { status: 200, body: { ok: true, value: { providers: [] } } }; } };
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, authorize: input => input.context.scope.workspaceId === owner.scope.workspaceId && input.context.scope.ownerId === owner.scope.ownerId
            ? { ok: true, value: undefined } : { ok: false, error: { code: 'forbidden', message: 'Outside fixture scope', retryable: false } },
        // The chart-provider inventory is an injected dependency; without it the tool fails closed as unavailable.
        definitions: input => buildOmToolDefinitions({ ...input, workspaceClock, services, chartProviders: async () => ({ ok: true, value: { providers: [] } }) }) });
    const provenance = { operationId: 'import', source: 'upload', prompt: null, model: null, seed: null, cost: null, vendorTerms: null,
        rights: { evidenceId: 'rights', license: 'owned', permittedUses: ['advertising'] } };
    const request = { sourceUrl, operationId: 'import', expectedDigest: createHash('sha256').update(bytes).digest('hex'), provenance };
    const call = (input: { name: string; input: ToolCall['input']; operationId?: string; context?: CallContext }) => tools.dispatch({ context: input.context ?? agent,
        call: { name: input.name, input: input.input, operationId: input.operationId ?? input.name } });
    /** Return the operation, answering a card only for effects that require one. */
    async function approve(input: { name: string; input: ToolCall['input']; context?: CallContext; operationId?: string; choice?: 'allow' | 'cancel' }) {
        await call(input);
        const operationId = input.operationId ?? input.name;
        const card = value({ result: await tools.card({ context: owner, operationId }) });
        if (!card) return value({ result: await tools.operation({ context: owner, operationId }) });
        expect(card.arguments).toMatchObject({ tool: input.name, input: input.input });
        const answered = await tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: input.choice ?? 'allow' } });
        if (!answered.ok) return value({ result: await tools.operation({ context: owner, operationId }) });
        return vi.waitFor(async () => {
            const state = value({ result: await tools.operation({ context: owner, operationId }) });
            expect(state.status).not.toBe('pending');
            return state;
        });
    }
    return { ...f, services, tools, conversations, persistence, native, repo, request, imageFixtures, call, approve, database, dependencies, async close() { await tools.dispose({}); await f.tools.dispose({}); native.close(); } };
}

it('freezes the injected workspace time at run start and reports the same clock through the workspace tool', async () => {
    const f = await at1Fixture({ timeZone: 'America/Los_Angeles' });
    const nowIso = '2026-12-21T06:30:00.000Z';
    const workspaceTime = { nowIso, nowEpochMs: Date.parse(nowIso), timeZone: 'America/Los_Angeles',
        localDate: '2026-12-20', localWeekday: 'Sunday' };
    const clock = vi.spyOn(f.clock, 'now').mockReturnValue(workspaceTime.nowEpochMs);
    try {
        await f.persistence.start({ context: owner, prompt: 'Remind me tomorrow at 8am to check the results',
            async launch(input) { return { ok: true, value: { ...input, status: 'pending' } }; } });
        const accepted = f.native.prepare('SELECT settings_json FROM om_assistant_runs').get() as { settings_json: string };
        expect.soft(JSON.parse(accepted.settings_json)).toMatchObject({ workspaceTime });
        expect(await f.call({ name: 'om_workspace_current', input: {} }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { ...owner.scope, ...workspaceTime } } });
        clock.mockReturnValue(workspaceTime.nowEpochMs + 7_200_000);
        expect(await f.call({ name: 'om_workspace_current', operationId: 'later', input: {} }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { localDate: '2026-12-21', localWeekday: 'Monday' } } });
        expect(f.native.prepare('SELECT settings_json FROM om_assistant_runs').get()).toEqual(accepted);
    } finally { await f.close(); }
});

it('exposes live helper status and audits one restart from the signed-in owner', async () => {
    const f = await at1Fixture();
    const audit = createAuditService({ ...f, repo: createMemoryAuditRepo(f), redactor: createMemoryAuditRedactor({}) });
    let running = false;
    const restart = vi.fn(async () => {
        running = true;
        return { ok: true as const, value: { state: 'running' as const } };
    });
    const { services } = f;
    services.tools = f.tools;
    services.audit = audit;
    services.assistantHelper = { state: () => running ? 'running' : 'stopped', restart };
    const call = { name: 'om_assistant_helper_restart', input: {}, operationId: 'helper-restart' };
    const operate = ({ authenticatedOwner }: { authenticatedOwner: boolean }) => handleOwnerRequest({ context: owner, services, authenticatedOwner,
        request: { method: 'POST', path: '/api/tools/call', body: call } });
    const status = () => handleOwnerRequest({ context: owner, services, request: { method: 'GET', path: '/api/assistant/helper' } });
    try {
        expect(await status()).toMatchObject({ status: 200, headers: { 'cache-control': 'private, no-store' }, body: { value: { state: 'stopped' } } });
        expect(await operate({ authenticatedOwner: false })).toMatchObject({ status: 403 });
        expect(await f.tools.dispatch({ context: agent, call })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(restart).not.toHaveBeenCalled();
        const finished = { status: 200, body: { value: { status: 'completed', output: { state: 'running' } } } };
        expect(await operate({ authenticatedOwner: true })).toMatchObject(finished);
        expect(await operate({ authenticatedOwner: true })).toMatchObject(finished);
        expect(await status()).toMatchObject({ status: 200, body: { value: { state: 'running' } } });
        expect(restart).toHaveBeenCalledOnce();
        const entries = value({ result: await audit.list({ context: owner, query: { limit: 10, operationId: call.operationId } }) });
        expect(entries.items).toMatchObject([{ kind: 'dispatch', operationId: call.operationId, argumentsDigest: expect.stringMatching(/^[a-f0-9]{64}$/), references: [] }]);
    } finally { await f.close(); }
});

it('refreshes detected runtimes only for the exact boolean request through catalog dispatch', async () => {
    const cliInventory = vi.fn(async (_input: { refresh?: boolean; providerEnv?: Record<string, string[]> }) => ({ ok: true as const, value: { runtimes: [], launches: [] } }));
    const f = await at1Fixture({ cliInventory });
    try {
        const name = 'om_assistant_settings_get';
        expect(value({ result: await f.tools.describe({ context: agent, name }) }).description).toContain('refresh: true');
        for (const refresh of [undefined, false, true])
            expect(await f.call({ name, input: refresh === undefined ? {} : { refresh }, operationId: `settings-${refresh}` })).toMatchObject({ ok: true, value: { status: 'completed', output: { ready: true } } });
        for (const refresh of [null, 'true', 1])
            expect(await f.call({ name, input: { refresh }, operationId: 'invalid-' + String(refresh) })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(cliInventory.mock.calls).toEqual([[{ refresh: undefined, providerEnv: {} }], [{ refresh: false, providerEnv: {} }], [{ refresh: true, providerEnv: {} }]]);
    } finally { await f.close(); }
});

it('saves an owner default without a card, preserves an existing choice, and applies an assistant preference directly', async () => {
    const f = await at1Fixture();
    const settings = { mode: 'sandbox', model: 'initial', connectionId: null } as const;
    const changed = { ...settings, model: 'manual' };
    const write = (input: { body: typeof changed; ifUnset?: boolean }) => handleOwnerRequest({ context: owner, services: f.services,
        request: { method: 'POST', path: '/api/assistant/settings', body: input.body, query: input.ifUnset ? { ifUnset: 'true' } : {} } });
    try {
        const name = 'om_assistant_settings_set';
        const saveDefault = ({ operationId }: { operationId: string }) => f.call({ context: owner, name, operationId, input: { ...settings, ifUnset: true } });
        expect(await saveDefault({ operationId: 'first-default' })).toMatchObject({ value: { status: 'completed', output: { settings } } });
        expect(await write({ body: { ...settings }, ifUnset: true })).toMatchObject({ status: 200, body: { value: { settings } } });
        expect(await write({ body: changed })).toMatchObject({ status: 200, body: { value: { settings: changed } } });
        expect(await saveDefault({ operationId: 'late-default' })).toMatchObject({ value: { status: 'completed', output: { settings: changed } } });
        expect(await write({ body: { ...settings }, ifUnset: true })).toMatchObject({ status: 200, body: { value: { settings: changed } } });
        expect(await f.call({ name, input: settings })).toMatchObject({ value: { status: 'completed', output: { settings } } });
        expect(await f.tools.card({ context: owner, operationId: name })).toEqual({ ok: true, value: null });
        expect(await f.services.confirmations.list({ context: owner, query: { limit: 10 } })).toMatchObject({ value: { items: [] } });
    } finally { await f.close(); }
});

it('returns the saved selection when the runtime inventory exceeds the tool receipt limit', async () => {
    const f = await at1Fixture();
    const settings = { mode: 'sandbox', model: 'initial', connectionId: null } as const;
    const models = Array.from({ length: 64 }, (_, index) => ({ id: `model-${index}`, label: 'm'.repeat(80) }));
    const runtimes = Array.from({ length: 16 }, (_, index) => ({ id: `runtime-${index}`, name: `Runtime ${index}`,
        available: true, authStatus: 'ok' as const, models, reasoningOptions: [] }));
    const setSettings = f.conversations.setSettings;
    vi.spyOn(f.conversations, 'setSettings').mockImplementationOnce(async input => {
        const saved = await setSettings(input);
        return saved.ok ? { ok: true, value: { ...saved.value, runtimes } } : saved;
    });
    try {
        expect(await f.call({ context: owner, name: 'om_assistant_settings_set', input: settings })).toEqual({
            ok: true, value: { status: 'completed', output: { settings, ready: true, status: 'sandbox' } },
        });
    } finally { await f.close(); }
});

it('returns scoped conversation navigation without a card and preserves the standalone create receipt', async () => {
    const f = await at1Fixture();
    try {
        const name = 'om_conversations_open';
        const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: f.services }) });
        expect(definitions.find(tool => tool.name === name)).toMatchObject({ policy: 'write', sideEffects: 'local', description: expect.stringContaining('turn end') });
        const created = await f.approve({ name: 'om_conversations_create', input: {} });
        const { conversationId } = value({ result: await f.conversations.list({ context: owner, query: { limit: 10 } }) }).items[0];
        const output = { navigation: { kind: 'open-conversation', conversationId } };
        expect(created).toMatchObject({ status: 'completed', output: { conversationId, title: 'New chat', ...output } });
        expect(await f.approve({ name, input: { conversationId } })).toMatchObject({ status: 'completed', output });
        expect(await f.tools.card({ context: owner, operationId: name })).toEqual({ ok: true, value: null });
        expect(await f.approve({ name, input: { conversationId: 'missing' }, operationId: 'missing-open' })).toMatchObject({ error: { code: 'forbidden' } });
        const standalone = await f.approve({ name: 'om_conversations_create', input: {}, operationId: 'standalone-create', context: owner });
        expect(standalone).toMatchObject({ status: 'completed', output: { title: 'New chat' } });
        expect(standalone).not.toHaveProperty('output.navigation');
    } finally { await f.close(); }
});

it('routes all ten AT1 capabilities through their existing service results', async () => {
    const f = await at1Fixture(); const cancelRun = vi.fn(async ({ runId }: { runId: string }) => ({ ok: true as const, value: { runId, status: 'cancelled' as const } }));
    f.services.runs = { async start() { throw new Error('Recursive run creation'); }, cancel: cancelRun,
        async events({ runId }) { return { ok: true, value: { runId, status: 'completed', events: [] } }; } };
    try {
        expect(await f.call({ name: 'om_conversations_list', input: { limit: 10 } })).toMatchObject({ value: { status: 'completed', output: { items: [] } } });
        expect((await f.conversations.list({ context: owner, query: { limit: 10 } })).ok).toBe(true);
        expect(await f.approve({ name: 'om_conversations_create', input: {} })).toMatchObject({ status: 'completed', output: { title: 'New chat' } });
        const conversation = value({ result: await f.conversations.list({ context: owner, query: { limit: 10 } }) }).items[0];
        expect(await f.call({ name: 'om_conversations_get', input: { id: conversation.conversationId, limit: 1 } })).toMatchObject({ value: { output: { conversation, messages: [] } } });
        expect(await f.call({ name: 'om_runs_events', input: { runId: 'other', after: 0 } })).toMatchObject({ value: { output: { runId: 'other', events: [] } } });
        expect(await f.call({ name: 'om_chart_providers_list', input: {} })).toMatchObject({ value: { output: { providers: [] } } });
        expect(await f.call({ name: 'om_media_list', input: { limit: 5 } })).toMatchObject({ value: { output: { items: [], cursor: null } } });
        expect(value({ result: await f.tools.describe({ context: agent, name: 'om_media_import' }) }).inputSchema).toMatchObject({ additionalProperties: false, properties: { request: { additionalProperties: false, properties: { sourceUrl: { maxLength: 2048 }, provenance: { additionalProperties: false } } } } });
        expect(await f.approve({ name: 'om_media_import', input: { request: f.request } })).toMatchObject({ status: 'completed', output: { provenance: f.request.provenance } });
        const assets = value({ result: await f.services.media!.list({ context: owner, query: { limit: 5 } }) });
        expect(assets.items).toHaveLength(1);
        const assetId = assets.items[0].record.id;
        expect(await f.approve({ name: 'om_media_crop', input: { request: { assetId, placement: 'ad-square', presetVersion: 1 } } })).toMatchObject({ status: 'completed', output: { assetId } });
        expect(await f.approve({ name: 'om_media_record_provenance', input: { link: { provenance: f.request.provenance, assetId } } })).toMatchObject({ status: 'completed', output: { recorded: true, operationId: 'import' } });
        // The import already linked this operation to the asset, so recording the identical link is idempotent: one link, no duplicate root row.
        expect(value({ result: await f.repo.evidence({ context: owner, operationId: 'import' }) }).provenance).toHaveLength(1);
        expect(cancelRun).not.toHaveBeenCalled();
        const ownerStop = await handleOwnerRequest({ context: owner, services: { ...f.services, tools: f.tools }, request: {
            method: 'POST', path: '/api/tools/call', body: { name: 'om_runs_cancel', input: { runId: 'owned-run' }, operationId: 'owner-stop' },
        } });
        expect(ownerStop).toMatchObject({ status: 200, body: { ok: true, value: { status: 'completed', output: { runId: 'owned-run', status: 'cancelled' } } } });
        expect(await f.tools.card({ context: owner, operationId: 'owner-stop' })).toEqual({ ok: true, value: null });
        expect(cancelRun).toHaveBeenCalledExactlyOnceWith({ context: owner, runId: 'owned-run' });
        const assistantStop = { name: 'om_runs_cancel', input: { runId: 'other' } };
        expect(await f.call(assistantStop)).toMatchObject({ ok: true, value: { status: 'completed', output: { runId: 'other', status: 'cancelled' } } });
        expect(cancelRun).toHaveBeenCalledTimes(2);
        expect(cancelRun).toHaveBeenCalledWith({ context: agent, runId: 'other' });
        expect(await f.call({ name: 'om_media_import', operationId: 'import-replay', input: { request: f.request } })).toMatchObject({ value: { status: 'completed' } });
    } finally { await f.close(); }
});

it('rejects foreign history, malformed media inputs and oversized history without exposing it', async () => {
    const f = await at1Fixture();
    const importAsset = vi.fn(f.services.media!.importAsset); f.services.media!.importAsset = importAsset;
    try {
        const conversation = value({ result: await f.conversations.create({ context: owner }) });
        const foreign = { ...agent, scope: { ...owner.scope, workspaceId: 'foreign' } };
        expect(await f.call({ context: foreign, name: 'om_conversations_get', input: { id: conversation.conversationId, limit: 1 } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await f.call({ name: 'om_media_import', input: { request: { ...f.request, sourceUrl: 'invalid' } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await f.call({ name: 'om_media_import', input: { request: { ...f.request, operationId: 'different' } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(importAsset).not.toHaveBeenCalled();
        expect(await f.call({ name: 'om_runs_events', input: { runId: 'run', after: -1 } })).toMatchObject({ ok: false });
        await f.conversations.store({ context: owner }).appendMessage({ conversationId: conversation.conversationId, message: { id: 'large', role: 'user', content: 'x'.repeat(65000), createdAt: 1000 } });
        expect(await f.call({ name: 'om_conversations_get', input: { id: conversation.conversationId, limit: 1 } })).toMatchObject({ ok: false });
        expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { await f.close(); }
});

it('bounds event prefixes without skipping oversized events', async () => {
    const f = await at1Fixture();
    const events = Array.from({ length: 3 }, (_, index) => ({ protocolVersion: 1 as const, eventId: 'event-' + index, runId: 'run', sequence: index + 1,
        kind: 'delta' as const, correlationId: 'correlation', traceId: 'trace', payload: { text: 'x'.repeat(30000) } }));
    f.services.runs = { async start() { throw new Error('Recursive run creation'); }, async cancel() { throw new Error('Read fixture'); },
        async events({ after }) { return { ok: true, value: { runId: 'run', status: 'completed', events: events.filter(event => event.sequence > after) } }; } };
    try {
        const result = await f.call({ name: 'om_runs_events', input: { runId: 'run', after: 0 } });
        expect(result).toMatchObject({ value: { output: { status: 'running', events: [events[0]] } } });
        expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(65536);
        expect(await f.call({ name: 'om_runs_events', operationId: 'next', input: { runId: 'run', after: 1 } })).toMatchObject({ value: { output: { events: [events[1]] } } });
        events[0].payload.text = 'x'.repeat(61000);
        expect(await f.call({ name: 'om_runs_events', operationId: 'oversized', input: { runId: 'run', after: 0 } })).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    } finally { await f.close(); }
});

it('binds owner authority to a live signed-in chat and revokes it on self-cancellation', async () => {
    const f = await at1Fixture(); let accepted: import('@open-marketing/contracts').StartRunRequest | undefined;
    vi.spyOn(f.conversations, 'runConfiguration').mockResolvedValue({ ok: true, value: {
        settings: { mode: 'model', provider: 'anthropic', model: 'fixture-model', connectionId: 'fixture-key' }, protocol: 'anthropic',
    } });
    const local = createLocalAgent({ ...f, persistence: f.persistence, randomToken: () => 'fixture-token'.padEnd(64, 'x'),
        onRevoked: input => f.tools.cancel(input), effects: {
            async launch() { return { ok: true, value: { origin: 'http://127.0.0.1:31000', pid: 1, async stop() { return { ok: true, value: undefined }; } } }; },
            runtime: { ids: f.ids, env: {}, deadline: { create: () => ({ signal: new AbortController().signal, dispose() {} }) },
                async fetch(url, options) {
                    const path = new URL(String(url)).pathname;
                    if (path.endsWith('/health')) return Response.json({ ok: true, value: { protocolVersion: 1, ready: true, runtime: 'available' } });
                    if (path.endsWith('/cancel')) return Response.json({ ok: true, value: { runId: path.split('/')[4], status: 'cancelled' } });
                    accepted = JSON.parse(String(options?.body)) as typeof accepted;
                    return Response.json({ ok: true, value: { runId: accepted!.runId, status: 'pending' } });
                } },
        } });
    f.services.runs = local.owner;
    try {
        value({ result: await local.start({ serverUrl: 'http://127.0.0.1:32000' }) });
        const screen = { page: 'media-library', activeTab: 'library', selection: { kind: 'lightbox', id: 'asset-1' } } as const;
        for (const options of [{ authenticatedOwner: false }, { authenticatedOwner: true, automation: true }]) {
            value({ result: await local.owner.start({ context: owner, prompt: 'Show my retained connector approvals' }, options) });
            expect(local.authorize({ context: accepted!.context })).toMatchObject({ ok: true });
            expect(local.isAuthenticatedOwnerRun({ context: accepted!.context })).toBe(false);
            value({ result: await local.owner.cancel({ context: owner, runId: accepted!.runId }) });
        }
        const { runId, conversationId } = value({ result: await local.owner.start({ context: owner, prompt: 'Cancellation fixture' }, { frontendSessionId: 'studio', screen, authenticatedOwner: true }) });
        expect(accepted).toMatchObject({ screen, prompt: 'Cancellation fixture' });
        expect(local.isAuthenticatedOwnerRun({ context: accepted!.context })).toBe(true);
        expect(local.isAuthenticatedOwnerRun({ context: { ...accepted!.context, principal: { kind: 'service', serviceId: 'inbound' } } })).toBe(false);
        const conversation = value({ result: await f.conversations.read({ context: owner, conversationId: conversationId!, query: { limit: 10 } }) });
        expect(conversation.messages.filter(message => message.role === 'user').map(message => message.text)).toEqual(['Cancellation fixture']);
        const started = { protocolVersion: 1 as const, eventId: 'started', runId, sequence: 1, kind: 'started' as const,
            correlationId: owner.correlationId, traceId: owner.traceId, payload: {} };
        value({ result: await local.callbacks.record({ grant: accepted!.grant, event: started }) });
        expect(await f.call({ context: accepted!.context, name: 'om_runs_cancel', input: { runId } })).toMatchObject({ ok: false, error: { code: 'cancelled', retryable: false } });
        expect(local.isAuthenticatedOwnerRun({ context: accepted!.context })).toBe(false);
        const tail = value({ result: await f.persistence.events({ context: owner, runId, after: 1 }) });
        expect(tail).toMatchObject({ status: 'cancelled', events: [{ runId, sequence: 2, kind: 'cancelled', payload: {}, correlationId: owner.correlationId, traceId: owner.traceId }] });
        const stored = f.native.prepare('SELECT data AS event_json FROM jini_event_log_entries WHERE run_id=? AND cursor=2').get(runId) as { event_json: string };
        expect(JSON.parse(stored.event_json)).toEqual(tail.events[0]);
        expect(await f.persistence.record({ context: owner, event: { ...started, eventId: 'late', sequence: 3, kind: 'ended' } })).toMatchObject({ ok: false, error: { code: 'expired' } });
    } finally { await local.stop({}); await f.close(); }
});

it('reports a bad tool result as the tool’s fault, naming the field without its content', async () => {
    const f = fixture({});
    f.definition.effects = ['read']; f.definition.policy = 'read';
    const cases = [
        { field: 'result.slides[0].style', output: { title: 'Private launch plan', slides: [{ style: Number.NaN }] } },
        // A record key can be submitted data, so the path stops before it.
        { field: 'result.byContact', output: { byContact: { 'jane@example.com': 1n } } },
    ];
    try {
        for (const [index, { field, output }] of cases.entries()) {
            f.definition.invoke = async () => ({ ok: true, value: output });
            const message = toolResultInvalidDetail + field;
            expect(await f.tools.dispatch({ context: agent, call: { ...f.call, operationId: 'bad-result-' + index } }))
                .toEqual({ ok: false, error: { code: 'protocol_mismatch', message, retryable: false } });
            // Only listed text reaches the model.
            expect(toolFailureDetailSchema.safeParse(message).success).toBe(true);
        }
    } finally { await f.tools.dispose({}); }
});

it('reserves complete result envelope headroom at the 64-KiB output boundary', async () => {
    const f = fixture({});
    let output = '"'.repeat(32255); // Serialized payload is exactly 64,512 bytes, before wrappers.
    f.definition.effects = ['read']; f.definition.policy = 'read';
    f.definition.invoke = async () => ({ ok: true, value: output });
    try {
        expect(await f.tools.dispatch({ context: agent, call: f.call })).toEqual({ ok: true, value: { status: 'completed', output } });
        output += '"';
        expect(await f.tools.dispatch({ context: agent, call: { ...f.call, operationId: 'over-bound' } })).toMatchObject({ ok: false });
    } finally { await f.tools.dispose({}); }
});

it('binds durable canonical media, crop cache and evidence through all four catalog tools', async () => {
    const f = await at1Fixture(); const directory = await fs.mkdtemp(join(tmpdir(), 'om-at1-media-'));
    f.native.exec(readFileSync(new URL('../../../features/media-library/migrations/0001_media_evidence.sql', import.meta.url), 'utf8'));
    f.native.exec(readFileSync(new URL('../migrations/0004_media.sql', import.meta.url), 'utf8'));
    const database = bindServerDatabase({ native: f.native, context: owner, observer: f.observer });
    const db = { query: <Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) => database.unit.transaction({ work: ({ session }) => session.query<Row>(input) }) };
    const audit = createAuditService({ ...f, repo: createMemoryAuditRepo(f), redactor: createMemoryAuditRedactor({}) });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQx8AAAAASUVORK5CYII=', 'base64');
    const cropped = Buffer.from('fixture-codec-webp-output');
    const send = vi.fn(async () => ({ status: 200, headers: {}, bodyText: '', bodyBytes: bytes, finalUrl: f.request.sourceUrl }));
    const transform = vi.fn(async (_input: { bytes: Uint8Array; params: unknown }) => ({ bytes: cropped, contentType: 'image/webp' }));
    const nativeEffects = createCatalogMediaEffects({ stateRoot: directory, clock: f.clock });
    const effects = { ...nativeEffects, httpClient: { send }, outboundGuard: { send }, imageTransformer: { transform },
        // The injected fixture codec proves binding/geometry checks, not real pixel decoding.
        async decode(input: { bytes: Uint8Array }) { return Buffer.from(input.bytes).equals(cropped) ? { width: 1080, height: 1080, frames: 1 } : { width: 1, height: 1, frames: 1 }; } };
    const bind = () => bindCatalogMedia({ ...f, db, context: owner, audit, effects });
    f.services.media = bind();
    try {
        const definitions = value({ result: await buildOmToolDefinitions({ context: owner, services: f.services }) });
        expect(definitions).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'om_media_list', policy: 'read' }),
            expect.objectContaining({ name: 'om_media_import', policy: 'write' }),
            expect.objectContaining({ name: 'om_media_crop', policy: 'write' }),
            expect.objectContaining({ name: 'om_media_record_provenance', policy: 'write' }),
        ]));
        expect(await f.approve({ name: 'om_media_import', input: { request: f.request } })).toMatchObject({ status: 'completed', output: { provenance: f.request.provenance } });
        const asset = value({ result: await f.services.media.list({ context: owner, query: { limit: 5 } }) }).items[0];
        expect(asset.record).toMatchObject({ kind: 'media', originalFilename: 'image.png' });
        expect(JSON.parse((f.native.prepare("SELECT payload FROM server_media_record WHERE kind='media'").get() as { payload: string }).payload))
            .toMatchObject({ kind: 'media', originalFilename: 'image.png' });
        const request = { assetId: asset.record.id, placement: 'ad-square', presetVersion: 1 };
        expect(await f.approve({ name: 'om_media_crop', input: { request } })).toMatchObject({ status: 'completed', output: { assetId: asset.record.id } });
        expect(transform).toHaveBeenCalledWith({ bytes: expect.any(Uint8Array), params: { width: 1080, height: 1080, fit: 'cover', format: 'webp' } });
        expect(Buffer.from(transform.mock.calls[0][0].bytes)).toEqual(bytes);
        expect(await f.approve({ name: 'om_media_record_provenance', input: { link: { assetId: asset.record.id, provenance: f.request.provenance } } })).toMatchObject({ status: 'completed', output: { recorded: true } });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM server_media_record WHERE kind='media'").get()).toEqual({ count: 1 });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM om_media_evidence').get()).toEqual({ count: 3 });
        f.services.media = bindCatalogMedia({ ...f, db, context: owner, audit,
            effects: { ...effects, blobStore: createCatalogMediaEffects({ stateRoot: directory, clock: f.clock }).blobStore } });
        expect(await f.call({ name: 'om_media_list', input: { limit: 5 } })).toMatchObject({ value: { output: { items: [{ record: { id: asset.record.id, originalFilename: asset.record.originalFilename }, blob: { sha256: asset.blob.sha256 } }] } } });
        expect(await f.services.media.importAsset({ context: owner, request: f.request })).toMatchObject({ ok: true, value: { record: asset.record } });
        expect(await f.services.media.createCrop({ context: owner, request })).toMatchObject({ ok: true, value: { assetId: asset.record.id } });
        expect(send).toHaveBeenCalledTimes(1); expect(transform).toHaveBeenCalledTimes(1);
        expect(Buffer.from(await effects.blobStore.get({ storageKey: asset.blob.storageKey }))).toEqual(bytes);
        const foreign = { ...owner, scope: { ...owner.scope, workspaceId: 'foreign' } };
        expect(await f.services.media.list({ context: foreign, query: { limit: 5 } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        const definition = f.native.prepare("SELECT owner_id,workspace_id,record_key,payload FROM server_media_record WHERE kind='transform'").get() as { owner_id: string; workspace_id: string; record_key: string; payload: string };
        expect(() => f.native.prepare("UPDATE server_media_record SET payload=? WHERE kind='transform'").run(definition.payload)).toThrow();
        expect(() => f.native.prepare("DELETE FROM server_media_record WHERE kind='transform'").run()).toThrow();
    } finally { await f.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

it('media rejects invalid URLs before approval and reports definite import refusals', async () => {
    const f = await at1Fixture(); const directory = await fs.mkdtemp(join(tmpdir(), 'om-at1-guard-'));
    f.native.exec(readFileSync(new URL('../../../features/media-library/migrations/0001_media_evidence.sql', import.meta.url), 'utf8'));
    f.native.exec(readFileSync(new URL('../migrations/0004_media.sql', import.meta.url), 'utf8'));
    const database = bindServerDatabase({ native: f.native, context: owner, observer: f.observer });
    const db = { query: <Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) => database.unit.transaction({ work: ({ session }) => session.query<Row>(input) }) };
    const audit = createAuditService({ ...f, repo: createMemoryAuditRepo(f), redactor: createMemoryAuditRedactor({}) });
    f.services.media = bindCatalogMedia({ ...f, db, context: owner, audit, effects: createCatalogMediaEffects({ stateRoot: directory, clock: f.clock }) });
    try {
        for (const sourceUrl of ['invalid', 'http://example.com/image.png', 'https://user:secret@example.com/image.png']) {
            expect(await f.call({ name: 'om_media_import', input: { request: { ...f.request, sourceUrl } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
            expect(await f.call({ name: 'media_import_from_url', input: { url: sourceUrl, operationId: f.request.operationId, provenance: f.request.provenance } }))
                .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        }
        expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
        expect(await f.approve({ name: 'om_media_import', input: { request: { ...f.request, sourceUrl: 'https://127.0.0.1/image.png' } } }))
            .toMatchObject({ status: 'failed', error: { code: 'forbidden', message: 'Image source blocked by outbound policy', retryable: false } });
        expect(await f.services.media.list({ context: owner, query: { limit: 5 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM server_media_record').get()).toEqual({ count: 0 });
        expect(await fs.readdir(directory)).toEqual([]);
    } finally { await f.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

it('keeps an unverified media storage or post-publication failure uncertain', async () => {
    const f = await at1Fixture();
    const media = f.services.media!;
    try {
        const ingest = media.importAsset;
        media.importAsset = async () => ({ ok: false, error: { code: 'limit_exceeded', message: 'Storage limit reached', retryable: false } });
        expect(await f.approve({ name: 'om_media_import', input: { request: f.request } })).toMatchObject({ status: 'unknown', error: { code: 'limit_exceeded' } });
        media.importAsset = ingest;
        media.updateDetails = async () => ({ ok: false, error: { code: 'invalid_input', message: 'Metadata update refused', retryable: false } });
        expect(await f.approve({ name: 'media_import_from_url', input: { url: f.request.sourceUrl, operationId: f.request.operationId, provenance: f.request.provenance } }))
            .toMatchObject({ status: 'unknown', error: { code: 'invalid_input' } });
        expect(value({ result: await media.list({ context: owner, query: { limit: 5 } }) }).items).toHaveLength(1);
    } finally { await f.close(); }
});

for (const surface of ['direct', 'owner-http', 'mcp'] as const) describe('one OM dispatcher / ' + surface, () => {
    it('freezes reviewed arguments, waits for an owner card and returns the actual output without replay', async () => {
        const f = fixture({});
        const context = surface === 'owner-http' ? owner : agent;
        async function dispatch(input: { call: ToolCall }): Promise<Outcome<ToolResult>> {
            if (surface === 'direct') return f.tools.dispatch({ context, ...input });
            if (surface === 'owner-http') return (await handleOwnerRequest({ context, services: f.services,
                request: { method: 'POST', path: '/api/tools/call', body: input.call } })).body as Outcome<ToolResult>;
            const response = await handleOmRequest({ grants: f.grants, clock: f.clock, tools: f.tools,
                request: { method: 'POST', path: '/api/agent/v1/mcp', body: { jsonrpc: '2.0', id: input.call.operationId, method: 'tools/call',
                    params: { name: META_TOOLS.execute, arguments: scriptedCall(input.call.name, input.call.input as Record<string, unknown>).input } } } });
            expect(response.status).toBe(200);
            return rpcToolOutcome({ body: response.body });
        }
        const result = value({ result: await dispatch({ call: f.call }) });
        expect(toolResultSchema.safeParse(result).success).toBe(true);
        expect(result.status).toBe('pending'); expect(f.effects).toEqual([]);
        const card = value({ result: await f.tools.card({ context, operationId: f.call.operationId }) });
        expect(card?.arguments).toEqual({ tool: 'fixture_write', input: { value: 7 } });
        const original = structuredClone(f.call);
        (f.call.input as { value: number }).value = 999;
        expect((await f.answer()).status).toBe(200);
        expect(f.effects).toEqual([{ value: 7 }]); expect(f.contexts[0].principal).toEqual(owner.principal);
        expect(await dispatch({ call: original })).toEqual({ ok: true, value: { status: 'completed', output: { saved: 7 } } });
        expect(f.effects).toHaveLength(1);
        expect(await dispatch({ call: f.call })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        await f.tools.dispose({});
    });
});

it('serializes simultaneous duplicate identities and rejects cross-run/scope reads and answers', async () => {
    const f = fixture({});
    await Promise.all([f.tools.dispatch({ context: agent, call: f.call }), f.tools.dispatch({ context: agent, call: f.call })]);
    expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toHaveLength(1);
    expect(await f.tools.operation({ context: { ...agent, runId: 'other' }, operationId: f.call.operationId })).toMatchObject({ ok: false });
    const foreign = { ...owner, scope: { ...owner.scope, workspaceId: 'other' } };
    expect(await f.tools.operation({ context: foreign, operationId: f.call.operationId })).toMatchObject({ ok: false });
    expect((await f.answer({ context: foreign })).status).toBeGreaterThanOrEqual(400);
    expect(f.effects).toEqual([]); await f.tools.dispose({});
});

it('marks the card of an action that cannot be taken back, and not the card of a plain save', async () => {
    for (const [effect, irreversible] of [['post', true], ['send', true], ['destructive', true], ['write', undefined]] as const) {
        const f = fixture({}); f.definition.effects = [effect]; f.definition.delegatedOwnerApproval = true;
        value({ result: await f.tools.dispatch({ context: agent, call: f.call }) });
        const card = value({ result: await f.tools.card({ context: agent, operationId: f.call.operationId }) })!;
        expect(card.irreversible).toBe(irreversible);
        await f.tools.dispose({});
    }
});

it('cancellation and expiry void cards before a late owner answer can execute', async () => {
    for (const interruption of ['cancel', 'expiry'] as const) {
        const f = fixture({}); value({ result: await f.tools.dispatch({ context: agent, call: f.call }) });
        const card = value({ result: await f.tools.card({ context: agent, operationId: f.call.operationId }) })!;
        if (interruption === 'cancel') await f.revoke(); else f.advance();
        const result = await f.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
        expect(result).toMatchObject({ ok: false, error: { code: interruption === 'expiry' ? 'expired' : 'conflict' } });
        expect(f.effects).toEqual([]);
        expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
        await f.tools.dispose({});
    }
});

it('keeps an expired card readable and unanswerable after cleanup with zero dispatch', async () => {
    const f = fixture({});
    value({ result: await f.tools.dispatch({ context: agent, call: f.call }) });
    const lookup = { context: owner, operationId: f.call.operationId };
    const card = value({ result: await f.tools.card(lookup) })!;
    f.advance();
    expect(await f.tools.card(lookup)).toEqual({ ok: true, value: null });
    const kept = value({ result: await f.services.confirmations.get({ context: owner, cardId: card.cardId, includeDecision: true }) });
    expect(kept).toMatchObject({ cardId: card.cardId, expiresAt: card.expiresAt });
    expect(kept).not.toHaveProperty('decision');

    const response: ApprovalResponse = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
    const answer = { context: owner, approver: f.services.approver!, response };
    expect(await f.tools.answer(answer)).toMatchObject({ ok: false, error: { code: 'expired', retryable: false } });
    for (const changes of [{ cardId: 'other-card' }, { argumentsDigest: '0'.repeat(64) }]) {
        expect(await f.tools.answer({ ...answer, response: { ...response, ...changes } }))
            .toMatchObject({ ok: false, error: { code: 'conflict' } });
    }
    expect(await f.tools.answer({ ...answer, response: { ...response, operationId: 'other-operation' } }))
        .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.answers).toEqual([]);
    expect(f.effects).toEqual([]);
    await f.tools.dispose({});
});

it('requires fresh approval after a source revision changes or disappears', async () => {
    for (const change of ['replace', 'remove'] as const) {
        const f = fixture({}); value({ result: await f.tools.dispatch({ context: agent, call: f.call }) });
        f[change](); expect((await f.answer()).status).toBe(409); expect(f.effects).toEqual([]);
        expect(value({ result: await f.tools.operation({ context: agent, operationId: f.call.operationId }) }).status).toBe('interrupted');
        await f.tools.dispose({});
    }
});

it('denied cards and thrown outcomes cannot become completed or be blindly retried', async () => {
    const denied = fixture({}); value({ result: await denied.tools.dispatch({ context: agent, call: denied.call }) });
    expect((await denied.answer({ choice: 'cancel' })).status).toBe(200);
    expect(value({ result: await denied.tools.operation({ context: agent, operationId: denied.call.operationId }) }).status).toBe('cancelled');
    expect(denied.effects).toEqual([]); await denied.tools.dispose({});
    const f = fixture({}); f.definition.invoke = async () => { f.effects.push('entered'); throw new Error('Opaque fixture failure'); };
    value({ result: await f.tools.dispatch({ context: agent, call: f.call }) }); await f.answer();
    expect(value({ result: await f.tools.operation({ context: agent, operationId: f.call.operationId }) }).status).toBe('unknown');
    expect((await f.tools.dispatch({ context: agent, call: f.call })).ok).toBe(false); expect(f.effects).toEqual(['entered']); await f.tools.dispose({});
});

it('observes a thrown tool error class with a redacted message and preserves the unknown outcome', async () => {
    const events: ObserverEvent[] = [];
    const f = fixture({ observer: { observe({ ...event }) { events.push(event); } } });
    f.definition.invoke = async () => { throw new TypeError('Fixture provider response included a private token'); };
    try {
        value({ result: await f.tools.dispatch({ context: agent, call: f.call }) });
        await f.answer();
        expect(await f.tools.operation({ context: agent, operationId: f.call.operationId })).toEqual({
            ok: true, value: { status: 'unknown', operationId: f.call.operationId,
                error: { code: 'unavailable', message: 'Tool outcome unknown; reconcile before another attempt', retryable: false } },
        });
        expect(events.filter(({ operation }) => operation === 'om.tools.invoke')).toEqual([{
            operation: 'om.tools.invoke', outcome: 'unavailable', correlationId: agent.correlationId,
            traceId: agent.traceId, runId: agent.runId, operationId: f.call.operationId,
            toolName: f.call.name, errorClass: 'TypeError', message: '[redacted]',
        }]);
    } finally { await f.tools.dispose({}); }
});

it('logs the tool name and cause for a typed invocation failure', async () => {
    const events: ObserverEvent[] = [];
    const f = fixture({ observer: { observe(event) { events.push(event); } } });
    f.definition.invoke = async () => ({ ok: false, error: { code: 'unavailable', message: 'Private fixture detail', retryable: false } });
    try {
        value({ result: await f.tools.dispatch({ context: agent, call: f.call }) });
        await f.answer();
        expect(events).toContainEqual(expect.objectContaining({ operation: 'om.tools.invoke',
            toolName: f.call.name, outcome: 'unavailable', errorClass: 'AppError' }));
        expect(JSON.stringify(events)).not.toContain('Private fixture detail');
    } finally { await f.tools.dispose({}); }
});

it.each(['initial', 'before invocation'] as const)('reports the rejected preflight cause at %s', async phase => {
    const observe = vi.fn<ObserverPort['observe']>();
    const f = fixture({ observer: { observe } });
    f.definition.preflight = vi.fn<NonNullable<OmToolDefinition['preflight']>>().mockRejectedValue(new TypeError('fixture response body'));
    if (phase === 'before invocation') vi.mocked(f.definition.preflight).mockResolvedValueOnce({ ok: true, value: undefined });
    try {
        const dispatched = await f.tools.dispatch({ context: agent, call: f.call });
        if (phase === 'before invocation') {
            expect(dispatched).toMatchObject({ ok: true, value: { status: 'pending' } });
            await f.answer();
        }
        expect(await f.tools.operation({ context: agent, operationId: f.call.operationId })).toMatchObject({
            ok: true, value: { status: 'failed', error: { message: 'Tool preflight unavailable' } },
        });
        expect(f.effects).toEqual([]);
        expect(observe.mock.calls.filter(([event]) => event.operation === 'om.tools.invoke')).toEqual([[expect.objectContaining({
            operationId: f.call.operationId, errorClass: 'TypeError', message: '[redacted]',
        })]]);
    } finally { await f.tools.dispose({}); }
});

for (const interruption of ['cancel', 'revoked'] as const) it('retains an in-flight unknown write after ' + interruption + ' without replaying it', async () => {
    const f = fixture({});
    let entered!: () => void;
    let finish!: (result: Outcome<unknown>) => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const completion = new Promise<Outcome<unknown>>(resolve => { finish = resolve; });
    f.definition.invoke = async input => { f.effects.push(input.input); entered(); return completion; };
    try {
        value({ result: await f.tools.dispatch({ context: agent, call: f.call }) });
        const answering = f.answer();
        await started;
        const onReceipt = vi.fn();
        expect(await f.tools.dispatch({ context: agent, call: f.call, onReceipt })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(onReceipt).not.toHaveBeenCalled();
        if (interruption === 'cancel') await f.tools.cancel({ context: owner, runId: agent.runId! });
        else f.endRun();
        // A fresh owner dispatch runs cleanup while the first non-idempotent write is in flight.
        value({ result: await f.tools.dispatch({ context: owner, call: { ...f.call, operationId: 'later' } }) });
        const response = await handleOwnerRequest({ context: owner, services: f.services,
            request: { method: 'GET', path: '/api/tools/operations/' + f.call.operationId } });
        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ ok: true, value: { status: 'unknown', operationId: f.call.operationId, error: { retryable: false } } });
        expect(toolOperationSchema.safeParse(value({ result: await f.tools.operation({ context: owner, operationId: f.call.operationId }) })).success).toBe(true);
        finish({ ok: true, value: { saved: 7 } });
        await answering;
        expect(value({ result: await f.tools.operation({ context: owner, operationId: f.call.operationId }) }).status).toBe('unknown');
        expect(await f.tools.dispatch({ context: owner, call: f.call, onReceipt })).toMatchObject({ ok: false, error: { retryable: false } });
        expect(onReceipt).not.toHaveBeenCalled();
        expect(f.effects).toEqual([{ value: 7 }]);
        expect(value({ result: await f.tools.card({ context: owner, operationId: f.call.operationId }) })).toBeNull();
    } finally { finish({ ok: false, error: { code: 'cancelled', message: 'Fixture cleanup', retryable: false } }); await f.tools.dispose({}); }
});

it('keeps failed or invalid write results unknown and non-retryable', async () => {
    const outcomes: Outcome<unknown>[] = [
        { ok: false, error: { code: 'unavailable', message: 'Transport disconnected after dispatch', retryable: true } },
        { ok: true, value: { invalid: [undefined] } },
    ];
    for (const outcome of outcomes) {
        const f = fixture({});
        f.definition.invoke = async input => { f.effects.push(input.input); return outcome; };
        try {
            value({ result: await f.tools.dispatch({ context: agent, call: f.call }) });
            await f.answer();
            expect(value({ result: await f.tools.operation({ context: owner, operationId: f.call.operationId }) })).toMatchObject({ status: 'unknown', error: { retryable: false } });
            expect(await f.tools.dispatch({ context: owner, call: f.call })).toMatchObject({ ok: false, error: { retryable: false } });
            expect(f.effects).toEqual([{ value: 7 }]);
        } finally { await f.tools.dispose({}); }
    }
});

it('validates generated input schemas, keeps large ones, and rejects only pathological nesting', () => {
    const inputSchema = toolInputSchema({ schema: z.strictObject({ limit: z.number().int().min(1).max(100).default(25) }) });
    expect(inputSchema).toMatchObject({ type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 } } });
    expect(inputSchema.required).toBeUndefined();
    expect(() => toolInputSchema({ schema: z.string().describe('x'.repeat(65537)) })).not.toThrow();
    let deep: z.ZodType = z.string();
    for (let level = 0; level < 70; level++) deep = z.array(deep);
    expect(() => toolInputSchema({ schema: deep })).toThrow(z.ZodError);
});

it('uses exact spend approval without financial bindings and retains typed consent and halt dispatch', async () => {
    expect(toolPolicy({ effects: [] })).toBe('write'); expect(toolPolicy({ effects: ['read', 'unknown'] })).toBe('write');
    expect(toolPolicy({ effects: ['unknown', 'ad_spend'] })).toBe('spend');
    expect(toolPolicy({ effects: ['read', 'destructive'] })).toBe('destructive');
    for (const effect of ['ad_spend', 'generation', 'conversion', 'halt_stop'] as const) {
        const f = fixture({}); f.definition.effects = [effect];
        const result = await f.tools.dispatch({ context: agent, call: f.call });
        if (effect === 'conversion' || effect === 'halt_stop') expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        else expect(result).toMatchObject({ ok: true, value: { status: 'pending', cardId: expect.any(String) } });
        expect(f.effects).toEqual([]); await f.tools.dispose({});
    }
});

it('MCP initializes/lists the declared discovery tools and validates arguments after authentication', async () => {
    const f = fixture({});
    for (const method of ['initialize', 'tools/list'] as const) {
        const response = await handleOmRequest({ grants: f.grants, clock: f.clock, tools: f.tools,
            request: { method: 'POST', path: '/api/agent/v1/mcp', body: { jsonrpc: '2.0', id: 'rpc', method,
                params: method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } } : {} } } });
        expect(response.status).toBe(200);
        if (method === 'tools/list') expect((response.body as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name)).toEqual(Object.values(META_TOOLS));
    }
    let reads = 0;
    const revoked = await handleOmRequest({ grants: { async verify() { return { ok: true, value: { ...f.grant, revoked: true } }; } }, clock: f.clock, tools: f.tools,
        request: { method: 'POST', path: '/api/agent/v1/mcp', async readBody() { reads++; return { ok: true, value: {} }; } } });
    expect(revoked.status).toBe(403); expect(reads).toBe(0);
    expect((await f.tools.dispatch({ context: agent, call: { ...f.call, input: { value: 1, ownerId: 'override' } } })).ok).toBe(false);
    await f.tools.dispose({});
});

it('returns specific unavailable tool reasons without changing owner HTTP inventory', async () => {
    const f = fixture({});
    const unavailable = { ...f.definition, name: 'fixture_unavailable', unavailableReason: 'Fixture is disconnected' };
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }),
        async definitions() { return { ok: true, value: [unavailable, f.definition] }; } });
    async function discover(input: { name: string; arguments: unknown }) {
        const response = await handleOmRequest({ ...f, tools, request: { method: 'POST', path: '/api/agent/v1/mcp',
            body: { jsonrpc: '2.0', id: 'rpc', method: 'tools/call', params: input } } });
        expect(response.status).toBe(200);
        const rpc = response.body as { result: { content: { text: string }[] } };
        return JSON.parse(rpc.result.content[0].text);
    }
    try {
        const services = { ...f.services, tools };
        expect(await tools.list({ context: agent, limit: 5 })).toMatchObject({ ok: true, value: { items: expect.arrayContaining([{ name: unavailable.name, description: expect.stringContaining(unavailable.unavailableReason) }].map(item => expect.objectContaining(item))) } });
        expect(await handleOwnerRequest({ context: owner, services, request: { method: 'GET', path: '/api/tools' } }))
            .toMatchObject({ status: 200, body: { ok: true, value: { items: [{ name: unavailable.name }, { name: f.definition.name }], cursor: null } } });
        expect(await handleOwnerRequest({ context: owner, services, request: { method: 'GET', path: '/api/tools/describe/' + unavailable.name } }))
            .toMatchObject({ status: 200, body: { ok: true, value: { name: unavailable.name } } });
        expect(await discover({ name: META_TOOLS.describe, arguments: { id: unavailable.name } }))
            .toMatchObject({ id: unavailable.name, unavailableReason: 'Fixture is disconnected' });
        expect(await tools.dispatch({ context: agent, call: { name: unavailable.name, operationId: 'blocked', input: {} } }))
            .toMatchObject({ ok: false, error: { message: 'Fixture is disconnected' } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('advertises only meta tools and stages catalog signatures before the execution schema', async () => {
    const f = fixture({});
    const rpc = async ({ params, method = 'tools/call' }: { params: Record<string, unknown>; method?: string }) => {
        const response = await handleOmRequest({ ...f, request: { method: 'POST', path: '/api/agent/v1/mcp',
            body: { jsonrpc: '2.0', id: f.call.operationId, method, params } } });
        expect(response.status).toBe(200);
        return (response.body as { result: { tools: { name: string }[]; content: { text: string }[] } }).result;
    };
    try {
        const list = await rpc({ params: {}, method: 'tools/list' });
        expect(list.tools.map(tool => tool.name)).toEqual(Object.values(META_TOOLS));
        const search = await rpc({ params: { name: 'search_tools', arguments: { query: 'save the fixture value', limit: 1 } } });
        const [hit] = JSON.parse(search.content[0].text) as Record<string, unknown>[];
        expect(hit).toMatchObject({ id: f.definition.name, inputSignature: expect.stringContaining('value') });
        expect(hit).not.toHaveProperty('inputSchema');
        const describe = await rpc({ params: { name: 'describe_tool', arguments: { id: f.definition.name } } });
        const descriptor = JSON.parse(describe.content[0].text);
        expect(descriptor).toMatchObject({ id: f.definition.name, inputSchema: { required: ['value'] },
            call: expect.stringContaining(META_TOOLS.execute) });
        const execute = await rpc({ params: { name: META_TOOLS.execute, arguments: scriptedCall(f.call.name, { value: 7 }).input } });
        expect(execute).toMatchObject({ structuredContent: { status: 'pending', operationId: f.call.operationId, started: false } });
        expect(execute).not.toMatchObject({ structuredContent: { cardId: expect.any(String) } });
        expect(JSON.parse(execute.content[0].text)).toMatchObject({ status: 'pending' });
        expect(f.effects).toEqual([]);
    } finally { await f.tools.dispose({}); }
});

it('limits named model requests to the named catalog path and keeps search on the full catalog', async () => {
    const f = fixture({});
    const definitions = vi.fn(async (_input: { name?: string }) => ({ ok: true as const, value: [f.definition] }));
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions });
    const context = { callContext: agent, operationId: f.call.operationId };
    try {
        expect(await tools.model.call({ ...context, name: META_TOOLS.search, input: { query: f.definition.name } }))
            .toMatchObject({ content: [{ type: 'text', text: expect.stringContaining(f.definition.name) }] });
        expect(definitions.mock.calls.map(([input]) => input.name)).toEqual([undefined]);
        definitions.mockClear();
        expect(await tools.model.call({ ...context, name: META_TOOLS.describe, input: { id: f.definition.name } }))
            .toMatchObject({ content: [{ type: 'text', text: expect.stringContaining(f.definition.name) }] });
        expect(definitions.mock.calls.map(([input]) => input.name)).toEqual([f.definition.name]);
        definitions.mockClear();
        expect(await tools.model.call({ ...context, name: META_TOOLS.execute, input: scriptedCall(f.call.name, { value: 7 }).input }))
            .toMatchObject({ structuredContent: { status: 'pending', started: false } });
        expect(definitions.mock.calls.map(([input]) => input.name)).toEqual([f.definition.name, f.definition.name]);
        expect(f.effects).toEqual([]);
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('uses Jini MCP search defaults, bounds and argument aliases', async () => {
    const f = fixture({});
    const definitions = Array.from({ length: 26 }, (_, index) => ({ ...f.definition, name: `fixture_${index}` }));
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }),
        async definitions() { return { ok: true, value: definitions }; } });
    try {
        for (const [args, count] of [[{ query: 'fixture' }, DEFAULT_TOOL_SEARCH_LIMIT], [{ query: 'fixture', limit: 1 }, 1], [{ query: 'fixture', max_results: 2 }, 2], [{ query: 'fixture', limit: 25 }, 25], [{}, null]] as const) {
            const response = await handleOmRequest({ ...f, tools, request: { method: 'POST', path: '/api/agent/v1/mcp',
                body: { jsonrpc: '2.0', id: 'rpc', method: 'tools/call', params: { name: 'search_tools', arguments: args } } } });
            expect(response.status).toBe(200);
            const rpc = response.body as { result: { isError?: boolean; content: { text: string }[] } };
            if (count === null) expect(rpc.result.isError).toBe(true);
            else expect(JSON.parse(rpc.result.content[0].text)).toHaveLength(count);
        }
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('keeps Jini’s nearest alternatives separate from actionable catalog matches', async () => {
    const f = fixture({});
    try {
        const response = await handleOmRequest({ ...f, request: { method: 'POST', path: '/api/agent/v1/mcp',
            body: { jsonrpc: '2.0', id: 'rpc', method: 'tools/call', params: { name: 'search_tools', arguments: { query: 'zyzzyx' } } } } });
        const { result } = response.body as { result: { structuredContent: unknown } };
        expect(result.structuredContent).toMatchObject({ matched: false, nearest: expect.any(Array), hint: expect.stringContaining('Tell the user instead of searching again') });
    } finally { await f.tools.dispose({}); }
});

it('bounds pending operation retention and revokes every retained card on disposal', async () => {
    const f = fixture({}); const results: Outcome<ToolResult>[] = [];
    for (let index = 0; index < 257; index++) results.push(await f.tools.dispatch({ context: agent, call: { ...f.call, operationId: 'bounded-' + index } }));
    expect(results.filter(result => result.ok)).toHaveLength(256);
    expect(results[256]).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    expect(f.effects).toEqual([]);
    const first = value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) });
    const second = value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100, cursor: first.cursor! } }) });
    const third = value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100, cursor: second.cursor! } }) });
    expect(first.items.length + second.items.length + third.items.length).toBe(256);
    await f.tools.dispose({});
    expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
    expect((await f.tools.dispatch({ context: agent, call: f.call })).ok).toBe(false);
});

it('builds valid catalog descriptors, excludes recursive runs and binds mail settings when supplied', async () => {
    const f = fixture({}); const definitions = value({ result: await buildOmToolDefinitions({ context: owner, services: f.services }) });
    for (const { name, description, effects, inputSchema } of definitions) {
        expect(toolDescriptorSchema.safeParse({ name, description, effects, inputSchema }).success, name).toBe(true);
    }
    const names = definitions.map(tool => tool.name);
    for (const name of ['om_runs_create', 'om_runs_start', 'om_mail_provider_get', 'om_mail_provider_set']) expect(names).not.toContain(name);
    expect(names).toEqual(expect.arrayContaining(['om_conversations_list', 'om_conversations_get', 'om_conversations_create', 'om_runs_events', 'om_runs_cancel']));
    const mailDefinitions = value({ result: await buildOmToolDefinitions({ context: owner, services: f.services,
        providerSettings: { unit: { transaction: vi.fn() }, addons: { list: vi.fn() }, agentPluginState: vi.fn() } }) });
    expect(mailDefinitions.find(tool => tool.name === 'om_mail_provider_get')).toMatchObject({ policy: 'read', ownerRoute: 'mailProvider' });
    expect(mailDefinitions.find(tool => tool.name === 'om_mail_provider_set')).toMatchObject({ policy: 'write', ownerRoute: 'setMailProvider' });
    await f.tools.dispose({});
});

it('dispatches the existing status read without a card and refuses caller-supplied routing', async () => {
    const f = fixture({});
    const definitions = value({ result: await buildOmToolDefinitions({ context: owner, services: f.services }) });
    const tools = createOmTools({ confirmations: f.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>, clock: f.clock, observer: f.observer,
        authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: definitions }; } });
    try {
        expect(await tools.dispatch({ context: agent, call: { name: 'om_status', input: {}, operationId: 'status' } }))
            .toEqual({ ok: true, value: { status: 'completed', output: { ready: true, mode: 'local' } } });
        expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
        expect(await tools.dispatch({ context: agent, call: { name: 'om_status', input: { path: '/api/safety/halt' }, operationId: 'bad-routing' } }))
            .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('saved results Load completes while external discovery is stalled', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-saved-results-'));
    const studioRoot = join(directory, 'studio');
    const discovery = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let server: BootedServer | undefined;
    let catalog: Promise<Response> | undefined;
    let catalogSettled = false;
    try {
        // Keep the real migrations and agent entry point. Only the installed fixture supplies MCP discovery.
        const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
        await fs.mkdir(studioRoot);
        await fs.writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Saved results fixture</title>');
        await fs.symlink(join(projectRoot, 'apps'), join(directory, 'apps'), 'dir');
        await fs.symlink(join(projectRoot, 'features'), join(directory, 'features'), 'dir');
        const nativeIo = createNodeBootIo({ projectRoot: directory, studioRoot, ready() {} });
        const io = { ...nativeIo, addonFederation: { ...nativeIo.addonFederation!, exchange: { async send() {
            discovery.resolve();
            await release.promise;
            throw new Error('Unrelated fixture MCP unavailable');
        } } } };
        server = value({ result: await bootServer({ env: { OM_STATE_ROOT: join(directory, 'state') }, io,
            clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} } }) });
        const { studioUrl } = server;
        const origin = new URL(studioUrl).origin;
        const bootstrap = await fetch(studioUrl, { redirect: 'manual' });
        const headers = { cookie: bootstrap.headers.get('set-cookie')!.split(';')[0], origin, 'content-type': 'application/json' };
        const pluginId = 'fixture-slow-mcp';
        const files = Object.entries({
            'plugin.json': { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: pluginId, version: '1.0.0',
                extensions: { 'io.github.ainsep.openmarketing': { hostedMcp: true, admitted: true } } },
            'mcp.json': { $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
                mcpServers: { fixture: { type: 'streamable-http', url: 'https://slow.fixture.invalid/mcp' } } },
        }).map(([path, body]) => ({ path, base64: Buffer.from(JSON.stringify(body)).toString('base64') }));
        const install = await fetch(origin + '/api/addons/v1/install', { method: 'POST', headers, body: JSON.stringify({ upload: { kind: 'files', files } }) });
        expect(install.status).toBe(200);
        const enable = await fetch(origin + '/api/addons/v1/set-enabled', { method: 'POST', headers, body: JSON.stringify({ kind: 'agent-plugin', id: pluginId, enabled: true }) });
        expect(enable.status).toBe(200);
        catalog = fetch(origin + '/api/tools?limit=1', { headers, signal: AbortSignal.timeout(8000) }).finally(() => { catalogSettled = true; });
        await Promise.race([discovery.promise, catalog.then(() => { throw new Error('Fixture catalog did not wait for MCP discovery'); })]);
        const query = { pluginId, connectionId: 'fixture-connection', accountId: 'fixture-account', days: { start: '2026-11-01', end: '2026-11-02' } };
        const response = await fetch(origin + '/api/tools/call', { method: 'POST', headers, signal: AbortSignal.timeout(3000),
            body: JSON.stringify({ name: 'om_measure_results', input: { query }, operationId: 'saved-results-load' }) });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ ok: true, value: { status: 'completed', output: { query, campaigns: [], observations: [] } } });
        expect(catalogSettled).toBe(false);
    } finally {
        release.resolve();
        await catalog?.catch(() => { /* The interrupted catalog call is settled during fixture cleanup. */ return undefined; });
        await server?.stop({});
        await removeStateRoot({ path: directory });
    }
}, 45000);

it('checks guide references and composed catalog coverage in both directions', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-playbook-'));
    const studioRoot = join(directory, 'studio');
    let server: BootedServer | undefined;
    try {
        await fs.mkdir(studioRoot);
        await fs.writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Playbook fixture</title>');
        const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
        const catalog: { name: string; packageId?: string }[] = [];
        const io = { ...createNodeBootIo({ projectRoot, studioRoot, ready() {} }), calendar: await bundledCalendar({ projectRoot }), office: await bundledOffice({ projectRoot }),
            routines: await bundledScheduler({ projectRoot }), databaseBackup: createDatabaseBackup, diagnosticRetention: createDiagnosticRetention,
            async catalogEvidence({ rows }) { catalog.push(...rows); } } satisfies Parameters<typeof bootServer>[0]['io'];
        server = value({ result: await bootServer({ env: { OM_STATE_ROOT: join(directory, 'state') }, io,
            clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} } }) });
        const bootstrap = await fetch(server.studioUrl, { redirect: 'manual' });
        const origin = new URL(server.studioUrl).origin;
        const headers = { cookie: bootstrap.headers.get('set-cookie')!.split(';')[0], origin };
        const grantCall = { name: 'om_connector_grants_list', input: {}, operationId: 'connector-grants-open-mode' };
        const unauthenticated = await fetch(origin + '/api/tools/call', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(grantCall) });
        expect(unauthenticated.status).toBe(403);
        const signed = await fetch(origin + '/api/tools/call', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(grantCall) });
        expect(await signed.json()).toMatchObject({ ok: true, value: { status: 'completed', output: [] } });
        const lock = await fetch(origin + '/api/settings/local-access', { method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ localAccess: 'locked' }) });
        const { value: { mcpToken } } = await lock.json();
        const remote = await fetch(origin + '/api/mcp', { method: 'POST',
            headers: { authorization: 'Bearer ' + mcpToken, 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 'external-grant-list', method: 'tools/call',
                params: { name: META_TOOLS.executeReadonly, arguments: scriptedCall(grantCall.name, {}).input } }) });
        expect(await remote.json()).toMatchObject({ result: { isError: true } });

        const names = new Set<string>(Object.values(META_TOOLS));
        for (let cursor: string | null = ''; cursor !== null;) {
            const params = new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) });
            const response = await fetch(origin + '/api/tools?' + params, { headers });
            expect(response.status).toBe(200);
            const page = (await response.json()) as { value: { items: { name: string }[]; cursor: string | null } };
            page.value.items.forEach(tool => names.add(tool.name));
            cursor = page.value.cursor;
        }
        const references = join(projectRoot, 'content/agent-plugins/om-playbook/skills/om-playbook/references');
        const discrepancies: string[] = [];
        const covered = new Set<string>();
        const files = readdirSync(references, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.json'));
        for (const file of files) {
            const raw = readFileSync(join(references, file), 'utf8');
            const { tools = [] } = JSON.parse(raw) as { tools?: string[] };
            tools.forEach(name => covered.add(name));
            const mentioned = raw.match(/\b(?:om_|addons_|integrations_|media_|page\.|navigation\.)[a-z0-9_.]+\b/g) ?? [];
            const unknown = [...new Set([...tools, ...mentioned])].filter(name => !names.has(name));
            discrepancies.push(...unknown.map(name => file + ': unknown tool ' + name));
        }
        expect(discrepancies).toEqual([]);
        expect(names.has('om_campaign_activate')).toBe(true);
        expect(names.has('vendor_google_ads_list_accounts')).toBe(true);
        expect([...names].filter(name => /^vendor_.*_unavailable$/.test(name))).toEqual([]);
        expect(catalog.some(({ packageId }) => packageId)).toBe(true);
        const addonWorkflow = JSON.parse(readFileSync(join(references, 'addons/agent-plugins.json'), 'utf8')) as { tools: string[] };
        expect(addonWorkflow.tools).toEqual(expect.arrayContaining([META_TOOLS.search, META_TOOLS.describe]));
        // Installed packages and connections use the discovery workflow because their commands are generated per workspace.
        const builtIn = catalog.filter(({ name, packageId }) => !packageId && !/^mcp_[a-f0-9]{16}_/.test(name));
        expect(builtIn.filter(({ name }) => !covered.has(name)).map(({ name }) => name)).toEqual([]);
    } finally {
        await server?.stop({});
        await removeStateRoot({ path: directory });
    }
}, 45000);

it('restores owner-disabled and owner-enabled states for a bundled agent plugin across real boots', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-a3-'));
    const studioRoot = join(directory, 'studio'); const stateRoot = join(directory, 'state');
    await fs.mkdir(studioRoot); await fs.writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>A3 fixture</title>');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const nativeIo = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    const reads: { mock: { calls: unknown[][] } }[] = [];
    const io = { ...nativeIo, addonEffects(input: Parameters<NonNullable<typeof nativeIo.addonEffects>>[0]) {
        const effects = nativeIo.addonEffects!(input);
        const filesystem = { ...effects.filesystem };
        reads.push(vi.spyOn(filesystem, 'readFile'));
        return { ...effects, filesystem };
    } };
    const args = { env: { OM_STATE_ROOT: stateRoot }, io, clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} } };
    let server: Awaited<ReturnType<typeof bootServer>> | undefined;
    const start = async () => {
        server = await bootServer(args); const running = value({ result: server });
        const bootstrap = await fetch(running.studioUrl, { redirect: 'manual' });
        const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]; const origin = new URL(running.studioUrl).origin;
        return { running, origin, headers: { cookie, origin, 'content-type': 'application/json' } };
    };
    try {
        let session = await start();
        const findMeta = async () => {
            const response = await fetch(session.origin + '/api/addons/v1/packages?limit=100', { headers: session.headers });
            const packages = value({ result: await response.json() as Outcome<AddonList> });
            return packages.items.find(addon => addon.kind === 'agent-plugin' && addon.id === 'meta-ads');
        };
        const seeded = await findMeta();
        if (!seeded) throw new Error('Bundled meta-ads was not seeded');
        expect(seeded.enabled).toBe(true);
        const setEnabled = async ({ enabled }: { enabled: boolean }) => {
            const response = await fetch(session.origin + '/api/addons/v1/set-enabled', { method: 'POST', headers: session.headers,
                body: JSON.stringify({ kind: seeded.kind, id: seeded.id, enabled }) });
            expect(response.status).toBe(200);
        };
        await setEnabled({ enabled: false });
        // Admission metadata must survive seeding even without a manifest binding to that file.
        const snapshots = (await fs.readdir(join(stateRoot, 'addons'), { recursive: true })).filter(path => path.endsWith('/plugin.json'));
        expect(snapshots.length).toBeGreaterThanOrEqual(6);
        for (const path of snapshots) {
            const manifest = JSON.parse(await fs.readFile(join(stateRoot, 'addons', path), 'utf8'));
            const filename = 'io.github.ainsep.openmarketing/capabilities.json';
            const seededFile = join(stateRoot, 'addons', path, '..', filename);
            const sourceFile = join(projectRoot, 'content/agent-plugins', manifest.name, filename);
            // Skill-only bundled plugins (for example seo) have no capability metadata to carry through seeding.
            if (!await fs.access(sourceFile).then(() => true, () => { /* The assertion verifies that an absent source has no seeded copy. */ return false; })) { await expect(fs.access(seededFile)).rejects.toThrow(); continue; }
            expect(await fs.readFile(seededFile, 'utf8')).toBe(await fs.readFile(sourceFile, 'utf8'));
        }
        const readCounts = reads.map(read => read.mock.calls.length);
        expect((await fetch(session.origin + '/api/tools?limit=100', { headers: session.headers })).status).toBe(200);
        const catalogReads = reads.flatMap((read, index) => read.mock.calls.slice(readCounts[index]).map(call => String(call[0])));
        // Enabled packages must load admission metadata; the disabled Meta package stays unread.
        const capabilityReads = catalogReads.filter(path => path.endsWith('/capabilities.json'));
        expect(capabilityReads.length).toBeGreaterThan(0);
        expect(capabilityReads.some(path => path.includes('/' + seeded.id + '/'))).toBe(false);
        value({ result: await session.running.stop({}) });
        session = await start();
        expect(await findMeta()).toMatchObject({ enabled: false });
        await setEnabled({ enabled: true });
        value({ result: await session.running.stop({}) });
        session = await start();
        // Broad matches span several pages of at most 100; follow the cursor to the end.
        const found = async ({ name }: { name: string }): Promise<string[]> => {
            const names: string[] = [];
            for (let cursor: string | null = ''; cursor !== null;) {
                const page = await fetch(session.origin + '/api/tools?limit=100&query=' + encodeURIComponent(name) + (cursor ? '&cursor=' + cursor : ''), { headers: session.headers });
                expect(page.status).toBe(200);
                const body = (await page.json()) as { value: { items: { name: string }[]; cursor: string | null } };
                names.push(...body.value.items.map(tool => tool.name)); cursor = body.value.cursor;
            }
            return names;
        };
        const slug = seeded.id.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 23);
        const expected = 'addon_agent_plugin_' + slug + '_' + createHash('sha256').update(seeded.id).digest('hex').slice(0, 8);
        expect(await found({ name: expected })).toContain(expected);
        const omNames = await found({ name: 'om_' });
        for (const name of ['om_media_list', 'om_media_import', 'om_media_crop', 'om_media_record_provenance',
            'om_contacts_resolve', 'om_forms_publish', 'om_web_events_touches', 'om_privacy_status', 'om_jobs_list', 'om_workspaces_list',
            'om_campaign_create_paused', 'om_creative_generate', 'om_audit_list', 'om_measure_report_cac', 'om_paid_sending_allowance_get',
            'om_forms_preview', 'om_forms_submissions', 'om_jobs_get', 'om_jobs_cancel',
            'om_campaign_propose_launch', 'om_campaign_reconcile', 'om_creative_status', 'om_creative_cancel',
            'om_measure_create_link', 'om_paid_sending_allowance_set', 'om_mail_provider_get', 'om_mail_provider_set']) {
            if (!omNames.includes(name)) expect(await found({ name })).toContain(name);
        }
    } finally { if (server?.ok) await server.value.stop({}); await removeStateRoot({ path: directory }); }
}, 90000);


/** Verified fixture requests exercise the existing safety service, never a forged approval.
 * Multiple operations share one allowance/account barrier and the dispatcher's real exchange.
 */
function financialFixture(required: { policy: 'spend' | 'generation'; amounts?: readonly number[]; unknown?: boolean; unbounded?: boolean; testSpendBudget?: number }) {
    const f = fixture({ testSpendBudget: required.testSpendBudget });
    f.definition.policy = required.policy;
    f.definition.effects = required.policy === 'spend' ? ['ad_spend'] : ['generation'];
    const pluginDigest = 'b'.repeat(64); const schemaFingerprint = 'c'.repeat(64);
    const amounts = required.amounts ?? [300, 300, 800];
    const calls = amounts.map((amount, index) => ({ ...f.call, operationId: 'financial-' + index, input: { value: amount } }));
    const requests: EffectRequest[] = calls.map((call, index) => {
        const args = { tool: call.name, input: call.input };
        const argumentsDigest = value({ result: digestArguments({ arguments: args }) });
        const amount = { minorUnits: amounts[index], currency: 'USD' };
        const window = { start: 0, end: 100000 };
        const base: EffectRequest = { arguments: args, pluginDigest, schemaFingerprint, operationScope: f.definition.name,
            envelope: { operationId: call.operationId, connectionId: 'connection', accountId: required.policy === 'spend' ? 'account' : null,
                effects: [...f.definition.effects], argumentsDigest,
                moneyExposure: required.policy === 'spend' ? { amount, window } : null,
                requiredLimit: required.policy === 'spend' ? { amount: { minorUnits: 1000, currency: 'USD' }, timezone: 'UTC', evidenceId: 'cap', semantics: 'hard_limit' } : null } };
        if (required.policy === 'spend') return base;
        return { ...base, generation: { request: { operationId: call.operationId, connectionId: 'connection', argumentsDigest, configurationDigest: schemaFingerprint },
            quote: { quoteId: 'quote-' + index, pluginId: 'fixture-provider', pluginDigest, argumentsDigest, modelConfigurationDigest: schemaFingerprint,
                estimated: required.unbounded ? null : amount, upperBound: required.unbounded ? null : amount, pricingEvidenceId: 'pricing', expiresAt: 100000, status: required.unknown ? 'unknown' : 'known' } } };
    });
    const evidence: PlatformLimitEvidence = { evidenceId: 'cap', accountId: 'account', amount: { minorUnits: 1000, currency: 'USD' }, window: { start: 0, end: 100000 }, observedAt: 1000, semantics: 'hard_limit', pluginDigest };
    let enabled = true;
    const resolver = createMemoryVerifiedEffectResolver({ effects: requests.map(request => ({ scope: owner.scope, request, envelope: request.envelope })),
        quotes: requests.flatMap(request => request.generation ? [{ scope: owner.scope, ...request.generation, pluginDigest, schemaFingerprint }] : []) });
    const safety = createSafetyService({ repo: f.services.safety, confirmations: f.services.confirmations, clock: f.clock, ids: f.ids,
        policy: createMemorySpendPolicy({}), effects: { ...resolver, async resolve(input, options) {
            return enabled ? resolver.resolve(input, options) : { ok: false, error: { code: 'forbidden', message: 'Fixture backend removed', retryable: false } };
        } }, accountLocks: createMemoryAccountDispatchLock({ ids: f.ids }), audit: createMemorySafetyAudit({}),
        platformLimits: createMemoryPlatformLimitEvidence({ evidence: [{ scope: owner.scope, evidence }] }) });
    f.definition.safety = safety;
    f.definition.prepareEffect = async ({ call }) => {
        const request = requests.find(request => request.envelope.operationId === call.operationId);
        return request ? { ok: true, value: request } : { ok: false, error: { code: 'forbidden', message: 'Fixture operation unverified', retryable: false } };
    };
    const original = f.definition.invoke;
    f.definition.invoke = async input => { expect(input.permit?.operationId).toBe(input.authorization?.envelope.operationId); expect(input.permit).toBeDefined(); return original(input); };
    async function answer(input: { call: ToolCall; choice?: ApprovalResponse['choice'] }) {
        const card = value({ result: await f.tools.card({ context: owner, operationId: input.call.operationId }) })!;
        expect(card).not.toBeNull();
        return f.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: input.choice ?? 'allow' } });
    }
    return { ...f, calls, requests, answer, disconnect() { enabled = false; } };
}

it.each([undefined, 500])('test agent answers spend only with the switch and remaining budget (%s)', async testSpendBudget => {
    const f = financialFixture({ policy: 'spend', amounts: [300, 300], testSpendBudget });
    try {
        expect(await f.tools.dispatch({ context: agent, call: f.calls[0] })).toMatchObject({
            ok: true, value: { status: testSpendBudget === undefined ? 'pending' : 'completed' },
        });
        expect(await f.tools.dispatch({ context: agent, call: f.calls[1] })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(f.effects).toHaveLength(testSpendBudget === undefined ? 0 : 1);
        expect(f.answers).toEqual(testSpendBudget === undefined ? [] : [expect.objectContaining({ approver: expect.objectContaining({ kind: 'test_agent' }) })]);
        if (testSpendBudget !== undefined) expect(f.contexts[0]?.principal.kind).toBe('agent');
    } finally { await f.tools.dispose({}); }
});

it('requires a new exact spend card for every operation and returns the actual bounded dispatch result', async () => {
    const f = financialFixture({ policy: 'spend', amounts: [300, 300] });
    try {
        for (const call of f.calls) {
            expect(value({ result: await f.tools.dispatch({ context: agent, call }) }).status).toBe('pending');
            const card = value({ result: await f.tools.card({ context: agent, operationId: call.operationId }) })!;
            expect(card.classification).toBe('spend'); expect(card.allowedChoices).toEqual(['allow', 'cancel']);
            expect(await f.answer({ call, choice: 'always_allow' })).toMatchObject({ ok: false });
            value({ result: await f.answer({ call }) });
            expect(value({ result: await f.tools.dispatch({ context: agent, call }) })).toEqual({ status: 'completed', output: { saved: 300 } });
        }
        expect(f.effects).toEqual([{ value: 300 }, { value: 300 }]);
        expect(value({ result: await f.services.safety.snapshot({ context: owner, accountId: 'account' }) }).reserved.minorUnits).toBe(600);
    } finally { await f.tools.dispose({}); }
});

it('asks for each paid generation even within the allowance, then requires an exact spend card', async () => {
    const f = financialFixture({ policy: 'generation' });
    try {
        value({ result: await f.tools.dispatch({ context: agent, call: f.calls[0] }) });
        const first = value({ result: await f.tools.card({ context: agent, operationId: f.calls[0].operationId }) })!;
        expect(first.classification).toBe('generation'); expect(first.allowedChoices).toEqual(['allow', 'cancel']);
        expect(await f.answer({ call: f.calls[0], choice: 'always_allow' })).toMatchObject({ ok: false });
        value({ result: await f.answer({ call: f.calls[0] }) });
        expect(value({ result: await f.tools.operation({ context: agent, operationId: f.calls[0].operationId }) })).toMatchObject({ status: 'completed', output: { saved: 300 } });
        expect(value({ result: await f.tools.dispatch({ context: agent, call: f.calls[1] }) }).status).toBe('pending');
        expect(value({ result: await f.tools.card({ context: agent, operationId: f.calls[1].operationId }) })?.cardId).not.toBe(first.cardId);
        value({ result: await f.answer({ call: f.calls[1] }) });
        value({ result: await f.tools.dispatch({ context: agent, call: f.calls[2] }) });
        const above = value({ result: await f.tools.card({ context: agent, operationId: f.calls[2].operationId }) })!;
        expect(above.classification).toBe('spend'); expect(above.allowedChoices).toEqual(['allow', 'cancel']);
        expect(f.effects).toEqual([{ value: 300 }, { value: 300 }]);
        value({ result: await f.answer({ call: f.calls[2] }) });
        expect(value({ result: await f.tools.operation({ context: agent, operationId: f.calls[2].operationId }) }).status).toBe('completed');
        expect(f.effects).toHaveLength(3);
        expect(value({ result: await f.services.safety.getGenerationAllowanceView({ context: owner }) }).remaining.minorUnits).toBe(0);
    } finally { await f.tools.dispose({}); }
});

it('unknown generation cost has an exact spend card and an unbounded quote cannot dispatch', async () => {
    for (const unbounded of [false, true]) {
        const f = financialFixture({ policy: 'generation', amounts: [300], unknown: true, unbounded });
        try {
            value({ result: await f.tools.dispatch({ context: agent, call: f.calls[0] }) });
            const card = value({ result: await f.tools.card({ context: agent, operationId: f.calls[0].operationId }) })!;
            expect(card.classification).toBe('spend'); expect(card.allowedChoices).toEqual(['allow', 'cancel']);
            value({ result: await f.answer({ call: f.calls[0] }) });
            expect(value({ result: await f.tools.operation({ context: agent, operationId: f.calls[0].operationId }) }).status).toBe(unbounded ? 'unknown' : 'completed');
            expect(f.effects).toHaveLength(unbounded ? 0 : 1);
        } finally { await f.tools.dispose({}); }
    }
});

it('rechecks the current financial backend after approval and refuses a halted account', async () => {
    for (const deny of ['disconnect', 'halt'] as const) {
        const f = financialFixture({ policy: 'spend', amounts: [300] });
        try {
            value({ result: await f.tools.dispatch({ context: agent, call: f.calls[0] }) });
            if (deny === 'disconnect') f.disconnect();
            else value({ result: await f.services.safety.halt({ context: owner, adAccountId: 'account' }) });
            value({ result: await f.answer({ call: f.calls[0] }) });
            expect(value({ result: await f.tools.operation({ context: agent, operationId: f.calls[0].operationId }) })).toMatchObject({ status: 'unknown', error: { retryable: false } });
            expect(f.effects).toEqual([]);
        } finally { await f.tools.dispose({}); }
    }
});

it('records a proven zero-handoff denial and keeps an unverified refusal unknown', async () => {
    const f = financialFixture({ policy: 'spend', amounts: [300, 300] });
    const outcomes = [['failed', zeroHandoffCampaignHalt], ['unknown', { ...zeroHandoffCampaignHalt }]] as const;
    try {
        for (const [index, [status, refused]] of outcomes.entries()) {
            const call = f.calls[index];
            f.definition.invoke = async () => refused;
            expect(value({ result: await f.tools.dispatch({ context: agent, call }) }).status).toBe('pending');
            value({ result: await f.answer({ call }) });
            expect(value({ result: await f.tools.operation({ context: agent, operationId: call.operationId }) }))
                .toMatchObject({ status, error: refused.error });
        }
    } finally { await f.tools.dispose({}); }
});

it('sets the owner allowance and records a local halt without an approval card or a remote stop', async () => {
    const f = fixture({});
    const definitions = value({ result: await buildOmToolDefinitions({ context: owner, services: f.services }) });
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>,
        authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: definitions }; } });
    try {
        const calls: ToolCall[] = [
            { name: 'om_allowance_set', operationId: 'setting', input: { amount: { currency: 'USD', minorUnits: 1500 }, dayTimezone: 'UTC', revision: 0 } },
            { name: 'om_halt_account', operationId: 'halt', input: { accountId: 'account' } },
        ];
        expect(await tools.dispatch({ context: agent, call: { ...calls[0], operationId: 'agent-setting' } })).toMatchObject({ ok: false });
        for (const call of calls) {
            expect(await tools.dispatch({ context: owner, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(await tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
        }
        expect(value({ result: await f.services.safety.getGenerationAllowance({ context: owner }) }).amount.minorUnits).toBe(1500);
        expect(value({ result: await f.services.safety.getHalt({ context: owner, accountId: 'account' }) })).toMatchObject({ remoteStatus: 'pending' });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('lets an agent stop an ad account at once, and only the resume asks for a card', async () => {
    const f = fixture({});
    const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: f.services }) });
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>,
        authorize: () => ({ ok: true, value: undefined }),
        async definitions() { return { ok: true, value: definitions }; } });
    try {
        expect(await tools.dispatch({ context: agent, call: { name: 'om_halt_account', operationId: 'agent-halt', input: { accountId: 'account' } } }))
            .toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await tools.card({ context: owner, operationId: 'agent-halt' })).toEqual({ ok: true, value: null });
        const halt = value({ result: await f.services.safety.getHalt({ context: owner, accountId: 'account' }) })!;
        expect(halt).toMatchObject({ remoteStatus: 'pending' });
        expect(await tools.dispatch({ context: agent, call: { name: 'om_resume_account', operationId: 'agent-resume', input: { accountId: 'account', haltEpoch: halt.epoch } } }))
            .toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(value({ result: await tools.card({ context: owner, operationId: 'agent-resume' }) })).not.toBeNull();
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('marks an image reviewed without a card, and still shows the due scheduled review to the owner', async () => {
    const f = fixture({});
    const definitions = organicImageDefinitions({});
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>,
        authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: definitions }; } });
    const input = { tool: 'review', connectionId: 'connection', accountId: 'account', label: 'Feed', revision: 'revision',
        image: { assetId: 'asset', title: 'Photo', sha256: 'a'.repeat(64) }, text: 'Caption', scheduledAt: 5000, timeZone: 'UTC' };
    try {
        expect(await tools.dispatch({ context: agent, call: { name: imageReviewName, operationId: 'mark', input } }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { status: 'reviewed' } } });
        expect(await tools.card({ context: owner, operationId: 'mark' })).toEqual({ ok: true, value: null });
        const due = organicReviewOperationPrefix + 'due';
        expect(await tools.dispatch({ context: owner, call: { name: imageReviewName, operationId: due, input } }))
            .toMatchObject({ ok: true, value: { status: 'pending' } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it.each(['post', 'publish', 'send', 'destructive'] as const)('lets a test run approve its own %s card without any spend budget', async effect => {
    const f = fixture({ testSpendBudget: 0 });
    try {
        Object.assign(f.definition, { effects: [effect], policy: effect === 'destructive' ? 'destructive' : 'write' });
        expect(await f.tools.dispatch({ context: agent, call: f.call })).toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(f.answers).toEqual([expect.objectContaining({ approver: expect.objectContaining({ kind: 'test_agent' }) })]);
    } finally { await f.tools.dispose({}); }
});

it.each([{ testSpendBudget: 0, status: 'pending' }, { testSpendBudget: 500, status: 'completed' }])(
    'counts a paid send against the test budget ($testSpendBudget cents)', async ({ testSpendBudget, status }) => {
        const f = fixture({ testSpendBudget });
        try {
            const schema = z.strictObject({ maxCost: z.strictObject({ currency: z.literal('USD'), minorUnits: z.int() }) });
            Object.assign(f.definition, { effects: ['send'], inputSchema: toolInputSchema({ schema }), parse: (input: { input: unknown }) => parseBoundary({ schema, input: input.input }),
                invoke: async () => ({ ok: true, value: { status: 'sent' } }) });
            const send = ({ operationId }: { operationId: string }) => f.tools.dispatch({ context: agent, call: { ...f.call, operationId, input: { maxCost: { currency: 'USD', minorUnits: 500 } } } });
            expect(await send({ operationId: 'first' })).toMatchObject({ ok: true, value: { status } });
            // The budget is spent once; a second paid send waits for the owner.
            expect(await send({ operationId: 'second' })).toMatchObject({ ok: true, value: { status: 'pending' } });
        } finally { await f.tools.dispose({}); }
    });

it('classifies removing a theme pack as a delete', () => {
    const tool = buildUiToolDefinitions({ runtime: { clock: { now: () => 1000 }, ids: { next: () => 'id' } } }).find(item => item.name === themePackCapability)!;
    expect(tool.argumentPolicy?.({ input: { action: 'remove', id: 'pack' } })).toBe('destructive');
    expect(tool.argumentPolicy?.({ input: { action: 'install', text: '{}' } })).toBe('write');
});

/** Minimal D2 seam fixture; source descriptions remain distinct from backend execution. */
function addonFixture(required: { failure?: boolean } = {}): AddonToolDependencies {
    const rejected: Outcome<never> = { ok: false, error: { code: 'unavailable', message: 'remote sk-fixture-secret-never-display', retryable: true } };
    const addon = { id: 'fixture-addon', kind: 'plugin' as const, name: 'Fixture', description: 'Fixture instructions', version: '1.0.0', revision: 'revision', enabled: true };
    return { observer: { observe() {} }, addons: {
        async list() { return required.failure ? rejected : { ok: true, value: { items: [addon], cursor: null } }; },
        async describe() { return { ok: true, value: { effects: ['future-effect'], instructions: 'Fixture contribution' } }; },
        async install() { return rejected; }, async setEnabled() { return rejected; }, async uninstall() { return rejected; },
    }, integrations: { async list() { return { ok: true, value: { items: [], cursor: null } }; }, async disconnect() { return rejected; } } };
}

it('keeps the catalog and healthy add-on usable when another package description fails', async () => {
    const f = fixture({}); const addons = addonFixture();
    const broken = { id: 'fixture-addon', kind: 'agent-plugin' as const, name: 'Broken', description: 'Broken plugin', version: '1', revision: 'broken-revision', enabled: true };
    const dependencies: AddonToolDependencies = { ...addons, addons: { ...addons.addons,
        async list(input, options) {
            const listed = await addons.addons.list(input, options);
            return listed.ok ? { ok: true, value: { ...listed.value, items: [...listed.value.items, broken] } } : listed;
        },
        async describe(input, options) {
            if (input.kind === broken.kind && input.id === broken.id) return { ok: false, error: { code: 'unavailable', message: 'Fixture missing capabilities.json', retryable: false } };
            return addons.addons.describe(input, options);
        },
    } };
    try {
        const definitions = value({ result: await buildOmToolDefinitions({ context: owner, services: f.services, addons: dependencies }) });
        expect(definitions.some(tool => tool.name === 'om_status')).toBe(true);
        const healthy = definitions.find(tool => tool.name.startsWith('addon_plugin_'))!;
        expect(healthy.policy).toBe('read');
        expect(value({ result: await healthy.invoke({ context: owner, input: {} }) })).toMatchObject({ instructions: 'Fixture contribution' });
        const unavailable = definitions.find(tool => tool.name.startsWith('addon_agent_plugin_'))!;
        expect(unavailable.unavailableReason).toContain('Could not read this add-on’s instructions');
        const tools = createOmTools({ definitions: async () => ({ ok: true, value: definitions }), confirmations: createMemoryConfirmationExchange({ ...answerAudit(), clock: f.clock, ids: f.ids }),
            clock: f.clock, observer: f.observer, authorize: () => ({ ok: true, value: undefined }) });
        try {
            expect(await tools.dispatch({ context: owner, call: { name: unavailable.name, operationId: 'broken-plugin', input: {} } })).toMatchObject({ ok: false });
        } finally { await tools.dispose({}); }
    } finally { await f.tools.dispose({}); }
});

it('consumes D2 management/source schemas and redacts structured third-party failures before the dispatcher boundary', async () => {
    const f = fixture({});
    try {
        const addons = addonFixture();
        const definitions = value({ result: await buildOmToolDefinitions({ context: owner, services: f.services, addons }) });
        const managementNames = definitions.map(tool => tool.name).filter(name => name.startsWith('addons_') || name.startsWith('integrations_'));
        expect(managementNames.sort()).toEqual([
            'addons_install', 'addons_list', 'addons_package_files', 'addons_set_enabled', 'addons_uninstall',
            'integrations_disconnect', 'integrations_list', 'integrations_oauth_client_clear', 'integrations_oauth_start',
            'integrations_oauth_status', 'integrations_plugin_secret_clear', 'integrations_plugin_secret_status',
        ]);
        expect(definitions.some(tool => tool.name === 'integrations_developer_token_status')).toBe(false);
        const statusContexts: CallContext[] = [];
        addons.integrations.pluginSecretStatus = async input => { statusContexts.push(input.context); return { ok: true, value: { configured: true } }; };
        const tools = createOmTools({ ...f, confirmations: f.services.confirmations, definitions: async () => ({ ok: true, value: definitions }), authorize: () => ({ ok: true, value: undefined }) });
        try {
            expect(await tools.dispatch({ context: agent, call: { name: 'integrations_plugin_secret_status', input: { pluginId: 'fixture-plugin' }, operationId: 'plugin-secret-status' } })).toMatchObject({ value: { status: 'completed', output: { configured: true } } });
            expect(statusContexts).toEqual([{ ...agent, principal: owner.principal }]);
        } finally { await tools.dispose({}); }
        const source = definitions.find(tool => tool.name.startsWith('addon_plugin_'))!;
        expect(source.policy).toBe('read'); expect(value({ result: await source.invoke({ context: owner, input: {} }) })).toMatchObject({ instructions: 'Fixture contribution' });
        const failing = await definitions.find(tool => tool.name === 'integrations_disconnect')!.invoke({ context: owner, input: { connectionId: 'connection' } });
        expect(failing).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: true } });
        expect(JSON.stringify(failing)).not.toContain('sk-fixture');
        const badDiscovery = await buildOmToolDefinitions({ context: owner, services: f.services, addons: addonFixture({ failure: true }) });
        expect(JSON.stringify(badDiscovery)).not.toContain('sk-fixture'); expect(badDiscovery.ok).toBe(false);
    } finally { await f.tools.dispose({}); }
});

it('merges contact identities without a card or deleting either identifier', async () => {
    const f = fixture({});
    const contacts = createContactService({ repo: createMemoryContactRepo({}), suppression: { async assess() { return { ok: true, value: { allowed: true } }; } }, digest: { activeKeyVersion: 'v1', keys: { v1: new Uint8Array([1, 2, 3]) } }, clock: f.clock, ids: f.ids });
    const services: OwnerServices & OmFeatureServices = { ...f.services, contacts };
    const definitions = value({ result: await buildOmToolDefinitions({ context: owner, services }) });
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>,
        authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: definitions }; } });
    try {
        const subjects: string[] = [];
        for (const email of ['one@example.test', 'two@example.test']) {
            const call = { name: 'om_contacts_upsert', operationId: email, input: { identifiers: [{ kind: 'email', raw: email }] } };
            value({ result: await tools.dispatch({ context: agent, call }) });
            expect(await tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
            const operation = value({ result: await tools.operation({ context: agent, operationId: call.operationId }) });
            expect(operation.status).toBe('completed');
            if (operation.status !== 'completed') throw new Error('Expected completed contact write');
            subjects.push((operation.output as { subjectId: string }).subjectId);
        }
        expect(await tools.dispatch({ context: agent, call: { name: 'om_contacts_merge', operationId: 'merge', input: { sourceSubjectId: subjects[1], targetSubjectId: subjects[0] } } }))
            .toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await tools.card({ context: owner, operationId: 'merge' })).toEqual({ ok: true, value: null });
        expect(value({ result: await contacts.resolve({ context: owner, identifier: { kind: 'email', raw: 'one@example.test' } }) }).subjectId).toBe(subjects[0]);
        expect(value({ result: await contacts.resolve({ context: owner, identifier: { kind: 'email', raw: 'two@example.test' } }) }).subjectId).toBe(subjects[0]);
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

/** Injected HTTP/file/terminal fixture drives the real generic CLI and dispatcher together. */
function toolCliFixture(required: { confirmed?: boolean; file?: string } = {}) {
    const f = fixture({}); let next = 0; let confirmations = 0;
    const requests: { path: string; method: string; body: unknown }[] = []; const stdout: string[] = []; const stderr: string[] = [];
    const runtime: CliRuntime = { env: { OM_SERVER_URL: 'http://fixture.test', OM_OWNER_TOKEN: 'fixture-token' }, clock: f.clock, ids: { next: () => 'cli-' + ++next },
        deadline: { create() { return { signal: new AbortController().signal, dispose() {} }; } },
        stdout: { write({ text }) { stdout.push(text); } }, stderr: { write({ text }) { stderr.push(text); } },
        async confirm() { confirmations++; return required.confirmed === true; },
        async *readPrompt() { yield new TextEncoder().encode(required.file ?? '{"value":7}'); },
        fetch: (async (url: URL, init?: RequestInit) => {
            const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown;
            requests.push({ path: url.pathname, method: init?.method ?? 'GET', body });
            const response = await handleOwnerRequest({ context: owner, services: f.services, request: { method: init?.method === 'POST' ? 'POST' : 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams), body } });
            return new Response(JSON.stringify(response.body), { status: response.status });
        }) as typeof fetch };
    return { ...f, runtime, requests, stdout, stderr, confirmationCount: () => confirmations };
}

it('generic CLI calls both tracking tools through the existing HTTP dispatcher', async () => {
    const f = toolCliFixture({ file: JSON.stringify({ destinationUrl: 'https://site.example' }) });
    const tracking: NonNullable<OmFeatureServices['tracking']> = {
        async snippet() { return { ok: true, value: { source: 'installer', campaignUrlTemplates: [], consentBanner: { head: '', body: '' } } }; },
        async readiness() { return { ok: true, value: { status: 'missing', heartbeatAt: null, fallbackUrl: null, publishedForms: [], testUrl: null } }; },
    };
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }),
        definitions: input => buildOmToolDefinitions({ ...input, services: { ...f.services, tracking } }) });
    f.services.tools = tools;
    try {
        for (const name of ['om_web_events_snippet', 'om_tracking_readiness']) {
            value({ result: await runOmCli({ argv: ['tools', 'call', name, '--input-file', '-', '--json'], runtime: f.runtime }) });
            // The CLI reports through stdout (JSON envelope), not its return value.
            expect(JSON.parse(f.stdout.at(-1)!)).toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(f.requests.at(-1)).toMatchObject({ path: '/api/tools/call', method: 'POST', body: { name, input: { destinationUrl: 'https://site.example' } } });
        }
        expect(f.confirmationCount()).toBe(0);
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('returns activation unavailable through the generic CLI and HTTP ingress on a closed host', async () => {
    const input = { campaignId: 'campaign', deploymentOperationId: 'deployment' };
    const f = toolCliFixture({ file: JSON.stringify(input), confirmed: true });
    try {
        const result = await runOmCli({ argv: ['tools', 'call', 'om_campaign_activate', '--input-file', '-', '--json'], runtime: f.runtime });
        expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: false } });
        expect(f.requests).toEqual([{ path: '/api/tools/call', method: 'POST',
            body: { name: 'om_campaign_activate', operationId: expect.any(String), input } }]);
        expect(f.confirmationCount()).toBe(0);
        expect(f.effects).toEqual([]);
    } finally { await f.tools.dispose({}); }
});

it('generic CLI list/show/call reaches the same catalog and human approval returns the actual tool output', async () => {
    const f = toolCliFixture({ confirmed: true });
    try {
        value({ result: await runOmCli({ argv: ['tools', 'list', '--json'], runtime: f.runtime }) });
        expect(f.requests[0]).toMatchObject({ path: '/api/tools', method: 'GET' });
        value({ result: await runOmCli({ argv: ['tools', 'show', 'fixture_write', '--json'], runtime: f.runtime }) });
        expect(f.requests[1]).toMatchObject({ path: '/api/tools/describe/fixture_write' });
        value({ result: await runOmCli({ argv: ['tools', 'call', 'fixture_write', '--input-file', '-'], runtime: f.runtime }) });
        expect(f.effects).toEqual([{ value: 7 }]); expect(f.confirmationCount()).toBe(1);
        expect(f.stdout.at(-1)).toContain('"output":{"saved":7}');
        expect(f.requests.filter(request => request.path === '/api/tools/call')).toHaveLength(1);
        expect(f.stderr.join('')).toContain('Approval card:');
    } finally { await f.tools.dispose({}); }
});

it('JSON tool calls return pending and never approve, while malformed input and irrelevant flags send no HTTP', async () => {
    const f = toolCliFixture({ confirmed: true });
    try {
        value({ result: await runOmCli({ argv: ['tools', 'call', 'fixture_write', '--input-file', '-', '--json'], runtime: f.runtime }) });
        expect(f.confirmationCount()).toBe(0); expect(f.effects).toEqual([]); expect(f.stdout.join('')).toContain('"status":"pending"');
    } finally { await f.tools.dispose({}); }
    for (const argv of [
        ['tools', 'call', 'fixture_write'], ['tools', 'call', 'fixture_write', '--input-file', '-', '--choice', 'allow'],
        ['tools', 'show', '..'], ['tools', 'list', '--limit', '101'], ['tools', 'list', '--limit', '1', '--limit', '2'],
    ]) {
        const bad = toolCliFixture();
        try { expect(await runOmCli({ argv, runtime: bad.runtime })).toMatchObject({ ok: false }); expect(bad.requests).toEqual([]); }
        finally { await bad.tools.dispose({}); }
    }
    for (const file of ['{', JSON.stringify('x'.repeat(65537))]) {
        const bad = toolCliFixture({ file });
        try { expect(await runOmCli({ argv: ['tools', 'call', 'fixture_write', '--input-file', '-', '--json'], runtime: bad.runtime })).toMatchObject({ ok: false }); expect(bad.requests).toEqual([]); }
        finally { await bad.tools.dispose({}); }
    }
});

it('reserves financial identity before verification and cancellation cannot reopen the pending operation', async () => {
    const f = financialFixture({ policy: 'generation', amounts: [300] });
    const ready = Promise.withResolvers<void>(); const release = Promise.withResolvers<void>();
    const prepare = f.definition.prepareEffect!;
    f.definition.prepareEffect = async input => { ready.resolve(); await release.promise; return prepare(input); };
    try {
        const first = f.tools.dispatch({ context: agent, call: f.calls[0] });
        await ready.promise;
        expect(value({ result: await f.tools.dispatch({ context: agent, call: f.calls[0] }) }).status).toBe('pending');
        await f.revoke(); release.resolve();
        expect(await first).toMatchObject({ ok: false, error: { code: 'cancelled' } });
        expect(value({ result: await f.tools.operation({ context: owner, operationId: f.calls[0].operationId }) }).status).toBe('cancelled');
        expect(f.effects).toEqual([]);
        expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { release.resolve(); await f.tools.dispose({}); }
});

it('reads instructions without a card and re-resolves removal before another invocation', async () => {
    const f = fixture({}); const addons = addonFixture();
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>,
        authorize: () => ({ ok: true, value: undefined }), definitions: input => buildOmToolDefinitions({ ...input, services: f.services, addons }) });
    try {
        const catalog = value({ result: await tools.list({ context: owner, limit: 100 }) }).items;
        const source = catalog.find(tool => tool.name.startsWith('addon_plugin_'))!;
        expect(await tools.dispatch({ context: agent, call: { name: source.name, operationId: 'addon-operation', input: {} } })).toMatchObject({ value: { status: 'completed', output: { instructions: 'Fixture contribution' } } });
        expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
        addons.addons.list = async () => ({ ok: true, value: { items: [], cursor: null } });
        expect(await tools.dispatch({ context: agent, call: { name: source.name, operationId: 'after-removal', input: {} } })).toMatchObject({ ok: false });
        expect(value({ result: await tools.list({ context: owner, limit: 100 }) }).items.some(tool => tool.name === source.name)).toBe(false);
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('typed backend effects cannot be disguised by combining them with read/write/generation/spend', async () => {
    for (const effect of ['conversion', 'halt_stop'] as const) {
        const f = fixture({}); f.definition.effects = ['write', 'generation', 'ad_spend', effect];
        try {
            expect(toolPolicy({ effects: f.definition.effects })).toBe('internal');
            expect(await f.tools.dispatch({ context: agent, call: f.call })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(f.effects).toEqual([]);
        } finally { await f.tools.dispose({}); }
    }
});

// A5: same dispatcher and real Jini wire/props validation, no browser/vendor I/O.
import { buildUiToolDefinitions, prepareUiSurface, checkedSurfaceAcknowledgement, confirmChartRender } from '../src/ui-tools.js';
import type { UiFrontendPort } from '../src/ui-tools.js';
import { createLiveChartSurfaces } from '../src/chart-surfaces.js';

/** Captured approval evidence; each fixture owns its audit records. */
function answerAudit() {
    const answers: unknown[] = [];
    return { answers, async recordAnswer(input: { answer: unknown }) {
        answers.push(structuredClone(input.answer));
        return { ok: true as const, value: undefined };
    } };
}

it('reports a chart fallback as a failure while allowing an explicitly requested table', () => {
    const value = { status: 'rendered', surfaceId: 'chart', runId: 'run', invocationId: 'invoke', frontendSessionId: 'studio', placement: 'chat' };
    const components = [{ component: 'chart.spec', spec: { kind: 'bar' } }];
    const fallback = { renderer: 'table fallback' };
    const echarts = { renderer: 'plugin.echarts' };
    expect(confirmChartRender({ components, result: { ok: true, value: { ...value, charts: [fallback] } } }))
        .toMatchObject({ ok: false, error: { code: 'unavailable', message: 'The chart could not be rendered. Studio displays its data as a table fallback.' } });
    expect(confirmChartRender({ components, result: { ok: true, value: { ...value, charts: [echarts] } } })).toMatchObject({ ok: true });
    const withTable = [...components, { component: 'chart.spec', spec: { kind: 'table' } }];
    expect(confirmChartRender({ components: withTable, result: { ok: true, value: { ...value, charts: [echarts, fallback] } } })).toMatchObject({ ok: true });
    expect(confirmChartRender({ components: withTable, result: { ok: true, value: { ...value, charts: [fallback, fallback] } } })).toMatchObject({ ok: false });
});

const uiComponents: ToolCall['input'][] = [{ id: 'root', component: 'Column', children: ['text'] }, { id: 'text', component: 'Text', text: 'Fixture' }];
async function uiFixture(required: { acknowledge?: 'rendered' | 'sent'; foreignRun?: boolean } = {}) {
    const base = fixture({}); const delivered: unknown[] = [];
    const frontend: UiFrontendPort = {
        async acknowledge() { return { ok: true, value: undefined }; },
        async page(input) { delivered.push(input); return { ok: true, value: { clicked: true } }; },
        async render(input) {
            delivered.push(input);
            return { ok: true, value: { status: required.acknowledge ?? 'rendered', surfaceId: input.surfaceId,
                invocationId: 'invocation', runId: required.foreignRun ? 'foreign' : input.context.runId!, frontendSessionId: 'frontend' } };
        },
    };
    await base.tools.dispose({});
    const definitions = buildUiToolDefinitions({ runtime: base, frontend });
    const tools = createOmTools({ ...base, confirmations: base.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>,
        authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: definitions }; } });
    return { ...base, frontend, definitions, tools, delivered };
}
it('exposes only meta tools and dispatches render and page actions to the authenticated Studio run', async () => {
    const f = await uiFixture();
    const grants = { async verify() { return { ok: true as const, value: { ...f.grant, capabilities: ['context', 'events', 'cli', 'tools'] } }; } };
    try {
        const response = await handleOmRequest({ ...f, grants, request: { method: 'POST', path: '/api/agent/v1/mcp',
            body: { jsonrpc: '2.0', id: 'cli-catalog', method: 'tools/list', params: {} } } });
        const listed = response.body as { result: { tools: { name: string }[] } };
        expect(listed.result.tools.map(({ name }) => name)).toEqual(Object.values(META_TOOLS));
        const rendered = await handleOmRequest({ ...f, grants, request: { method: 'POST', path: '/api/agent/v1/mcp',
            body: { jsonrpc: '2.0', id: 'cli-draw', method: 'tools/call', params: { name: META_TOOLS.execute, arguments: scriptedCall('assistant_render_ui', { components: uiComponents }).input } } } });
        const body = rendered.body as { result: { content: { text: string }[] } };
        expect(JSON.parse(body.result.content[0].text)).toMatchObject({ status: 'completed', output: { status: 'rendered' } });
        const page = await handleOmRequest({ ...f, grants, request: { method: 'POST', path: '/api/agent/v1/mcp',
            body: { jsonrpc: '2.0', id: 'cli-page', method: 'tools/call', params: {
                name: META_TOOLS.execute, arguments: scriptedCall('page.click', { handle: 'fixture-element' }).input,
            } } } });
        expect(rpcToolOutcome({ body: page.body })).toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(f.delivered).toEqual(expect.arrayContaining([expect.objectContaining({
            context: expect.objectContaining({ runId: f.grant.runId }),
        })]));
    } finally { await f.tools.dispose({}); }
});
it('publishes the Studio navigation tools without advertising an unbound file upload', async () => {
    const f = await uiFixture();
    try {
        for (const name of ['navigation.list', 'navigation.open', 'page.context', 'page.scroll', 'page.press_key', 'page.go_back', 'page.wait_for']) {
            expect(await f.tools.describe({ context: agent, name })).toMatchObject({ ok: true, value: { name } });
        }
        expect(await f.tools.describe({ context: agent, name: 'page.upload_file' })).toMatchObject({ ok: false });
    } finally { await f.tools.dispose({}); }
});
it('discovers charts and describes published Zod 3 props as plain JSON through the existing SDK', async () => {
    const f = await uiFixture();
    const search = await f.tools.dispatch({ context: agent, call: { name: 'search_components', input: { query: 'chart' }, operationId: 'search-chart' } });
    expect(search).toMatchObject({ ok: true, value: { status: 'completed', output: expect.arrayContaining([
        expect.objectContaining({ id: 'recharts.bar-chart' }), expect.objectContaining({ id: 'chart.spec' }),
    ]) } });
    const describe = await f.tools.dispatch({ context: agent, call: { name: 'describe_component', input: { id: 'recharts.bar-chart' }, operationId: 'describe-chart' } });
    expect(describe).toMatchObject({ ok: true, value: { output: { propsSchema: { type: 'object', required: expect.arrayContaining(['data', 'categoryKey', 'valueKey']) } } } });
    const generic = await f.tools.dispatch({ context: agent, call: { name: 'describe_component', input: { id: 'chart.spec' }, operationId: 'describe-chart-spec' } });
    expect(generic).toMatchObject({ ok: true, value: { output: { propsSchema: { type: 'object', required: ['spec'] } } } });
    expect(f.delivered).toEqual([]); await f.tools.dispose({});
});
it('renders without a card and returns the real browser acknowledgement', async () => {
    const f = await uiFixture(); const call = { name: 'assistant_render_ui', input: { components: uiComponents }, operationId: 'surface-operation' };
    expect(await f.tools.dispatch({ context: agent, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(await f.tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
    expect(await f.tools.operation({ context: agent, operationId: call.operationId })).toMatchObject({ ok: true, value: { status: 'completed', output: { status: 'rendered', runId: 'run' } } });
    await f.tools.dispatch({ context: agent, call }); expect(f.delivered).toHaveLength(1); await f.tools.dispose({});
});
const weeklyChart = [
    { id: 'root', component: 'Column', children: ['chart'] },
    { id: 'chart', component: 'chart.spec', spec: { kind: 'combo', title: 'Weekly spend and clicks', categoryKey: 'week',
        series: [{ key: 'spend', label: 'Spend (USD)' }, { key: 'clicks', label: 'Clicks' }],
        data: [{ week: 'Nov 2', spend: 86.75, clicks: 1024 }, { week: 'Nov 9', spend: 125.51, clicks: 1358 }] } },
];
const cpcChart = [
    { id: 'root', component: 'Column', children: ['chart'] },
    { id: 'chart', component: 'chart.spec', spec: { kind: 'line', title: 'Cost per click by week', categoryKey: 'week',
        series: [{ key: 'cpc', label: 'CPC (USD)' }], data: [{ week: 'Nov 2', cpc: 0.08 }, { week: 'Nov 9', cpc: 0.12 }] } },
];
function chartUiFixture() {
    const surfaces = createLiveChartSurfaces();
    const renders: { surfaceId: string; components: unknown[] }[] = [];
    const replacements: unknown[][] = [];
    const frontend: UiFrontendPort = {
        async acknowledge() { return { ok: true, value: undefined }; },
        async page() { return { ok: true, value: {} }; },
        async render(input) {
            renders.push({ surfaceId: input.surfaceId, components: surfaceComponents({ messages: input.messages }) });
            const ack: SurfaceAcknowledgement = { status: 'rendered', surfaceId: input.surfaceId, invocationId: 'invocation-' + renders.length,
                runId: input.context.runId!, frontendSessionId: 'frontend', placement: 'playground', charts: [{ renderer: 'fixture' }] };
            surfaces.remember({ conversationId: 'thread', result: ack, messages: input.messages });
            return { ok: true, value: ack };
        },
        async chartSurface(input) {
            if (input.input.action === 'read') return surfaces.read({ conversationId: 'thread', surfaceId: input.input.surfaceId });
            return surfaces.applyEdit({ conversationId: 'thread', edit: input.input, replace: async ({ surfaceId, components }) => {
                replacements.push(components);
                const messages = prepareUiSurface({ surfaceId, input: { components }, clock: { now: () => 0 }, ids: { next: () => 'unused' } });
                if (!messages.ok) return messages;
                return { ok: true, value: { status: 'rendered', surfaceId, invocationId: 'replacement-' + replacements.length,
                    runId: input.context.runId!, frontendSessionId: 'frontend', placement: 'playground', charts: [{ renderer: 'fixture' }] } };
            } });
        },
    };
    const tool = buildUiToolDefinitions({ runtime: { clock: { now: () => 0 }, ids: { next: () => 'surface-' + (renders.length + 1) } }, frontend })
        .find(item => item.name === 'assistant_render_ui')!;
    return { renders, replacements, surfaces, tool };
}
function surfaceComponents({ messages }: { messages: readonly unknown[] }): unknown[] {
    return (messages[1] as { updateComponents: { components: unknown[] } }).updateComponents.components;
}
it('adds a second card for a chart render without a target, so charts can sit side by side', async () => {
    const f = chartUiFixture();
    expect(await f.tool.invoke({ context: agent, input: { components: weeklyChart } })).toMatchObject({ ok: true, value: { status: 'rendered', surfaceId: 'surface-1' } });
    expect(await f.tool.invoke({ context: agent, input: { components: cpcChart } })).toMatchObject({ ok: true, value: { status: 'rendered', surfaceId: 'surface-2' } });
    expect(f.renders.map(item => item.surfaceId)).toEqual(['surface-1', 'surface-2']);
    expect(f.replacements).toEqual([]);
});
it('updates the targeted chart card in place at the next revision', async () => {
    const f = chartUiFixture();
    await f.tool.invoke({ context: agent, input: { components: weeklyChart } });
    await f.tool.invoke({ context: agent, input: { components: cpcChart } });
    expect(await f.tool.invoke({ context: agent, input: { components: cpcChart, target: 'surface-1' } })).toMatchObject({ ok: true,
        value: { status: 'rendered', surfaceId: 'surface-1', revision: 2, placement: 'playground' } });
    expect(await f.tool.invoke({ context: agent, input: { components: weeklyChart, target: 'surface-1' } })).toMatchObject({ ok: true,
        value: { surfaceId: 'surface-1', revision: 3 } });
    expect(f.renders).toHaveLength(2);
    expect(f.replacements).toEqual([cpcChart, weeklyChart]);
    expect(f.surfaces.read({ conversationId: 'thread', surfaceId: 'surface-2' })).toMatchObject({ ok: true, value: { surfaceId: 'surface-2', revision: 1 } });
});
it('fails a render whose target is not a live chart card in this chat', async () => {
    const f = chartUiFixture();
    await f.tool.invoke({ context: agent, input: { components: weeklyChart } });
    expect(await f.tool.invoke({ context: agent, input: { components: cpcChart, target: 'surface-9' } })).toMatchObject({ ok: false });
    expect(f.renders).toHaveLength(1);
    expect(f.replacements).toEqual([]);
});
it('keeps a separate card for a non-chart render after a chart', async () => {
    const f = chartUiFixture();
    await f.tool.invoke({ context: agent, input: { components: weeklyChart } });
    expect(await f.tool.invoke({ context: agent, input: { components: [{ id: 'root', component: 'Row', children: ['option'] },
        { id: 'option', component: 'shadcn.card', title: 'Detail', content: 'Rows' }] } }))
        .toMatchObject({ ok: true, value: { status: 'rendered', surfaceId: 'surface-2' } });
    expect(f.renders).toHaveLength(2);
    expect(f.replacements).toEqual([]);
});
it('reports missing browser transport and never creates a page approval', async () => {
    const f = fixture({}); const definitions = buildUiToolDefinitions({ runtime: null });
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>, authorize: () => ({ ok: true, value: undefined }),
        async definitions() { return { ok: true, value: definitions }; } });
    const result = await tools.dispatch({ context: agent, call: { name: 'page.click', input: { handle: 'save' }, operationId: 'page' } });
    expect(result).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
    expect(definitions.find(tool => tool.name === 'page.click')?.unavailableReason).toContain('no authenticated frontend-session transport');
    expect(value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
    await tools.dispose({}); await f.tools.dispose({});
});
for (const [name, components] of [
    ['unknown component', [{ id: 'root', component: 'Unregistered' }]],
    ['invalid Text props', [{ id: 'root', component: 'Text', text: 123 }]],
    ['missing root', [{ id: 'text', component: 'Text', text: 'fixture' }]],
    ['missing child', [{ id: 'root', component: 'Column', children: ['absent'] }]],
    ['cycle', [{ id: 'root', component: 'Column', children: ['root'] }]],
    ['duplicate ID', [{ id: 'root', component: 'Text', text: 'one' }, { id: 'root', component: 'Text', text: 'two' }]],
    ['aggregate expansion', [{ id: 'root', component: 'Column', children: Array(100).fill('text') }, { id: 'text', component: 'Text', text: 'fixture' }]],
] as const) it('rejects A2UI ' + name + ' before frontend delivery', async () => {
    const f = fixture({});
    expect(prepareUiSurface({ ...f, surfaceId: 'surface', input: { components } })).toMatchObject({ ok: false });
    await f.tools.dispose({});
});
it('accepts neutral chart wire IDs without a chart npm dependency', async () => {
    const f = fixture({});
    expect(prepareUiSurface({ ...f, surfaceId: 'surface', input: { components: [{ id: 'root', component: 'recharts.bar-chart', data: [{ name: 'A', count: 2 }], categoryKey: 'name', valueKey: 'count' }] } })).toMatchObject({ ok: true });
    await f.tools.dispose({});
});
it.each([{ kind: 'line', keys: ['a', 'b'] }, { kind: 'bar', keys: ['a', 'b', 'c', 'd'] }])('accepts a neutral multi-series $kind from the assistant', async ({ kind, keys }) => {
    const f = fixture({});
    try {
        const input = { components: [{ id: 'root', component: 'chart.spec', spec: {
            kind, data: [{ name: 'A', a: 2, b: 4, c: 8, d: 16 }], categoryKey: 'name', series: keys.map(key => ({ key })),
        } }] };
        expect(prepareUiSurface({ ...f, surfaceId: 'surface', input })).toMatchObject({
            ok: true, value: [{ createSurface: { surfaceProperties: { displayOnly: true } } }, { updateComponents: { surfaceId: 'surface' } }],
        });
    } finally { await f.tools.dispose({}); }
});
it('never turns sent or foreign acknowledgements into rendered', async () => {
    const input = { status: 'sent', surfaceId: 'surface', invocationId: 'invocation', runId: 'run', frontendSessionId: 'frontend' };
    expect(checkedSurfaceAcknowledgement({ input, surfaceId: 'surface', runId: 'run' })).toEqual({ ok: true, value: input });
    expect(checkedSurfaceAcknowledgement({ input, surfaceId: 'surface', runId: 'foreign' })).toMatchObject({ ok: false });
    expect(checkedSurfaceAcknowledgement({ input: {}, surfaceId: 'surface', runId: 'run' })).toMatchObject({ ok: false });
});
it('authenticates acknowledgement identity before passing it to the frontend host', async () => {
    const f = await uiFixture(); f.services.ui = { runtime: f, frontend: f.frontend };
    const response = await handleOwnerRequest({ context: owner, services: f.services,
        request: { method: 'POST', path: '/api/runs/run/surfaces', body: { status: 'rendered', surfaceId: 'surface', invocationId: 'invocation', runId: 'foreign', frontendSessionId: 'frontend' } } });
    expect(response.status).toBe(400); expect(f.delivered).toEqual([]); await f.tools.dispose({});
});

/** Shared relay cases exercise its direct port and the actual owner HTTP translation. */
async function frontendFixture(required: { throughHttp: boolean; watch?: boolean; disconnected?(input: { context: CallContext; runId: string }): Promise<void> }) {
    const f = fixture({}); let live = true; let timerId = 0;
    const timers = new Map<number, { delayMs: number; callback(): void }>();
    const relay = createFrontendSessions({ clock: f.clock, ids: f.ids, randomToken: () => 'fixture-bind-' + f.ids.next(),
        schedule(input) { const id = ++timerId; timers.set(id, input); return () => { timers.delete(id); }; },
        authorize: input => live || input.context.principal.kind === 'owner' ? { ok: true, value: undefined }
            : { ok: false, error: { code: 'expired', message: 'Fixture run revoked', retryable: false } },
        disconnected: required.disconnected ?? (input => f.tools.cancel(input, { keepWaitingCards: true })) });
    f.services.ui = { runtime: { clock: f.clock, ids: f.ids }, frontend: relay.frontend, sessions: relay };
    const request = (input: { method: 'GET' | 'POST'; path: string; body?: unknown; query?: Record<string, string>; context?: CallContext; signal?: AbortSignal }) => {
        const args = { request: input, context: input.context ?? owner, services: f.services };
        return required.throughHttp ? handleOwnerRequest(args) : relay.handle(args);
    };
    const disconnect = new AbortController();
    const attached = await request({ method: 'GET', path: '/api/frontend-sessions/stream', query: { capabilities: 'page.find_elements,page.navigate,page.click' + (required.watch ? ',' + watchCapability : '') }, signal: disconnect.signal });
    const stream = attached.stream!.chunks[Symbol.asyncIterator]();
    const next = async () => {
        const chunk = await stream.next();
        if (chunk.done) throw new Error('Fixture stream closed');
        return JSON.parse(new TextDecoder().decode(chunk.value).slice(6).trim()) as { sessionId: string; bindToken: string; invocationId: string; runId: string; frontendSessionId: string; type: string };
    };
    const attachment = await next();
    const bind = (input: { token?: string; context?: CallContext; runId?: string } = {}) => relay.bindRun({ context: input.context ?? agent,
        runId: input.runId ?? 'run', expiresAt: 301000, frontendSessionId: attachment.sessionId, frontendBindToken: input.token ?? attachment.bindToken, watch: required.watch });
    const bound = bind(); if (!bound.ok) throw new Error(bound.error.message); await next();
    return { ...f, relay, request, next, attachment, bind, timers, disconnect, stream: attached.stream!,
        async revoke() { live = false; await f.revoke(); await relay.endRun({ context: owner, runId: 'run', status: 'cancelled' }); },
        async dispose() { await relay.dispose({}); await f.tools.dispose({}); },
    };
}
for (const throughHttp of [false, true]) describe('bound frontend relay / ' + (throughHttp ? 'owner-http' : 'direct-port'), () => {
    it('binds by current token and returns the observed browser output exactly once', async () => {
        const f = await frontendFixture({ throughHttp });
        try {
            const result = f.relay.frontend.page({ context: agent, name: 'page.find_elements', input: {} });
            const invocation = await f.next(); expect(invocation).toMatchObject({ type: 'invocation', runId: 'run', frontendSessionId: f.attachment.sessionId, capabilityId: 'page.find_elements' });
            const body = { invocationId: invocation.invocationId, ok: true, output: { elements: [{ handle: 'appearance-mode', label: 'Appearance' }] } };
            const path = '/api/frontend-sessions/' + f.attachment.sessionId + '/responses';
            expect((await f.request({ method: 'POST', path, body })).status).toBe(200);
            expect(await result).toEqual({ ok: true, value: body.output });
            expect((await f.request({ method: 'POST', path, body })).status).toBe(403);
        } finally { await f.dispose(); }
        expect(f.timers.size).toBe(0);
    });
    it('rejects cross-owner and cross-session responses without settling the right invocation', async () => {
        const f = await frontendFixture({ throughHttp });
        try {
            const result = f.relay.frontend.page({ context: agent, name: 'page.navigate', input: { page: 'settings' } });
            const invocation = await f.next();
            const body = { invocationId: invocation.invocationId, ok: true, output: { navigated: 'settings' } };
            const path = '/api/frontend-sessions/' + f.attachment.sessionId + '/responses';
            expect((await f.request({ method: 'POST', path, body, context: { ...owner, scope: { ...owner.scope, ownerId: 'foreign' } } })).status).toBe(403);
            expect((await f.request({ method: 'POST', path: '/api/frontend-sessions/foreign/responses', body })).status).toBe(403);
            expect((await f.request({ method: 'POST', path, body })).status).toBe(200);
            expect(await result).toEqual({ ok: true, value: body.output });
        } finally { await f.dispose(); }
    });
    it.each([
        { message: '"decks" is not a published page. Available: ' + '/slides (Slides), '.repeat(80),
            error: { code: 'invalid_input', message: '"decks" is not a Studio page. Read navigation.list for the page IDs.' } },
        { message: 'This control cannot be clicked by the assistant. Use the tool catalog for business actions.',
            error: { code: 'invalid_input', message: 'This control cannot be clicked by the assistant. Use the tool catalog for business actions.' }, capability: 'page.click' },
        { message: 'Entity "gone" was not found on /slides. List the screen\'s items to get valid ids.', error: { code: 'invalid_input', reason: 'not_found' } },
    ])('tells the model why the browser refused a page / $error', async ({ message, error, capability }) => {
        const f = await frontendFixture({ throughHttp });
        try {
            const result = f.relay.frontend.page({ context: agent, name: capability ?? 'page.navigate', input: capability ? { handle: 'draft-control' } : { page: 'decks' } });
            const { invocationId } = await f.next();
            const path = '/api/frontend-sessions/' + f.attachment.sessionId + '/responses';
            expect((await f.request({ method: 'POST', path, body: { invocationId, ok: false, message } })).status).toBe(200);
            expect(await result).toMatchObject({ ok: false, error });
        } finally { await f.dispose(); }
    });
    it('requires matching rendered evidence and does not complete on sent alone', async () => {
        const f = await frontendFixture({ throughHttp });
        try {
            let settled = false;
            const result = f.relay.frontend.render({ context: agent, surfaceId: 'surface', messages: [{ version: 'v1.0', createSurface: { surfaceId: 'surface', catalogId: 'fixture', dataModel: {} } }] });
            void result.then(() => { settled = true; });
            const surface = await f.next(); expect(surface.type).toBe('a2ui');
            const identity = { surfaceId: 'surface', invocationId: surface.invocationId, runId: 'run', frontendSessionId: f.attachment.sessionId };
            expect(await f.relay.frontend.acknowledge({ context: owner, result: { ...identity, runId: 'foreign', status: 'rendered' } })).toMatchObject({ ok: false });
            expect(await f.relay.frontend.acknowledge({ context: owner, result: { ...identity, status: 'sent' } })).toMatchObject({ ok: true });
            await Promise.resolve(); expect(settled).toBe(false);
            expect(await f.relay.frontend.acknowledge({ context: owner, result: { ...identity, status: 'rendered' } })).toMatchObject({ ok: true });
            expect(await result).toEqual({ ok: true, value: { ...identity, status: 'rendered' } });
        } finally { await f.dispose(); }
    });
    it('cancellation voids page calls and cards and denies late browser acknowledgements', async () => {
        const f = await frontendFixture({ throughHttp });
        try {
            await f.tools.dispatch({ context: agent, call: f.call });
            const card = value({ result: await f.tools.card({ context: owner, operationId: f.call.operationId }) }); expect(card).not.toBeNull();
            const result = f.relay.frontend.page({ context: agent, name: 'page.click', input: { handle: 'appearance-mode' } });
            const invocation = await f.next(); await f.revoke();
            expect(await result).toMatchObject({ ok: false, error: { code: 'cancelled' } });
            expect((await f.request({ method: 'POST', path: '/api/frontend-sessions/' + f.attachment.sessionId + '/responses',
                body: { invocationId: invocation.invocationId, ok: true, output: {} } })).status).toBe(403);
            expect(await f.tools.card({ context: owner, operationId: f.call.operationId })).toEqual({ ok: true, value: null });
            expect(await f.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card!.cardId, operationId: card!.operationId, argumentsDigest: card!.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: false });
            expect(f.effects).toEqual([]);
        } finally { await f.dispose(); }
    });
    it('disconnect invalidates the attachment token and keeps the waiting card answerable', async () => {
        const f = await frontendFixture({ throughHttp });
        try {
            await f.tools.dispatch({ context: agent, call: f.call });
            const result = f.relay.frontend.page({ context: agent, name: 'page.navigate', input: { page: 'settings' } }); await f.next();
            f.disconnect.abort(); expect(await result).toMatchObject({ ok: false, error: { code: 'cancelled' } });
            expect(f.bind()).toMatchObject({ ok: false });
            // Waits for the disconnect cleanup, so the card below is read after it ran.
            await f.relay.endRun({ context: owner, runId: 'run', status: 'completed' });
            expect(f.effects).toEqual([]); expect(f.timers.size).toBe(0);
            const card = value({ result: await f.tools.card({ context: owner, operationId: f.call.operationId }) }); expect(card).not.toBeNull();
            expect(await f.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card!.cardId, operationId: card!.operationId, argumentsDigest: card!.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
            expect(f.effects).toEqual([{ value: 7 }]);
        } finally { await f.dispose(); }
    });
    it('refuses stale tokens, foreign owners, unclaimed capabilities and oversized replies', async () => {
        const f = await frontendFixture({ throughHttp });
        try {
            expect(f.bind({ token: 'old-token', runId: 'other' })).toMatchObject({ ok: false });
            expect(f.bind({ runId: 'other', context: { ...agent, scope: { ...agent.scope, workspaceId: 'foreign' } } })).toMatchObject({ ok: false });
            expect(await f.relay.frontend.page({ context: agent, name: 'page.fill', input: { handle: 'appearance-mode', text: 'dark' } })).toMatchObject({ ok: false });
            const result = f.relay.frontend.page({ context: agent, name: 'page.navigate', input: { page: 'settings' } }); const invocation = await f.next();
            expect((await f.request({ method: 'POST', path: '/api/frontend-sessions/' + f.attachment.sessionId + '/responses',
                body: { invocationId: invocation.invocationId, ok: true, output: 'x'.repeat(65536) } })).status).toBe(400);
            const deadline = [...f.timers.values()].find(timer => timer.delayMs === 15000)!; deadline.callback();
            expect(await result).toMatchObject({ ok: false, error: { code: 'expired' } });
        } finally { await f.dispose(); }
    });
});

it('refuses unknown A2UI tool IDs at catalog dispatch without an approval card', async () => {
    const f = await frontendFixture({ throughHttp: true });
    try {
        const call = { ...f.call, name: 'unknown_surface_tool' };
        const request = { method: 'POST' as const, path: '/api/tools/call', body: { call, runId: 'run', frontendSessionId: f.attachment.sessionId } };
        const dispatched = await handleOwnerRequest({ services: f.services, context: owner, request });
        expect(dispatched.body).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
        expect(await f.tools.card({ context: owner, operationId: call.operationId })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(f.effects).toEqual([]);
    } finally { await f.dispose(); }
});

it('surface tool calls use the existing exact card, and cancellation prevents its effect', async () => {
    const f = await frontendFixture({ throughHttp: true });
    try {
        const request = { method: 'POST' as const, path: '/api/tools/call', body: { call: f.call, runId: 'run', frontendSessionId: f.attachment.sessionId } };
        const dispatched = await handleOwnerRequest({ services: f.services, context: owner, request });
        expect(dispatched.body).toMatchObject({ ok: true, value: { status: 'pending' } }); expect(f.effects).toEqual([]);
        const card = value({ result: await f.tools.card({ context: owner, operationId: f.call.operationId }) });
        await f.revoke();
        expect(await f.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card!.cardId, operationId: card!.operationId, argumentsDigest: card!.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: false });
        expect(f.effects).toEqual([]);
        const foreign = await handleOwnerRequest({ services: f.services, context: owner, request: { ...request,
            body: { call: { ...f.call, operationId: 'other' }, runId: 'run', frontendSessionId: 'foreign' } } });
        expect(foreign.status).toBe(403);
    } finally { await f.dispose(); }
});

it('authenticates the real frontend stream and carries its binding through a sandbox run', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-a5b-'));
    const studioRoot = join(directory, 'studio'); const stateRoot = join(directory, 'state');
    await fs.mkdir(studioRoot); await fs.writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Frontend fixture</title>');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const nativeIo = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    // The real stream and sandbox agent do not depend on installed provider packages.
    const io = { ...nativeIo, addonEffects: bundledFixtureAddons({ io: nativeIo, pluginIds: [] }) };
    const args = { env: { OM_STATE_ROOT: stateRoot }, io,
        clock: { now: () => Date.now() }, ids: { next: () => randomUUID() }, observer: { observe() {} } };
    let server: Awaited<ReturnType<typeof bootServer>> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
        server = await bootServer(args); const booted = value({ result: server }); const origin = new URL(booted.studioUrl).origin;
        const path = '/api/frontend-sessions/stream?capabilities=page.navigate';
        const locked = await fetch(origin + '/api/settings/local-access', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ localAccess: 'locked' }) });
        expect(locked.status).toBe(200); await locked.body?.cancel();
        expect((await fetch(origin + path)).status).toBe(401);
        const bootstrap = await fetch(booted.studioUrl, { redirect: 'manual' }); const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0];
        const headers = { cookie, origin, 'content-type': 'application/json' };
        const stream = await fetch(origin + path, { headers }); expect(stream.status).toBe(200); expect(stream.headers.get('content-type')).toContain('text/event-stream');
        reader = stream.body!.getReader(); const buffered = { text: '' };
        const attachment = await readFrontendSseFrame({ reader, buffered }) as { sessionId: string; bindToken: string };
        const body = { prompt: 'Sandbox fixture only', frontendSessionId: attachment.sessionId, frontendBindToken: attachment.bindToken };
        const run = await fetch(origin + '/api/runs', { method: 'POST', headers, body: JSON.stringify(body) });
        expect(run.status).toBe(200); const receipt = await run.json() as { value: { runId: string } };
        expect(receipt.value.runId).toBeTruthy();
        const binding = await readFrontendSseFrame({ reader, buffered }) as { runId: string; type: string };
        expect(binding).toMatchObject({ type: 'bound', runId: receipt.value.runId });
        expect(JSON.stringify(receipt)).not.toContain(attachment.bindToken);
        const events = await (await fetch(origin + '/api/runs/' + receipt.value.runId + '/events?after=0', { headers })).text();
        expect(events).not.toContain(attachment.bindToken);
        const foreign = await fetch(origin + '/api/runs', { method: 'POST', headers,
            body: JSON.stringify({ ...body, frontendBindToken: 'stale-fixture-token' }) });
        expect(foreign.status).toBe(403);
        const catalog = await fetch(origin + '/api/addons/v1/packages?kind=agent-plugin&limit=1', { headers });
        expect(value({ result: await catalog.json() as Outcome<AddonList> }).items).toEqual([]);
    } finally {
        await reader?.cancel(); if (server?.ok) await server.value.stop({}); await removeStateRoot({ path: stateRoot }); await fs.rm(directory, { recursive: true, force: true });
    }
});

it('removes queued page invocations when a run is cancelled before the browser pulls them', async () => {
    const f = await frontendFixture({ throughHttp: true });
    try {
        const first = f.relay.frontend.page({ context: agent, name: 'page.click', input: { handle: 'appearance-mode' } });
        const second = f.relay.frontend.page({ context: agent, name: 'page.navigate', input: { page: 'settings' } });
        await f.revoke();
        expect(await first).toMatchObject({ ok: false, error: { code: 'cancelled' } });
        expect(await second).toMatchObject({ ok: false, error: { code: 'cancelled' } });
        expect(await f.next()).toMatchObject({ type: 'voided', runId: 'run', frontendSessionId: f.attachment.sessionId });
    } finally { await f.dispose(); }
});

// The voided frame reaches the browser ahead of the polled error event, so it says why the run failed.
it('tells the browser why a run failed in the frame that ends it', async () => {
    const f = await frontendFixture({ throughHttp: true });
    try {
        const failure = { category: 'AGENT_AUTH_REQUIRED', detail: 'Incorrect API key provided.' };
        await f.relay.endRun({ context: owner, runId: 'run', status: 'interrupted', failure });
        expect(await f.next()).toMatchObject({ type: 'voided', runId: 'run', status: 'interrupted', failure });
    } finally { await f.dispose(); }
});

/** Fixture parser handles split/coalesced SSE packets and ignores heartbeat comments. */
async function readFrontendSseFrame(required: { reader: ReadableStreamDefaultReader<Uint8Array>; buffered: { text: string } }): Promise<unknown> {
    while (true) {
        const end = required.buffered.text.indexOf('\n\n');
        if (end >= 0) {
            const frame = required.buffered.text.slice(0, end); required.buffered.text = required.buffered.text.slice(end + 2);
            if (frame.startsWith('data: ')) return JSON.parse(frame.slice(6)) as unknown;
            continue;
        }
        const chunk = await required.reader.read();
        if (chunk.done) throw new Error('Frontend stream ended before the fixture frame');
        required.buffered.text += new TextDecoder().decode(chunk.value);
        if (required.buffered.text.length > 131072) throw new Error('Fixture SSE bound exceeded');
    }
}

/** Restart seam uses the production SQLite transaction bridge and the same definition/effect capture. */
function durableFixture({ backend, observer }: { backend: 'memory' | 'sql'; observer?: ObserverPort }) {
    const base = fixture({ observer });
    const native = new Database(':memory:');
    for (const path of ['../../../features/safety/migrations/0002_confirmations.sql', '../migrations/0003_tool_operations.sql', '../migrations/0021_tool_operation_receipts.sql'])
        native.exec(readFileSync(new URL(path, import.meta.url), 'utf8'));
    const { unit } = bindServerDatabase({ native, context: owner, observer: base.observer });
    const db: SafetySqlDatabase = unit;
    const memory = createMemoryToolOperationStore({});
    const memoryCards = createMemoryConfirmationExchange({ ...base, ...answerAudit() });
    let agentActive = true;
    function open(input: { store?: ToolOperationStore; confirmations?: ConfirmationExchangePort } = {}) {
        const store = input.store ?? (backend === 'sql' ? createSqlToolOperationStore({ unit }) : memory);
        const confirmations: ConfirmationExchangePort = input.confirmations ?? (backend === 'sql' ? createSqlConfirmationExchange({ ...base, db, ...answerAudit() }) : memoryCards);
        const tools = createOmTools({ ...base, store, confirmations, definitions: async () => ({ ok: true, value: [base.definition] }),
            authorize: ({ context }) => context.principal.kind === 'owner' || agentActive
                ? { ok: true, value: undefined } : { ok: false, error: { code: 'expired', message: 'Old agent run revoked', retryable: false } } });
        return { tools, confirmations, store };
    }
    return { ...base, open, revokeAgent() { agentActive = false; }, async close() { await base.tools.dispose({}); native.close(); } };
}

it('records a successful approved dispatch after a transient terminal snapshot failure', async () => {
    const f = durableFixture({ backend: 'sql' });
    const { store } = f.open();
    let completedSaves = 0;
    const first = f.open({ store: { ...store, async save(input) {
        if (input.operation.state.status === 'completed' && ++completedSaves === 1)
            return { ok: false, error: { code: 'unavailable', message: 'Fixture terminal save failure', retryable: false } };
        return store.save(input);
    } } });
    try {
        value({ result: await first.tools.dispatch({ context: agent, call: f.call }) });
        const card = value({ result: await first.tools.card({ context: owner, operationId: f.call.operationId }) })!;
        value({ result: await first.tools.answer({ context: owner, approver: f.services.approver!, response: {
            cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
        } }) });
        const reopened = f.open();
        value({ result: await reopened.tools.restore({ context: owner }) });
        expect(await reopened.tools.operation({ context: owner, operationId: f.call.operationId })).toMatchObject({ value: { status: 'completed', output: { saved: 7 } } });
        expect(f.effects).toEqual([{ value: 7 }]);
        expect(completedSaves).toBe(2);
        await reopened.tools.dispose({});
    } finally { await first.tools.dispose({}); await f.close(); }
});
it('archives a failed dispatch marker under retention pressure without invoking the tool', async () => {
    const f = durableFixture({ backend: 'memory' });
    f.definition.effects = ['read']; f.definition.policy = 'read';
    const { store } = f.open();
    const { tools } = f.open({ store: { ...store, async save(input) {
        if (input.operation.call.operationId === f.call.operationId && input.operation.executing)
            return { ok: false, error: { code: 'unavailable', message: 'Fixture dispatch marker failure', retryable: false } };
        return store.save(input);
    } } });
    try {
        expect(await tools.dispatch({ context: owner, call: f.call })).toMatchObject({ ok: false, error: { retryable: false } });
        expect(f.effects).toEqual([]);
        for (let index = 0; index < 256; index++) {
            const call = { ...f.call, operationId: 'later-' + index };
            expect(await tools.dispatch({ context: owner, call })).toMatchObject({ value: { status: 'completed' } });
        }
        const replay = { context: owner, operationId: f.call.operationId };
        expect(await store.replay(replay)).toMatchObject({ ok: true, value: { state: { status: 'unknown' }, executing: false } });
        expect(await tools.operation(replay)).toMatchObject({ ok: true, value: { status: 'unknown' } });
    } finally { await tools.dispose({}); await f.close(); }
});

it.each([
    { failure: 'returns an error', errorClass: 'AppError', outcome: 'conflict' },
    { failure: 'throws', errorClass: 'RangeError', outcome: 'unavailable' },
])('observes a redacted dispatch-marker save failure when storage $failure and refuses egress', async ({ failure, errorClass, outcome }) => {
    const events: ObserverEvent[] = [];
    const f = durableFixture({ backend: 'memory', observer: { observe({ ...event }) { events.push(event); } } });
    f.definition.effects = ['read']; f.definition.policy = 'read';
    const { store } = f.open();
    const { tools } = f.open({ store: { ...store, async save({ context, operation }) {
        if (!operation.executing) return store.save({ context, operation });
        const message = 'Fixture storage error included a private path';
        if (failure === 'throws') throw new RangeError(message);
        return { ok: false, error: { code: 'conflict', message, retryable: false } };
    } } });
    try {
        expect(await tools.dispatch({ context: owner, call: f.call })).toEqual({ ok: false,
            error: { code: 'unavailable', message: 'Operation persistence failed; reconcile before retrying', retryable: false },
        });
        expect(f.effects).toEqual([]);
        expect(events.filter(({ operation }) => operation === 'om.tools.operation.save')).toEqual([{
            operation: 'om.tools.operation.save', outcome, correlationId: owner.correlationId,
            traceId: owner.traceId, runId: owner.runId, operationId: f.call.operationId,
            toolName: f.call.name, errorClass, message: '[redacted]',
        }]);
    } finally { await tools.dispose({}); await f.close(); }
});

for (const backend of ['memory', 'sql'] as const) describe('durable tool operations / ' + backend, () => {
    it('restores the same card under fresh owner authority and executes exactly once', async () => {
        const f = durableFixture({ backend });
        try {
            const first = f.open();
            value({ result: await first.tools.dispatch({ context: agent, call: f.call }) });
            const card = value({ result: await first.tools.card({ context: owner, operationId: f.call.operationId }) })!;
            f.revokeAgent();
            const reopened = f.open();
            value({ result: await reopened.tools.restore({ context: owner }) });
            expect(f.effects).toEqual([]);
            expect(await reopened.tools.card({ context: owner, operationId: f.call.operationId })).toEqual({ ok: true, value: card });
            expect(value({ result: await reopened.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([card]);
            const response: ApprovalResponse = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
            value({ result: await reopened.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response }) });
            expect(f.effects).toEqual([{ value: 7 }]);
            expect(f.contexts[0]).toEqual({ ...agent, principal: owner.principal });
            expect(await reopened.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response })).toMatchObject({ ok: false, error: { code: 'conflict' } });
            const terminal = f.open(); value({ result: await terminal.tools.restore({ context: owner }) });
            expect(await terminal.tools.dispatch({ context: owner, call: f.call })).toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(f.effects).toHaveLength(1);
            await terminal.tools.dispose({});
        } finally { await f.close(); }
    });
    it('ends an approved successful dispatch in a terminal, settled operation', async () => {
        const f = durableFixture({ backend });
        try {
            const first = f.open();
            value({ result: await first.tools.dispatch({ context: agent, call: f.call }) });
            const card = value({ result: await first.tools.card({ context: owner, operationId: f.call.operationId }) })!;
            value({ result: await first.tools.answer({ context: owner, approver: f.services.approver!, response: {
                cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
            expect(await first.tools.operation({ context: owner, operationId: f.call.operationId }))
                .toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(value({ result: await first.store.loadOpen({ scope: owner.scope }) })).toEqual([
                expect.objectContaining({ executing: false, state: expect.objectContaining({ status: 'completed' }) })]);
            expect(f.effects).toEqual([{ value: 7 }]);
            await first.tools.dispose({});
        } finally { await f.close(); }
    });
    for (const crash of ['no-card', 'answered', 'expired', 'dispatching'] as const) it('does not resend after ' + crash + ' restart', async () => {
        const f = durableFixture({ backend });
        try {
            const first = f.open();
            value({ result: await first.tools.dispatch({ context: agent, call: f.call }) });
            const card = value({ result: await first.tools.card({ context: owner, operationId: f.call.operationId }) })!;
            const record = value({ result: await first.store.loadOpen({ scope: owner.scope }) })[0];
            const response: ApprovalResponse = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
            if (crash === 'answered') value({ result: await first.confirmations.confirm({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response }) });
            if (crash === 'expired') f.advance();
            if (crash === 'dispatching') record.executing = true;
            if (crash === 'no-card') { delete record.card; record.state = { status: 'pending', operationId: record.call.operationId }; }
            value({ result: await first.store.save({ context: agent, operation: record }) });
            f.revokeAgent(); const reopened = f.open();
            value({ result: await reopened.tools.restore({ context: owner }) });
            const status = crash === 'dispatching' ? 'unknown' : 'interrupted';
            expect(await reopened.tools.operation({ context: owner, operationId: f.call.operationId })).toMatchObject({ ok: true, value: { status } });
            if (crash === 'dispatching') {
                expect(await reopened.tools.dispatch({ context: owner, call: f.call })).toMatchObject({ ok: false, error: { retryable: false } });
                expect(await reopened.tools.operation({ context: owner, operationId: f.call.operationId })).toMatchObject({ value: { error: { retryable: false } } });
            }
            expect((await reopened.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response })).ok).toBe(false);
            expect(f.effects).toEqual([]);
            await reopened.tools.dispose({});
        } finally { await f.close(); }
    });
    it('persists cancellation and preserves pending cards on clean shutdown', async () => {
        const f = durableFixture({ backend });
        try {
            const first = f.open(); value({ result: await first.tools.dispatch({ context: agent, call: f.call }) });
            await first.tools.cancel({ context: owner, runId: agent.runId! });
            const secondCall = { ...f.call, operationId: 'survives-shutdown' };
            value({ result: await first.tools.dispatch({ context: owner, call: secondCall }) });
            const card = value({ result: await first.tools.card({ context: owner, operationId: secondCall.operationId }) });
            await first.tools.dispose({});
            const reopened = f.open(); value({ result: await reopened.tools.restore({ context: owner }) });
            expect(await reopened.tools.operation({ context: owner, operationId: f.call.operationId })).toMatchObject({ ok: true, value: { status: 'cancelled' } });
            expect(await reopened.tools.card({ context: owner, operationId: secondCall.operationId })).toEqual({ ok: true, value: card });
            expect(f.effects).toEqual([]); await reopened.tools.dispose({});
        } finally { await f.close(); }
    });
    it('awaits the durable dispatch marker and refuses egress when saving it fails', async () => {
        const f = durableFixture({ backend });
        try {
            const { store } = f.open(); const entered = Promise.withResolvers<void>(); const release = Promise.withResolvers<void>();
            const guarded: ToolOperationStore = { ...store, loadOpen: input => store.loadOpen(input), async save(input) {
                if (input.operation.executing && input.operation.state.status === 'pending') {
                    entered.resolve(); await release.promise;
                    return { ok: false, error: { code: 'unavailable', message: 'Fixture disk failure', retryable: true } };
                }
                return store.save(input);
            } };
            const first = f.open({ store: guarded }); value({ result: await first.tools.dispatch({ context: agent, call: f.call }) });
            const card = value({ result: await first.tools.card({ context: owner, operationId: f.call.operationId }) })!;
            const answering = first.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
            await entered.promise; expect(f.effects).toEqual([]); release.resolve(); await answering;
            expect(await first.tools.dispatch({ context: owner, call: f.call })).toMatchObject({ ok: false, error: { retryable: false } });
            expect(f.effects).toEqual([]); await first.tools.dispose({});
        } finally { await f.close(); }
    });
});

for (const backend of ['memory', 'sql'] as const) describe('S1R1F regressions / ' + backend, () => {
    for (const failure of ['save', 'revoke'] as const) it('reports failed cancellation ' + failure + ' instead of acknowledging it', async () => {
        const f = durableFixture({ backend });
        try {
            const base = f.open();
            const failed: Outcome<void> = { ok: false, error: { code: 'unavailable', message: 'Fixture cancellation persistence failed', retryable: false } };
            const store: ToolOperationStore = { ...base.store, async save(input) {
                if (failure === 'save' && input.operation.state.status === 'cancelled') return failed;
                return base.store.save(input);
            } };
            const confirmations: ConfirmationExchangePort = { ...base.confirmations, async revoke(input) {
                return failure === 'revoke' ? failed : base.confirmations.revoke(input);
            } };
            const first = f.open({ store, confirmations });
            value({ result: await first.tools.dispatch({ context: agent, call: f.call }) });
            const card = value({ result: await first.tools.card({ context: owner, operationId: f.call.operationId }) })!;
            await expect(first.tools.cancel({ context: owner, runId: agent.runId! })).rejects.toMatchObject({ code: 'unavailable', retryable: false });
            expect((await first.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId,
                argumentsDigest: card.argumentsDigest, choice: 'allow' } })).ok).toBe(false);
            expect(f.effects).toEqual([]);
            await first.tools.dispose({});
            const reopened = f.open(); value({ result: await reopened.tools.restore({ context: owner }) });
            expect(await reopened.tools.operation({ context: owner, operationId: f.call.operationId })).toMatchObject({ ok: true,
                value: { status: failure === 'save' ? 'interrupted' : 'cancelled' } });
            expect(f.effects).toEqual([]); await reopened.tools.dispose({});
        } finally { await f.close(); }
    });
    it('reports persistence failure when the owner cancels through the approval card', async () => {
        const f = durableFixture({ backend });
        try {
            const base = f.open();
            const store: ToolOperationStore = { ...base.store, async save(input) {
                if (input.operation.state.status === 'cancelled') return { ok: false, error: { code: 'unavailable', message: 'Fixture save failure', retryable: false } };
                return base.store.save(input);
            } };
            const first = f.open({ store });
            value({ result: await first.tools.dispatch({ context: agent, call: f.call }) });
            const card = value({ result: await first.tools.card({ context: owner, operationId: f.call.operationId }) })!;
            expect(await first.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId,
                argumentsDigest: card.argumentsDigest, choice: 'cancel' } })).toMatchObject({ ok: false, error: { retryable: false } });
            expect(f.effects).toEqual([]); await first.tools.dispose({});
        } finally { await f.close(); }
    });
    it('completes 300 small operations and replays the oldest evicted body across restart', async () => {
        const f = durableFixture({ backend });
        f.definition.effects = ['read']; f.definition.policy = 'read';
        try {
            let current = f.open();
            for (let index = 0; index < 300; index++) {
                const call = { ...f.call, operationId: index === 0 ? 'oldest-z' : 'operation-' + index };
                expect(await current.tools.dispatch({ context: owner, call })).toEqual({ ok: true, value: { status: 'completed', output: { saved: 7 } } });
                if (index === 149) {
                    await current.tools.dispose({}); current = f.open();
                    value({ result: await current.tools.restore({ context: owner }) });
                }
            }
            const retained = value({ result: await current.store.loadOpen({ scope: owner.scope }) });
            expect(retained).toHaveLength(256);
            expect(retained.some(operation => operation.call.operationId === 'oldest-z')).toBe(false);
            const replay = value({ result: await current.store.replay({ context: owner, operationId: 'oldest-z' }) });
            expect(replay?.call.input).toEqual({}); expect(replay?.request.arguments).toEqual({});
            const call = { ...f.call, operationId: 'oldest-z' };
            expect(await current.tools.dispatch({ context: owner, call })).toEqual({ ok: true, value: { status: 'completed', output: { saved: 7 } } });
            expect(await current.tools.operation({ context: owner, operationId: call.operationId })).toEqual({ ok: true,
                value: { status: 'completed', operationId: call.operationId, output: { saved: 7 } } });
            await current.tools.dispose({}); current = f.open(); value({ result: await current.tools.restore({ context: owner }) });
            expect(await current.tools.dispatch({ context: owner, call })).toEqual({ ok: true, value: { status: 'completed', output: { saved: 7 } } });
            expect(await current.tools.dispatch({ context: owner, call: { ...call, input: { value: 8 } } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
            expect(f.effects).toHaveLength(300);
            await current.tools.dispose({});
        } finally { await f.close(); }
    });
});

for (const lifecycle of ['endRun', 'dispose', 'stream'] as const) it('awaits frontend disconnect persistence during ' + lifecycle, async () => {
    const entered = Promise.withResolvers<void>(); const release = Promise.withResolvers<void>();
    const f = await frontendFixture({ throughHttp: false, async disconnected() { entered.resolve(); await release.promise; } });
    let settled = false;
    try {
        const stopping = lifecycle === 'endRun'
            ? f.relay.endRun({ context: owner, runId: 'run', status: 'cancelled' })
            : lifecycle === 'dispose' ? f.relay.dispose({}) : f.stream.cancel({});
        const observed = stopping.then(() => { settled = true; });
        await entered.promise; expect(settled).toBe(false);
        release.resolve(); await observed; expect(settled).toBe(true);
    } finally { release.resolve(); await f.dispose(); }
});

it('reports frontend disconnect persistence errors through endRun and disposal', async () => {
    const failure = { code: 'unavailable', message: 'Fixture revoke failed', retryable: false };
    const f = await frontendFixture({ throughHttp: false, async disconnected() { throw failure; } });
    try {
        await expect(f.relay.endRun({ context: owner, runId: 'run', status: 'cancelled' })).rejects.toEqual(failure);
        await expect(f.relay.dispose({})).rejects.toEqual(failure);
    } finally { await f.tools.dispose({}); }
});

it('routes OAuth HTTP and assistant starts without a write card and keeps callback secrets outside tools', async () => {
    const f = fixture({}); const addons = addonFixture(); const starts: CallContext[] = [];
    const challenge = { transactionId: 'sign-in', authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=fixture-state', expiresAt: 301000 };
    addons.integrations.startOAuth = async input => { starts.push(input.context); return { ok: true, value: challenge }; };
    addons.integrations.oauthStatus = async input => ({ ok: true, value: 'pluginId' in input ? { configured: true, clientId: 'fixture-client' } : { status: 'pending' } });
    const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: f.services, addons }) });
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions: async () => ({ ok: true, value: definitions }) });
    try {
        const start = definitions.find(tool => tool.name === 'integrations_oauth_start')!;
        expect(start).toMatchObject({ policy: 'write', ownerRoute: 'integrationOAuthStart' });
        expect(start.parse({ input: { pluginId: 'google-ads', code: 'never-chat' } })).toMatchObject({ ok: false });
        expect(definitions.some(tool => tool.name === 'integrations_oauth_callback')).toBe(false);
        expect(definitions.some(tool => tool.name === 'integrations_oauth_client_set')).toBe(false);
        const clear = definitions.find(tool => tool.name === 'integrations_oauth_client_clear')!;
        expect(clear).toMatchObject({ policy: 'destructive', ownerOnly: true });
        expect(clear.parse({ input: { pluginId: 'google-ads', clientSecret: 'never-chat' } })).toMatchObject({ ok: false });
        expect(definitions.find(tool => tool.name === 'integrations_oauth_status')!.parse({ input: { pluginId: 'google-ads', clientSecret: 'never-chat' } })).toMatchObject({ ok: false });
        expect(await tools.dispatch({ context: agent, call: { name: 'integrations_oauth_status', input: { pluginId: 'google-ads' }, operationId: 'client-status' } })).toMatchObject({ value: { status: 'completed', output: { configured: true, clientId: 'fixture-client' } } });
        const integrations = addons.integrations as Integrations;
        const response = await handleIntegrationRequest({ context: owner, integrations, services: { tools }, request: { method: 'POST', path: routes.integrationOAuthStart.path,
            headers: { 'idempotency-key': 'http-start' }, body: { pluginId: 'google-ads' } } });
        expect(response).toMatchObject({ status: 200, body: { value: { status: 'completed', output: challenge } } });
        for (const [context, operationId] of [[owner, 'http-start'], [agent, 'assistant-start']] as const) {
            expect(await tools.dispatch({ context, call: { name: start.name, input: { pluginId: 'google-ads' }, operationId } })).toMatchObject({ ok: true, value: { status: 'completed', output: challenge } });
            expect(await tools.card({ context: owner, operationId })).toEqual({ ok: true, value: null });
        }
        expect(starts).toHaveLength(2);
        expect(starts[1]).toMatchObject({ principal: owner.principal, runId: agent.runId, scope: agent.scope });
        expect(await tools.dispatch({ context: agent, call: { name: 'integrations_oauth_status', input: { transactionId: 'sign-in' }, operationId: 'status' } })).toMatchObject({ value: { status: 'completed', output: { status: 'pending' } } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('direct conversations/settings bindings keep scope, pagination, output validation and mutation identity', async () => {
    const f = fixture({}); const seen: unknown[] = [];
    const conversations = { async list(input: Parameters<NonNullable<OwnerServices['conversations']>['list']>[0]) { seen.push(input); return { ok: true, value: { items: [], cursor: null } }; },
        async read(input: Parameters<NonNullable<OwnerServices['conversations']>['read']>[0]) { seen.push(input); return { ok: false, error: { code: 'forbidden', message: 'Conversation unavailable in owner scope', retryable: false } }; },
        async setSettings(input: Parameters<NonNullable<OwnerServices['conversations']>['setSettings']>[0]) { seen.push(input); return { ok: true, value: { invalid: true } }; } } as unknown as NonNullable<OwnerServices['conversations']>;
    const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: { ...f.services, conversations } }) });
    try {
        expect(await definitions.find(tool => tool.name === 'om_conversations_list')!.invoke({ context: agent, input: { limit: 3, cursor: 'next' } })).toEqual({ ok: true, value: { items: [], cursor: null } });
        expect(seen[0]).toEqual({ context: { ...agent, principal: owner.principal }, query: { limit: 3, cursor: 'next' } });
        expect(await definitions.find(tool => tool.name === 'om_conversations_get')!.invoke({ context: agent, input: { id: 'conversation', limit: 2, cursor: 'page' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(seen[1]).toEqual({ context: { ...agent, principal: owner.principal }, conversationId: 'conversation', query: { limit: 2, cursor: 'page' } });
        const settings = { mode: 'sandbox', model: 'fixture', connectionId: null };
        const write = definitions.find(tool => tool.name === 'om_assistant_settings_set')!;
        expect(await write.invoke({ context: agent, input: settings })).toMatchObject({ ok: false,
            error: { code: 'protocol_mismatch', message: expect.stringContaining(toolResultInvalidDetail + 'result') } });
        expect(seen[2]).toEqual({ context: agent, settings });
        expect(await definitions.find(tool => tool.name === 'om_conversations_list')!.invoke({ context: agent, input: { limit: 11 } })).toMatchObject({ ok: false });
        expect(seen).toHaveLength(3);
        expect(await definitions.find(tool => tool.name === 'om_conversations_get')!.invoke({ context: agent, input: { id: 'x/y', limit: 2 } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    } finally { await f.tools.dispose({}); }
});

it('applies agent qualification and other local stage changes without a card', async () => {
    const f = fixture({});
    const leads = createLeadsService({ repo: createMemoryLeadsRepo({}), clock: f.clock, ids: f.ids });
    const lead = value({ result: await leads.capture({ context: owner, subjectId: 'lead-subject', source: { kind: 'manual', ref: 'agent-stage' },
        occurredAt: 1000, attribution: { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' } }) });
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }),
        definitions: input => buildOmToolDefinitions({ ...input, services: { ...f.services, leads } }) });
    try {
        const call = { name: 'om_leads_set_stage', operationId: 'lead-change-1', input: { leadId: lead.leadId, to: 'qualified', expectedRevision: 1, changeId: 'lead-change-1' } };
        expect(await tools.dispatch({ context: agent, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
        expect(await leads.get({ context: owner, leadId: lead.leadId })).toMatchObject({ ok: true, value: { stage: 'qualified', revision: 2 } });
        expect(await tools.dispatch({ context: agent, call: { ...call, operationId: 'lead-change-2', input: { ...call.input, to: 'won', expectedRevision: 2, changeId: 'lead-change-2' } } }))
            .toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await leads.get({ context: owner, leadId: lead.leadId })).toMatchObject({ ok: true, value: { stage: 'won', revision: 3 } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('persists an explicit owner measurement grant without a card', async () => {
    const f = fixture({}); const native = new Database(':memory:');
    const presented = vi.spyOn(f.services.confirmations, 'present');
    for (const migration of ['0001_measure', '0005_measurement_grants'])
        native.exec(readFileSync(new URL('../../../features/measure/migrations/' + migration + '.sql', import.meta.url), 'utf8'));
    const database = bindServerDatabase({ native, context: owner, observer: f.observer }).workspace;
    f.services.measurementGrants = bindMeasurementGrants({ database, clock: f.clock, ids: f.ids, observer: f.observer });
    const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: f.services }) });
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }),
        definitions: async () => ({ ok: true, value: definitions }) });
    f.services.tools = tools;
    const input = { grantId: 'sharing', connectionId: 'connection', accountId: 'account', definitionIds: ['qualified'], destination: 'fixture-plugin', purpose: 'measurement', expiresAt: 10000 };
    try {
        const names = ['om_measure_grants_list', 'om_measure_grant', 'om_measure_revoke_grant'];
        expect(definitions.filter(tool => names.includes(tool.name)).map(tool => tool.name)).toEqual(names);
        for (const name of names.slice(1)) expect(definitions.find(tool => tool.name === name)!.ownerOnly).toBe(true);
        const operationId = 'grant-owner';
        const response = await handleOwnerRequest({ context: owner, services: f.services, request: { method: 'POST', path: '/api/tools/call',
            body: { name: 'om_measure_grant', input, operationId } } });
        expect(response).toMatchObject({ status: 200, body: { ok: true, value: { status: 'completed' } } });
        expect(presented).not.toHaveBeenCalled();
        expect(native.prepare('SELECT * FROM measure_grant').all()).toHaveLength(1);
        const audit = native.prepare('SELECT context_json FROM measure_egress_audit').all();
        expect(audit).toEqual([{ context_json: JSON.stringify(owner) }]);
        const revoke = { name: 'om_measure_revoke_grant', operationId: 'grant-revoke', input: { grantId: input.grantId } };
        const grant = { name: 'om_measure_grant', operationId: 'assistant-grant', input: { ...input, grantId: 'assistant-sharing' } };
        for (const call of [revoke, grant]) {
            expect(await tools.dispatch({ context: agent, call })).toMatchObject({ value: { status: 'completed' } });
            expect(await tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
        }
        expect(presented).not.toHaveBeenCalled();

    } finally { await tools.dispose({}); await f.tools.dispose({}); native.close(); }
});

it('rejects an invalid phone before editing and requires an email overwrite card for ordinary assistant calls', async () => {
    const f = fixture({});
    const contacts = createContactService({ repo: createMemoryContactRepo({}), ids: f.ids, clock: f.clock,
        digest: { activeKeyVersion: 'v1', keys: { v1: new Uint8Array([1, 2, 3]) } },
        suppression: { async assess() { return { ok: true, value: { allowed: true } }; } } });
    const old = { kind: 'email' as const, raw: 'old@example.test' };
    const seeded = await contacts.upsert({ context: owner, identifiers: [old] });
    if (!seeded.ok) throw new Error('Could not seed contact');
    const editAddress = vi.spyOn(contacts, 'editAddress');
    const services = { ...f.services, contacts };
    const call = { name: 'om_contacts_correct_address', operationId: 'correct',
        input: { subjectId: seeded.value.subjectId, kind: 'email', oldValue: old.raw, newValue: 'new@example.test' } };
    const tools = createOmTools({ ...f, confirmations: services.confirmations, authorize: () => ({ ok: true, value: undefined }),
        definitions: input => buildOmToolDefinitions({ ...input, services }) });
    const attended: CallContext = { ...agent, runId: 'owner-chat', principal: { kind: 'agent', agentInstanceId: 'instance', runId: 'owner-chat' } };
    try {
        const invalidPhone = { ...call, operationId: 'bad-phone', input: { ...call.input, kind: 'phone', oldValue: 'invalid' } };
        await tools.dispatch({ context: agent, call: invalidPhone });
        expect(await tools.operation({ context: agent, operationId: invalidPhone.operationId }))
            .toMatchObject({ value: { status: 'failed', error: { code: 'invalid_input' } } });
        expect(await tools.dispatch({ context: agent, call: { ...call, operationId: 'other-run-correct' } }))
            .toMatchObject({ ok: true, value: { status: 'pending', cardId: expect.any(String) } });
        expect(await tools.dispatch({ context: attended, call })).toMatchObject({ ok: true, value: { status: 'pending', cardId: expect.any(String) } });
        expect(editAddress).not.toHaveBeenCalled();
        const card = value({ result: await tools.card({ context: owner, operationId: call.operationId }) });
        expect(card).toMatchObject({ classification: 'destructive', irreversible: true, allowedChoices: ['allow', 'cancel'] });
        expect(await tools.answer({ context: owner, approver: f.services.approver!, response: { cardId: card!.cardId, operationId: call.operationId,
            argumentsDigest: card!.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        await vi.waitFor(async () => expect(await tools.operation({ context: owner, operationId: call.operationId })).toMatchObject({ ok: true, value: { status: 'completed' } }), { timeout: 8000 });
        expect(editAddress).toHaveBeenCalledOnce();
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});


it.each<{ name: string; input: ToolCall['input']; asks: boolean }>([
    { name: 'om_database_backup_set', input: { enabled: false, keep: 2 }, asks: false },
    { name: 'om_database_backup_set', input: { enabled: true, keep: 2 }, asks: true },
    { name: 'om_diagnostic_retention_set', input: { enabled: false, days: 90 }, asks: false },
    { name: 'om_diagnostic_retention_set', input: { enabled: true, days: 30 }, asks: true },
    { name: 'om_diagnostic_retention_set', input: { enabled: true, days: 90, recordTableLimitMb: 1 }, asks: true },
])('reviews $name only when it reduces retention ($input)', async ({ name, input, asks }) => {
    const f = fixture({});
    const backup = { enabled: true, keep: 3, status: 'waiting' as const, lastBackupDay: null };
    const cleanup = { enabled: true, days: 60, traceRestartRequired: false };
    const setBackup = vi.fn(async () => ({ ok: true as const, value: backup }));
    const setCleanup = vi.fn(async () => ({ ok: true as const, value: cleanup }));
    f.services.databaseBackup = { read: async () => ({ ok: true, value: backup }), set: setBackup };
    f.services.diagnosticRetention = { read: async () => ({ ok: true, value: cleanup }), set: setCleanup };
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions: request => buildOmToolDefinitions({ ...request, services: f.services }) });
    try {
        const call = { name, operationId: 'change-local-storage', input };
        expect(await tools.dispatch({ context: agent, call })).toMatchObject({ value: { status: asks ? 'pending' : 'completed' } });
        if (!asks) {
            expect(await tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
            expect(setBackup.mock.calls.length + setCleanup.mock.calls.length).toBe(1);
            return;
        }
        expect(setBackup).not.toHaveBeenCalled();
        expect(setCleanup).not.toHaveBeenCalled();
        const card = value({ result: await tools.card({ context: owner, operationId: call.operationId }) });
        if (!card) throw new Error('Expected exact storage settings approval');
        expect(card).toMatchObject({ arguments: { tool: call.name, input }, allowedChoices: ['allow', 'cancel'] });
        expect(await tools.answer({ context: owner, approver: f.services.approver!,
            response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        if (name === 'om_database_backup_set') expect(setBackup).toHaveBeenCalledExactlyOnceWith(input);
        else expect(setCleanup).toHaveBeenCalledExactlyOnceWith({ settings: input });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('reads conversion settings and requires exact approval only for delegated replacements', async () => {
    const f = fixture({}); const addons = addonFixture(); const writes: CallContext[] = [];
    const status = { pluginId: 'fixture-conversions', declaration: null, values: null };
    addons.integrations.conversionSettings = async () => ({ ok: true, value: status });
    addons.integrations.setConversionSettings = async input => { writes.push(input.context); return { ok: true, value: { ...status, values: {} } }; };
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations, isScheduledRun: ({ runId }) => runId === "scheduled",
        authorize: () => ({ ok: true, value: undefined }), definitions: input => buildOmToolDefinitions({ ...input, services: f.services, addons }) });
    try {
        const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: f.services, addons }) });
        expect(definitions.find(tool => tool.name === 'integrations_conversion_settings_get')).toMatchObject({ policy: 'read', ownerRoute: 'integrationConversionSettings' });
        expect(definitions.find(tool => tool.name === 'integrations_conversion_settings_set')).toMatchObject({ ownerOnly: true, policy: 'write', ownerRoute: 'setIntegrationConversionSettings' });
        expect(await tools.dispatch({ context: agent, call: { name: 'integrations_conversion_settings_get', operationId: 'conversion-read', input: { pluginId: status.pluginId } } })).toMatchObject({ ok: true, value: { status: 'completed', output: status } });
        const call = { name: 'integrations_conversion_settings_set', operationId: 'conversion-owner', input: { pluginId: status.pluginId, values: {} } };
        expect(await tools.dispatch({ context: owner, call })).toMatchObject({ value: { status: 'completed' } });
        expect(await tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
        const ownCall = { ...call, operationId: 'conversion-own-assistant' };
        expect(await tools.dispatch({ context: agent, call: ownCall })).toMatchObject({ value: { status: 'completed' } });
        expect(await tools.card({ context: owner, operationId: ownCall.operationId })).toEqual({ ok: true, value: null });
        const ownWrite = { ...owner, runId: agent.runId, correlationId: agent.correlationId, traceId: agent.traceId };
        const scheduled: CallContext = { ...agent, runId: 'scheduled', principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'scheduled' } };
        for (const choice of ['cancel', 'allow'] as const) {
            const operationId = 'conversion-delegated-' + choice;
            expect(await tools.dispatch({ context: scheduled, call: { ...call, operationId } })).toMatchObject({ value: { status: 'pending' } });
            expect(writes).toEqual([owner, ownWrite]);
            const card = value({ result: await tools.card({ context: owner, operationId }) });
            if (!card) throw new Error('Expected exact conversion-settings approval');
            expect(card).toMatchObject({ arguments: { tool: call.name, input: call.input }, allowedChoices: ['allow', 'cancel'] });
            expect(await tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
                response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice } })).toMatchObject({ ok: true });
            expect(await tools.operation({ context: owner, operationId })).toMatchObject({ value: { status: choice === 'allow' ? 'completed' : 'cancelled' } });
        }
        expect(writes).toEqual([owner, ownWrite, { ...ownWrite, runId: 'scheduled' }]);
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

/** CLI grants use the same OM MCP dispatcher; no native approval/result is an input to policy. */
async function cliMcpCall(required: { fixture: Pick<ReturnType<typeof fixture>, 'tools' | 'grant' | 'grants' | 'clock'>; call: ToolCall }) {
 required.fixture.grant.capabilities = ['context', 'events', 'tools', 'cli'];
 const response = await handleOmRequest({ grants: required.fixture.grants, clock: required.fixture.clock, tools: required.fixture.tools,
  request: { method: 'POST', path: '/api/agent/v1/mcp', authorization: 'Bearer offline-run',
   body: { jsonrpc: '2.0', id: required.call.operationId, method: 'tools/call', params: { name: META_TOOLS.execute, arguments: scriptedCall(required.call.name, required.call.input as Record<string, unknown>).input } } } });
 return rpcToolOutcome({ body: response.body });
}

function rpcToolOutcome({ body }: { body: unknown }): Outcome<ToolResult> {
 const rpc = z.object({ result: z.object({ isError: z.boolean().optional(), structuredContent: z.unknown().optional(),
    content: z.array(z.object({ text: z.string() })) }) }).parse(body);
 const result = rpc.result;
 if (result.isError) {
    const refusal = z.object({ code: appErrorSchema.shape.code, message: z.string() }).parse(result.structuredContent);
    return { ok: false, error: { ...refusal, retryable: false } };
 }
 return { ok: true, value: toolResultSchema.parse(JSON.parse(result.content[0].text)) };
}
it('CLI reads use admitted tools and publishing uses the existing exact OM card, with no second approval channel', async () => {
 const f = fixture({});
 try {
  f.definition.policy = 'read'; f.definition.effects = ['read'];
  expect(await cliMcpCall({ fixture: f, call: f.call })).toMatchObject({ ok: true, value: { status: 'completed', output: { saved: 7 } } });
  expect(await f.tools.card({ context: owner, operationId: f.call.operationId })).toEqual({ ok: true, value: null });
  f.definition.policy = 'write'; f.definition.effects = ['publish'];
  const write = { ...f.call, operationId: 'cli-write', input: { value: 9 } };
  expect(await cliMcpCall({ fixture: f, call: write })).toMatchObject({ ok: true, value: { status: 'pending' } });
  expect(f.effects).toEqual([{ value: 7 }]);
  const card = value({ result: await f.tools.card({ context: owner, operationId: write.operationId }) })!;
  expect(card.arguments).toEqual({ tool: write.name, input: write.input });
  const forged = await handleOmRequest({ grants: f.grants, clock: f.clock, tools: f.tools,
   request: { method: 'POST', path: '/api/safety/approvals/' + card.cardId + '/answer', body: { ...card, choice: 'allow' } } });
  expect(forged.status).toBe(403); expect(f.effects).toEqual([{ value: 7 }]);
  value({ result: await f.tools.answer({ context: owner, approver: f.services.approver!, response: {
   cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
  } }) });
  expect(await cliMcpCall({ fixture: f, call: write })).toMatchObject({ ok: true, value: { status: 'completed', output: { saved: 9 } } });
 } finally { await f.tools.dispose({}); }
});
it('CLI spend requires an exact card on every operation, rejects Always allow and rechecks revocation', async () => {
 const f = financialFixture({ policy: 'spend', amounts: [300, 300, 300] });
 try {
  expect(await cliMcpCall({ fixture: f, call: f.calls[0] })).toMatchObject({ ok: true, value: { status: 'pending' } });
  const card = value({ result: await f.tools.card({ context: owner, operationId: f.calls[0].operationId }) })!;
  expect(card.classification).toBe('spend'); expect(card.allowedChoices).toEqual(['allow', 'cancel']);
  expect(card.arguments).toEqual(f.requests[0].arguments);
  expect(await f.answer({ call: f.calls[0], choice: 'always_allow' })).toMatchObject({ ok: false });
  expect(f.effects).toEqual([]); value({ result: await f.answer({ call: f.calls[0] }) });
  expect(await cliMcpCall({ fixture: f, call: f.calls[0] })).toMatchObject({ ok: true, value: { status: 'completed' } });
  expect(await cliMcpCall({ fixture: f, call: f.calls[1] })).toMatchObject({ ok: true, value: { status: 'pending' } });
  expect(f.effects).toEqual([{ value: 300 }]);
  const second = value({ result: await f.tools.card({ context: owner, operationId: f.calls[1].operationId }) })!;
  await f.revoke();
  expect(await f.tools.answer({ context: owner, approver: f.services.approver!, response: { cardId: second.cardId, operationId: second.operationId, argumentsDigest: second.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: false });
  expect(f.effects).toEqual([{ value: 300 }]);
 } finally { await f.tools.dispose({}); }
});

it('matches every query word across the tool name and description and returns its schema', async () => {
 const f = fixture({});
 const found = value({ result: await f.tools.list({ context: owner, query: 'exact fixture', limit: 10 }) }).items;
 expect(found).toHaveLength(1); expect(found[0]).toMatchObject({ name: 'fixture_write', inputSchema: expect.any(Object) });
 expect(value({ result: await f.tools.list({ context: owner, query: 'fixture absent', limit: 10 }) })).toEqual({ items: [], cursor: null });
});

it('pages the owner tool list with a cursor so tools past the first page stay reachable', async () => {
 const f = fixture({});
 const names = ['a', 'b', 'c', 'd', 'e'].map(suffix => 'fixture_page_' + suffix);
 const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations as ReturnType<typeof createMemoryConfirmationExchange>,
  authorize: () => ({ ok: true, value: undefined }), definitions: async () => ({ ok: true, value: names.map(name => ({ ...f.definition, name })) }) });
 const services = { ...f.services, tools };
 try {
  expect(value({ result: await tools.list({ context: owner, limit: 100 }) })).toMatchObject({ items: names.map(name => ({ name })), cursor: null });
  const paged: string[] = [];
  for (let cursor: string | undefined; ;) {
   const page = value({ result: await tools.list({ context: owner, limit: 2, ...(cursor === undefined ? {} : { cursor }) }) });
   paged.push(...page.items.map(tool => tool.name));
   if (page.cursor === null) break;
   cursor = page.cursor;
  }
  expect(paged).toEqual(names);
  expect(value({ result: await tools.list({ context: owner, limit: 2, cursor: '4' }) })).toMatchObject({ items: [{ name: names[4] }], cursor: null });
  expect(value({ result: await tools.list({ context: owner, limit: 2, cursor: '5' }) })).toEqual({ items: [], cursor: null });
  expect(value({ result: await tools.list({ context: owner, query: 'fixture', limit: 2, cursor: '2' }) })).toMatchObject({ items: [{}, {}], cursor: '4' });
  expect(await handleOwnerRequest({ context: owner, services, request: { method: 'GET', path: '/api/tools', query: { limit: '2', cursor: '2' } } }))
   .toMatchObject({ status: 200, body: { ok: true, value: { items: [{ name: names[2] }, { name: names[3] }], cursor: '4' } } });
  for (const cursor of ['-1', 'abc', '1234567']) {
   expect(await handleOwnerRequest({ context: owner, services, request: { method: 'GET', path: '/api/tools', query: { cursor } } }))
    .toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_input' } } });
  }
 } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('CLI tools list forwards a cursor to the owner route', async () => {
 const f = toolCliFixture();
 try {
  value({ result: await runOmCli({ argv: ['tools', 'list', '--limit', '1', '--cursor', '1', '--json'], runtime: f.runtime }) });
  expect(f.requests[0]).toMatchObject({ path: '/api/tools', method: 'GET' });
  expect(f.stdout.join('')).toContain('"cursor"');
 } finally { await f.tools.dispose({}); }
});

it('updates and restores media without a card, but requires an exact Trash card', async () => {
    const f = await at1Fixture();
    try {
        const media = f.services.media!;
        const asset = value({ result: await media.importAsset({ context: owner, request: f.request }) });
        const input = { assetId: asset.record.id };
        const details = { title: 'Edited', alt: 'Alternative', caption: 'Caption', credit: 'Credit' };
        const update = vi.spyOn(media, 'updateDetails');
        expect(await f.call({ name: 'om_media_update_details', operationId: 'bad', input: { ...input, details: {} } })).toMatchObject({ ok: false });
        expect(update).not.toHaveBeenCalled();
        expect(await f.call({ name: 'om_media_update_details', input: { ...input, details } })).toMatchObject({ value: { status: 'completed', output: details } });
        expect(await f.tools.card({ context: owner, operationId: 'om_media_update_details' })).toEqual({ ok: true, value: null });
        expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...input, details }), expect.any(Object));
        expect(await f.call({ name: 'om_media_trash', input })).toMatchObject({ value: { status: 'pending' } });
        expect(await f.tools.card({ context: owner, operationId: 'om_media_trash' })).toMatchObject({ value: {
            reviewTitle: 'Move this media to Trash?', reviewFacts: [{ label: 'Name', value: 'Edited' },
                { label: 'Kind', value: 'Image' }, { label: 'Account', value: 'Open Marketing workspace' }],
        } });
        expect(await f.approve({ name: 'om_media_trash', input })).toMatchObject({ status: 'completed', output: { status: 'trashed' } });
        expect(await f.call({ name: 'om_media_trash', input })).toMatchObject({ value: { status: 'completed', output: { status: 'trashed' } } });
        expect(await f.call({ name: 'om_media_list', input: { status: 'trash', query: ' edited ' } })).toMatchObject({
            value: { output: { items: [{ record: { id: input.assetId }, blob: { sha256: asset.blob.sha256 } }], cursor: null } },
        });
        expect(await f.call({ name: 'om_media_restore', input })).toMatchObject({ value: { status: 'completed', output: { status: 'active' } } });
        expect(await f.call({ name: 'om_media_list', operationId: 'media-list-after-restore', input: {} })).toMatchObject({ value: { output: { items: [{ record: { id: input.assetId } }] } } });
    } finally { await f.close(); }
});

async function answerAt1({ f, operationId, choice }: { f: Awaited<ReturnType<typeof at1Fixture>>; operationId: string; choice: 'allow' | 'cancel' }) {
    const card = value({ result: await f.tools.card({ context: owner, operationId }) })!;
    return f.tools.answer({ context: owner, approver: f.services.approver!,
        response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice } });
}

it.each([
    { name: 'om_media_trash', method: 'trash', change: 'rename', batch: false },
    { name: 'om_media_purge', method: 'purge', change: 'missing', batch: false },
    { name: 'om_media_trash_batch', method: 'trash', change: 'missing', batch: true },
    { name: 'om_media_empty_trash', method: 'purge', change: 'restore and trash', batch: true },
] as const)('refuses the reviewed target in $name after it becomes $change', async ({ name, method, change, batch }) => {
    const f = await at1Fixture();
    try {
        const media = f.services.media!;
        const { record } = value({ result: await media.importAsset({ context: owner, request: f.request }) });
        const assetId = record.id;
        const peerId = 'other-file';
        if (method === 'purge') value({ result: await media.trash({ context: owner, assetId }) });
        if (name === 'om_media_trash_batch') await f.dependencies.mediaRepo.save({ ...record, id: peerId, slug: peerId });
        const input: ToolCall['input'] = name === 'om_media_empty_trash' ? {} : batch ? { assetIds: [assetId, peerId] } : { assetId };
        expect(await f.call({ name, input })).toMatchObject({ value: { status: 'pending' } });
        if (change === 'rename') value({ result: await media.updateDetails({ context: owner, assetId, details: { title: 'Renamed' } }) });
        if (change === 'missing') await f.dependencies.mediaRepo.remove({ workspaceId: record.workspaceId, id: assetId });
        if (change === 'restore and trash') {
            value({ result: await media.restore({ context: owner, assetId }) });
            value({ result: await media.trash({ context: owner, assetId }) });
        }
        const remove = vi.spyOn(media, method);
        expect(await answerAt1({ f, operationId: name, choice: 'allow' })).toMatchObject({ ok: true });
        const error = { code: 'conflict', message: 'The file changed or is no longer available. Request a new approval.' };
        await vi.waitFor(async () => expect(await f.call({ name, input })).toMatchObject(batch
            ? { ok: true, value: { status: 'completed', output: { failed: [{ id: assetId, error }] } } }
            : { ok: false, error }));
        if (!batch) expect(await f.tools.operation({ context: agent, operationId: name })).toMatchObject({ value: { status: 'failed' } });
        expect(remove.mock.calls.map(([request]) => request.assetId)).not.toContain(assetId);
    } finally { await f.close(); }
});

it.each([
    { caller: 'assistant', files: false, partial: false },
    { caller: 'owner', files: false, partial: true },
    { caller: 'assistant', files: true, partial: false },
] as const)('uses one named media Trash approval for a batch from the $caller (files: $files)', async ({ caller, files, partial }) => {
    const f = await at1Fixture();
    try {
        const media = f.services.media;
        if (!media) throw new Error('Missing media fixture');
        const names = ['Spring banner', 'Summer banner', 'Autumn banner'];
        const assets = await Promise.all(f.imageFixtures.map(async ({ bytes, sourceUrl }, index) => {
            const operationId = `batch-seed-${index}`;
            const asset = value({ result: await media.importAsset({ context: owner, request: {
                ...f.request, sourceUrl, expectedDigest: createHash('sha256').update(bytes).digest('hex'), operationId, provenance: { ...f.request.provenance, operationId },
            } }) });
            return value({ result: await media.updateDetails({ context: owner, assetId: asset.record.id, details: { title: names[index], alt: '', caption: '', credit: '' } }) });
        }));
        const assetIds = assets.map(asset => asset.record.id);
        expect(new Set(assetIds).size).toBe(3);
        if (files) await Promise.all(assets.map(({ record }) => f.dependencies.mediaRepo.save({ ...record, kind: 'document', folderId: 'Finance' })));
        const call = { name: 'om_media_trash_batch', operationId: 'trash-three', input: { assetIds }, context: caller === 'owner' ? owner : agent };
        expect(await f.call(call)).toMatchObject({ value: { status: 'pending' } });
        const pending = value({ result: await f.services.confirmations.list({ context: owner, query: { limit: 10 } }) });
        expect(pending.items).toHaveLength(1);
        const card = value({ result: await f.tools.card({ context: owner, operationId: call.operationId }) });
        expect(card).toMatchObject({ classification: 'destructive', allowedChoices: ['allow', 'cancel'], arguments: { input: { assetIds }, trashBatch: { names } } });
        const trash = vi.spyOn(media, 'trash');
        if (partial) trash.mockImplementationOnce(async () => ({ ok: false, error: { code: 'conflict', message: 'Asset is in use', retryable: false } }));
        await answerAt1({ f, operationId: call.operationId, choice: 'allow' });
        const moved = partial ? assetIds.slice(1) : assetIds;
        const failed = partial ? [{ id: assetIds[0], name: names[0], error: { code: 'conflict', message: 'Asset is in use' } }] : [];
        await vi.waitFor(async () => expect(await f.call(call)).toMatchObject({ value: { status: 'completed', output: { moved, failed } } }));
        expect(trash).toHaveBeenCalledTimes(3);
        const listed = value({ result: await media.list({ context: owner, query: { limit: 10, status: 'trashed' } }) });
        expect(listed.items.map(item => item.record.id).sort()).toEqual([...moved].sort());
        for (const assetId of moved) expect(await f.call({ name: 'om_media_restore', operationId: `restore-${assetId}`, input: { assetId } })).toMatchObject({ value: { status: 'completed', output: { status: 'active' } } });
        expect(value({ result: await media.list({ context: owner, query: { limit: 10, status: 'trashed' } }) }).items).toEqual([]);
    } finally { await f.close(); }
});

it('reviews more than 25 media items in one Trash batch', async () => {
    const f = await at1Fixture();
    try {
        const media = f.services.media;
        if (!media) throw new Error('Missing media fixture');
        const { record } = value({ result: await media.importAsset({ context: owner, request: f.request }) });
        const assetIds = Array.from({ length: 30 }, (_, index) => `${record.id}-copy-${index}`);
        await Promise.all(assetIds.map(id => f.dependencies.mediaRepo.save({ ...record, id, slug: id })));
        const call = { name: 'om_media_trash_batch', operationId: 'trash-thirty', input: { assetIds }, context: owner };
        expect(await f.call(call)).toMatchObject({ value: { status: 'pending' } });
        const card = value({ result: await f.tools.card({ context: owner, operationId: call.operationId }) });
        expect(card?.arguments).toMatchObject({ trashBatch: { ids: assetIds } });
    } finally { await f.close(); }
});

it('requires its own exact approval to empty media Trash', async () => {
    const f = await at1Fixture();
    try {
        const media = f.services.media;
        if (!media) throw new Error('Missing media fixture');
        const { record } = value({ result: await media.importAsset({ context: owner, request: f.request }) });
        const input = { assetId: record.id };
        const single = { name: 'om_media_trash', input };
        expect(await f.call(single)).toMatchObject({ value: { status: 'pending' } });
        const trashCard = value({ result: await f.tools.card({ context: owner, operationId: single.name }) });
        expect(trashCard?.arguments).toEqual({ tool: single.name, input, fileVersion: record.version, reviewTitle: 'Move this media to Trash?',
            reviewFacts: [{ label: 'Name', value: 'image' }, { label: 'Kind', value: 'Image' }, { label: 'Account', value: 'Open Marketing workspace' }] });
        await answerAt1({ f, operationId: single.name, choice: 'allow' });
        const empty = { name: 'om_media_empty_trash', input: {}, context: owner };
        expect(await f.call(empty)).toMatchObject({ value: { status: 'pending' } });
        const permanentCard = value({ result: await f.tools.card({ context: owner, operationId: empty.name }) });
        expect(permanentCard).toMatchObject({ classification: 'destructive', allowedChoices: ['allow', 'cancel'],
            arguments: { emptyTrash: { ids: [record.id], names: [record.title] } } });
        expect(permanentCard?.cardId).not.toEqual(trashCard?.cardId);
        expect(value({ result: await media.list({ context: owner, query: { limit: 10, status: 'trashed' } }) }).items).toHaveLength(1);
        await answerAt1({ f, operationId: empty.name, choice: 'allow' });
        await vi.waitFor(async () => expect(await f.call(empty)).toMatchObject({ value: { status: 'completed', output: { removed: [record.id], failed: [] } } }));
        expect(value({ result: await media.list({ context: owner, query: { limit: 10, status: 'trashed' } }) }).items).toEqual([]);
    } finally { await f.close(); }
});

it('purges only an approved scoped asset in Trash, with no second effect on replay', async () => {
    const f = await at1Fixture();
    try {
        const media = f.services.media!;
        const { record } = value({ result: await media.importAsset({ context: owner, request: f.request }) });
        const purge = vi.spyOn(media, 'purge');
        const input = { assetId: record.id };
        const name = 'om_media_purge';
        expect(await f.approve({ name, input })).toMatchObject({ status: expect.stringMatching(/failed|unknown/) });
        expect(purge).toHaveBeenCalledTimes(1);
        purge.mockClear();
        expect(await f.call({ name, input, context: { ...agent, scope: { ...agent.scope, workspaceId: 'other' } } })).toMatchObject({ ok: false });
        const foreign = { ...record, id: 'foreign-asset', workspaceId: 'other', status: 'trashed' as const };
        await f.dependencies.mediaRepo.save(foreign);
        const foreignCall = { name, input: { assetId: foreign.id }, operationId: 'foreign-purge' };
        expect(await f.call(foreignCall)).toMatchObject({ ok: false });
        expect(await f.tools.card({ context: owner, operationId: foreignCall.operationId })).toEqual({ ok: true, value: null });
        expect(await f.dependencies.mediaRepo.findById({ workspaceId: foreign.workspaceId, id: foreign.id })).toEqual(foreign);
        purge.mockClear();
        value({ result: await media.trash({ context: owner, ...input }) });
        const denied = { name, input, operationId: 'denied-purge' };
        expect(await f.call(denied)).toMatchObject({ value: { status: 'pending' } });
        expect(purge).not.toHaveBeenCalled();
        expect(await f.tools.card({ context: owner, operationId: denied.operationId })).toMatchObject({ value: {
            reviewTitle: 'Delete this media permanently?', reviewFacts: [
                { label: 'Name', value: expect.any(String) }, { label: 'Kind', value: 'Image' },
                { label: 'Account', value: 'Open Marketing workspace' }],
        } });
        await answerAt1({ f, operationId: denied.operationId, choice: 'cancel' });
        expect(purge).not.toHaveBeenCalled();
        const allowed = { name, input, operationId: 'allowed-purge' };
        expect(await f.call(allowed)).toMatchObject({ value: { status: 'pending' } });
        expect(purge).not.toHaveBeenCalled();
        await answerAt1({ f, operationId: allowed.operationId, choice: 'allow' });
        await vi.waitFor(async () => expect(await f.call(allowed)).toMatchObject({ value: { status: 'completed', output: { purged: true } } }));
        expect(purge).toHaveBeenCalledTimes(1);
        expect(value({ result: await media.list({ context: owner, query: { limit: 5, status: 'trashed' } }) }).items).toEqual([]);
    } finally { await f.close(); }
});

it('preserves bounded Media previews, exact digests and cursors without private fields', async () => {
    const f = await at1Fixture();
    try {
        const media = f.services.media!;
        const asset = value({ result: await media.importAsset({ context: owner, request: f.request }) });
        const longText = '\u0001"\\😀漢'.repeat(200);
        const items = Array.from({ length: 25 }, (_, index) => ({ ...asset, record: { ...asset.record,
            id: 'image-' + index, alt: longText, caption: longText, title: longText, originalFilename: longText,
            ...(index === 0 ? { folderId: 'Finance' } : {}) } }));
        const list = vi.spyOn(media, 'list').mockResolvedValue({ ok: true, value: { items, cursor: 'image-24' } });
        const response = await f.call({ name: 'om_media_list', input: {} });
        expect(response).toMatchObject({ value: { output: { items: Array.from({ length: 25 }, (_, index) => expect.objectContaining({ blob: { sha256: asset.blob.sha256 },
            ...(index === 0 ? { record: expect.objectContaining({ folderId: 'Finance' }) } : {}) })), cursor: 'image-24' } } });
        expect(list).toHaveBeenCalledWith(expect.objectContaining({ query: { limit: 100, status: 'active' } }), expect.any(Object));
        expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(65536);
        expect(JSON.stringify(response)).not.toMatch(/storageKey|provenance|byteLength/);
        await f.call({ name: 'om_media_list', operationId: 'old-list', input: { limit: 5, cursor: 'before' } });
        expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ query: { limit: 5, cursor: 'before', status: 'active' } }), expect.any(Object));
    } finally { await f.close(); }
});

it('deletes once after exact conversation approval and refuses denied or expired cards', async () => {
    const f = await at1Fixture();
    try {
        const chat = value({ result: await f.conversations.create({ context: owner }) });
        await f.conversations.rename({ context: owner, conversationId: chat.conversationId, title: 'November planning' });
        const deletion = vi.spyOn(f.conversations, 'delete');
        const action = { name: 'om_conversations_delete', input: { conversationId: chat.conversationId } };
        const denied = { ...action, operationId: 'deny-delete' };
        expect(await f.call(denied)).toMatchObject({ value: { status: 'pending' } });
        expect(await f.tools.card({ context: owner, operationId: denied.operationId })).toMatchObject({ value: {
            reviewTitle: 'Delete this conversation?', reviewFacts: [{ label: 'Name', value: 'November planning' },
                { label: 'Kind', value: 'Conversation' }, { label: 'Account', value: 'Open Marketing workspace' }],
        } });
        await answerAt1({ f, operationId: denied.operationId, choice: 'cancel' });
        expect(deletion).not.toHaveBeenCalled();
        expect(await f.approve(action)).toMatchObject({ status: 'completed', output: { deleted: true } });
        expect(await f.call(action)).toMatchObject({ value: { status: 'completed', output: { deleted: true } } });
        expect(deletion).toHaveBeenCalledTimes(1);
        const next = value({ result: await f.conversations.create({ context: owner }) });
        const expired = { ...action, input: { conversationId: next.conversationId }, operationId: 'expired-delete' };
        expect(await f.call(expired)).toMatchObject({ value: { status: 'pending' } });
        const card = value({ result: await f.tools.card({ context: owner, operationId: expired.operationId }) })!;
        f.advance();
        expect(await f.tools.answer({ context: owner, approver: f.services.approver!, response: { cardId: card.cardId,
            operationId: expired.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: false, error: { code: 'expired' } });
        expect(deletion).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
});

it('updates the same workspace language used by Studio and next-turn context without a card', async () => {
    const f = await at1Fixture();
    try {
        const get = { name: 'om_workspace_language_get', input: {} };
        expect(await f.call({ ...get, operationId: 'missing-language' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        f.services.ownerLanguage = bindOwnerLanguage({ db: f.database.workspace });
        expect(await f.call(get)).toMatchObject({ value: { output: { locale: 'en' } } });
        const set = { name: 'om_workspace_language_set', input: { locale: 'es' } };
        expect(await f.call({ ...set, operationId: 'unsupported-language', input: { locale: 'xx' } })).toMatchObject({ ok: false, error: { code: 'invalid_input', message: 'locale: use a supported value' } });
        const studio = () => handleOwnerRequest({ context: owner, services: f.services, request: { method: 'GET', path: '/api/workspace/language' } });
        expect(await studio()).toMatchObject({ body: { ok: true, value: { locale: 'en' } } });
        expect(await f.call(set)).toMatchObject({ value: { status: 'completed', output: { locale: 'es' } } });
        expect(await f.tools.card({ context: owner, operationId: set.name })).toEqual({ ok: true, value: null });
        expect(await studio()).toMatchObject({ body: { ok: true, value: { locale: 'es' } } });
        expect(await f.call({ ...get, operationId: 'saved-language' })).toMatchObject({ value: { output: { locale: 'es' } } });
        const { conversationId } = value({ result: await f.conversations.create({ context: owner }) });
        expect(await f.conversations.modelContext({ context: owner, conversationId, settings: { mode: 'sandbox', model: 'sandbox', connectionId: null } })).toMatchObject({ value: { locale: 'es' } });
    } finally { await f.close(); }
});

it('validates the boot-local Developer event tail and fails closed without authority or a binding', async () => {
    const f = await at1Fixture();
    try {
        const name = 'om_dev_events_list';
        expect(await f.call({ name, input: {}, operationId: 'no-buffer' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        const recent = createRecentEvents({});
        f.services.recentEvents = recent;
        function observation({ at }: { at: number }) {
            return { at, kind: 'product', name: 'approval.clicked', choice: 'allow', durationMs: 1, cardId: 'c'.repeat(256),
                operationId: 'o'.repeat(256), correlationId: 'r'.repeat(256), traceId: 't'.repeat(256) };
        }
        const events = Array.from({ length: 100 }, (_, at) => observation({ at }));
        for (const event of events) value({ result: recent.capture({ event }) });
        const result = await f.call({ name, input: {} });
        expect(result).toMatchObject({ value: { output: { items: events.slice(-25) } } });
        expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(65536);
        expect(await f.call({ name, input: { scope: owner.scope }, operationId: 'injected-scope' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await f.call({ name, input: {}, context: { ...agent, scope: { ...agent.scope, workspaceId: 'foreign' } } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        const malformed = { ...observation({ at: 100 }), token: 'extra-field' };
        vi.spyOn(recent, 'recent').mockReturnValue({ items: [malformed] } as unknown as ReturnType<typeof recent.recent>);
        expect(await f.call({ name, input: {}, operationId: 'malformed-buffer' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    } finally { await f.close(); }
});

it('discovers and calls the new scoped tools through the agent MCP surface', async () => {
    const f = await at1Fixture();
    f.services.ownerLanguage = bindOwnerLanguage({ db: f.database.workspace });
    try {
        async function rpc({ name, args }: { name: string; args: unknown }) {
            const response = await handleOmRequest({ tools: f.tools, grants: f.grants, clock: f.clock, ids: f.ids,
                request: { method: 'POST', path: '/api/agent/v1/mcp', body: { jsonrpc: '2.0', id: 'job2-' + JSON.stringify(args).length, method: 'tools/call', params: { name, arguments: args } } } });
            expect(response.status).toBe(200);
            const body = response.body as { result: { content: { text: string }[] } };
            return JSON.parse(body.result.content[0].text) as unknown;
        }
        expect(await rpc({ name: 'search_tools', args: { query: 'om_workspace_language_get', limit: 10 } })).toMatchObject({
            0: expect.objectContaining({ id: 'om_workspace_language_get' }),
        });
        expect(await rpc({ name: META_TOOLS.executeReadonly, args: scriptedCall('om_workspace_language_get', {}).input })).toMatchObject({
            status: 'completed', output: { locale: 'en' },
        });
        expect(await rpc({ name: META_TOOLS.executeReadonly, args: scriptedCall('om_media_list', { status: 'trash' }).input })).toMatchObject({
            status: 'completed', output: { items: [], cursor: null },
        });
    } finally { await f.close(); }
});

it.each(['allow', 'cancel'] as const)('keeps the conversation approval reference and its recorded %s decision after the run', async choice => {
    const f = await at1Fixture();
    try {
        const { conversationId } = value({ result: await f.conversations.create({ context: owner }) });
        const target = value({ result: await f.conversations.create({ context: owner }) });
        const run = value({ result: await f.persistence.start({ context: owner, conversationId, prompt: 'Delete a test conversation',
            async launch(input) { return { ok: true, value: { ...input, status: 'pending' } }; } }) });
        const name = 'om_conversations_delete';
        const input = { conversationId: target.conversationId };
        await f.call({ context: owner, name, input });
        const card = value({ result: await f.tools.card({ context: owner, operationId: name }) })!;
        const identity = { protocolVersion: 1 as const, runId: run.runId, correlationId: owner.correlationId, traceId: owner.traceId };
        value({ result: await f.persistence.record({ context: owner, event: { ...identity, eventId: 'start', sequence: 1, kind: 'started', payload: {} } }) });
        value({ result: await f.persistence.record({ context: owner, event: { ...identity, eventId: 'card', sequence: 2, kind: 'tool_requested',
            payload: { type: 'confirmation', card } } }) });
        await f.approve({ context: owner, name, input, choice });
        value({ result: await f.persistence.record({ context: owner, event: { ...identity, eventId: 'end', sequence: 3, kind: 'ended', payload: {} } }) });
        const history = await f.conversations.read({ context: owner, conversationId, query: { limit: 10 } });
        expect.soft(history).toMatchObject({ ok: true, value: { messages: expect.arrayContaining([
            expect.objectContaining({ role: 'assistant', approvalCardIds: [card.cardId] }),
        ]) } });
        const receipt = await handleOwnerRequest({ context: owner, services: f.services, request: { method: 'GET', path: '/api/safety/approvals/' + card.cardId } });
        expect(receipt).toMatchObject({ status: 200, body: { ok: true, value: { cardId: card.cardId, decision: choice === 'allow' ? 'approved' : 'denied' } } });
    } finally { await f.close(); }
});

it('rechecks whether a chat became active after its deletion card was issued', async () => {
    const f = await at1Fixture();
    try {
        const { conversationId } = value({ result: await f.conversations.create({ context: owner }) });
        const action = { name: 'om_conversations_delete', input: { conversationId } };
        expect(await f.call(action)).toMatchObject({ value: { status: 'pending' } });
        value({ result: await f.persistence.start({ context: owner, conversationId, prompt: 'Started after delete was requested',
            async launch(input) { return { ok: true, value: { ...input, status: 'pending' } }; },
        }) });
        expect(await f.approve(action)).toMatchObject({ status: 'unknown', error: { code: 'conflict' } });
        expect(await f.conversations.read({ context: owner, conversationId, query: { limit: 1 } })).toMatchObject({ ok: true });
    } finally { await f.close(); }
});

it.each([
    ['integrations_plugin_secret_clear', 'setPluginSecret', 'values'],
    ['integrations_oauth_client_clear', 'setOAuthClient', 'client'],
] as const)('requires scoped exact owner approval for %s', async (name, method, field) => {
    const f = fixture({}), addons = addonFixture(), pluginId = 'fixture-plugin';
    const mutation = vi.fn(async () => ({ ok: true as const, value: { configured: false as const } }));
    addons.integrations[method] = mutation;
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions: input => buildOmToolDefinitions({ ...input, services: f.services, addons }) });
    try {
        const call = { name, operationId: 'clear', input: { pluginId } };
        expect(await tools.dispatch({ context: agent, call: { ...call, input: { pluginId, [field]: null } } })).toMatchObject({ ok: false });
        expect(await tools.dispatch({ context: agent, call })).toMatchObject({ value: { status: 'pending' } });
        expect(mutation).not.toHaveBeenCalled();
        const card = value({ result: await tools.card({ context: owner, operationId: call.operationId }) })!;
        expect(card).toMatchObject({ allowedChoices: ['allow', 'cancel'], arguments: { tool: name, input: { pluginId } }, classification: 'destructive' });
        const response = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' as const };
        const input = { approver: f.services.approver!, response };
        expect(await tools.answer({ ...input, context: agent })).toMatchObject({ ok: false });
        expect(await tools.answer({ ...input, context: { ...owner, scope: { ...owner.scope, workspaceId: 'different' } } })).toMatchObject({ ok: false });
        expect(await tools.answer({ ...input, context: owner })).toMatchObject({ ok: true });
        expect(await tools.dispatch({ context: agent, call })).toEqual({ ok: true, value: { status: 'completed', output: { configured: false } } });
        expect(mutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ context: { ...agent, principal: owner.principal },
            request: { pluginId, [field]: null } }), expect.anything());

        const cancelled = { ...call, operationId: 'cancelled-clear' };
        await tools.dispatch({ context: agent, call: cancelled });
        const cancelCard = value({ result: await tools.card({ context: owner, operationId: cancelled.operationId }) })!;
        await tools.answer({ context: owner, approver: f.services.approver!, response: { cardId: cancelCard.cardId, operationId: cancelCard.operationId,
            argumentsDigest: cancelCard.argumentsDigest, choice: 'cancel' } });
        expect(mutation).toHaveBeenCalledTimes(1);
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('lets an admitted agent read the scoped mail provider summary without a card', async () => {
    const f = fixture({}), addons = addonFixture();
    const unit: UnitOfWork = { transaction: async ({ work }) => work({ session: { transaction: vi.fn(),
        async query() { return { rows: [], rowCount: 0 }; } } }) };
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions: input => buildOmToolDefinitions({ ...input, services: f.services,
            providerSettings: { unit, addons: addons.addons, agentPluginState: async () => null } }) });
    try {
        const result = await tools.dispatch({ context: agent, call: { name: 'om_mail_provider_get', operationId: 'mail-read', input: {} } });
        expect(result).toEqual({ ok: true, value: { status: 'completed', output: { selected: null, alertFrom: null, candidates: [] } } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('stages a protected Trash operation before one exact owner approval and never auto-submits it', async () => {
    const order: string[] = [];
    const f = fixture({ watch: async ({ message }) => {
        order.push(message.phase);
        return { ok: true, value: 'ready' };
    } });
    f.definition.name = 'om_media_trash';
    f.definition.effects = ['destructive'];
    const call = { ...f.call, name: f.definition.name };
    try {
        const pending = value({ result: await f.tools.dispatch({ context: agent, call }) });
        expect(pending).toMatchObject({ status: 'pending', cardId: expect.any(String) });
        expect(order).toEqual(['stage', 'review']);
        expect(f.effects).toEqual([]);
        const card = value({ result: await f.tools.card({ context: owner, operationId: call.operationId }) })!;
        const request = { method: 'POST' as const, path: '/api/safety/approvals/' + card.cardId + '/answer',
            body: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } };
        expect((await handleOwnerRequest({ services: f.services, context: owner, request })).status).toBe(200);
        expect(f.effects).toEqual([call.input]);
        expect((await handleOwnerRequest({ services: f.services, context: owner, request })).status).not.toBe(200);
        expect(f.effects).toHaveLength(1);
    } finally { await f.tools.dispose({}); }
});

it.each(['post', 'publish', 'send', 'destructive'] as const)('requires a one-time exact review for the %s effect', async effect => {
    const f = fixture({});
    f.definition.effects = [effect];
    try {
        expect(await f.tools.dispatch({ context: agent, call: f.call })).toMatchObject({ ok: true, value: { status: 'pending' } });
        const card = value({ result: await f.tools.card({ context: owner, operationId: f.call.operationId }) });
        expect(card?.allowedChoices).toEqual(['allow', 'cancel']);
        expect(f.effects).toEqual([]);
        expect((await f.answer()).status).toBe(200);
        expect(await f.tools.dispatch({ context: agent, call: { ...f.call, operationId: 'another-action' } })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(f.effects).toEqual([f.call.input]);
    } finally { await f.tools.dispose({}); }
});

it('runs an ordinary catalog write under the original agent without staging or a card', async () => {
    const watch = vi.fn<NonNullable<Parameters<typeof createOmTools>[0]['watch']>>();
    const f = fixture({ watch });
    f.definition.effects = ['write'];
    f.definition.ownerOnly = true;
    try {
        expect(await f.tools.dispatch({ context: agent, call: f.call })).toEqual({ ok: true, value: { status: 'completed', output: { saved: 7 } } });
        expect(await f.tools.card({ context: owner, operationId: f.call.operationId })).toEqual({ ok: true, value: null });
        expect(f.contexts[0]?.principal).toEqual(agent.principal);
        expect(watch).not.toHaveBeenCalled();
    } finally { await f.tools.dispose({}); }
});

it('admits watch frames only through the bound Studio and verifies the attachment token at continuation ingress', async () => {
    const f = await frontendFixture({ throughHttp: true, watch: true });
    const resumeWatch = vi.fn<NonNullable<OmTools['resumeWatch']>>(async ({ call }) => ({ ok: true, value: { status: 'completed', output: call.input } }));
    f.services.tools = { ...f.tools, resumeWatch };
    try {
        const call = { ...f.call, name: 'om_media_trash', input: { assetId: 'photo' } };
        const delivered = f.relay.watch({ context: agent, message: { phase: 'stage', runId: 'run', call } });
        const invocation = await f.next();
        expect(invocation).toMatchObject({ capabilityId: watchCapability, runId: 'run', frontendSessionId: f.attachment.sessionId });
        const response = { method: 'POST' as const, path: '/api/frontend-sessions/' + f.attachment.sessionId + '/responses',
            body: { invocationId: invocation.invocationId, ok: true, output: 'ready' } };
        expect((await f.request({ ...response, path: '/api/frontend-sessions/other-tab/responses' })).status).toBe(403);
        expect((await f.request(response)).status).toBe(200);
        expect(await delivered).toEqual({ ok: true, value: 'ready' });
        const continuation = { method: 'POST' as const, path: '/api/tools/call',
            body: { call, runId: 'run', frontendSessionId: f.attachment.sessionId, watchToken: f.attachment.bindToken } };
        expect((await f.request({ ...continuation, body: { ...continuation.body, watchToken: 'stale' } })).status).toBe(403);
        expect(resumeWatch).not.toHaveBeenCalled();
        expect((await f.request(continuation)).status).toBe(200);
        expect(resumeWatch).toHaveBeenCalledOnce();
    } finally { await f.dispose(); }
});

it.each([false, true])('local access tools return only status in either test mode (%s)', async testSelfApproval => {
    const f = fixture({});
    let localAccess: LocalAccess = 'open';
    const settings = {
        mode: () => localAccess,
        async set({ localAccess: next }: { localAccess: LocalAccess }) {
            localAccess = next;
            return { ok: true as const, value: { localAccess } };
        },
    };
    const services = Object.assign(f.services, { localAccess: settings });
    const tools = createOmTools({ ...f, confirmations: services.confirmations, testSelfApproval, authorize: () => ({ ok: true, value: undefined }),
        definitions: input => buildOmToolDefinitions({ ...input, services }) });
    const name = 'settings.local_access.set';
    const dispatch = (call: Pick<ToolCall, 'input' | 'operationId'>) => tools.dispatch({ context: agent, call: { name, ...call } });
    expect(await dispatch({ input: { localAccess: 'locked' }, operationId: 'lock' })).toMatchObject({ ok: true, value: { status: 'completed', output: { localAccess: 'locked' } } });
    const opened = await dispatch({ input: { localAccess: 'open' }, operationId: 'unlock' });
    expect(opened).toEqual({ ok: true, value: { status: 'completed', output: { localAccess: 'open' } } });
    expect(await dispatch({ input: { localAccess: 'open', getToken: true }, operationId: 'forged' })).toMatchObject({ ok: false });
    expect(localAccess).toBe('open');
    expect(f.answers).toEqual([]);
    await tools.dispose({});
    await f.tools.dispose({});
});

it('requires exact theme pack approval for removal only', async () => {
    const f = await uiFixture();
    try {
        const name = 'om_appearance_theme_pack';
        const tool = f.definitions.find(item => item.name === name);
        expect(tool).toMatchObject({ policy: 'write', sideEffects: 'local' });
        expect(tool!.requiresExactApproval?.({ input: { action: 'install', json: '{}' } })).toBe(false);
        expect(tool!.requiresExactApproval?.({ input: { action: 'remove', id: 'paper' } })).toBe(true);
        const input = { action: 'remove', id: 'paper' };
        await tool!.invoke({ context: agent, input });
        expect(f.delivered).toContainEqual(expect.objectContaining({ context: agent, name, input }));
        expect(tool!.parse({ input: { action: 'remove', id: 'paper', json: '{}' } })).toMatchObject({ ok: false });
    } finally { await f.tools.dispose({}); }
});

it.each(['toolId', 'tool_id', 'name'])('uses named lookup for the describe alias %s', async key => {
    const f = fixture({});
    const definitions = vi.fn(async (_input: { name?: string }) => ({ ok: true as const, value: [f.definition] }));
    const tools = createOmTools({ ...f, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions });
    try {
        const reply = await tools.model.call({ callContext: agent, operationId: f.call.operationId,
            name: META_TOOLS.describe, input: { [key]: f.definition.name } });
        expect(reply).toMatchObject({ content: [{ type: 'text', text: expect.stringContaining(f.definition.name) }] });
        expect(definitions.mock.calls.map(([input]) => input.name)).toEqual([f.definition.name]);
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});

it('lists reusable connector approvals and stops their reuse after the owner revokes them', async () => {
    const f = fixture({});
    Object.assign(f.definition, { effects: ['write'], delegatedOwnerApproval: true });
    // The fixture uses the same stable tool prefix as the installed connection.
    const prefix = createHash('sha256').update(JSON.stringify('connector:fixture')).digest('hex').slice(0, 16);
    Object.assign(f.definition, { name: 'mcp_' + prefix + '_save_draft' });
    f.call.name = f.definition.name;
    const dispatch = ({ operationId }: { operationId: string }) => f.tools.dispatch({ context: agent, call: { ...f.call, operationId } });
    expect(await dispatch({ operationId: f.call.operationId })).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect((await f.answer({ choice: 'always_allow' })).status).toBe(200);
    expect(await dispatch({ operationId: 'before-revoke' })).toMatchObject({ ok: true, value: { status: 'completed' } });

    const grants = f.tools.connectorGrants!;
    const connectors = [{ id: 'fixture', title: 'Fixture connector' }];
    const target = { connectors, operationId: f.call.operationId };
    expect(await grants.list({ context: owner, connectors })).toMatchObject({
        ok: true, value: [{ operationId: f.call.operationId, connector: 'Fixture connector', tool: 'save_draft' }],
    });
    expect(await grants.revoke({ context: agent, ...target })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const otherOwner: CallContext = { ...owner, scope: { ...owner.scope, ownerId: 'other' }, principal: { kind: 'owner', ownerId: 'other' } };
    expect(await grants.revoke({ context: otherOwner, ...target })).toMatchObject({ ok: false });
    expect(await dispatch({ operationId: 'after-refused-revoke' })).toMatchObject({ ok: true, value: { status: 'completed' } });

    const services = { ...f.services, connectorGrantInstaller: { list: async () => connectors } };
    const tools = createOmTools({ ...f, confirmations: services.confirmations, authorize: () => ({ ok: true, value: undefined }),
        isAuthenticatedOwnerRun: ({ context }) => context.runId === 'owner-chat', definitions: input => buildOmToolDefinitions({ ...input, services }) });
    const attended: CallContext = { ...agent, runId: 'owner-chat', principal: { kind: 'agent', agentInstanceId: 'instance', runId: 'owner-chat' } };
    try {
        const list = { name: 'om_connector_grants_list', input: {}, operationId: 'list' };
        const revoke = { name: 'om_connector_grant_revoke', input: { operationId: target.operationId }, operationId: 'revoke' };
        for (const call of [list, revoke]) {
            for (const runId of ['delegated', 'scheduled', 'inbound', 'open-mode']) {
                const caller: CallContext = { ...agent, runId, principal: { kind: 'agent', agentInstanceId: 'instance', runId } };
                expect(await tools.dispatch({ context: caller, call: { ...call, operationId: runId + '-' + call.operationId } }))
                    .toMatchObject({ ok: false, error: { code: 'forbidden' } });
            }
            expect(await tools.dispatch({ context: attended, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(await tools.card({ context: owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
        }
    } finally { await tools.dispose({}); }
    expect(await grants.list({ context: owner, connectors })).toEqual({ ok: true, value: [] });
    expect(await dispatch({ operationId: 'after-owner-revoke' })).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect(f.effects).toHaveLength(3);
});

it('observes a retained approval refusal at the final invocation recheck', async () => {
    const observe = vi.fn<ObserverPort['observe']>();
    const f = fixture({ observer: { observe } });
    Object.assign(f.definition, { effects: ['write'], delegatedOwnerApproval: true });
    try {
        expect(await f.tools.dispatch({ context: agent, call: f.call })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect((await f.answer({ choice: 'always_allow' })).status).toBe(200);
        const verify = vi.spyOn(f.services.confirmations, 'verify');
        verify.mockResolvedValueOnce({ ok: true, value: undefined }).mockResolvedValueOnce({
            ok: false, error: { code: 'expired', message: 'fixture response body', retryable: false },
        });
        const call = { ...f.call, operationId: 'expired-before-invocation' };
        await f.tools.dispatch({ context: agent, call });
        expect(await f.tools.operation({ context: agent, operationId: call.operationId })).toMatchObject({
            ok: true, value: { status: 'failed', error: { code: 'expired' } },
        });
        expect(f.effects).toHaveLength(1);
        expect(observe.mock.calls.filter(([event]) => event.operation === 'om.tools.invoke')).toEqual([[expect.objectContaining({
            operationId: call.operationId, outcome: 'expired', errorClass: 'AppError', message: '[redacted]',
        })]]);
    } finally { await f.tools.dispose({}); }
});

it('settles an abandoned read even when the adapter ignores cancellation', async () => {
    const f = fixture({});
    f.definition.effects = ['read'];
    f.definition.policy = 'read';
    const started = Promise.withResolvers<AbortSignal>();
    const blocked = Promise.withResolvers<{ ok: true; value: string }>();
    f.definition.invoke = async ({ signal }) => { started.resolve(signal!); return blocked.promise; };
    const client = new AbortController();
    try {
        const work = f.tools.dispatch({ context: agent, call: f.call, signal: client.signal });
        const signal = await started.promise;
        client.abort();
        expect(signal.aborted).toBe(true);
        await expect(work).resolves.toMatchObject({ ok: false, error: { code: 'cancelled' } });
    } finally { blocked.resolve({ ok: true, value: 'late' }); await f.tools.dispose({}); }
}, 1500);

it('returns seeded conversation messages through the assistant exactly as on the wire', async () => {
    const f = await at1Fixture();
    try {
        const { conversationId } = value({ result: await f.conversations.create({ context: owner }) });
        const store = f.conversations.store({ context: owner });
        await store.appendMessage({ conversationId, message: { id: 'question', role: 'user', content: 'Saved question' } });
        await store.appendMessage({ conversationId, message: { id: 'answer', role: 'assistant', content: 'Saved answer' } });
        const page = value({ result: await f.conversations.read({ context: owner, conversationId, query: { limit: 5 } }) });
        expect(page.messages.map(message => message.text)).toEqual(['Saved question', 'Saved answer']);
        expect(await f.call({ name: 'om_conversations_get', input: { id: conversationId, limit: 5 } }))
            .toStrictEqual({ ok: true, value: { status: 'completed', output: JSON.parse(JSON.stringify(page)) } });
    } finally { await f.close(); }
});

it('distinguishes a failed connection lookup from a failed sign-in attempt', async () => {
    const f = fixture({});
    const addons = addonFixture();
    const failure = { ok: false, error: { code: 'unavailable', message: 'private fixture detail', retryable: false } } as const;
    addons.integrations.startOAuth = async () => failure;
    const definitions = value({ result: await buildOmToolDefinitions({ context: agent, services: f.services, addons }) });
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions: async () => ({ ok: true, value: definitions }) });
    try {
        const call = { name: 'agent_plugin_connect', input: { pluginId: 'fixture' } };
        await tools.dispatch({ context: agent, call: { ...call, operationId: 'attempt' } });
        expect(await tools.operation({ context: agent, operationId: 'attempt' })).toMatchObject({ value: { status: 'unknown' } });
        addons.integrations.list = async () => failure;
        await tools.dispatch({ context: agent, call: { ...call, operationId: 'lookup' } });
        const lookup = await tools.operation({ context: agent, operationId: 'lookup' });
        expect(JSON.stringify(lookup)).not.toContain(failure.error.message);
        expect(lookup).toMatchObject({ value: { status: 'failed' } });
    } finally { await tools.dispose({}); await f.tools.dispose({}); }
});
