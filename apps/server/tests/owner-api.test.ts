import { bindAssistantEventReads } from '../src/assistant-event-reads.js';
import { createKernelSqliteEventLog } from '../src/composition/assistant-event-log.js';
import { assistantEventLimit } from '../src/run-limits.js';
import { strToU8, zipSync } from 'fflate';
/** Written-only I2 HTTP/CLI coverage. Public feature dist exports must be built by Coordinator. */
import { expect, it, vi } from 'vitest';
import { createRecentEvents } from '../src/recent-events.js';
import { createSqliteChatStore } from '@jini-ai/chat/store/sqlite';
import { createDurableRunStore, createChatRunLedger } from '@jini-ai/chat/store/runtime';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { uploadMedia } from '@jini-ai/cms/media';
import { createMemoryJiniDependencies, createMemoryJiniMedia, createMemoryMediaRepo, createMemoryMediaAudit, createMemoryGuardedAssetImport, createMemoryImageTransform, createMediaLibrary } from '@open-marketing/media-library';
import { createAssistantRuns, type AssistantDatabase } from '../src/runs.js';
import { createConversations } from '../src/conversations.js';
import { createAuditService, createMemoryAuditRepo, createMemoryAuditRedactor } from '@open-marketing/audit';
import { chatDocumentMaxBytes, chatImageMaxBytes, chatImagesMaxBytes, chatMaxAttachmentBytes, chatMaxAttachments, chatMaxImages } from '@open-marketing/contracts';
import type { AssistantContext, ChatAttachmentRef, RunGrantMetadata } from '@open-marketing/contracts';
import type { OwnerServices } from '../src/inbound/owner.js';
import Database from 'better-sqlite3';
import * as fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { removeStateRoot } from './state-root.js';
import { fileURLToPath } from 'node:url';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { bindAddonFederationSessions } from '../src/composition/addon-federation.js';
import { createNodeFederationEffects } from '../src/composition/addon-federation-node.js';
import { basename, join } from 'node:path';
import type { CallContext, Outcome, ObserverEvent } from '@open-marketing/contracts';
import { createSqlCampaignRepo, type CampaignSqlPort } from '@open-marketing/campaigns';
import { createSqlSafetyRepo, createMemoryConfirmationExchange, digestArguments, type EffectRequest } from '@open-marketing/safety';
import { bootServer } from '../src/composition/index.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { readLocalOwner, createLocalAuth, localApprover } from '../src/composition/local-auth.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindCatalogMedia, createCatalogMediaEffects } from '../src/composition/catalog.js';
import { createNodeHttpListener } from '../src/inbound/http.js';
import { handleOwnerRequest, readStudioSnapshot } from '../src/inbound/owner.js';
import { bindActivityTools } from '../src/storage/activity-tools.js';
import { auditDefinitions } from '../src/om-tools/activity.js';
import { handleOmRequest } from '../src/inbound/om.js';
import { runOmCli } from '../src/cli/index.js';
import type { CliRuntime } from '../src/cli/index.js';
import { routes } from '../src/cli/http.js';
import { buildOmToolDefinitions, createOmTools } from '../src/om-tools.js';
import { createSqlWorkspaceRepo } from '@open-marketing/workspaces';

function value<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error(required.result.error.code + ': ' + required.result.error.message);
    return required.result.value;
}

/** One real checked kernel/handle; public repository fixtures and real HTTP use the same services. */
async function ownerFixture(_required: Record<string, never>) {
    const native = new Database(':memory:');
    const context: CallContext = { scope: { ownerId: randomUUID(), workspaceId: randomUUID() }, principal: { kind: 'owner', ownerId: '' }, correlationId: 'correlation', traceId: 'trace' };
    context.principal = { kind: 'owner', ownerId: context.scope.ownerId };
    const otherContext: CallContext = { ...context, scope: { ...context.scope, workspaceId: randomUUID() } };
    const clock = { now: () => 1000 };
    const ids = { next: () => randomUUID() };
    const events: ObserverEvent[] = [];
    const observer = { observe: (event: ObserverEvent) => { events.push(event); } };
    const recentEvents = createRecentEvents({});
    for (const path of ['campaigns', 'safety']) native.exec(await fs.readFile(new URL(`../../../features/${path}/migrations/0001_${path}.sql`, import.meta.url), 'utf8'));
    const db = bindServerDatabase({ native, context, observer });
    const campaignDb: CampaignSqlPort = { query: <Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) =>
        db.unit.transaction({ work: ({ session }) => session.query<Row>(input) }) };
    const campaigns = createSqlCampaignRepo({ db: campaignDb }, { observer });
    const safety = createSqlSafetyRepo({ db: db.unit, clock, ids, observer, ownerTimezone: 'UTC' });
    const answers: unknown[] = [];
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer(input) { answers.push(structuredClone(input)); return { ok: true, value: undefined }; } });
    const approver = localApprover({ credentials: { ...context.scope, token: "a".repeat(64) } });
    const services: OwnerServices = { campaigns, safety, confirmations, recentEvents, approver };
    const token = 'a'.repeat(64);
    const auth = createLocalAuth({ mode: () => 'locked', studioToken: 'c'.repeat(64), mcpToken: token, clock, bootstrapToken: 'b'.repeat(64) });
    const io = createNodeBootIo({ projectRoot: '', studioRoot: '', ready() {} });
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, effects: io, ids, observer });
    let bodyReads = 0;
    value({ result: await listener.start({ handle: async request => {
        const authenticated = auth.verify({ request, origin: listener.origin({})! });
        if (!authenticated.ok) return { status: 401, body: authenticated };
        const readBody = request.readBody;
        const readRawBody = request.readRawBody;
        return handleOwnerRequest({ request: { ...request, readRawBody: readRawBody ? input => { bodyReads++; return readRawBody(input); } : undefined, readBody: readBody ? input => { bodyReads++; return readBody(input); } : undefined },
            context, services });
    } }) });
    const origin = listener.origin({})!;
    const output: string[] = [];
    const runtime: CliRuntime = { env: { OM_SERVER_URL: origin, OM_OWNER_TOKEN: token }, fetch, clock, ids,
        deadline: { create: () => ({ signal: AbortSignal.timeout(15000), dispose() {} }) },
        stdout: { write: ({ text }) => { output.push(text); } }, stderr: { write() {} }, confirm: async () => true, readPrompt: async function* () {} };
    return { native, db, clock, ids, observer, token, context, otherContext, campaigns, safety, confirmations, answers, approver, events, origin, runtime, output, services, recentEvents,
        reads: () => bodyReads,
        async get(required: { path: string }) { return fetch(origin + required.path, { headers: { authorization: 'Bearer ' + token } }); },
        async post(required: { path: string; body: unknown }) { return fetch(origin + required.path, { method: 'POST', headers: {
            authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(required.body) }); },
        async close() { await listener.stop({}); recentEvents.dispose({}); confirmations.reset({}); native.close(); },
    };
}

it('two plugins share external ID 123 across migration and scoped owner lookup', async () => {
    const f = await ownerFixture({});
    try {
        const { ownerId, workspaceId } = f.context.scope;
        const paths = ['features/workspaces/migrations/0001_workspaces.sql', 'features/credentials/migrations/0001_credentials.sql'];
        for (const path of paths) f.native.exec(await fs.readFile(new URL('../../../' + path, import.meta.url), 'utf8'));
        f.native.prepare('INSERT INTO workspace VALUES (?,?)').run(ownerId, workspaceId);
        for (const connection of ['first', 'second', 'orphan']) {
            f.native.prepare('INSERT INTO workspace_connection_scope VALUES (?,?,?)').run(ownerId, workspaceId, connection);
        }
        const old = f.native.prepare('INSERT INTO workspace_account_binding VALUES (?,?,?,?,?)');
        old.run('kept-id', ownerId, workspaceId, 'first', '123');
        old.run('orphan-id', ownerId, workspaceId, 'orphan', '456');
        f.native.prepare("INSERT INTO om_credential_connection (owner_id,workspace_id,connection_id,plugin_id,status,version,aad_digest) VALUES (?,?,?,?,'revoked',1,?)")
            .run(ownerId, workspaceId, 'first', 'first-plugin', 'a'.repeat(64));
        f.native.exec(await fs.readFile(new URL('../migrations/0007_workspace_account_identity.sql', import.meta.url), 'utf8'));
        f.native.exec(await fs.readFile(new URL('../../../features/workspaces/migrations/0002_binding_login_account.sql', import.meta.url), 'utf8'));
        const repo = createSqlWorkspaceRepo({ db: f.db.workspace });
        const services = { campaigns: f.campaigns, safety: f.safety, confirmations: f.confirmations, accountBindings: repo };
        const definitions = value({ result: await buildOmToolDefinitions({ context: f.context, services }) });
        f.services.tools = createOmTools({ ...f, authorize: () => ({ ok: true, value: undefined }), async definitions() { return { ok: true, value: definitions }; } });
        const find = (input: { externalAccountId?: string; pluginId?: string; operationId: string }) =>
            f.post({ path: '/api/tools/call', body: { name: 'om_account_binding_get', operationId: input.operationId,
                input: { externalAccountId: input.externalAccountId, pluginId: input.pluginId } } });
        for (const [suffix, externalAccountId] of [['empty', ''], ['omitted', undefined]] as const) {
            expect(await (await find({ externalAccountId, operationId: 'account-' + suffix })).json())
                .toMatchObject({ ok: true, value: { output: null } });
        }
        const first = { id: 'kept-id', scope: f.context.scope, connectionId: 'first', pluginId: 'first-plugin', externalAccountId: '123' };
        const second = { ...first, id: 'second-id', connectionId: 'second', pluginId: 'second-plugin' };
        expect(await (await find({ externalAccountId: '123', operationId: 'legacy' })).json()).toMatchObject({ ok: true, value: { output: first } });
        expect(await repo.bind({ context: f.context, binding: second })).toEqual({ ok: true, value: second });
        const ambiguous = await find({ externalAccountId: '123', operationId: 'ambiguous' });
        expect(ambiguous.status).toBe(409);
        expect(await ambiguous.json()).toMatchObject({ ok: false, error: { code: 'conflict', message: 'Account binding is ambiguous. Supply pluginId.' } });
        for (const binding of [first, second]) {
            expect(await (await find({ ...binding, operationId: binding.pluginId })).json()).toMatchObject({ ok: true, value: { output: binding } });
        }
        expect(await (await find({ externalAccountId: '456', operationId: 'orphan' })).json()).toMatchObject({ ok: true, value: { output: { id: 'orphan-id' } } });
        expect(await (await find({ externalAccountId: '456', pluginId: 'first-plugin', operationId: 'qualified-orphan' })).json()).toMatchObject({ ok: true, value: { output: null } });
    } finally { await f.close(); }
});

const draft = { operationId: 'fixture-campaign', connectionId: 'fixture-connection', accountId: 'fixture-account',
    name: 'Local campaign', objective: 'signups', creativeIds: ['fixture-creative'], creativeDigest: 'c'.repeat(64), placements: ['search'] };

function effect(required: { operationId: string }): EffectRequest {
    const args = { action: 'fixture_write' };
    return { arguments: args, pluginDigest: 'b'.repeat(64), schemaFingerprint: 'c'.repeat(64), operationScope: 'fixture.v1', envelope: {
        operationId: required.operationId, connectionId: 'fixture-connection', accountId: 'fixture-account', effects: ['write'],
        argumentsDigest: value({ result: digestArguments({ arguments: args }) }), moneyExposure: null, requiredLimit: null,
    } };
}

