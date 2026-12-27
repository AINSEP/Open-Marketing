/** C1R2 fixture-only regressions. Written, not executed; no vendor or file database is opened. */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { CallContext, CampaignValidationEvidence, Outcome, ToolCall } from '@open-marketing/contracts';
import { effectCategorySchema, unsentRequestDetail, pluginConfigurationSchema, toolFailureDetailSchema } from '@open-marketing/contracts';
import type { PluginCapabilityDependencies } from '@open-marketing/contracts';
import { createSqlCampaignRepo } from '@open-marketing/campaigns';
import type { NeutralCampaignLaunch } from '@open-marketing/campaigns';
import { createMemorySafetyRepo, createMemoryConfirmationExchange, createMemorySpendPolicy, createMemoryAccountDispatchLock,
    createMemoryPlatformLimitEvidence, createMemorySafetyAudit, createSafetyService, digestArguments } from '@open-marketing/safety';
import type { CampaignConstituent } from '@open-marketing/safety';
import { createOmTools } from '../src/om-tools.js';
import type { OmToolDefinition } from '../src/om-tools.js';
import { bindSandboxCampaigns, recordCampaignDeploymentCancel, bindPausedCampaignDeployment, campaignEffectResolver, pausedCampaignPolicy } from '../src/composition/campaigns.js';
import { bindCatalogAudit } from '../src/composition/catalog.js';
import { bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';
import { deployCampaignPaused, translateCampaign } from '../../../content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/index.js';
import { bindServerDatabase, provisionWorkspace } from '../src/composition/database.js';
import { migrationManifest } from '../src/composition/migrations.js';
import { readCampaign, readCampaigns } from '../src/inbound/owner.js';
import { zeroHandoffCampaignHalt } from '../src/composition/agent-plugin-backends.js';
import { campaignDefinitions } from '../src/om-tools/campaigns.js';
import { createSqlToolOperationStore } from '../src/tool-operations.js';

/** Captured approval evidence; each fixture owns its audit records. */
function answerAudit() {
    const answers: unknown[] = [];
    return { answers, async recordAnswer(input: { answer: unknown }) {
        answers.push(structuredClone(input.answer));
        return { ok: true as const, value: undefined };
    } };
}

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace', runId: 'run' };
function value<T>(input: { result: Outcome<T> }): T { if (!input.result.ok) throw new Error(input.result.error.message); return input.result.value; }
function digest(input: { value: unknown }): string { return value({ result: digestArguments({ arguments: input.value }) }); }
const fixtureCampaign: NeutralCampaignLaunch = { schemaVersion: 2, operationId: 'local', name: 'Traffic', objective: 'traffic', schedule: { window: { start: 2000, end: 1000000 }, timezone: 'UTC' }, audience: { countries: ['US'] }, ads: [{ creativeId: 'creative', destinationUrl: 'https://example.test/landing' }], creativeDigest: 'a'.repeat(64),
    targets: [1, 2, 3].map(accountId => ({ pluginId: 'fixture', connectionId: 'connection', accountId: String(accountId), dailyBudget: { minorUnits: 500, currency: accountId === 2 ? 'EUR' : 'USD' }, expectedExposure: { minorUnits: 500, currency: accountId === 2 ? 'EUR' : 'USD' } })) };

async function fixture(required: { campaign?: NeutralCampaignLaunch } = {}) {
    const native = new Database(':memory:'); native.pragma('foreign_keys = ON');
    for (const entry of migrationManifest) native.exec(readFileSync(new URL('../../../' + entry.path, import.meta.url), 'utf8'));
    const now = 1000;
    const clock = { now: () => now }, ids = { next: () => randomUUID() }, observer = { observe() {} };
    const database = bindServerDatabase({ native, context, observer });
    await provisionWorkspace({ database: database.workspace, scope: context.scope });
    const repo = createSqlCampaignRepo({ db: database.workspace });
    const campaign = required.campaign ?? fixtureCampaign;
    const saved = value({ result: await repo.saveNeutral({ context, campaign }) });
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids });
    const safetyRepo = createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' });
    const sends: string[] = [];
    let afterFirst = async () => {};
    let uncertain = false, badEvidence = false, unavailable = false, changedRevision = false;
    const schema = { type: 'object', properties: { operationId: { type: 'string' } } };
    const children: OmToolDefinition[] = campaign.targets.map((target, index) => ({ name: 'vendor_fixture_create_' + index, description: 'Fixture paused creation', capability: 'fixture: create', effects: ['write'], policy: 'write', revision: 'b'.repeat(64), inputSchema: schema,
        parse: input => ({ ok: true, value: input.input }),
        async invoke(input) {
            expect(input.input).toMatchObject({ accountId: target.accountId });
            sends.push(target.accountId);
            if (sends.length === 1) await afterFirst();
            return { ok: true, value: uncertain && index === 1 ? { status: 'unknown', state: 'paused', entityIds: ['partial-child'], references: { campaign: 'partial-child' } } : { status: 'acknowledged', state: 'paused', entityIds: ['entity-' + index] } };
        } }));
    const calls: CampaignConstituent[] = campaign.targets.map((target, index) => {
        const args = { tool: children[index].name, input: { operationId: 'launch-child-' + index, connectionId: target.connectionId, accountId: target.accountId, arguments: { kind: 'create-draft', name: campaign.name } } };
        return { arguments: args, pluginDigest: children[index].revision, schemaFingerprint: digest({ value: schema }), envelope: { operationId: 'launch-child-' + index, connectionId: target.connectionId, accountId: target.accountId, effects: ['write'], argumentsDigest: digest({ value: args }), moneyExposure: null, requiredLimit: null } };
    });
    const validation: CampaignValidationEvidence[] = calls.map(call => {
        const evidence = { pluginDigest: call.pluginDigest, schemaFingerprint: call.schemaFingerprint, argumentsDigest: call.envelope.argumentsDigest, status: 'validated' as const };
        return { ...evidence, evidenceDigest: digest({ value: evidence }) };
    });
    const safety = createSafetyService({ repo: safetyRepo, confirmations, clock, ids, policy: createMemorySpendPolicy({}), accountLocks: createMemoryAccountDispatchLock({ ids }), platformLimits: createMemoryPlatformLimitEvidence({}), audit: createMemorySafetyAudit({}),
        effects: { async resolve({ request }) { const matched = calls.find(call => digest({ value: call }) === digest({ value: request })); return matched ? { ok: true, value: matched.envelope } : { ok: false, error: { code: 'forbidden', message: 'Not a verified fixture', retryable: false } }; }, async verifyGenerationQuote() { throw new Error('No generation'); }, async verifyHaltStop() { throw new Error('No halt stop'); } } });
    const ports = { unit: database.unit, repo, clock, ids, observer,
        async inspect(): Promise<Outcome<readonly string[]>> {
            if (unavailable) return { ok: false, error: { code: 'unavailable', message: 'Plugin unadmitted: fixture', retryable: false } };
            return { ok: true, value: children.map(child => changedRevision ? 'c'.repeat(64) : child.revision) };
        },
        async execute(input: Parameters<Parameters<typeof bindPausedCampaignDeployment>[0]['execute']>[0]) { const args = input.call.arguments as { tool: string; input: Record<string, unknown> }; const halt = await safetyRepo.snapshot({ context: input.context, accountId: input.call.envelope.accountId! }); if (halt.ok && halt.value.halted) return zeroHandoffCampaignHalt; return children.find(child => child.name === args.tool)!.invoke({ ...input, input: args.input }); },
        async prepare(): Promise<Outcome<{ calls: readonly CampaignConstituent[]; validation: readonly CampaignValidationEvidence[] }>> { return unavailable ? { ok: false, error: { code: 'unavailable', message: 'Plugin unadmitted: fixture', retryable: false } } : { ok: true, value: structuredClone({ calls, validation }) }; },
        async definitions(): Promise<Outcome<readonly OmToolDefinition[]>> { return { ok: true, value: children.map(child => changedRevision ? { ...child, revision: 'c'.repeat(64) } : child) }; },
        async read(): Promise<Outcome<unknown>> { return { ok: true, value: { complete: true, entities: calls.map((call, index) => ({ operationId: call.envelope.operationId, entityId: badEvidence ? 'unrelated' : 'entity-' + index, state: index === 1 ? 'draft' : 'paused' })) } }; } };
    const definition = bindPausedCampaignDeployment(ports);
    const store = createSqlToolOperationStore({ unit: database.unit });
    const toolPorts = { definitions: async () => ({ ok: true as const, value: [definition] }), confirmations, clock, observer, store, authorize: () => ({ ok: true as const, value: undefined }) };
    const tools = createOmTools(toolPorts);
    const call: ToolCall = { name: definition.name, operationId: 'launch', input: { campaignId: saved.campaignId } };
    async function dispatch(input: { beforeAllow?(): void } = {}) {
        const result = value({ result: await tools.dispatch({ context, call }) });
        expect(result).toMatchObject({ status: 'pending', cardId: expect.any(String) });
        const card = value({ result: await tools.card({ context, operationId: call.operationId }) })!;
        input.beforeAllow?.();
        const approver = { kind: 'local_token' as const, ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
        value({ result: await tools.answer({ context, approver, response: {
            cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
        } }) });
        await expect.poll(async () => value({ result: await tools.operation({ context, operationId: call.operationId }) }).status).not.toBe('pending');
        return value({ result: await tools.operation({ context, operationId: call.operationId }) });
    }
    return { native, tools, store, toolPorts, definition, ports, safety, safetyRepo, confirmations, calls, validation, sends, campaign, saved, call, dispatch,
        setAfterFirst(input: { callback: () => Promise<void> }) { afterFirst = input.callback; },
        setUncertain() { uncertain = true; }, setBadEvidence() { badEvidence = true; }, setUnavailable() { unavailable = true; }, changeRevision() { changedRevision = true; },
        async close() { await tools.dispose({}); native.close(); } };
}