it('lists persisted campaigns with scoped pagination, CLI parity and actual observed status', async () => {
    const fixture = await ownerFixture({});
    try {
        const saved = value({ result: await fixture.campaigns.save({ context: fixture.context, draft }) });
        value({ result: await fixture.campaigns.save({ context: fixture.context, draft: { ...draft, operationId: 'second-campaign' } }) });
        const foreign = value({ result: await fixture.campaigns.save({ context: fixture.otherContext, draft: { ...draft, operationId: 'foreign' } }) });
        value({ result: await fixture.campaigns.observe({ context: fixture.context, state: { campaignId: saved.campaignId, state: 'active', observedAt: 1000, providerReference: 'fixture' } }) });
        const first = await (await fixture.get({ path: '/api/campaigns?limit=1' })).json();
        expect(first.ok).toBe(true);
        expect(first.value.items).toHaveLength(1);
        const second = await (await fixture.get({ path: '/api/campaigns?limit=1&cursor=' + encodeURIComponent(first.value.cursor) })).json();
        expect(second.value.cursor).toBeNull();
        expect(second.value.items[0].id).not.toBe(first.value.items[0].id);
        value({ result: await runOmCli({ argv: ['campaigns', 'show', saved.campaignId, '--json'], runtime: fixture.runtime }) });
        const row = JSON.parse(fixture.output.join(''));
        expect(row).toEqual({ ok: true, value: { id: saved.campaignId, title: draft.name, detail: draft.objective, status: 'active' } });
        expect((await fixture.get({ path: '/api/campaigns/' + foreign.campaignId })).status).toBe(404);
        for (const query of ['limit=0', 'limit=101', 'limit=1&limit=2', 'limit=1&workspaceId=foreign']) expect((await fixture.get({ path: '/api/campaigns?' + query })).status).toBe(400);
        const snapshot = await (await fixture.get({ path: '/api/studio/snapshot' })).json();
        expect(routes.snapshot.schema.safeParse(snapshot.value).success).toBe(true);
        expect(snapshot.value.mode).toBe('connected');
        expect(snapshot.value.pages).toBeUndefined();
        expect(snapshot.value.rows.campaigns).toContainEqual(row.value);
        expect(snapshot.value.cards).toEqual([]);
    } finally { await fixture.close(); }
});

it('projects only saved deployment evidence onto neutral campaign rows', async () => {
    const f = await ownerFixture({});
    const budget = { currency: 'USD', minorUnits: 100 };
    const campaign = { schemaVersion: 2 as const, operationId: 'neutral-draft', name: 'Neutral draft', objective: 'leads' as const,
        schedule: { window: { start: 1000, end: 86401000 }, timezone: 'UTC' }, audience: { countries: ['US'] },
        ads: [{ creativeId: 'fixture-creative', destinationUrl: 'https://example.com', headline: 'Dewy Skin Tint Launch',
            primaryText: 'Glow that lasts all day.', description: 'Free shipping', callToAction: 'shop_now' as const }], creativeDigest: 'c'.repeat(64),
        targets: [{ pluginId: 'fixture-plugin', connectionId: 'fixture-connection', accountId: 'fixture-account', dailyBudget: budget, expectedExposure: budget }] };
    try {
        const draft = value({ result: await f.campaigns.saveNeutral({ context: f.context, campaign }) });
        const partial = value({ result: await f.campaigns.saveNeutral({ context: f.context, campaign: { ...campaign, operationId: 'partial-draft' } }) });
        const deployments = vi.fn<NonNullable<OwnerServices['campaignDeployments']>>(async () => ({ ok: true, value: [
            { campaignId: partial.campaignId, operationId: 'partial-launch', status: 'partial', references: ['saved-partial-ref'] },
        ] }));
        f.services.campaignDeployments = deployments;
        const listed = await f.get({ path: '/api/campaigns' });
        expect(await listed.json()).toMatchObject({ ok: true, value: { items: expect.arrayContaining([
            expect.objectContaining({ id: draft.campaignId, status: 'draft', detail: 'leads', objective: 'leads', dailySpendCap: budget, schedule: campaign.schedule,
                thumbnailId: 'fixture-creative', headline: 'Dewy Skin Tint Launch' }),
            expect.objectContaining({ id: partial.campaignId, status: 'partial', deploymentOperationId: 'partial-launch', detail: expect.stringContaining('saved-partial-ref') }),
        ]) } });
        expect(deployments).toHaveBeenCalledOnce();
        expect(deployments.mock.calls[0][0]).toMatchObject({ context: f.context, drafts: expect.arrayContaining([
            { campaignId: draft.campaignId, draftOperationId: 'neutral-draft' },
            { campaignId: partial.campaignId, draftOperationId: 'partial-draft' },
        ]) });
        const detail = await f.get({ path: '/api/campaigns/' + partial.campaignId });
        const detailBody = await detail.json();
        expect(detailBody.value.ads).toEqual(campaign.ads);
        expect(detailBody).toMatchObject({ ok: true, value: { id: partial.campaignId, status: 'partial', deploymentOperationId: 'partial-launch',
            detail: expect.stringContaining('saved-partial-ref'), revision: 0, missing: [], countries: ['US'], ads: campaign.ads, targetAccountIds: ['fixture-account'], localState: 'draft' } });
        value({ result: await runOmCli({ argv: ['campaigns', 'show', partial.campaignId, '--json'], runtime: f.runtime }) });
        expect(JSON.parse(f.output.join(''))).toMatchObject({ ok: true, value: { deploymentOperationId: 'partial-launch', status: 'partial' } });
        const snapshot = value({ result: await readStudioSnapshot({ context: f.context, services: f.services }) });
        const preview = { thumbnailId: 'fixture-creative', headline: 'Dewy Skin Tint Launch' };
        expect(snapshot.rows.workspaces).toEqual([
            { id: partial.campaignId, title: campaign.name, status: 'partial', detail: 'leads', objective: 'leads', schedule: campaign.schedule, dailySpendCap: budget, channelIds: ['fixture-plugin'], deploymentOperationId: 'partial-launch', ...preview },
            { id: draft.campaignId, title: campaign.name, status: 'draft', detail: 'leads', objective: 'leads', schedule: campaign.schedule, dailySpendCap: budget, channelIds: ['fixture-plugin'], ...preview },
        ]);
    } finally { await f.close(); }
});

it('shows the workspace audit and leads together with the newest activity first', async () => {
    const f = await ownerFixture({});
    let time = 100;
    const audit = createAuditService({ repo: createMemoryAuditRepo({ ...f, clock: { now: () => time } }), redactor: createMemoryAuditRedactor({}) });
    const argumentsDigest = 'a'.repeat(64);
    const entry = { operationId: 'private-operation', references: ['private-reference'], argumentsDigest };
    try {
        value({ result: await audit.record({ context: f.context, entry: { ...entry, kind: 'intent' } }) });
        time = 125;
        value({ result: await audit.record({ context: f.context, entry: { ...entry, kind: 'approval', approval: {
            approver: f.approver, response: { choice: 'allow', operationId: entry.operationId, argumentsDigest, cardId: 'private-card' },
        } } }) });
        time = 300;
        const outcome = value({ result: await audit.record({ context: f.context, entry: { ...entry, kind: 'outcome' } }) });
        value({ result: await audit.record({ context: f.otherContext, entry: { ...entry, kind: 'intent' } }) });
        const formSubjects = { list: async () => ({ ok: true as const, value: [{ submissionId: 'test-lead', publicationId: 'test-form', subjectId: 'private-subject', acceptedAt: 200 }] }) };
        f.native.exec(await fs.readFile(new URL('../migrations/0003_tool_operations.sql', import.meta.url), 'utf8'));
        const insert = f.native.prepare("INSERT INTO server_tool_operations (owner_id, workspace_id, operation_id, status, retention_order, payload) VALUES (?, ?, ?, 'replay', 1, ?)");
        insert.run(f.context.scope.ownerId, f.otherContext.scope.workspaceId, entry.operationId, JSON.stringify({ call: { name: 'private-tool' } }));
        insert.run(f.context.scope.ownerId, f.context.scope.workspaceId, entry.operationId, JSON.stringify({ call: { name: 'om_media_restore', input: 'private-input' } }));
        const readActivityTools = vi.fn(bindActivityTools({ unit: f.db.unit }));
        Object.assign(f.services, { audit, formSubjects, readActivityTools });
        const response = await f.get({ path: '/api/studio/snapshot' });
        expect(response.status).toBe(200);
        const activity = routes.snapshot.schema.parse((await response.json()).value).rows.activity;
        expect(activity?.map(({ id, title }) => [id, title])).toEqual([
            [`audit:${outcome.entryId}`, 'Media restore'], ['test-lead', 'Sandbox lead accepted'],
        ]);
        expect(readActivityTools).toHaveBeenCalledExactlyOnceWith({ context: f.context, operationIds: [entry.operationId] });
        expect(JSON.stringify(activity)).not.toContain('private-');
        expect(JSON.stringify(activity)).not.toContain(argumentsDigest);
        const [tool] = auditDefinitions({ services: { audit } });
        expect(await tool.invoke({ context: f.context, input: { limit: 3 } })).toMatchObject({
            ok: true, value: { items: [{ title: 'Action planned' }, { title: 'Action approved' }, { title: 'Result recorded' }] },
        });
    } finally { await f.close(); }
});

it('describes paused campaign creation when a connection is saved', async () => {
    const fixture = await ownerFixture({});
    const saved = { list: async () => ({ ok: true, value: { items: [{ connectionId: 'c', pluginId: 'p', status: 'saved' }], cursor: null } }) } as unknown as NonNullable<OwnerServices['integrations']>;
    const detail = async (extra: Partial<OwnerServices>) => value({ result: await readStudioSnapshot({ context: fixture.context, services: { ...fixture.services, ...extra } }) }).metrics[0].detail;
    try {
        expect(await detail({})).toBe('No service connected yet. Ask the assistant to help you connect one.');
        expect(await detail({ integrations: saved })).toBe('Connected services can be used. New campaigns are created paused, so nothing spends.');
    } finally { await fixture.close(); }
});

it('reads and answers existing exact cards over HTTP/CLI without enqueuing or reserving any effect', async () => {
    const fixture = await ownerFixture({});
    try {
        const card = value({ result: await fixture.confirmations.present({ context: fixture.context, request: effect({ operationId: 'reviewed' }) }) });
        const foreign = value({ result: await fixture.confirmations.present({ context: fixture.otherContext, request: effect({ operationId: 'foreign-review' }) }) });
        expect((await fixture.get({ path: '/api/safety/approvals/' + foreign.cardId })).status).toBe(404);
        expect((await (await fixture.get({ path: '/api/safety/approvals?limit=10' })).json()).value.items).toEqual([card]);
        expect((await (await fixture.get({ path: '/api/studio/snapshot' })).json()).value.cards).toEqual([card]);
        const response = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
        expect((await fixture.post({ path: '/api/safety/approvals/' + card.cardId + '/answer', body: { ...response, argumentsDigest: 'f'.repeat(64) } })).status).toBe(403);
        expect((await fixture.post({ path: '/api/safety/approvals/' + card.cardId + '/answer', body: { ...response, cardId: foreign.cardId } })).status).toBe(409);
        value({ result: await runOmCli({ argv: ['approvals', 'answer', card.cardId, '--choice', 'allow', '--confirm-digest', card.argumentsDigest, '--json'], runtime: fixture.runtime }) });
        expect(JSON.parse(fixture.output.join(''))).toEqual({ ok: true, value: { status: 'recorded' } });
        expect((await (await fixture.get({ path: '/api/safety/approvals' })).json()).value.items).toEqual([]);
        expect((await fixture.post({ path: '/api/safety/approvals/' + card.cardId + '/answer', body: response })).status).toBe(409);
        expect(value({ result: await fixture.safety.snapshot({ context: fixture.context, accountId: draft.accountId }) }).reserved.minorUnits).toBe(0);
        expect(fixture.native.prepare('SELECT COUNT(*) AS count FROM safety_journal').get()).toEqual({ count: 0 });
    } finally { await fixture.close(); }
});

it.each([false, true])('rejects forged and missing trusted approvers on catalog=%s answer paths', async catalog => {
    const fixture = await ownerFixture({});
    try {
        const card = value({ result: await fixture.confirmations.present({ context: fixture.context, request: effect({ operationId: 'identity-bound' }) }) });
        const unused = async () => { throw new Error('Unexpected fixture call'); };
        if (catalog) fixture.services.tools = { card: async () => ({ ok: true, value: card }), answer: input => fixture.confirmations.confirm(input),
            list: unused, model: { tools: [], call: unused }, describe: unused, dispatch: unused, operation: unused, restore: unused, cancel: unused, dispose: unused };
        const body = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
        const path = '/api/safety/approvals/' + card.cardId + '/answer';
        expect((await fixture.post({ path, body: { ...body, approver: fixture.approver } })).status).toBe(400);
        const { approver: _approver, ...missingIdentity } = fixture.services;
        expect(await handleOwnerRequest({ request: { method: 'POST', path, body }, context: fixture.context, services: missingIdentity })).toMatchObject({ status: 401, body: { ok: false, error: { code: 'unauthenticated' } } });
        expect(fixture.answers).toEqual([]);
        expect((await fixture.post({ path, body })).status).toBe(200);
        expect(fixture.answers).toEqual([{ context: fixture.context, answer: { response: body, approver: fixture.approver, answeredAt: 1000 } }]);
    } finally { await fixture.close(); }
});

it('preserves typed expiry over the owner answer endpoint and keeps standalone cards answerable', async () => {
    const fixture = await ownerFixture({});
    try {
        const unused = async () => { throw new Error('Unexpected fixture call'); };
        const expired = { code: 'expired', message: 'Approval card expired', retryable: false } as const;
        const unavailable = { code: 'unavailable', message: 'Operation store unavailable', retryable: false } as const;
        const answer = vi.fn(async () => ({ ok: false as const, error: expired }));
        fixture.services.tools = {
            async card({ operationId }) {
                if (operationId === 'managed') return { ok: true, value: null };
                if (operationId === 'lookup-error') return { ok: false, error: unavailable };
                return { ok: false, error: { code: 'forbidden', message: 'Operation unavailable in run scope', retryable: false } };
            },
            answer, list: unused, model: { tools: [], call: unused }, describe: unused, dispatch: unused, operation: unused, restore: unused, cancel: unused, dispose: unused,
        };
        const managed = { cardId: 'retained-card', operationId: 'managed', argumentsDigest: 'a'.repeat(64), choice: 'allow' };
        const path = '/api/safety/approvals/' + managed.cardId + '/answer';
        const reply = await fixture.post({ path, body: managed });
        expect(reply.status).toBe(409);
        expect(await reply.json()).toEqual({ ok: false, error: expired });
        expect(answer).toHaveBeenCalledExactlyOnceWith({ context: fixture.context, approver: fixture.approver, response: managed });
        const failed = await fixture.post({ path, body: { ...managed, operationId: 'lookup-error' } });
        expect(failed.status).toBe(503);
        const incidentId = failed.headers.get('x-incident-id');
        expect(incidentId).toEqual(expect.any(String));
        expect(await failed.json()).toEqual({ ok: false, error: { ...unavailable, incidentId } });
        expect(fixture.answers).toEqual([]);
        const card = value({ result: await fixture.confirmations.present({ context: fixture.context, request: effect({ operationId: 'standalone' }) }) });
        const standalone = await fixture.post({ path: '/api/safety/approvals/' + card.cardId + '/answer', body: {
            cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
        } });
        expect(standalone.status).toBe(200);
        expect(fixture.answers).toHaveLength(1);
        expect(answer).toHaveBeenCalledTimes(1);
    } finally { await fixture.close(); }
});

it('distinguishes the UTF-8 prompt cap from the JSON body cap', async () => {
    const fixture = await ownerFixture({});
    const start = vi.fn(async () => ({ ok: true as const, value: { runId: 'fixture-run', status: 'pending' as const } }));
    const unused = async () => { throw new Error('Unexpected fixture call'); };
    fixture.services.runs = { start, events: unused, cancel: unused };
    try {
        const path = '/api/runs';
        for (const prompt of ['a'.repeat(65536), '😀'.repeat(16384)])
            expect((await fixture.post({ path, body: { prompt } })).status).toBe(200);
        for (const prompt of ['中'.repeat(21846), ' \t\n']) {
            const reply = await fixture.post({ path, body: { prompt } });
            expect(reply.status).toBe(400);
            expect(await reply.json()).toEqual({ ok: false, error: { code: 'invalid_input',
                message: 'Prompt must contain text and be at most 65,536 UTF-8 bytes.', retryable: false } });
        }
        const tooLarge = await fixture.post({ path, body: { prompt: '\u0000'.repeat(24000) } });
        expect(tooLarge.status).toBe(413);
        expect(await tooLarge.json()).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
        expect(start).toHaveBeenCalledTimes(2);
    } finally { await fixture.close(); }
});

it('reports invalid run field paths without reflecting unknown keys or values', async () => {
    const fixture = await ownerFixture({});
    const start = vi.fn(async () => ({ ok: true as const, value: { runId: 'fixture-run', status: 'pending' as const } }));
    const unused = async () => { throw new Error('Unexpected fixture call'); };
    fixture.services.runs = { start, events: unused, cancel: unused };
    try {
        const body = { prompt: 'Continue this conversation.', conversationId: 'chat', frontendSessionId: 'session', frontendBindToken: 'fixture-token' };
        for (const [invalid, field] of [
            [{ screen: { page: 'unrecognized-private-value' } }, 'screen.page'],
            [{ frontendBindToken: null }, 'frontendBindToken'],
            [{ 'private-unknown-key': 'private-value' }, 'request'],
        ] as const) {
            const reply = await fixture.post({ path: '/api/runs', body: { ...body, ...invalid } });
            expect(reply.status).toBe(400);
            expect(await reply.json()).toEqual({ ok: false, error: { code: 'invalid_input', retryable: false,
                message: 'Invalid chat request field (' + field + '). Reload and try again.' } });
        }
        expect(start).not.toHaveBeenCalled();
    } finally { await fixture.close(); }
});

it('authenticates before reading bodies and records only a local halt while remote stop remains pending', async () => {
    const fixture = await ownerFixture({});
    try {
        const denied = await fetch(fixture.origin + '/api/safety/halt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'invalid' });
        expect(denied.status).toBe(401);
        expect(fixture.reads()).toBe(0);
        expect((await fixture.post({ path: '/api/safety/halt', body: { accountId: draft.accountId, workspaceId: 'foreign' } })).status).toBe(400);
        value({ result: await runOmCli({ argv: ['ads', 'halt', '--account', draft.accountId, '--json'], runtime: fixture.runtime }) });
        expect(JSON.parse(fixture.output.join(''))).toEqual({ ok: true, value: { accountId: draft.accountId, status: 'pending' } });
        expect(await fixture.safety.getHalt({ context: fixture.context, accountId: draft.accountId })).toMatchObject({ ok: true, value: { remoteStatus: 'pending' } });
        expect(await fixture.safety.snapshot({ context: fixture.context, accountId: draft.accountId })).toMatchObject({ ok: true, value: { halted: true } });
        fixture.output.length = 0;
        value({ result: await runOmCli({ argv: ['settings', 'generation', 'show', '--json'], runtime: fixture.runtime }) });
        expect(JSON.parse(fixture.output.join(''))).toEqual(await (await fixture.get({ path: '/api/safety/allowance' })).json());
        expect((await fixture.post({ path: '/api/runs', body: { prompt: 'fixture' } })).status).toBe(503);
    } finally { await fixture.close(); }
});

it('real boot serves studio HTTP configuration, keeps read-only allowance free of writes and persists halt across restart', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-i2-'));
    const studioRoot = join(directory, 'studio');
    const stateRoot = join(directory, 'state');
    await fs.mkdir(studioRoot);
    await fs.writeFile(join(studioRoot, 'index.html'), '<!doctype html><html><head><title>fixture</title></head><body></body></html>');
    const handles: Database.Database[] = [];
    const events: ObserverEvent[] = [];
    const io = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)), studioRoot, ready() {} });
    const input = { env: { OM_STATE_ROOT: stateRoot }, io: { ...io, openSqlite(required: { path: string }) { const native = io.openSqlite(required); if (basename(required.path) === 'om.sqlite') handles.push(native); return native; } },
        ids: { next: () => randomUUID() }, clock: { now: () => 1000 }, observer: { observe: (event: ObserverEvent) => { events.push(event); } } };
    let server = value({ result: await bootServer(input) });
    try {
        const owner = value({ result: await readLocalOwner({ fs, stateRoot }) });
        let origin = new URL(server.studioUrl).origin;
        const headers = { authorization: 'Bearer ' + owner.token, 'content-type': 'application/json', 'x-correlation-id': 'owner-test-correlation', 'x-trace-id': 'owner-test-trace' };
        const html = await (await fetch(origin + '/', { headers })).text();
        expect(html).toContain('<head><meta name="om-server-url" content="/">');
        const snapshot = await (await fetch(origin + '/api/studio/snapshot', { headers })).json();
        expect(snapshot.value.workspace).toBe(owner.workspaceId);
        expect(snapshot.value.contributions).toEqual([
            { kind: 'settings', id: 'allowance' },
            { kind: 'admin', id: '/addons/plugins' },
            { kind: 'admin', id: '/addons/agent-plugins' },
            { kind: 'admin', id: '/addons/skills' },
        ]);
        const localEvent = { kind: 'product', name: 'screen.viewed', at: 1000, screen: 'settings' };
        expect((await fetch(origin + '/api/dev/events', { method: 'POST', headers, body: JSON.stringify(localEvent) })).status).toBe(200);
        await fetch(origin + '/api/safety/approvals/missing/answer', { method: 'POST', headers, body: JSON.stringify({ cardId: 'missing', operationId: 'missing', argumentsDigest: 'a'.repeat(64), choice: 'allow' }) });
        expect((await (await fetch(origin + '/api/dev/events', { headers })).json()).value.items).toEqual([localEvent]);
        expect(snapshot.value.allowance.remaining.minorUnits).toBe(1000);
        expect(handles[0].prepare('SELECT COUNT(*) AS count FROM safety_state').get()).toEqual({ count: 0 });
        expect(await (await fetch(origin + '/api/safety/halt', { method: 'POST', headers, body: JSON.stringify({ accountId: 'local-account' }) })).json()).toEqual({ ok: true, value: { accountId: 'local-account', status: 'pending' } });
        expect(events).toContainEqual({ operation: 'safety.sql.transaction', outcome: 'ok', correlationId: 'owner-test-correlation', traceId: 'owner-test-trace', runId: undefined });
        await server.stop({});
        server = value({ result: await bootServer(input) });
        origin = new URL(server.studioUrl).origin;
        expect((await (await fetch(origin + '/api/dev/events', { headers })).json()).value.items).toEqual([]);
        expect(await (await fetch(origin + '/api/safety/halt', { method: 'POST', headers, body: JSON.stringify({ accountId: 'local-account' }) })).json()).toEqual({ ok: true, value: { accountId: 'local-account', status: 'pending' } });
        expect(handles[1].prepare('SELECT COUNT(*) AS count FROM safety_journal').get()).toEqual({ count: 1 });
    } finally { await server.stop({}); await removeStateRoot({ path: directory }); }
});