it('deploys the owner assistant’s paused campaign without a card or a spend request', async () => {
    const f = await fixture();
    const agent: CallContext = { ...context, principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'run' } };
    try {
        expect(await f.tools.dispatch({ context: agent, call: f.call })).toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await f.tools.card({ context, operationId: f.call.operationId })).toEqual({ ok: true, value: null });
        expect(f.sends).toEqual(['1', '2', '3']);
    } finally { await f.close(); }
});

it('rejects a penny exposure for a 14-day $60/day flight', async () => {
    const campaign: NeutralCampaignLaunch = { schemaVersion: 2, operationId: 'understated', name: 'Fourteen day flight', objective: 'traffic',
        schedule: { window: { start: 2000, end: 2000 + 14 * 86400000 }, timezone: 'UTC' }, audience: { countries: ['US'] },
        ads: [{ creativeId: 'creative', destinationUrl: 'https://example.test/landing' }], creativeDigest: 'a'.repeat(64),
        targets: [{ pluginId: 'fixture', connectionId: 'connection', accountId: '1', dailyBudget: { currency: 'USD', minorUnits: 6000 }, expectedExposure: { currency: 'USD', minorUnits: 1 } }] };
    const f = await fixture({ campaign });
    try {
        expect(await f.definition.prepareEffect!({ context, call: f.call })).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('84000 minor units USD') } });
        expect(value({ result: await f.ports.repo.getNeutral({ context, campaignId: f.saved.campaignId }) })?.campaign).toEqual(campaign);
        expect(value({ result: await f.confirmations.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        expect(f.sends).toEqual([]);
    } finally { await f.close(); }
});