it('authenticates event ingestion before body reads, enforces origin/bytes and rejects trace claims', async () => {
    const fixture = await ownerFixture({});
    try {
        const path = '/api/dev/events'; const event = { kind: 'product', name: 'screen.viewed', at: 1, screen: 'settings' };
        expect((await fetch(fixture.origin + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'invalid' })).status).toBe(401);
        expect((await fetch(fixture.origin + path, { method: 'POST', body: 'invalid' })).status).toBe(415);
        expect((await fetch(fixture.origin + path)).status).toBe(401); expect(fixture.reads()).toBe(0);
        expect((await fetch(fixture.origin + path, { method: 'POST', headers: { authorization: 'Bearer ' + 'a'.repeat(64), origin: 'https://foreign.test' }, body: '{}' })).status).toBe(403);
        expect((await fixture.post({ path, body: event })).status).toBe(200);
        expect((await fixture.post({ path, body: { ...event, token: 'private' } })).status).toBe(400);
        expect((await fixture.post({ path, body: { kind: 'trace', name: 'approval.submit', at: 1, correlationId: 'c', traceId: 't', outcome: 'recorded' } })).status).toBe(400);
        expect((await fixture.post({ path, body: { ...event, private: 'x'.repeat(2048) } })).status).toBe(413);
        expect((await (await fixture.get({ path })).json()).value).toEqual({ items: [event] });
        const headers = { authorization: 'Bearer ' + 'a'.repeat(64), 'content-type': 'application/json' };
        expect((await fetch(fixture.origin + path, { method: 'POST', headers, body: JSON.stringify(event).padEnd(2048) })).status).toBe(200);
        expect((await fetch(fixture.origin + path, { method: 'POST', headers, body: JSON.stringify(event).padEnd(2049) })).status).toBe(413);
    } finally { await fixture.close(); }
});

it.each([false, true])('answers once and rejects repeated answers on catalog=%s paths', async catalog => {
    const fixture = await ownerFixture({});
    const confirm = vi.spyOn(fixture.confirmations, 'confirm');
    try {
        const card = value({ result: await fixture.confirmations.present({ context: fixture.context, request: effect({ operationId: 'instrumented' }) }) });
        const unused = async () => { throw new Error('Unexpected fixture call'); };
        if (catalog) fixture.services.tools = { card: async () => ({ ok: true, value: card }), answer: input => fixture.confirmations.confirm(input),
            list: unused, model: { tools: [], call: unused }, describe: unused, dispatch: unused, operation: unused, restore: unused, cancel: unused, dispose: unused };
        const body = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
        expect(await (await fixture.post({ path: '/api/safety/approvals/' + card.cardId + '/answer', body })).json()).toEqual({ ok: true, value: { status: 'recorded' } });
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm.mock.calls[0][0].context).toEqual(fixture.context);
        expect(confirm.mock.calls[0][0].approver).toEqual(fixture.approver);
        expect(fixture.answers).toEqual([{ context: fixture.context, answer: { response: body, approver: fixture.approver, answeredAt: 1000 } }]);
        const repeated = await fixture.post({ path: '/api/safety/approvals/' + card.cardId + '/answer', body });
        expect(repeated.status).toBe(409); expect(confirm).toHaveBeenCalledTimes(2);
    } finally { confirm.mockRestore(); await fixture.close(); }
});

const attachmentBytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64'));

it('authenticates image uploads before body reads and enforces the raw 25 MiB cap', async () => {
    const f = await ownerFixture({});
    const upload = vi.fn().mockResolvedValue({ ok: true, value: { record: { id: 'asset' } } });
    f.services.media = { uploadImage: upload };
    try {
        const url = f.origin + '/api/attachments?name=private-name.png';
        expect((await fetch(url, { method: 'POST', body: attachmentBytes })).status).toBe(401);
        expect(f.reads()).toBe(0); expect(upload).not.toHaveBeenCalled();
        const headers = { authorization: 'Bearer ' + f.token, 'content-type': 'application/zip' };
        expect((await fetch(url, { method: 'POST', headers, body: new Uint8Array(chatImageMaxBytes + 1) })).status).toBe(413);
        expect(upload).not.toHaveBeenCalled();
        const accepted = await fetch(url, { method: 'POST', headers, body: attachmentBytes });
        expect(await accepted.json()).toEqual({ ok: true, value: { path: 'asset', name: 'private-name.png', kind: 'image', size: attachmentBytes.length } });
        expect(upload.mock.calls[0][0]).toMatchObject({ filename: 'private-name.png', contentTypes: ['image/png', 'image/jpeg', 'image/webp'] });
        expect(JSON.stringify(f.events)).not.toContain('private-name');
        for (const name of ['bad%00name.png', 'bad%2Fname.png']) expect((await fetch(f.origin + '/api/attachments?name=' + name, { method: 'POST', headers, body: attachmentBytes })).status).toBe(400);
        expect(upload).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
});

it.each([
    { code: 'invalid_input', message: 'Unsupported image format', status: 400, expected: 'Unsupported image format' },
    { code: 'unavailable', message: 'database is locked', status: 503, expected: 'database is locked' },
])('returns the real image upload refusal for $code', async ({ code, message, status, expected }) => {
    const f = await ownerFixture({});
    f.services.media = { uploadImage: vi.fn().mockResolvedValue({ ok: false, error: { code, message } }) };
    try {
        const response = await fetch(f.origin + '/api/attachments?name=image.png', { method: 'POST',
            headers: { authorization: 'Bearer ' + f.token, 'x-trace-id': 'image-refusal-trace' }, body: attachmentBytes });
        expect(response.status).toBe(status);
        const incident = status === 503 ? { incidentId: 'image-refusal-trace' } : {};
        expect(response.headers.get('x-incident-id')).toBe(incident.incidentId ?? null);
        expect(await response.json()).toEqual({ ok: false, error: { code, message: expected, retryable: false, ...incident } });
    } finally { await f.close(); }
});

/** Existing real SQLite/Jini acceptance plus canonical memory media; no process/model effects. */
async function attachmentRunFixture() {
    const f = await ownerFixture({});
    for (const file of ['0001_assistant.sql', '0005_chat_backend.sql', '0008_chat_store_compatibility.sql', '0009_assistant_run_retention.sql', '0014_assistant_event_log.sql', '0020_chat_history.sql', '0022_run_receipts.sql', '0027_chat_usage.sql']) f.native.exec(await fs.readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    const kernel = f.db.kernel as unknown as KyselyKernel<AssistantDatabase>;
    const eventReads = bindAssistantEventReads({ kernel });
    const conversations = createConversations({ eventReads, kernel, ids: f.ids, observer: f.observer,
        db: { query: input => f.db.unit.transaction({ work: ({ session }) => session.query(input) }) },
        stores: ({ scope }) => createSqliteChatStore({ kernel, scope, clock: { nowMs: () => 1000 } }),
        integrations: { async list() { return { ok: true, value: { items: [], cursor: null } }; } } });
    const deps = createMemoryJiniDependencies({ clock: f.clock, ids: f.ids });
    const media = createMediaLibrary({ media: createMemoryJiniMedia({ scope: f.context.scope, dependencies: deps }),
        repo: createMemoryMediaRepo({ scope: f.context.scope }), audit: createMemoryMediaAudit({ scope: f.context.scope }),
        importer: createMemoryGuardedAssetImport({ scope: f.context.scope }), transforms: createMemoryImageTransform({ scope: f.context.scope, dependencies: deps }) });
    const asset = await uploadMedia({ deps, input: { workspaceId: f.context.scope.workspaceId, bytes: attachmentBytes, contentType: 'image/png', filename: 'canonical.png', createdByPrincipal: f.context.scope.ownerId } });
    const foreign = await uploadMedia({ deps, input: { workspaceId: f.otherContext.scope.workspaceId, bytes: attachmentBytes, contentType: 'image/png', filename: 'foreign.png', createdByPrincipal: f.context.scope.ownerId } });
    let modelContext: AssistantContext = { settings: { mode: 'model', model: 'fixture-model', provider: 'fixture-provider', connectionId: 'connection' }, protocol: 'anthropic', messages: [] };
    conversations.runConfiguration = async () => ({ ok: true, value: modelContext });
    conversations.modelContext = async () => ({ ok: true, value: modelContext });
    const eventLog = await createKernelSqliteEventLog({ kernel, clock: { nowMs: f.clock.now } },
        { schemaSetup: 'host', maxEntriesPerRun: assistantEventLimit });
    const runs = createAssistantRuns({ kernel, eventLog, eventReads, conversations, media, clock: f.clock, ids: f.ids, observer: f.observer,
        durable: createDurableRunStore({ kernel, isDaemonRunId: () => true }),
        ledger: createChatRunLedger({ kernel, isDaemonRunId: () => true }, { now: () => 1000 }) });
    const launch = vi.fn<Parameters<typeof runs.start>[0]['launch']>(async input => ({ ok: true, value: { runId: input.runId, status: 'pending', conversationId: input.conversationId } }));
    return { ...f, media, runs, eventReads, eventLog, launch, conversations, kernel, deps, asset: asset.media, foreign: foreign.media,
        ref: { path: asset.media.id, name: 'caller-name.png', kind: 'image' as const, size: 1 },
        cli() { modelContext = { settings: { mode: 'cli', model: 'fixture-model', runtimeId: 'fixture-cli', provider: 'fixture-plugin', connectionId: null }, messages: [] }; },
        sandbox() { modelContext = { settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, messages: [] }; } };
}

it('finds the single accepted turn in scoped history while the run receipt is delayed', async () => {
    const f = await attachmentRunFixture();
    const correlationId = 'om-chat-send-' + 'x'.repeat(180);
    const entered = Promise.withResolvers<Parameters<typeof f.launch>[0]>();
    const release = Promise.withResolvers<void>();
    f.services.conversations = f.conversations;
    f.services.runs = { start: (input, options) => f.runs.start({ ...input, ...options, context: { ...input.context, correlationId }, launch: f.launch }),
        events: f.runs.events, cancel: async () => { throw new Error('Unexpected cancellation'); } };
    f.launch.mockImplementation(async input => {
        entered.resolve(input);
        await release.promise;
        return { ok: true, value: { runId: input.runId, conversationId: input.conversationId, status: 'pending' } };
    });
    const posting = f.post({ path: '/api/runs', body: { prompt: 'Look', attachments: [f.ref] } });
    try {
        const { runId, conversationId } = await entered.promise;
        const list = value({ result: await (await f.get({ path: '/api/conversations' })).json() as Outcome<import('@open-marketing/contracts').ConversationList> });
        expect(list.items.map(row => row.conversationId)).toEqual([conversationId]);
        const path = '/api/conversations/' + conversationId;
        const saved = value({ result: await (await f.get({ path })).json() as Outcome<import('@open-marketing/contracts').Conversation> });
        expect(saved.messages).toHaveLength(2);
        const first = value({ result: await (await f.get({ path: path + '?limit=1' })).json() as Outcome<import('@open-marketing/contracts').Conversation> });
        expect(first.messages).toEqual(saved.messages.slice(0, 1));
        expect(first.cursor?.length).toBeGreaterThan(256);
        const next = value({ result: await (await f.get({ path: path + '?limit=1&cursor=' + first.cursor })).json() as Outcome<import('@open-marketing/contracts').Conversation> });
        expect(next.messages).toEqual(saved.messages.slice(1));
        expect(next.cursor).toBeNull();
        expect(saved.messages[0]).toMatchObject({ id: correlationId + ':' + runId, role: 'user', text: 'Look', attachments: [{ path: f.ref.path, name: 'canonical.png' }] });
        const events = await f.get({ path: '/api/runs/' + runId + '/events?after=0' });
        expect(await events.json()).toMatchObject({ ok: true, value: { runId, status: 'running' } });
        expect((await f.conversations.read({ context: f.otherContext, conversationId, query: { limit: 100 } })).ok).toBe(false);
        release.resolve();
        expect(await (await posting).json()).toMatchObject({ ok: true, value: { runId, conversationId } });
        expect(f.launch).toHaveBeenCalledTimes(1);
    } finally { release.resolve(); await posting; await f.close(); }
});

it('deletes exactly one scoped conversation through native HTTP', async () => {
    const fixture = await attachmentRunFixture();
    fixture.services.conversations = fixture.conversations;
    try {
        const collection = '/api/conversations';
        const created = await fixture.post({ path: collection, body: {} });
        expect(created.status).toBe(200);
        const local = (await created.json()).value.conversationId;
        const foreign = value({ result: await fixture.conversations.create({ context: fixture.otherContext }) });
        const target = collection + '/' + local;
        const headers = { authorization: 'Bearer ' + fixture.token };
        expect((await fetch(fixture.origin + target, { method: 'DELETE' })).status).toBe(401);
        expect((await fetch(fixture.origin + target, { method: 'DELETE', headers: { ...headers, origin: 'https://foreign.example' } })).status).toBe(403);
        expect((await fetch(fixture.origin + target + '/rename', { method: 'DELETE', headers })).status).toBe(400);
        await (await fetch(fixture.origin + collection + '/' + foreign.conversationId, { method: 'DELETE', headers })).json();
        expect((await fixture.get({ path: target })).status).toBe(200);
        const deleted = await fetch(fixture.origin + target, { method: 'DELETE', headers });
        expect(deleted.status).toBe(200);
        expect(await deleted.json()).toEqual({ ok: true, value: { deleted: true } });
        expect((await fixture.get({ path: target })).status).toBe(403);
        expect((await (await fixture.get({ path: collection })).json()).value.items).toEqual([]);
        const foreignPage = value({ result: await fixture.conversations.list({ context: fixture.otherContext, query: { limit: 10 } }) });
        expect(foreignPage.items).toEqual([expect.objectContaining({ conversationId: foreign.conversationId })]);
    } finally { await fixture.close(); }
});
it('trashes and restores a completed chat after upgrading while retaining its scoped run events', async () => {
    const f = await attachmentRunFixture();
    f.sandbox();
    f.services.conversations = f.conversations;
    try {
        const run = value({ result: await f.runs.start({ context: f.context, prompt: 'Private transcript', launch: f.launch }) });
        const path = '/api/conversations/' + run.conversationId;
        const remove = () => fetch(f.origin + path, { method: 'DELETE', headers: { authorization: 'Bearer ' + f.token } });
        expect((await remove()).status).toBe(409);
        const ended = { protocolVersion: 1, eventId: 'finished-turn', sequence: 1, runId: run.runId,
            correlationId: f.context.correlationId, traceId: f.context.traceId, kind: 'ended', payload: {} } as const;
        value({ result: await f.runs.record({ context: f.context, event: ended }) });

        const before = await (await f.get({ path })).json();
        expect(before.value.messages).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Private transcript' })]));
        expect((await remove()).status).toBe(200);
        expect((await f.get({ path })).status).toBe(403);
        expect((await (await f.get({ path: '/api/conversations' })).json()).value.items).toEqual([]);
        const trash = await (await f.get({ path: '/api/conversations?disposition=trashed' })).json();
        expect(trash.value.items).toMatchObject([{ conversationId: run.conversationId }]);
        const restored = await f.post({ path: path + '/move', body: { move: 'restore_trash' } });
        expect(await restored.json()).toEqual({ ok: true, value: { moved: true } });
        expect((await (await f.get({ path })).json()).value.messages).toEqual(before.value.messages);
        expect(value({ result: await f.runs.events({ context: f.context, runId: run.runId, after: 0 }) }))
            .toMatchObject({ status: 'completed', events: [ended] });
        expect(await f.runs.events({ context: f.otherContext, runId: run.runId, after: 0 })).toMatchObject({ ok: false });
        expect(f.native.pragma('foreign_key_check')).toEqual([]);
    } finally { await f.close(); }
});
/** The retained route must return the same exact review as the generic catalog. */
function attachMediaCatalog(f: Awaited<ReturnType<typeof attachmentRunFixture>>) {
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions: input => buildOmToolDefinitions({ ...input, services: { ...f.services, media: f.media } }) });
    f.services.tools = tools;
    f.services.ui = { runtime: { clock: f.clock, ids: f.ids } };
    return tools;
}
async function approveRemoval({ f, id, action }: { f: Awaited<ReturnType<typeof attachmentRunFixture>>; id: string; action: 'trash' | 'purge' }) {
    const path = '/api/media/' + id + '/' + action;
    const response = await f.post({ path, body: {} });
    expect(response.status).toBe(200);
    const pending = (await response.json()).value;
    expect(pending).toMatchObject({ status: 'pending', cardId: expect.any(String) });
    // Asking changes nothing yet.
    if (action === 'trash') expect((await (await f.get({ path: '/api/media?status=trashed' })).json()).value.items).not.toContainEqual(expect.objectContaining({ id }));
    const waiting = await f.services.tools!.operation({ context: f.context, operationId: pending.operationId });
    expect(waiting).toMatchObject({ ok: true, value: { status: 'pending' } });
    const card = value({ result: await f.services.tools!.card({ context: f.context, operationId: pending.operationId }) })!;
    expect(card.arguments).toMatchObject({ tool: 'om_media_' + action, input: { assetId: id } });
    expect((await f.post({ path: '/api/safety/approvals/' + card.cardId + '/answer',
        body: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } })).status).toBe(200);
    return value({ result: await f.services.tools!.operation({ context: f.context, operationId: pending.operationId }) });
}