it('sends the effective targeting frozen in the job', async () => {
    const ageRange = { min: 25, max: 55 };
    const target = fixtureCampaign.targets[0];
    const campaign = { ...fixtureCampaign, targets: [target], audience: { countries: ['US'], ageRange } };
    const f = await fixture({ campaign });
    const rows = new Map<string, unknown>();
    rows.set('987', { id: '987', account_id: '1', object_story_spec: { link_data: { link: campaign.ads[0].destinationUrl } } });
    let targeting: unknown;
    const dependencies: PluginCapabilityDependencies = { ...f.ports,
        configuration: pluginConfigurationSchema.parse({ scope: context.scope, connectionId: target.connectionId, accountId: target.accountId, pluginDigest: f.calls[0].pluginDigest, settings: {} }),
        wait: async () => ({ ok: true, value: undefined }), credentials: { async access() { return { ok: true, value: { accessToken: 'fixture' } }; } },
        async fetch(url, init) {
            if (init?.method === 'GET') return Response.json(rows.get(new URL(String(url)).pathname.split('/').at(-1)!));
            const body: Record<string, unknown> = Object.fromEntries(new URLSearchParams(String(init?.body)));
            if (typeof body.targeting === 'string') targeting = body.targeting = JSON.parse(body.targeting);
            for (const key of ['special_ad_categories', 'creative']) if (typeof body[key] === 'string') body[key] = JSON.parse(body[key]);
            if (body.creative) body.creative = { id: (body.creative as { creative_id: string }).creative_id };
            const id = String(rows.size + 200);
            rows.set(id, { ...body, id, account_id: '1', configured_status: 'PAUSED' });
            return Response.json({ id });
        } };
    try {
        const translated = await translateCampaign({ campaign, target, context, dependencies,
            resolved: { accountId: '1', currency: 'USD', currencyExponent: 2, timezone: 'UTC', creativeId: 'creative', creativeDigest: campaign.creativeDigest,
                vendorCreativeId: '987', ageMin: 18, ageMax: 65, specialAdCategories: [] } });
        if (!translated.ok || !translated.review) throw new Error('Expected an exact plan and its review');
        const original = f.calls[0];
        const args = { tool: original.arguments.tool, input: { operationId: original.envelope.operationId, connectionId: target.connectionId,
            accountId: target.accountId, arguments: { plan: translated.value } } };
        const argumentsDigest = digest({ value: args });
        f.calls[0] = { ...original, arguments: args, envelope: { ...original.envelope, argumentsDigest } };
        const { evidenceDigest: _previous, ...evidence } = f.validation[0];
        const validation = { ...evidence, argumentsDigest };
        f.validation[0] = { ...validation, evidenceDigest: digest({ value: validation }) };
        f.ports.prepare = async () => ({ ok: true, value: { calls: f.calls, validation: f.validation, reviews: [translated.review!] } });
        f.ports.execute = input => deployCampaignPaused({ context, operationId: input.call.envelope.operationId,
            plan: (input.call.arguments.input as typeof args.input).arguments.plan, accountId: target.accountId, connectionId: target.connectionId,
            dependencies, checkpoint: input.checkpoint, saved: { references: {}, record: null } });
        f.ports.read = async () => ({ ok: true, value: { complete: true, entities: ['201', '202', '203'].map(entityId => ({ entityId, operationId: original.envelope.operationId, state: 'paused' })) } });
        const intent = value({ result: await f.definition.prepareEffect!({ context, call: f.call }) });
        expect(targeting).toBeUndefined();
        await f.dispatch();
        expect(intent.arguments.destinationReviews).toMatchObject([{ ages: ageRange, geography: 'US' }]);
        expect(intent.arguments.calls).toEqual(f.calls);
        expect(intent.envelope.argumentsDigest).toBe(digest({ value: intent.arguments }));
        expect(targeting).toMatchObject({ age_min: 25, age_max: 55, geo_locations: { countries: ['US'] } });
        expect(value({ result: await f.tools.operation({ context, operationId: 'launch' }) })).toMatchObject({ status: 'completed' });
    } finally { await f.close(); }
});

it('halt before deployment records a zero-handoff denial', async () => {
    const f = await fixture();
    try {
        value({ result: await f.safety.haltAccount({ context, adAccountId: '1' }) });
        await f.dispatch();
        expect(f.sends).toEqual([]);
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'denied' }]);
        expect(value({ result: await f.tools.operation({ context, operationId: 'launch' }) })).toMatchObject({ status: 'failed', error: { code: 'forbidden', retryable: false } });
    } finally { await f.close(); }
});

it('does not call a repeat of a sent deployment unsent while its account is halted', async () => {
    const f = await fixture();
    try {
        let sent: Parameters<typeof f.definition.invoke>[0] | undefined;
        const invoke = f.definition.invoke;
        f.definition.invoke = input => { sent = input; return invoke(input); };
        await f.dispatch();
        f.ports.prepare = async () => ({ ok: false, error: { code: 'forbidden', message: 'Campaign account halted or halt pending', retryable: false } });
        const repeat = await invoke(sent!);
        expect(repeat).toEqual(zeroHandoffCampaignHalt);
        expect(repeat).not.toBe(zeroHandoffCampaignHalt);
    } finally { await f.close(); }
});

it.each([false, true])('lists saved neutral drafts and partial or verified receipts after restart (partial: %s)', async partial => {
    const f = await fixture();
    let restarted: Database.Database | undefined;
    if (partial) f.setUncertain();
    try {
        await f.dispatch();
        restarted = new Database(f.native.serialize());
        const database = bindServerDatabase({ native: restarted, context, observer: f.ports.observer });
        const repo = createSqlCampaignRepo({ db: database.workspace });
        const jobs = bindAgentPluginJobs({ ...f.ports, unit: database.unit });
        const other = value({ result: await repo.saveNeutral({ context, campaign: { ...f.campaign, operationId: 'another-local' } }) });
        const first = value({ result: await repo.list({ context, query: { limit: 1 } }) });
        expect(first.cursor).toBeDefined(); expect(first.cursor).not.toBeNull();
        const second = value({ result: await repo.list({ context, query: { limit: 1, cursor: first.cursor! } }) });
        expect(second.cursor).toBeNull();
        expect([...first.items, ...second.items]).toEqual([f.saved, other].sort((left, right) => left.campaignId.localeCompare(right.campaignId)));
        const drafts = [f.saved, other].map(record => ({ campaignId: record.campaignId, draftOperationId: record.campaign.operationId }));
        const sends = [...f.sends];
        expect(value({ result: await jobs.campaignDeployments({ context, drafts }) })).toEqual([{ campaignId: f.saved.campaignId, operationId: 'launch',
            status: partial ? 'partial' : 'paused', references: partial ? ['entity-0', 'partial-child'] : ['entity-0', 'entity-1', 'entity-2'] }]);
        expect(value({ result: await jobs.campaignDeployments({ context, drafts: [{ ...drafts[0], draftOperationId: 'unrelated-operation' }] }) })).toEqual([]);
        const services = { campaigns: repo, safety: f.safetyRepo, confirmations: f.confirmations, campaignDeployments: jobs.campaignDeployments };
        const listed = value({ result: await readCampaigns({ context, services, query: { limit: 2 } }) });
        expect(listed.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: f.saved.campaignId, status: partial ? 'partial' : 'paused', deploymentOperationId: 'launch',
                detail: expect.stringContaining(partial ? 'partial-child' : 'entity-2') }),
            expect.objectContaining({ id: other.campaignId, status: 'draft' }),
        ]));
        expect(listed.items.find(row => row.id === other.campaignId)).not.toHaveProperty('deploymentOperationId');
        expect(value({ result: await readCampaign({ context, services, campaignId: f.saved.campaignId }) }))
            .toMatchObject(listed.items.find(row => row.id === f.saved.campaignId)!);
        expect(f.sends).toEqual(sends);
    } finally { restarted?.close(); await f.close(); }
});

it.each([
    { entityIds: ['created-campaign'], expected: 'Vendor rejected step adset; already created IDs: created-campaign: Bid setting required' },
    { entityIds: [], expected: 'Vendor rejected step adset and created nothing: Bid setting required' },
])('reports rejected steps with prior IDs: $entityIds', async ({ entityIds, expected }) => {
    const f = await fixture();
    const execute = f.ports.execute;
    f.ports.execute = async input => {
        await execute(input);
        return { ok: true, value: { creation: 'not_created', failedStep: 'adset', entityIds,
            references: entityIds.length ? { campaign: entityIds[0] } : {}, vendorError: { message: 'Bid setting required' } } };
    };
    try {
        await f.dispatch();
        const operation = value({ result: await f.tools.operation({ context, operationId: 'launch' }) });
        expect(operation).toMatchObject({ status: 'unknown', operationId: 'launch', error: { message: expected } });
        expect(f.sends).toEqual(['1']);
    } finally { await f.close(); }
});