it('lets the owner browse, edit, trash, restore and delete media over HTTP', async () => {
    const f = await attachmentRunFixture();
    f.services.mediaLibrary = f.media;
    const tools = attachMediaCatalog(f);
    const headers = { authorization: 'Bearer ' + f.token };
    const get = ({ path }: { path: string }) => fetch(f.origin + path, { headers });
    const id = f.asset.id;
    try {
        expect((await fetch(f.origin + '/api/media')).status).toBe(401);
        expect((await fetch(f.origin + '/api/media/' + id + '/content')).status).toBe(401);
        const list = await (await get({ path: '/api/media?limit=10' })).json() as { value: { items: { id: string; filename: string; status: string }[] } };
        expect(JSON.stringify(list)).not.toMatch(/sha256|storageKey/);
        expect(list.value.items.find(item => item.id === id)).toMatchObject({ filename: 'canonical.png', status: 'active' });
        const image = await get({ path: '/api/media/' + id + '/content' });
        expect(image.status).toBe(200);
        expect(image.headers.get('content-type')).toBe('image/png');
        expect(image.headers.get('x-content-type-options')).toBe('nosniff');
        expect(new Uint8Array(await image.arrayBuffer())).toEqual(attachmentBytes);
        expect((await get({ path: '/api/media/' + f.foreign.id + '/content' })).status).toBe(404);
        const details = { title: 'Renamed', alt: 'Alt', caption: '', credit: '' };
        expect(await (await f.post({ path: '/api/media/' + id + '/details', body: details })).json()).toMatchObject({ ok: true, value: { title: 'Renamed', alt: 'Alt' } });
        expect((await f.post({ path: '/api/media/' + id + '/details', body: { ...details, title: ' ' } })).status).toBe(400);
        await approveRemoval({ f, id, action: 'trash' });
        expect((await get({ path: '/api/media/' + id + '/content' })).status).toBe(200);
        expect((await (await get({ path: '/api/media?status=trashed' })).json() as { value: { items: { id: string }[] } }).value.items.map(item => item.id)).toEqual([id]);
        expect(await (await f.post({ path: '/api/media/' + id + '/restore', body: {} })).json()).toMatchObject({ ok: true, value: { status: 'active' } });
        expect((await (await f.post({ path: '/api/media/' + id + '/purge', body: {} })).json())).not.toMatchObject({ value: { status: 'completed' } });
        expect((await get({ path: '/api/media/' + id + '/content' })).status).toBe(200);
        await approveRemoval({ f, id, action: 'trash' });
        expect(await approveRemoval({ f, id, action: 'purge' })).toMatchObject({ status: 'completed', output: { purged: true } });
        expect((await get({ path: '/api/media/' + id + '/content' })).status).toBe(404);
        expect((await f.post({ path: '/api/media/' + id + '/unknown', body: {} })).status).toBe(400);
    } finally { await tools.dispose({}); await f.close(); }
});

it('rejects missing/foreign attachments and partial-invalid batches before acceptance or launch', async () => {
    const f = await attachmentRunFixture();
    try {
        for (const path of ['missing', f.foreign.id]) {
            expect(await f.runs.start({ context: f.context, prompt: 'Look', attachments: [f.ref, { ...f.ref, path }], launch: f.launch })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        }
        expect(f.launch).not.toHaveBeenCalled();
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM om_assistant_runs').get()).toEqual({ count: 0 });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM ai_chat_messages').get()).toEqual({ count: 0 });
    } finally { await f.close(); }
});
it('rejects Sandbox attachments explicitly without launching', async () => {
    const f = await attachmentRunFixture(); f.sandbox();
    try {
     expect(await f.runs.start({ context: f.context, prompt: 'Look', attachments: [f.ref], launch: f.launch })).toMatchObject({ ok: false, error: { code: 'invalid_input', message: 'Choose a local CLI or model connection to send attachments.' } });
        expect(f.launch).not.toHaveBeenCalled();
    } finally { await f.close(); }
});
it('freezes canonical refs and resolves only the current run images; trashed assets fail opaque', async () => {
    const f = await attachmentRunFixture();
    try {
        const receipt = value({ result: await f.runs.start({ context: f.context, prompt: 'Look', attachments: [f.ref], launch: f.launch }) });
        const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', scope: f.context.scope,
            conversationId: receipt.conversationId!, runId: receipt.runId, capabilities: ['context', 'model'], authenticationEpoch: 1000, expiresAt: 10000, revoked: false };
        const resolved = value({ result: await f.runs.context({ grant }) });
        expect(resolved).toMatchObject({ attachments: [{ path: f.asset.id, name: 'canonical.png', size: attachmentBytes.length }],
            images: [{ mimeType: 'image/png', data: Buffer.from(attachmentBytes).toString('base64') }] });
        const row = f.native.prepare('SELECT settings_json FROM om_assistant_runs WHERE run_id = ?').get(receipt.runId) as { settings_json: string };
        expect(row.settings_json).not.toContain('base64'); expect(row.settings_json).not.toContain(Buffer.from(attachmentBytes).toString('base64'));
        const saved = await f.conversations.store({ context: f.context }).messages({ conversationId: receipt.conversationId! });
        expect(saved.find(message => message.role === 'user')?.attachments).toEqual([{ ...f.ref, name: 'canonical.png', size: attachmentBytes.length }]);
        expect((await f.runs.context({ grant: { ...grant, scope: f.otherContext.scope } })).ok).toBe(false);
        expect((await f.runs.context({ grant: { ...grant, runId: 'other-run' } })).ok).toBe(false);
        const textRun = value({ result: await f.runs.start({ context: f.context, prompt: 'Next', launch: f.launch }) });
        expect(value({ result: await f.runs.context({ grant: { ...grant, runId: textRun.runId, conversationId: textRun.conversationId! } }) })).not.toHaveProperty('images');
        await f.deps.mediaRepo.save({ ...f.asset, status: 'trashed' });
        expect(await f.runs.context({ grant })).toMatchObject({ ok: false, error: { message: 'Run context unavailable' } });
        expect(JSON.stringify(f.events)).not.toContain('canonical.png');
    } finally { await f.close(); }
});