it('one exact card reviews every destination and executes only non-serving constituents in the single outbox', async () => {
    const f = await fixture();
    try {
        const intent = value({ result: await f.definition.prepareEffect!({ context, call: f.call }) });
        expect(intent.envelope.effects).toEqual(['write']);
        expect(intent.arguments.campaign).toEqual(f.campaign);
        expect(intent.arguments.calls).toEqual(f.calls);
        expect(intent.arguments.validation).toEqual(f.validation);
        expect(intent.envelope.argumentsDigest).toBe(digest({ value: intent.arguments }));
        expect(intent.arguments.budgetSemantics).toContain('rounded-up elapsed days');
        expect(f.sends).toEqual([]);
        await f.dispatch({ beforeAllow() {
            expect(f.sends).toEqual([]);
            expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
        } });
        expect(value({ result: await f.tools.card({ context, operationId: 'launch' }) })).toBeNull();
        expect(value({ result: await f.tools.operation({ context, operationId: 'launch' }) })).toMatchObject({ status: 'completed', output: { status: 'submitted', operationId: 'launch' } });
        expect(f.sends).toEqual(['1', '2', '3']);
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'succeeded' }]);
        expect(f.native.prepare("SELECT event_type FROM job_attempt WHERE event_type LIKE 'campaign_%' ORDER BY sequence").all()).toEqual(f.calls.flatMap(call => ['campaign_dispatch.' + call.envelope.operationId, 'campaign_result', 'campaign_ack', 'campaign_outcome'].map(event_type => ({ event_type }))));
        const payload = String((f.native.prepare('SELECT payload FROM job').get() as { payload: string }).payload);
        expect(payload).toContain('deploy-paused'); expect(payload).not.toContain('approvalId');
        expect(value({ result: await f.tools.dispatch({ context, call: f.call }) })).toMatchObject({ status: 'completed' });
        expect(f.sends).toHaveLength(3);
    } finally { await f.close(); }
});

it.each(['campaign_dispatch.launch-child-0', 'campaign_result'])('a failed %s checkpoint stops subsequent effects and preserves uncertainty', async event => {
    const f = await fixture();
    try {
        f.native.exec("CREATE TRIGGER fail_checkpoint BEFORE INSERT ON job_attempt WHEN NEW.event_type='" + event + "' BEGIN SELECT RAISE(ABORT,'injected'); END");
        await f.dispatch();
        expect(f.sends).toEqual(event === 'campaign_result' ? ['1'] : []);
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'reconcile' }]);
        expect(f.native.prepare('SELECT event_type FROM job_attempt WHERE event_type=?').all(event)).toEqual([]);
    } finally { await f.close(); }
});

it('accepts bounded per-destination outcomes alongside strict complete hierarchy evidence', async () => {
    const f = await fixture();
    const read = f.ports.read;
    const outcomes = f.calls.map(call => ({ operationId: call.envelope.operationId, result: { status: 'acknowledged' } }));
    f.ports.read = async () => {
        const result = await read();
        return result.ok ? { ok: true, value: { ...(result.value as Record<string, unknown>), outcomes } } : result;
    };
    try {
        await f.dispatch();
        expect(value({ result: await f.tools.operation({ context, operationId: 'launch' }) })).toMatchObject({ status: 'completed', output: { status: 'submitted', outcomes } });
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'succeeded' }]);
        expect(f.sends).toEqual(['1', '2', '3']);
    } finally { await f.close(); }
});

it.each(['unknown', 'halt', 'revision'] as const)('stops after %s and never replays an uncertain campaign after binding replacement', async mode => {
    const f = await fixture();
    try {
        if (mode === 'unknown') f.setUncertain();
        f.setAfterFirst({ callback: async () => {
            if (mode === 'halt') value({ result: await f.safety.haltAccount({ context, adAccountId: '2' }) });
            if (mode === 'revision') f.changeRevision();
        } });
        await f.dispatch();
        expect(value({ result: await f.tools.operation({ context, operationId: 'launch' }) })).toMatchObject({ status: 'unknown', operationId: 'launch', error: { retryable: false } });
        expect(f.sends).toEqual(mode === 'unknown' ? ['1', '2'] : ['1']);
        const acknowledgements = f.native.prepare("SELECT evidence_id FROM job_attempt WHERE event_type='campaign_ack'").all();
        expect(acknowledgements).toHaveLength(1); expect(JSON.stringify(acknowledgements)).toContain('entity-0');
        expect(f.native.prepare('SELECT state FROM job').all()).toEqual([{ state: 'reconcile' }]);
        expect(await bindPausedCampaignDeployment(f.ports).invoke({ context, input: f.call.input, operationId: f.call.operationId })).toMatchObject({ ok: false });
        expect(f.sends).toHaveLength(mode === 'unknown' ? 2 : 1);
        if (mode === 'unknown') {
            expect(JSON.stringify(f.native.prepare("SELECT evidence_id FROM job_attempt WHERE event_type='campaign_result'").all())).toContain('partial-child');
            expect(JSON.stringify(f.native.prepare("SELECT evidence_id FROM job_attempt WHERE event_type='campaign_outcome'").all())).toContain('not_attempted');
            const restored = createOmTools(f.toolPorts);
            try {
                value({ result: await restored.restore({ context }) });
                expect(await restored.dispatch({ context, call: f.call })).toMatchObject({ ok: false, error: { retryable: false } });
                expect(await restored.operation({ context, operationId: f.call.operationId })).toMatchObject({ ok: true, value: { status: 'unknown', operationId: f.call.operationId } });
            }
            finally { await restored.dispose({}); }
            expect(f.sends).toHaveLength(2);
        }
    } finally { await f.close(); }
});

it('rejects changed plans, extra calls and cross-scope authority before enqueue', async () => {
    const f = await fixture();
    try {
        const prepare = f.ports.prepare;
        f.ports.prepare = async () => {
            const original = value({ result: await prepare() });
            return { ok: true, value: { ...original, calls: [...original.calls, original.calls[0]] } };
        };
        expect(await f.dispatch()).toMatchObject({ status: 'failed', error: { code: 'invalid_input' } });
        expect(await f.definition.invoke({ context: { ...context, scope: { ...context.scope, workspaceId: 'other' } }, input: f.call.input, operationId: f.call.operationId })).toMatchObject({ ok: false });
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]); expect(f.sends).toEqual([]);
    } finally { await f.close(); }
});

it('requires complete exact hierarchy evidence and does not turn acknowledgements into verified paused state', async () => {
    const f = await fixture();
    try {
        f.setBadEvidence(); await f.dispatch();
        expect(value({ result: await f.tools.operation({ context, operationId: 'launch' }) })).toMatchObject({ status: 'unknown', operationId: 'launch', error: { retryable: false } });
        expect(f.sends).toHaveLength(3);
        expect(f.native.prepare("SELECT evidence_id FROM job_attempt WHERE event_type='campaign_ack'").all()).toHaveLength(3);
    } finally { await f.close(); }
});

it.each([
    { code: 'invalid_input', status: 'failed', message: `${unsentRequestDetail} Fixture check said no` },
    { code: 'unavailable', status: 'unknown', message: 'Fixture check said no' },
] as const)('reports a $code check that stops the launch before any job as $status', async ({ code, status, message }) => {
    const f = await fixture();
    try {
        const operation = await f.dispatch({ beforeAllow: () => {
            f.ports.prepare = async () => ({ ok: false, error: { code, message: 'Fixture check said no', retryable: false } });
        } });
        expect(operation).toMatchObject({ status, error: { code, message } });
        expect(toolFailureDetailSchema.safeParse(message).success).toBe(status === 'failed');
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
        expect(f.sends).toEqual([]);
    } finally { await f.close(); }
});

it('rejects an executable changed after review before vendor preparation', async () => {
    const f = await fixture();
    f.ports.prepare = async () => { throw new Error('A changed executable must not prepare'); };
    try {
        const operation = await f.dispatch({ beforeAllow: () => f.changeRevision() });
        expect(operation).toMatchObject({ status: 'failed', error: { code: 'conflict', message: expect.stringContaining('Request fresh approval') } });
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
        expect(f.sends).toEqual([]);
    } finally { await f.close(); }
});