it('accepts CLI image refs and retains them in scoped conversation history', async () => {
 const f = await attachmentRunFixture(); f.cli();
 try {
  const receipt = value({ result: await f.runs.start({ context: f.context, prompt: 'Look', attachments: [f.ref], launch: f.launch }) });
  expect(f.launch.mock.calls[0][0].mode).toBe('cli');
  const history = value({ result: await f.conversations.read({ context: f.context, conversationId: receipt.conversationId!, query: { limit: 100 } }) });
  expect(history.messages.find(message => message.role === 'user')?.attachments).toEqual([{ ...f.ref, name: 'canonical.png', size: attachmentBytes.length }]);
 } finally { await f.close(); }
});

async function documentFixture() {
    const f = await attachmentRunFixture();
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-t3-document-'));
    f.native.exec(await fs.readFile(new URL('../migrations/0004_media.sql', import.meta.url), 'utf8'));
    const audit = createAuditService({ repo: createMemoryAuditRepo(f), redactor: createMemoryAuditRedactor({}) });
    const bind = (input: { db: CampaignSqlPort }) => bindCatalogMedia({ ...f, ...input, audit, effects: createCatalogMediaEffects({ stateRoot: directory, clock: f.clock }) });
    const media = bind({ db: f.db.workspace });
    f.services.media = f.services.mediaLibrary = media;
    const runs = createAssistantRuns({ ...f, media, durable: createDurableRunStore({ kernel: f.kernel, isDaemonRunId: () => true }),
        ledger: createChatRunLedger({ kernel: f.kernel, isDaemonRunId: () => true }, { now: f.clock.now }) });
    const headers = { authorization: 'Bearer ' + f.token };
    return { ...f, media, runs, directory, bind,
        postFile(input: { filename: string; bytes: Uint8Array<ArrayBuffer>; batch: string }) {
            const query = new URLSearchParams({ batch: input.batch, name: input.filename });
            return fetch(f.origin + '/api/attachments?' + query, { method: 'POST', headers, body: input.bytes });
        },
        rollback(input: { batchId: string; paths: string[] }) {
            return fetch(f.origin + '/api/attachments', { method: 'DELETE', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(input) });
        },
        async close() { await f.close(); await fs.rm(directory, { recursive: true, force: true }); },
    };
}

it('uploads fresh CMS PNGs through both published and provisional attachment routes', async () => {
    const f = await documentFixture();
    try {
        const published = await fetch(f.origin + '/api/attachments?name=published.png', {
            method: 'POST', headers: { authorization: 'Bearer ' + f.token }, body: attachmentBytes,
        });
        const provisional = await f.postFile({ filename: 'provisional.png', bytes: attachmentBytes, batch: 'caption-regression' });
        expect(published.status).toBe(200);
        expect(provisional.status).toBe(200);
        const ref = value<ChatAttachmentRef>({ result: await published.json() });
        const staged = value<ChatAttachmentRef>({ result: await provisional.json() });
        expect(ref).toMatchObject({ name: 'published.png', kind: 'image', size: attachmentBytes.length });
        expect(staged).toMatchObject({ name: 'provisional.png', kind: 'image', size: attachmentBytes.length });
        const renditions = f.native.prepare("SELECT payload FROM server_media_record WHERE kind='rendition'").all() as { payload: string }[];
        const originals = renditions.map(row => JSON.parse(row.payload));
        const sha256 = createHash('sha256').update(attachmentBytes).digest('hex');
        expect(originals).toEqual(expect.arrayContaining([ref, staged].map(asset =>
            expect.objectContaining({ assetId: asset.path, sha256 }))));
        const downloaded = await f.get({ path: '/api/media/' + ref.path + '/content' });
        expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(attachmentBytes);
        expect((await f.get({ path: '/api/media/' + staged.path + '/content' })).status).toBe(404);
    } finally { await f.close(); }
});

it('downloads a published document larger than the image limit', async () => {
    const f = await documentFixture();
    try {
        const bytes = Buffer.alloc(chatImageMaxBytes + 1, 'a');
        const upload = await fetch(f.origin + '/api/attachments?name=large.txt', {
            method: 'POST', headers: { authorization: 'Bearer ' + f.token }, body: bytes,
        });
        expect(upload.status).toBe(200);
        const ref = value<ChatAttachmentRef>({ result: await upload.json() });
        expect(ref).toMatchObject({ kind: 'file', size: bytes.byteLength });

        const download = await f.get({ path: '/api/media/' + ref.path + '/content' });
        expect(download.status).toBe(200);
        expect(download.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''large.txt");
        expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true);
    } finally { await f.close(); }
});

it('refuses a damaged PDF at upload and keeps a readable PDF', async () => {
    const f = await documentFixture();
    try {
        const damaged = await f.postFile({ filename: 'damaged.pdf', bytes: new TextEncoder().encode('%PDF-1.4\n1 0 obj garbage\n%%EOF\n'), batch: 'damaged' });
        expect(damaged.status).toBe(400);
        expect(await damaged.json()).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        const readable = await f.postFile({ filename: 'invoice.pdf', bytes: new Uint8Array(readablePdf()), batch: 'readable' });
        expect(readable.status).toBe(200);
        expect(value<ChatAttachmentRef>({ result: await readable.json() })).toMatchObject({ name: 'invoice.pdf', kind: 'file' });
    } finally { await f.close(); }
});

/** One page of embedded Helvetica text with a correct cross-reference table. */
function readablePdf(): Buffer {
    const stream = 'BT /F1 12 Tf 32 90 Td (Invoice total USD 175.00) Tj ET\n';
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 560 128] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream'];
    let body = '%PDF-1.4\n';
    const offsets = ['0000000000 65535 f \n'];
    for (const [index, object] of objects.entries()) {
        offsets.push(String(body.length).padStart(10, '0') + ' 00000 n \n');
        body += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    }
    return Buffer.from(body + 'xref\n0 6\n' + offsets.join('') + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + body.length + '\n%%EOF\n');
}

it('rolls back only the failed selection and serializes cleanup versus canonical Send acceptance', async () => {
    const f = await documentFixture();
    const bytes = new TextEncoder().encode('shared-document-marker');
    try {
        const good = value<ChatAttachmentRef>({ result: await (await f.postFile({ filename: 'keep.txt', bytes, batch: 'earlier' })).json() });
        const failed = value<ChatAttachmentRef>({ result: await (await f.postFile({ filename: 'remove.md', bytes, batch: 'failed' })).json() });
        const image = value<ChatAttachmentRef>({ result: await (await f.postFile({ filename: 'remove.png', bytes: attachmentBytes, batch: 'failed' })).json() });
        expect((await f.postFile({ filename: 'renamed.txt', bytes: new TextEncoder().encode('MZ\0binary'), batch: 'failed' })).status).toBe(400);
        expect((await f.postFile({ filename: 'large.csv', bytes: new Uint8Array(chatDocumentMaxBytes + 1), batch: 'large' })).status).toBe(413);
        for (const ref of [failed, image]) expect((await f.get({ path: '/api/media/' + ref.path + '/content' })).status).toBe(404);
        expect((await f.rollback({ batchId: 'failed', paths: [good.path, failed.path, image.path] })).status).toBe(200);
        expect((await f.get({ path: '/api/media/' + good.path + '/content' })).status).toBe(404);
        const original = f.media.readAttachment;
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        vi.spyOn(f.media, 'readAttachment').mockImplementationOnce(async (input, options) => { entered.resolve(); await release.promise; return original(input, options); });
        const sending = f.runs.start({ context: f.context, prompt: 'Read the file', attachments: [{ ...good, name: 'forged.txt', size: 1 }], launch: f.launch });
        await entered.promise;
        const removing = f.rollback({ batchId: 'earlier', paths: [good.path] });
        release.resolve();
        const accepted = value({ result: await sending });
        expect((await removing).status).toBe(200);
        const saved = value({ result: await f.conversations.read({ context: f.context, conversationId: accepted.conversationId!, query: { limit: 5 } }) });
        expect(saved.messages.find(message => message.role === 'user')?.attachments).toEqual([good]);
        const downloaded = await f.get({ path: '/api/media/' + good.path + '/content' });
        expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(bytes);
        expect(downloaded.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''keep.txt");
        expect(downloaded.headers.get('x-content-type-options')).toBe('nosniff');
        expect(downloaded.headers.get('cache-control')).toBe('private, no-store');
        expect(await f.media.createCrop({ context: f.context, request: { assetId: good.path, placement: 'ad-square', presetVersion: 1 } }))
            .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM server_media_record WHERE kind='transform'").get()).toEqual({ count: 0 });
    } finally { await f.close(); }
});

it('checks canonical attachment totals and rejects image batches that exceed the model broker before launch', async () => {
    const f = await attachmentRunFixture();
    const refs = Array.from({ length: chatMaxAttachments + 1 }, (_, index) => ({ ...f.ref, path: 'fixture-' + index }));
    const imageBytes = new Uint8Array(7 * 1024 * 1024); imageBytes.set(attachmentBytes);
    const asset = value({ result: await f.media.readImage({ context: f.context, assetId: f.asset.id, maxBytes: chatImageMaxBytes }) }).asset;
    try {
        const image = vi.spyOn(f.media, 'readImage').mockImplementation(async input => ({ ok: true, value: { asset: { ...asset, record: { ...asset.record, id: input.assetId } }, bytes: imageBytes } }));
        const send = ({ attachments }: { attachments: typeof refs }) => f.runs.start({ context: f.context, prompt: 'Look', attachments, launch: f.launch });
        expect([chatMaxImages, chatMaxAttachments]).toEqual([100, 200]);
        expect(chatImagesMaxBytes).toBe(4 * chatImageMaxBytes);
        expect(chatMaxAttachmentBytes).toBe(200 * chatDocumentMaxBytes);
        expect(await send({ attachments: refs })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(image).not.toHaveBeenCalled();
        expect(await send({ attachments: refs.slice(0, chatMaxImages + 1) })).toMatchObject({ ok: false, error: { code: 'limit_exceeded', message: expect.stringContaining('100 images') } });
        expect(await send({ attachments: refs.slice(0, 1) })).toMatchObject({ ok: false, error: { code: 'limit_exceeded', message: expect.stringContaining('Remove or resize images') } });
        expect(f.launch).not.toHaveBeenCalled();
    } finally { await f.close(); }
});

/** A plain one-page PDF with a real text stream and byte-accurate cross references. */
function textPdf(required: { marker: string }): Uint8Array<ArrayBuffer> {
    const stream = 'BT /F1 12 Tf 40 140 Td (' + required.marker + ') Tj ET\n';
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
    ];
    let pdf = '%PDF-1.4\n';
    const entries = objects.map((object, index) => {
        const offset = pdf.length;
        pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
        return String(offset).padStart(10, '0') + ' 00000 n \n';
    });
    return new TextEncoder().encode(pdf + 'xref\n0 6\n0000000000 65535 f \n' + entries.join('') + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
}

it('queries a CSV from the previous turn with the installed Spreadsheets server', async () => {
    const f = await documentFixture();
    f.cli();
    const connectionId = 'fixture:spreadsheets';
    const sessions = bindAddonFederationSessions({ context: f.context, observer: f.observer,
        effects: createNodeFederationEffects({ fetch, stdio: input => new StdioClientTransport(input) }),
        integrations: { async access() { throw new Error('Spreadsheets needs no credentials'); } },
        pluginState: async () => ({ enabled: true, admitted: true, bundled: true, revision: 'a'.repeat(64), metadata: {} }),
        readWorkspaceDocument: f.runs.readWorkspaceDocument });
    await sessions.reload({ context: f.context, connection: { connectionId, pluginId: 'spreadsheets', enabled: true, revision: 'a'.repeat(64),
        server: { type: 'stdio', command: process.execPath, args: [fileURLToPath(import.meta.resolve('@jini-ai/agent-plugins/spreadsheets/runtime/server.cjs'))] } } });
    const tools = createOmTools({ ...f, authorize: () => ({ ok: true, value: undefined }),
        async definitions(input) {
            const base = await buildOmToolDefinitions({ ...input, services: { ...f.services, media: f.media }, readRunAttachmentFile: f.runs.readAttachmentFile });
            if (!base.ok) return base;
            const spreadsheet = await sessions.definitions(input);
            return spreadsheet.ok ? { ok: true, value: [...base.value, ...spreadsheet.value] } : spreadsheet;
        } });
    try {
        const bytes = new TextEncoder().encode('id,name,email,orders\nAC-880,Pat,pat@example.com,7\nAC-881,Pat,pat@example.com,5\nAC-882,Lee,lee@example.com,4\n');
        const attached = value<ChatAttachmentRef>({ result: await (await f.postFile({ filename: 'pat.csv', bytes, batch: 'selected' })).json() });
        const hidden = value<ChatAttachmentRef>({ result: await (await f.postFile({ filename: 'hidden.csv', bytes, batch: 'unselected' })).json() });
        const receipt = value({ result: await f.runs.start({ context: f.context, prompt: 'Read Pat’s CSV', attachments: [attached], launch: f.launch }) });
        expect(await f.runs.record({ context: f.context, event: { protocolVersion: 1, eventId: 'finish-first', sequence: 1, runId: receipt.runId,
            correlationId: f.context.correlationId, traceId: f.context.traceId, kind: 'cancelled', payload: {} } })).toMatchObject({ ok: true });
        const next = value({ result: await f.runs.start({ context: f.context, prompt: 'Read the earlier CSV', conversationId: receipt.conversationId, launch: f.launch }) });
        const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', scope: f.context.scope,
            conversationId: next.conversationId!, runId: next.runId, capabilities: ['context', 'cli', 'tools'], authenticationEpoch: 1000, expiresAt: 10000, revoked: false };
        const rpc = async ({ name, input, id }: { name: string; input: unknown; id: string }) => {
            const response = await handleOmRequest({ request: { method: 'POST', path: '/api/agent/v1/mcp', authorization: 'Bearer fixture',
                body: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: input } } },
                clock: f.clock, grants: { verify: async () => ({ ok: true, value: grant }) }, tools });
            const body = response.body as { result: { content: { text: string }[] } };
            const text = body.result.content[0].text;
            try { return JSON.parse(text); } catch { /* The test client also receives non-JSON response bodies. */ return text; }
        };
        // The first catalog read can return a diagnostic placeholder while the local MCP handshake finishes.
        const spreadsheet = await vi.waitFor(async () => {
            const definitions = value({ result: await sessions.definitions({ context: f.context }) });
            expect(definitions).toEqual(expect.arrayContaining([expect.objectContaining({
                name: expect.stringMatching(/_spreadsheet_query$/), policy: 'read',
            })]));
            return definitions.find(tool => tool.name.endsWith('_spreadsheet_query'))!;
        }, { timeout: 20000, interval: 250 });
        expect(spreadsheet.policy).toBe('read');
        expect(spreadsheet?.description).toContain('"attachment:<file ID>" as arguments.jiniAttachmentId');
        const steps = [
            { aggregate: { by: ['name'], measures: [{ name: 'total', op: 'sum', column: 'orders' }] } },
            { orderby: [{ column: 'total', desc: true }] },
        ];
        const query = ({ id, jiniAttachmentId }: { id: string; jiniAttachmentId?: string }) => rpc({
            name: 'execute_readonly_delegated_tool', input: { toolId: spreadsheet!.name,
                input: { arguments: { steps, ...(jiniAttachmentId ? { jiniAttachmentId } : {}) } } }, id,
        });
        const result = await query({ id: 'spreadsheet-query', jiniAttachmentId: 'attachment:' + attached.path });
        expect(result).toMatchObject({ status: 'completed', output: { status: 'succeeded' } });
        expect(JSON.parse(result.output.content[0].text)).toMatchObject({ rows: [{ name: 'Pat', total: 12 }, { name: 'Lee', total: 4 }], rowCount: 2 });
        const failures = await Promise.all([
            query({ id: 'wrong-attachment', jiniAttachmentId: 'attachment:' + hidden.path }),
            query({ id: 'missing-attachment' }),
        ]);
        expect(failures.map(failure => JSON.stringify(failure))).toEqual([
            expect.stringContaining('attachment:<file ID>'), expect.stringContaining('attachment:<file ID>'),
        ]);
        const name = 'read_file';
        const call = ({ assetId, operationId }: { assetId: string; operationId: string }) => rpc({ name: 'execute_readonly_delegated_tool', input: { toolId: name, input: { attachmentId: assetId } }, id: operationId });
        const search = await rpc({ name: 'search_tools', input: { query: name, limit: 5 }, id: 'discover' });
        expect(search).toHaveLength(5);
        expect(search[0]).toMatchObject({ id: name, readOnly: true });
        expect(await f.runs.readAttachmentFile({ context: f.context, attachmentId: attached.path })).toMatchObject({ ok: true, value: { name: 'pat.csv' } });
        const selected = await call({ assetId: attached.path, operationId: 'selected' });
        expect(selected).toMatchObject({ status: 'completed', output: { name: 'pat.csv', untrusted: true,
            content: { kind: 'csv', header: ['id', 'name', 'email', 'orders'], rows: [
                ['AC-880', 'Pat', expect.any(String), '7'], ['AC-881', 'Pat', expect.any(String), '5'], ['AC-882', 'Lee', expect.any(String), '4'],
            ] } } });
        expect(JSON.stringify(selected)).not.toContain('pat@example.com');
        expect(await rpc({ name: 'execute_readonly_delegated_tool', input: { toolId: name, input: { root: 'project', path: 'private.csv' } }, id: 'root' }))
            .toMatch(/invalid_command_arguments/);
        const missingFile = 'The file was not found among the documents available to this chat.';
        expect(await call({ assetId: hidden.path, operationId: 'hidden' })).toBe(missingFile);
        expect(await call({ assetId: 'missing-file', operationId: 'missing-file' })).toBe(missingFile);
        expect(await rpc({ name: 'describe_tool', input: { id: 'missing-tool' }, id: 'unknown-descriptor' }))
            .toBe('This tool is not available in this chat. Use search_tools to find available tools.');
        expect(await rpc({ name: 'execute_readonly_delegated_tool', input: { toolId: 'missing-tool', input: {} }, id: 'unknown-command' }))
            .toBe('This tool is not available in this chat. Use search_tools to find available tools.');
        f.native.prepare("UPDATE om_assistant_runs SET status='cancelled' WHERE run_id=?").run(next.runId);
        expect(await call({ assetId: attached.path, operationId: 'cancelled' })).toMatch(/not available|unavailable|not selected|not attached|not accessible/i);
    } finally { await tools.dispose({}); await sessions.close({ context: f.context, connectionId }); await f.close(); }
});

it('reopens original PDF bytes from persisted media and confines extracted text to the accepting active run', async () => {
    const f = await documentFixture();
    const marker = 'embedded-pdf-marker';
    const bytes = textPdf({ marker });
    try {
        const ref = value<ChatAttachmentRef>({ result: await (await f.postFile({ filename: 'private.pdf', bytes, batch: 'pdf' })).json() });
        const receipt = value({ result: await f.runs.start({ context: f.context, prompt: 'Read', attachments: [ref], launch: f.launch }) });
        const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', scope: f.context.scope,
            conversationId: receipt.conversationId!, runId: receipt.runId, capabilities: ['context', 'model'], authenticationEpoch: 1000, expiresAt: 10000, revoked: false };
        const read = (candidate: RunGrantMetadata) => f.runs.document!({ grant: candidate, assetId: ref.path });
        const route = await handleOmRequest({ request: { method: 'GET', path: '/api/agent/v1/runs/' + receipt.runId + '/context/documents/' + ref.path, authorization: 'Bearer fixture' },
            clock: f.clock, grants: { verify: async () => ({ ok: true, value: grant }) },
            callbacks: { context: f.runs.context, document: f.runs.document, record: async () => ({ ok: true, value: { recorded: true } }) } });
        expect(route).toMatchObject({ status: 200, contentType: 'text/plain; charset=utf-8' });
        expect(String(route.body)).toContain(marker);
        const context = value({ result: await f.runs.context({ grant }) });
        expect(JSON.stringify(context)).not.toContain(marker);
        expect(JSON.stringify(context)).not.toContain(Buffer.from(bytes).toString('base64'));
        const row = f.native.prepare('SELECT settings_json FROM om_assistant_runs WHERE run_id = ?').get(receipt.runId) as { settings_json: string };
        expect(row.settings_json).not.toContain(marker);
        for (const scope of [f.otherContext.scope, { ...f.context.scope, ownerId: 'foreign-owner' }]) expect((await read({ ...grant, scope })).ok).toBe(false);
        expect((await read({ ...grant, runId: 'foreign-run' })).ok).toBe(false);
        expect((await read({ ...grant, expiresAt: f.clock.now() })).ok).toBe(false);
        expect((await read({ ...grant, revoked: true })).ok).toBe(false);
        expect((await f.runs.record({ context: f.context, event: { protocolVersion: 1, eventId: 'stop', sequence: 1, runId: receipt.runId,
            correlationId: f.context.correlationId, traceId: f.context.traceId, kind: 'cancelled', payload: {} } })).ok).toBe(true);
        expect((await read(grant)).ok).toBe(false);
        const next = value({ result: await f.runs.start({ context: f.context, prompt: 'Next', conversationId: receipt.conversationId, launch: f.launch }) });
        expect((await read({ ...grant, runId: next.runId })).ok).toBe(false);
        const restarted = value({ result: await f.runs.start({ context: f.context, prompt: 'Read again', attachments: [ref], launch: f.launch }) });
        expect((await f.runs.initialize({ context: f.context })).ok).toBe(true);
        expect((await read({ ...grant, runId: restarted.runId, conversationId: restarted.conversationId! })).ok).toBe(false);
        const databaseFile = join(f.directory, 'saved.sqlite');
        await f.native.backup(databaseFile);
        const reopened = new Database(databaseFile);
        try {
            const db = bindServerDatabase({ native: reopened, context: f.context, observer: f.observer });
            f.services.mediaLibrary = f.bind({ db: db.workspace });
            const saved = await f.get({ path: '/api/media/' + ref.path + '/content' });
            expect(new Uint8Array(await saved.arrayBuffer())).toEqual(bytes);
        } finally { reopened.close(); }
        f.services.mediaLibrary = f.media;
        const mediaTools = attachMediaCatalog(f);
        try { for (const action of ['trash', 'purge'] as const) await approveRemoval({ f, id: ref.path, action }); } finally { await mediaTools.dispose({}); }
        expect((await f.get({ path: '/api/media/' + ref.path + '/content' })).status).toBe(404);
        expect(JSON.stringify(f.events)).not.toContain(marker);
    } finally { await f.close(); }
});