it('local destination refusal prevents the entire card and enqueue', async () => {
    const f = await fixture();
    try {
        f.setUnavailable();
        expect(await f.tools.dispatch({ context, call: f.call })).toEqual({ ok: false, error: { code: 'unavailable', message: 'Plugin unadmitted: fixture', retryable: false } });
        expect(value({ result: await f.confirmations.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]); expect(f.sends).toEqual([]);
    } finally { await f.close(); }
});

it('returns typed invalid input for stored v1 intent before translation, review or enqueue', async () => {
    const f = await fixture();
    const getNeutral = f.ports.repo.getNeutral;
    f.ports.repo.getNeutral = async input => {
        const result = await getNeutral(input);
        if (result.ok && result.value) Object.assign(result.value.campaign, { schemaVersion: 1 });
        return result;
    };
    f.ports.prepare = async () => { throw new Error('Invalid intent must not translate'); };
    try {
        expect(await f.definition.prepareEffect!({ context, call: f.call })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(value({ result: await f.confirmations.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]); expect(f.sends).toEqual([]);
    } finally { await f.close(); }
});

it('denies invalid grouped authority and direct root dispatch without creating a second card', async () => {
    const f = await fixture();
    try {
        const request = value({ result: await f.definition.prepareEffect!({ context, call: f.call }) });
        const inflated = { ...f.calls[0], envelope: { ...f.calls[0].envelope, effects: ['ad_spend' as const] } };
        const calls = [inflated, ...f.calls.slice(1)];
        const args = { ...request.arguments, calls };
        expect(await f.safety.prepareApproval({ context, request: { ...request, arguments: args, pausedCampaignCalls: calls, envelope: { ...request.envelope, argumentsDigest: digest({ value: args }) } } })).toMatchObject({ ok: false });
        expect(value({ result: await f.confirmations.list({ context, query: { limit: 100 } }) }).items).toEqual([]);
        expect(await f.safety.prepareApproval({ context, request })).toMatchObject({ ok: false });
        let dispatches = 0;
        expect(await f.safety.withDispatch({ context, request: { ...request, approvalId: 'not-an-approval', policyRevision: 0 }, dispatch: async () => { dispatches++; return { ok: true, value: null }; } })).toMatchObject({ ok: false });
        expect(dispatches).toBe(0); expect(f.sends).toEqual([]);
    } finally { await f.close(); }
});

it('restart recovery replays the completed operation without running callbacks', async () => {
    const f = await fixture();
    try {
        await f.dispatch();
        const restored = createOmTools(f.toolPorts);
        try {
            value({ result: await restored.restore({ context }) });
            expect(value({ result: await restored.operation({ context, operationId: 'launch' }) })).toMatchObject({ status: 'completed' });
            expect(value({ result: await restored.card({ context, operationId: 'launch' }) })).toBeNull();
            expect(value({ result: await restored.dispatch({ context, call: f.call }) }).status).toBe('completed');
            expect(f.sends).toEqual(['1', '2', '3']); expect(f.native.prepare('SELECT id FROM job').all()).toHaveLength(1);
        } finally { await restored.dispose({}); }
    } finally { await f.close(); }
});

it('resolves only current paused deployment definitions and preserves all exact-call fences', async () => {
    const f = await fixture();
    try {
        const original = value({ result: await f.ports.definitions() })[0];
        const name = 'vendor_fixture_campaign_deploy_paused';
        let definition = { ...original, name };
        const args = { ...f.calls[0].arguments, tool: name };
        const request = { ...f.calls[0], arguments: args, envelope: { ...f.calls[0].envelope, argumentsDigest: digest({ value: args }) } };
        const resolve = campaignEffectResolver({ definitions: async () => ({ ok: true, value: [definition] }) });
        expect(await resolve({ context, request })).toEqual({ ok: true, value: request.envelope });
        for (const tool of ['om_message_send', 'vendor_fixture_campaign_activate_exact', 'vendor_fixture_instagram_publish_post', 'vendor_fixture_campaign_deploy_paused_extra']) {
            definition = { ...original, name: tool };
            expect(await resolve({ context, request: { ...request, arguments: { ...request.arguments, tool } } })).toMatchObject({ ok: false });
        }
        for (const change of [{ revision: 'changed' }, { inputSchema: { type: 'string' } }, { unavailableReason: 'disabled' }, { policy: 'spend' as const }, { parse: () => ({ ok: false as const, error: { code: 'invalid_input' as const, message: 'Invalid plan', retryable: false } }) }]) {
            definition = { ...original, name, ...change };
            expect(await resolve({ context, request })).toMatchObject({ ok: false });
        }
        definition = { ...original, name };
        expect(await resolve({ context, request: { ...request, envelope: { ...request.envelope, accountId: 'other' } } })).toMatchObject({ ok: false });
        expect(f.sends).toEqual([]);
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { await f.close(); }
});

it.each([
    { effects: ['write'], moneyExposure: null, requiredLimit: null, allowed: true },
    { effects: [], moneyExposure: null, requiredLimit: null, allowed: false },
    { effects: ['write', 'read'], moneyExposure: null, requiredLimit: null, allowed: false },
    { effects: ['write', 'write'], moneyExposure: null, requiredLimit: null, allowed: false },
    { effects: ['ad_spend'], moneyExposure: null, requiredLimit: null, allowed: false },
    { effects: ['halt_stop'], moneyExposure: null, requiredLimit: null, allowed: false },
    { effects: ['conversion'], moneyExposure: null, requiredLimit: null, allowed: false },
])('paused policy admits only the exact non-financial write: $effects', async row => {
    const f = await fixture();
    try {
        const envelope = { ...f.calls[0].envelope, effects: row.effects.map(effect => effectCategorySchema.parse(effect)), moneyExposure: row.moneyExposure, requiredLimit: row.requiredLimit };
        expect(await pausedCampaignPolicy.assess({ context, envelope })).toEqual({ ok: true, value: { allowed: row.allowed } });
        const money = { currency: 'USD', minorUnits: 500 };
        expect(await pausedCampaignPolicy.assess({ context, envelope: { ...envelope, effects: ['write'], moneyExposure: { amount: money, window: { start: 1000, end: 2000 } } } })).toMatchObject({ ok: true, value: { allowed: false } });
        expect(await pausedCampaignPolicy.assess({ context, envelope: { ...envelope, effects: ['write'], requiredLimit: { amount: money, timezone: 'UTC', evidenceId: 'limit', semantics: 'hard_limit' } } })).toMatchObject({ ok: true, value: { allowed: false } });
    } finally { await f.close(); }
});

it('refuses a reviewed deployment when only the stored local limit changes', async () => {
    const f = await fixture({});
    const get = f.ports.repo.getNeutral;
    let changed = false;
    f.ports.repo.getNeutral = async input => {
        const original = await get(input);
        return changed && original.ok && original.value
            ? { ok: true, value: { ...original.value, revision: 1, dailySpendCap: { currency: 'USD', minorUnits: 800 } } } : original;
    };
    try {
        expect(await f.dispatch({ beforeAllow() { changed = true; } })).toMatchObject({ error: { code: 'conflict' } });
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
        expect(f.sends).toEqual([]);
    } finally { await f.close(); }
});

it.each(['update', 'delete'] as const)('catalog refuses %s without a card for a deployed campaign', async action => {
    const f = await fixture({});
    try {
        await f.dispatch();
        const service = bindSandboxCampaigns({ ...f.ports, safety: f.safetyRepo, audit: bindCatalogAudit(f.ports) });
        const definitions = campaignDefinitions({ campaignWorkflow: service });
        expect(definitions.find(tool => tool.name === 'om_campaign_update')).toMatchObject({ policy: 'write', sideEffects: 'local-record' });
        expect(definitions.find(tool => tool.name === 'om_campaign_duplicate')).toMatchObject({ policy: 'write', sideEffects: 'local-record' });
        expect(definitions.find(tool => tool.name === 'om_campaign_delete')).toMatchObject({ policy: 'destructive', ownerOnly: true });
        const tools = createOmTools({ ...f.toolPorts, definitions: async () => ({ ok: true, value: definitions }) });
        try {
            const ref = { campaignId: f.saved.campaignId, expectedRevision: 0 };
            const call = { name: 'om_campaign_' + action, operationId: 'edit-after-deploy', input: action === 'update' ? { ...ref, patch: { name: 'New' } } : ref };
            expect(await tools.dispatch({ context, call })).toMatchObject({ ok: false, error: { code: 'conflict',
                message: 'This campaign was already sent to the ad platform. Duplicate it to make a changed copy.' } });
            expect(value({ result: await f.confirmations.list({ context, query: { limit: 10 } }) }).items.filter(card => card.operationId === call.operationId)).toEqual([]);
        } finally { await tools.dispose({}); }
    } finally { await f.close(); }
});

it('blocks edits and deletes while an exact send review is pending and records only its cancellation', async () => {
    const f = await fixture({});
    const service = bindSandboxCampaigns({ ...f.ports, safety: f.safetyRepo, audit: bindCatalogAudit(f.ports) });
    const tools = createOmTools({ ...f.toolPorts, definitions: async () => ({ ok: true, value: [f.definition, ...campaignDefinitions({ campaignWorkflow: service })] }) });
    try {
        expect(await tools.dispatch({ context, call: f.call })).toMatchObject({ ok: true, value: { status: 'pending' } });
        const ref = { campaignId: f.saved.campaignId, expectedRevision: 0 };
        for (const action of ['update', 'delete']) {
            const input = action === 'update' ? { ...ref, patch: { name: 'Changed while pending' } } : ref;
            expect(await tools.dispatch({ context, call: { name: 'om_campaign_' + action, operationId: action, input } }))
                .toMatchObject({ ok: false, error: { code: 'conflict', message: 'This campaign is waiting for your approval to be sent. Cancel that first or wait for it to finish.' } });
        }
        const card = value({ result: await tools.card({ context, operationId: f.call.operationId }) })!;
        expect(value({ result: await f.confirmations.list({ context, query: { limit: 10 } }) }).items).toHaveLength(1);
        expect(value({ result: await f.ports.repo.getNeutral({ context, campaignId: ref.campaignId }) })).toEqual(f.saved);
        const approver = { kind: 'local_token' as const, ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
        const response = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'cancel' as const };
        await f.ports.unit.transaction({ work: ({ session }) => recordCampaignDeploymentCancel({ session, context, answer: { approver, response, answeredAt: 1000 } }) });
        expect(await tools.answer({ context, approver, response })).toMatchObject({ ok: true });
        expect(await f.ports.repo.getNeutral({ context, campaignId: ref.campaignId })).toMatchObject({ ok: true, value: { cancelledDeployment: card.operationId, campaign: f.saved.campaign } });
        expect(await tools.dispatch({ context, call: { name: 'om_campaign_update', operationId: 'after-cancel', input: { ...ref, patch: { name: 'New local name' } } } }))
            .toMatchObject({ ok: true, value: { output: { campaignId: ref.campaignId, revision: 1 } } });
        expect(await f.ports.repo.getNeutral({ context, campaignId: ref.campaignId })).toMatchObject({ ok: true, value: { cancelledDeployment: card.operationId, campaign: { name: 'New local name' } } });
        expect(f.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { await tools.dispose({}); await f.close(); }
});

it('reviews a saved campaign by name before deleting it', async () => {
    const f = await fixture({});
    const service = bindSandboxCampaigns({ ...f.ports, safety: f.safetyRepo, audit: bindCatalogAudit(f.ports) });
    const tools = createOmTools({ ...f.toolPorts, definitions: async () => ({ ok: true, value: campaignDefinitions({ campaignWorkflow: service }) }) });
    const call = { name: 'om_campaign_delete', operationId: 'review-delete',
        input: { campaignId: f.saved.campaignId, expectedRevision: 0 } };
    try {
        expect(await tools.dispatch({ context, call })).toMatchObject({ value: { status: 'pending' } });
        expect(await tools.card({ context, operationId: call.operationId })).toMatchObject({ value: {
            reviewTitle: 'Delete this campaign permanently?', reviewFacts: [
                { label: 'Name', value: f.saved.campaign.name }, { label: 'Kind', value: 'Campaign' },
                { label: 'Account', value: 'Open Marketing workspace' }],
        } });
    } finally { await tools.dispose({}); await f.close(); }
});