it('serves the same Developer buffer over Settings HTTP and the generic tool CLI', async () => {
    const fixture = await ownerFixture({});
    const tools = createOmTools({ ...fixture, authorize: ({ context }) => context.scope.workspaceId === fixture.context.scope.workspaceId
        ? { ok: true, value: undefined } : { ok: false, error: { code: 'forbidden', message: 'Outside fixture workspace', retryable: false } },
        definitions: input => buildOmToolDefinitions({ ...input, services: { ...fixture.services, media: undefined } }) });
    fixture.services.tools = tools;
    try {
        const items = Array.from({ length: 28 }, (_, at) => ({ kind: 'product', name: 'screen.viewed', at, screen: 'settings' }));
        for (const event of items) value({ result: fixture.recentEvents.capture({ event }) });
        expect(await (await fixture.get({ path: '/api/dev/events' })).json()).toEqual({ ok: true, value: { items } });
        const call = { name: 'om_dev_events_list', operationId: 'developer-events', input: {} };
        expect(await (await fixture.post({ path: '/api/tools/call', body: call })).json()).toMatchObject({ value: { output: { items: items.slice(-25) } } });
        for (const args of [['list'], ['show', call.name], ['call', call.name, '--input-file', '-']]) {
            const runtime = { ...fixture.runtime, readPrompt: async function* () { yield new TextEncoder().encode('{}'); } };
            expect(await runOmCli({ argv: ['tools', ...args, '--json'], runtime })).toMatchObject({ ok: true });
        }
        expect(fixture.output.join('')).toContain(call.name);
        expect(fixture.output.join('')).toMatch(/"at":\s*27/);
    } finally { await tools.dispose({}); await fixture.close(); }
});

it('stages a large ZIP, confines it to the accepting turn, and installs once after its card', async () => {
    const f = await documentFixture();
    const zip = zipSync({ 'SKILL.md': strToU8('---\n{"name":"zip-fixture","description":"Fixture install"}\n---\nValid skill'), 'notes.txt': new Uint8Array(70000) }, { level: 0 });
    const install = vi.fn(async () => ({ ok: true as const, value: { id: 'zip-fixture', kind: 'skill' as const,
        name: 'Fixture', description: 'Fixture install', version: '1', revision: 'fixture', enabled: false } }));
    const listing = async () => ({ ok: true as const, value: { items: [], cursor: null } });
    const addons = { observer: f.observer, packages: f.media.packageAttachment, hasRunPackage: f.runs.hasRunPackage,
        addons: { list: listing, install, describe: vi.fn(), setEnabled: vi.fn(), uninstall: vi.fn() },
        integrations: { list: listing, disconnect: vi.fn() } };
    const tools = createOmTools({ clock: f.clock, observer: f.observer, confirmations: f.services.confirmations,
        authorize: () => ({ ok: true, value: undefined }), definitions: input => buildOmToolDefinitions({ ...input, services: { ...f.services, media: f.media }, addons }) });
    try {
        const bad = await f.postFile({ filename: 'fake.zip', bytes: strToU8('plain text'), batch: 'rejected' });
        expect(bad.status).toBe(400);
        const ref = value<ChatAttachmentRef>({ result: await (await f.postFile({ filename: 'notes.zip', bytes: zip, batch: 'zip' })).json() });
        expect(ref).toMatchObject({ name: 'notes.zip', kind: 'file', size: zip.length });
        expect((await f.get({ path: '/api/media/' + ref.path + '/content' })).status).toBe(404);
        const run = value({ result: await f.runs.start({ context: f.context, prompt: 'Install', attachments: [ref], launch: f.launch }) });
        const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', scope: f.context.scope,
            conversationId: run.conversationId!, runId: run.runId, capabilities: ['context', 'model'], authenticationEpoch: 1000, expiresAt: 10000, revoked: false };
        expect(await f.runs.context({ grant })).toMatchObject({ ok: true, value: { attachments: [ref] } });
        expect(await f.runs.document!({ grant, assetId: ref.path })).toMatchObject({ ok: false });
        await f.rollback({ batchId: 'zip', paths: [ref.path] });
        const agent: CallContext = { ...f.context, runId: run.runId, principal: { kind: 'agent', agentInstanceId: 'agent', runId: run.runId } };
        const call = { name: 'addons_install', operationId: 'install', input: { upload: { kind: 'attachmentRef', ref: { id: ref.path, name: ref.name } } } };
        expect(await tools.dispatch({ context: agent, call: { ...call, operationId: 'renamed', input: { upload: { ...call.input.upload, ref: { id: ref.path, name: 'renamed.zip' } } } } })).toMatchObject({ ok: false, error: { code: 'expired' } });
        // Installing can run code, so the assistant asks first, and nothing is installed until the owner answers.
        expect(await tools.dispatch({ context: agent, call })).toMatchObject({ value: { status: 'pending' } });
        const card = await tools.card({ context: f.context, operationId: call.operationId });
        if (!card.ok || !card.value) throw new Error('Install card missing');
        expect(card.value).toMatchObject({ allowedChoices: ['allow', 'cancel'], arguments: { tool: 'addons_install', input: call.input, review: expect.stringContaining('run code') } });
        const approver = { kind: 'local_token' as const, ownerId: f.context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token' };
        const respond = ({ choice, shown }: { choice: 'allow' | 'cancel'; shown: typeof card.value }) => tools.answer({ context: f.context, approver,
            response: { cardId: shown.cardId, operationId: shown.operationId, argumentsDigest: shown.argumentsDigest, choice } });
        // A second install still asks, and a declined one never installs.
        expect(await tools.dispatch({ context: agent, call: { ...call, operationId: 'declined' } })).toMatchObject({ value: { status: 'pending' } });
        const declined = await tools.card({ context: f.context, operationId: 'declined' });
        if (!declined.ok || !declined.value) throw new Error('Install card missing');
        expect(await respond({ choice: 'cancel', shown: declined.value })).toMatchObject({ ok: true });
        // A button the model drew on a surface carries the owner's identity and the run: it asks too.
        expect(await tools.dispatch({ context: { ...f.context, runId: run.runId }, call: { ...call, operationId: 'button' } })).toMatchObject({ value: { status: 'pending' } });
        expect(install).not.toHaveBeenCalled();
        expect(await respond({ choice: 'allow', shown: card.value })).toMatchObject({ ok: true });
        expect(await tools.dispatch({ context: agent, call })).toMatchObject({ ok: true, value: { status: 'completed', output: { enabled: false } } });
        expect(install).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ request: { kind: undefined, upload: { kind: 'zip', base64: Buffer.from(zip).toString('base64') } } }), expect.anything());
        // The owner's own click needs no card.
        expect(await tools.dispatch({ context: f.context, call: { name: 'addons_install', operationId: 'owner-click',
            input: { upload: { kind: 'files', files: [{ path: 'SKILL.md', base64: 'YQ==' }] } } } })).toMatchObject({ value: { status: 'completed' } });
        expect(install).toHaveBeenCalledTimes(2);
    } finally { await tools.dispose({}); await f.close(); }
});

it('creates a split chat that already holds the earlier excerpts', async () => {
    const fixture = await attachmentRunFixture();
    fixture.services.conversations = fixture.conversations;
    try {
        const created = await fixture.post({ path: '/api/conversations', body: { seed: { title: 'Continue: plan a launch', summary: 'You: plan a launch' } } });
        expect(created.status).toBe(200);
        const { conversationId, title } = (await created.json()).value;
        expect(title).toBe('Continue: plan a launch');
        const saved = value({ result: await fixture.conversations.read({ context: fixture.context, conversationId, query: { limit: 10 } }) });
        expect(saved.messages).toEqual([expect.objectContaining({ id: 'fork-' + conversationId, role: 'assistant', text: expect.stringContaining('You: plan a launch') })]);
    } finally { await fixture.close(); }
});

it('selects the latest matching lead file beyond the first page of a saved chat', async () => {
    const f = await documentFixture();
    try {
        const name = 'audience.csv';
        const upload = async ({ batch }: { batch: string }) => value<ChatAttachmentRef>({ result: await (await f.postFile({
            filename: name, bytes: new TextEncoder().encode('name,orders\n' + batch + ',3\n'), batch,
        })).json() });
        const first = await upload({ batch: 'first' });
        const latest = await upload({ batch: 'latest' });
        const { conversationId } = value({ result: await f.conversations.create({ context: f.context }) });
        const store = f.conversations.store({ context: f.context });
        const uploads = new Map([[0, [first]], [100, [latest]]]);
        for (let index = 0; index <= 100; index++) {
            const attachments = uploads.get(index);
            await store.appendMessage({ conversationId, message: { id: 'turn-' + index, role: 'user', content: 'Review', attachments } });
        }
        const { runId } = value({ result: await f.runs.start({ context: f.context, conversationId, prompt: 'Use the latest audience.csv', launch: f.launch }) });
        const context: CallContext = { ...f.context, runId, principal: { kind: 'agent', runId, agentInstanceId: 'agent' } };
        expect(first.path).not.toBe(latest.path);
        expect(await f.runs.leadAttachmentIdByName({ context, name })).toBe(latest.path);
    } finally { await f.close(); }
});

it.each([['stopped', 'completed'], ['partial', 'partial'], ['unknown', 'unknown'], ['pending', 'pending']] as const)(
    'tells the terminal that a halt is %s, as the halt tool does', async (remoteStatus, status) => {
    const fixture = await ownerFixture({});
    try {
        const halt = vi.spyOn(fixture.safety, 'halt').mockImplementation(async ({ adAccountId }) => ({ ok: true, value: { haltId: 'halt', adAccountId, epoch: 1, remoteStatus } }));
        value({ result: await runOmCli({ argv: ['ads', 'halt', '--account', draft.accountId, '--json'], runtime: fixture.runtime }) });
        expect(halt).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fixture.output.join(''))).toEqual({ ok: true, value: { accountId: draft.accountId, status } });
    } finally { await fixture.close(); }
});
