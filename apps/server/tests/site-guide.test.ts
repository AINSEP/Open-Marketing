/** SG1 fixtures only: written here, execution belongs to Coordinator/T1. */
import { readdirSync, readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseBoundary } from '@open-marketing/contracts';
import type { CallContext, IdPort, ObserverPort, Outcome, ToolResult } from '@open-marketing/contracts';
import { createMemoryConfirmationExchange, createMemorySafetyRepo } from '@open-marketing/safety';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import { connectCredentialToken, createAesGcmSecretSealer, createCredentialBroker, createCredentialKeyring, createCredentialService,
    createMemoryCredentialAudit, createMemoryCredentialLock, createMemoryOAuthClient, createSqlCredentialRepo } from '@open-marketing/credentials';
import type { CredentialSqlPort } from '@open-marketing/credentials';
import { createIntegrations } from '../src/integrations.js';
import type { AddonToolDependencies } from '../src/addon-tools.js';
import { buildOmToolDefinitions, createOmTools, toolInputSchema } from '../src/om-tools.js';
import type { OmToolDefinition } from '../src/om-tools.js';
import { runOmSiteGuide, siteGuideInputSchema } from '../src/site-guide.js';
import { handleOmRequest } from '../src/inbound/om.js';
import { handleOwnerRequest } from '../src/inbound/owner.js';
import { runOmCli, type CliRuntime } from '../src/cli/index.js';

import { readSiteGuideReferences } from '../src/site-guide-references.js';

/** Captured approval evidence; each fixture owns its audit records. */
function answerAudit() {
    const answers: unknown[] = [];
    return { answers, async recordAnswer(input: { answer: unknown }) {
        answers.push(structuredClone(input.answer));
        return { ok: true as const, value: undefined };
    } };
}

const catalog = await readSiteGuideReferences({ read: async ({ path }) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8') }) as {
    version: string; topics: { id: string; title: string; summary: string; explanation: string; tools: string[] }[];
};
const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'a' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const agent: CallContext = { ...owner, runId: 'run', principal: { kind: 'agent', runId: 'run', agentInstanceId: 'instance' } };
function value<T>({ outcome }: { outcome: Outcome<T> }): T {
    if (!outcome.ok) throw new Error(outcome.error.message);
    return outcome.value;
}
function fixture(required: { addons?: AddonToolDependencies } = {}) {
    let sequence = 0; let active = true; let currentCatalog: unknown = catalog;
    const ids: IdPort = { next: () => 'guide-' + ++sequence }; const clock = { now: () => 1000 }; const observer = { observe() {} };
    const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids });
    const services = { confirmations, campaigns: createMemoryCampaignRepo({}), safety: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }) };
    const reads: { name: string; context: CallContext; input: unknown }[] = [];
    const overrides = new Map<string, OmToolDefinition>(); const removed = new Set<string>(); const hiddenForAgent = new Set<string>();
    const authorize = ({ context }: { context: CallContext }): Outcome<void> => active && context.scope.ownerId === 'owner'
        ? { ok: true, value: undefined } : { ok: false, error: { code: 'forbidden', message: 'Authority revoked', retryable: false } };
    const guide: OmToolDefinition = { name: 'site_guide', capability: 'How Open Marketing works', description: 'OM guide', effects: ['read'], policy: 'read', revision: '1',
        inputSchema: toolInputSchema({ schema: siteGuideInputSchema }), parse: input => parseBoundary({ schema: siteGuideInputSchema, input: input.input }),
        invoke: input => runOmSiteGuide({ ...input, catalog: currentCatalog, tools, ids, definitions, authorize }, { signal: input.signal }) };
    async function definitions(input: { context: CallContext }): Promise<Outcome<readonly OmToolDefinition[]>> {
        const result = await buildOmToolDefinitions({ ...input, services, siteGuide: guide, addons: required.addons });
        if (!result.ok) return result;
        const definitions = [...result.value.filter(tool => !removed.has(tool.name) && !overrides.has(tool.name)), ...overrides.values()];
        return { ok: true, value: definitions.filter(tool => input.context.principal.kind !== 'agent' || !hiddenForAgent.has(tool.name)) };
    }
    const tools = createOmTools({ definitions, confirmations, clock, observer, authorize });
    const grant = { protocolVersion: 1 as const, grantId: 'grant', scope: owner.scope, runId: 'run', agentInstanceId: 'instance',
        conversationId: 'chat', capabilities: ['tools'], expiresAt: 10000, revoked: false, authenticationEpoch: 1000 };
    const grants = { async verify() { return { ok: true as const, value: grant }; } };
    async function call(input: { operation: 'overview' | 'explain'; topic?: string; context?: CallContext }) {
        const context = input.context ?? agent;
        const args: Record<string, string> = { operation: input.operation };
        if (input.topic !== undefined) args.topic = input.topic;
        return tools.dispatch({ context, call: { name: 'site_guide', input: args, operationId: ids.next({}) } });
    }
    async function rpc(input: { method: string; params?: Record<string, unknown> }) {
        return handleOmRequest({ tools, clock, ids, grants, request: { method: 'POST', path: '/api/agent/v1/mcp', body: { jsonrpc: '2.0', id: 'rpc', ...input } } });
    }
    function read(input: { name: string; output?: unknown; after?: () => void; policy?: 'read' | 'write'; unavailableReason?: string; effects?: OmToolDefinition['effects']; failure?: true }) {
        const schema = z.strictObject({ limit: z.number().int().min(1).max(5).optional() });
        overrides.set(input.name, { name: input.name, capability: 'Fixture', description: 'Fixture', effects: input.effects ?? [input.policy ?? 'read'], policy: input.policy ?? 'read',
            revision: '1', inputSchema: toolInputSchema({ schema }), parse: args => parseBoundary({ schema, input: args.input }), unavailableReason: input.unavailableReason,
            async invoke(args) { reads.push({ name: input.name, context: args.context, input: args.input }); input.after?.();
                return input.failure ? { ok: false, error: { code: 'unavailable', message: 'SECRET adapter error', retryable: false } } : { ok: true, value: input.output }; } });
    }
    return { tools, services: { ...services, tools }, ids, clock, call, rpc, read, reads, removed, hiddenForAgent, definitions, authorize,
        revoke() { active = false; }, catalog({ input }: { input: unknown }) { currentCatalog = input; },
        direct({ input }: { input: unknown }) { return runOmSiteGuide({ context: agent, input, catalog: currentCatalog, tools, ids, definitions, authorize }); } };
}

/** Real credential SQL/list adapter; add-on inventory is empty and all mutation stubs reject.
 * No integration list override: direct agent denial and delegated summary use production code.
 */
function integrationFixture() {
    const native = new Database(':memory:');
    native.exec(readFileSync(new URL('../../../features/credentials/migrations/0001_credentials.sql', import.meta.url), 'utf8'));
    const db: CredentialSqlPort = { async query<Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) {
        const statement = native.prepare(input.text);
        const parameters = Object.fromEntries((input.values ?? []).map((entry, index) => [String(index + 1), entry]));
        if (statement.reader) { const rows = statement.all(parameters) as Row[]; return { rows, rowCount: rows.length }; }
        return { rows: [], rowCount: statement.run(parameters).changes };
    } };
    const clock = { now: () => 1000 }; const events: unknown[] = [];
    const observer: ObserverPort = { observe(event) { events.push(event); } };
    const keyring = createCredentialKeyring({ loadMaster: async () => ({ ok: true, value: new Uint8Array(32).fill(9) }) });
    let nonce = 0;
    const sealer = createAesGcmSecretSealer({ keyring, configuration: { hkdfSalt: 'fixture-guide-salt', envVarName: 'OM_CREDENTIAL_KEY', keyFilePath: '/fixture/key' },
        randomBytes: ({ size }) => new Uint8Array(size).fill(++nonce) });
    const locks = createMemoryCredentialLock({}); const repo = createSqlCredentialRepo({ db, clock }); const audit = createMemoryCredentialAudit({});
    const service = createCredentialService({ repo, sealer, keyring, locks, audit, clock, oauth: createMemoryOAuthClient({}) });
    const integrations = createIntegrations({ repo, sealer, locks, audit, service, db, observer, oauthProviders: new Map<string, unknown>(), broker: createCredentialBroker({ repo, sealer, locks, audit }) });
    const rejected: Outcome<never> = { ok: false, error: { code: 'unavailable', message: 'Fixture mutation unavailable', retryable: false } };
    const addons: AddonToolDependencies = { observer, integrations, addons: {
        async list() { return { ok: true, value: { items: [], cursor: null } }; },
        async describe() { return rejected; }, async install() { return rejected; }, async setEnabled() { return rejected; }, async uninstall() { return rejected; },
    } };
    return { native, integrations, events, addons, credentialStore: { repo, sealer, locks, audit } };
}

describe('OM site guide', () => {
    it('returns every concise topic without fact reads or approval cards', async () => {
        const f = fixture();
        try {
            // Fixture definitions expose every catalog topic, without executing these reads.
            for (const name of ['om_media_list', 'om_measure_create_link', 'om_contacts_resolve', 'om_forms_publish', 'integrations_list', 'addons_install', 'om_campaign_save_local', 'om_browser_stop', 'om_leads_list', 'settings.local_access.get', 'om_calendar_list_events', 'om_reports_list', 'assistant_render_ui', 'om_conversations_list', 'addons_list', 'om_doc_list', 'om_deck_list', 'om_sheet_list', 'om_pdf_list', 'om_note_list', 'om_brand_get', 'om_forms_list', 'page.navigate']) f.read({ name });
            const result = value({ outcome: await f.call({ operation: 'overview' }) });
            expect(result).toMatchObject({ status: 'completed', output: { version: '1.0.0', operation: 'overview' } });
            const text = JSON.stringify(result);
            expect(new Set(catalog.topics.map((topic: { id: string }) => topic.id)).size).toBe(32);
            for (const topic of catalog.topics) { expect(text).toContain(topic.title); expect(text).not.toContain(topic.explanation); }
            expect(f.reads).toEqual([]);
            expect(value({ outcome: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
        } finally { await f.tools.dispose({}); }
    });

    it.each([
        undefined, { ...catalog, unexpected: true }, { ...catalog, topics: [catalog.topics[0], catalog.topics[0]] },
        { ...catalog, topics: [{ ...catalog.topics[0], explanation: 'x'.repeat(6001) }] },
        { ...catalog, topics: Array.from({ length: 27 }, () => catalog.topics[0]) },
        { ...catalog, topics: catalog.topics.map((topic: Record<string, unknown>) => ({ ...topic, explanation: 'x'.repeat(6000) })) },
        { ...catalog, version: 'x'.repeat(300) },
    ])('fails explicitly for missing or malformed catalogs', async malformed => {
        const f = fixture();
        try { f.catalog({ input: malformed }); expect(await f.direct({ input: { operation: 'overview' } })).toMatchObject({ ok: false, error: { code: 'unavailable' } }); }
        finally { await f.tools.dispose({}); }
    });

    it.each([{ operation: 'explain', topic: 'unknown' }, { operation: 'overview', workspaceId: 'b' }, { operation: 'explain' }, { operation: 'overview', topic: 'safety' }])('rejects malformed input and supplied identity', async input => {
        const f = fixture();
        try { expect(await f.direct({ input })).toMatchObject({ ok: false, error: { code: 'invalid_input' } }); expect(f.reads).toEqual([]); }
        finally { await f.tools.dispose({}); }
    });

    it('does not invent a missing catalog topic', async () => {
        const f = fixture();
        try { f.catalog({ input: { ...catalog, topics: [catalog.topics[0]] } }); expect(await f.direct({ input: { operation: 'explain', topic: 'media' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } }); }
        finally { await f.tools.dispose({}); }
    });

    it('hides topics from the overview, resource and direct explanation for a caller without their actions', async () => {
        const f = fixture();
        try {
            for (const name of ['om_workspace_current', 'om_workspaces_list', 'om_account_binding_get']) f.hiddenForAgent.add(name);
            const [agentOverview, ownerOverview] = await Promise.all([
                f.call({ operation: 'overview' }), f.call({ operation: 'overview', context: owner }),
            ]);
            expect(JSON.stringify(ownerOverview)).toContain('Workspaces and account scope');
            expect(JSON.stringify(agentOverview)).not.toContain('Workspaces and account scope');
            expect(JSON.stringify(agentOverview)).toContain('Approval policy and halt');
            const hidden = await f.call({ operation: 'explain', topic: 'workspaces' });
            expect(hidden).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('Topics: creative') } });
            expect(JSON.stringify(hidden)).not.toContain('workspaces');
            const resource = await f.rpc({ method: 'resources/read', params: { uri: 'jini://site-guide' } });
            expect(resource.body).toMatchObject({ result: { contents: [{ mimeType: 'application/json' }] } });
            expect(JSON.stringify(resource.body)).not.toContain('Workspaces and account scope');
            expect(await f.call({ operation: 'explain', topic: 'workspaces', context: owner })).toMatchObject({ value: { output: { topic: { id: 'workspaces' } } } });
        } finally { await f.tools.dispose({}); }
    });

    it('omits hidden pointers and fact names from a partly visible topic without reading them', async () => {
        const f = fixture();
        try {
            f.read({ name: 'om_media_list', output: { items: [], cursor: null } });
            f.read({ name: 'om_media_import', policy: 'write' });
            f.hiddenForAgent.add('om_media_list');
            const result = await f.call({ operation: 'explain', topic: 'media' });
            expect(result).toMatchObject({ value: { output: { topic: { id: 'media' }, capabilities: [{ tool: 'om_media_import' }], facts: [] } } });
            for (const name of ['om_media_list', 'om_media_crop', 'om_media_record_provenance']) expect(JSON.stringify(result)).not.toContain(name);
            expect(f.reads).toEqual([]);
            const ownerResult = await f.call({ operation: 'explain', topic: 'media', context: owner });
            expect(ownerResult).toMatchObject({ value: { output: { facts: [{ tool: 'om_media_list', status: 'available', data: [] }] } } });
        } finally { await f.tools.dispose({}); }
    });

    it('fails closed when caller-visible definitions cannot be read or authority changes during discovery', async () => {
        const f = fixture();
        const required = { context: agent, input: { operation: 'overview' }, catalog, tools: f.tools, ids: f.ids, authorize: f.authorize };
        try {
            expect(await runOmSiteGuide({ ...required, definitions: async () => ({ ok: false, error: { code: 'unavailable', message: 'SECRET', retryable: false } }) }))
                .toMatchObject({ ok: false, error: { code: 'unavailable', message: 'Guide capabilities unavailable' } });
            const controller = new AbortController();
            expect(await runOmSiteGuide({ ...required, definitions: async input => { const result = await f.definitions(input); controller.abort(); return result; } }, { signal: controller.signal }))
                .toMatchObject({ ok: false, error: { code: 'cancelled' } });
            expect(await runOmSiteGuide({ ...required, definitions: async input => { const result = await f.definitions(input); f.revoke(); return result; } }))
                .toMatchObject({ ok: false, error: { code: 'forbidden' } });
        } finally { await f.tools.dispose({}); }
    });

    it('uses real SQL-backed integration summaries after authorization while direct agent credential listing stays denied', async () => {
        const integrations = integrationFixture(); const f = fixture({ addons: integrations.addons });
        const credentialStore = integrations.credentialStore;
        const otherWorkspace: CallContext = { ...owner, scope: { ...owner.scope, workspaceId: 'b' } };
        try {
            expect(await f.call({ operation: 'explain', topic: 'integrations' }))
                .toMatchObject({ value: { output: { facts: [{ status: 'available', data: [], truncated: false }] } } });
            for (let index = 0; index < 6; index++) value({ outcome: await connectCredentialToken({ ...credentialStore, context: owner,
                connectionId: 'private-connection-' + index, pluginId: 'fixture-plugin', plaintext: 'SECRET-fixture-token-' + index }) });
            value({ outcome: await connectCredentialToken({ ...credentialStore, context: otherWorkspace,
                connectionId: 'other-workspace', pluginId: 'foreign-plugin', plaintext: 'SECRET-foreign-token' }) });
            const otherOwner: CallContext = { ...owner, scope: { ...owner.scope, ownerId: 'foreign' }, principal: { kind: 'owner', ownerId: 'foreign' } };
            value({ outcome: await connectCredentialToken({ ...credentialStore, context: otherOwner,
                connectionId: 'other-owner', pluginId: 'foreign-owner-plugin', plaintext: 'SECRET-other-owner' }) });
            expect(await integrations.integrations.list({ context: agent, query: { limit: 5 } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            const result = await f.call({ operation: 'explain', topic: 'integrations' });
            expect(result).toMatchObject({ value: { output: { facts: [{ tool: 'integrations_list', status: 'available',
                data: Array.from({ length: 5 }, () => ({ pluginId: 'fixture-plugin', status: 'saved' })), truncated: true }] } } });
            for (const hidden of ['private-connection', 'SECRET', 'foreign-plugin', 'foreign-owner-plugin']) expect(JSON.stringify(result)).not.toContain(hidden);
            expect(await f.call({ operation: 'explain', topic: 'integrations', context: { ...agent, scope: otherWorkspace.scope } }))
                .toMatchObject({ value: { output: { facts: [{ data: [{ pluginId: 'foreign-plugin', status: 'saved' }], truncated: false }] } } });
            expect(await f.call({ operation: 'explain', topic: 'integrations', context: { ...agent, scope: otherOwner.scope } }))
                .toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(integrations.events).toContainEqual({ operation: 'integrations.list', outcome: 'succeeded', correlationId: agent.correlationId, traceId: agent.traceId, runId: agent.runId });
            const readsBeforeRevocation = integrations.events.length;
            f.revoke();
            expect(await f.call({ operation: 'explain', topic: 'integrations' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(integrations.events).toHaveLength(readsBeforeRevocation);
            expect(value({ outcome: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
        } finally { await f.tools.dispose({}); integrations.native.close(); }
    });

    it('isolates concurrent caller scopes, rejects foreign facts, and does not cache reads', async () => {
        const f = fixture();
        try {
            const contexts = [agent, { ...agent, scope: { ...agent.scope, workspaceId: 'b' } }];
            const results = await Promise.all(contexts.map(context => f.call({ operation: 'explain', topic: 'workspaces', context })));
            expect(results[0]).toMatchObject({ value: { output: { facts: [{ status: 'available', data: { workspaceId: 'a' } }] } } });
            expect(results[1]).toMatchObject({ value: { output: { facts: [{ status: 'available', data: { workspaceId: 'b' } }] } } });
            f.read({ name: 'om_workspace_current', output: { ownerId: 'owner', workspaceId: 'other' } });
            expect(await f.call({ operation: 'explain', topic: 'workspaces' })).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }] } } });
            expect(f.reads[0].context).toMatchObject({ scope: agent.scope, correlationId: 'correlation', traceId: 'trace', runId: 'run' });
        } finally { await f.tools.dispose({}); }
    });

    it('suppresses all facts if authority is revoked while a read is in progress', async () => {
        const f = fixture();
        try {
            f.read({ name: 'om_workspace_current', output: owner.scope, after: f.revoke });
            expect(await f.direct({ input: { operation: 'explain', topic: 'workspaces' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(await f.direct({ input: { operation: 'overview' } })).toMatchObject({ ok: false });
        } finally { await f.tools.dispose({}); }
    });

    it('distinguishes missing/failed facts from an empty page and hides raw errors and metadata', async () => {
        const f = fixture();
        try {
            f.read({ name: 'om_media_list', unavailableReason: 'Fixture media unavailable' });
            expect(await f.call({ operation: 'explain', topic: 'media' })).toMatchObject({ value: { output: { facts: [{ tool: 'om_media_list', status: 'unavailable' }] } } });
            f.read({ name: 'integrations_list', output: { items: [], cursor: null } });
            expect(await f.call({ operation: 'explain', topic: 'integrations' })).toMatchObject({ value: { output: { facts: [{ status: 'available', data: [], truncated: false }] } } });
            f.read({ name: 'integrations_list', failure: true });
            const failed = await f.call({ operation: 'explain', topic: 'integrations' });
            expect(failed).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }] } } });
            expect(JSON.stringify(failed)).not.toContain('SECRET');
            f.read({ name: 'integrations_list', output: { items: [], cursor: null, plaintext: 'SECRET' } });
            expect(await f.call({ operation: 'explain', topic: 'integrations' })).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }] } } });
        } finally { await f.tools.dispose({}); }
    });

    it('uses fixed bounded pages, projects summaries, and marks partial inventories', async () => {
        const f = fixture();
        try {
            f.read({ name: 'integrations_list', output: { items: [{ connectionId: 'private-connection', pluginId: 'google-ads', status: 'saved' }], cursor: 'more' } });
            const result = await f.call({ operation: 'explain', topic: 'integrations' });
            expect(result).toMatchObject({ value: { output: { facts: [{ data: [{ pluginId: 'google-ads', status: 'saved' }], truncated: true }] } } });
            expect(JSON.stringify(result)).not.toContain('private-connection');
            f.read({ name: 'addons_list', output: { items: Array.from({ length: 6 }, (_, n) => ({ id: 'plugin-' + n, kind: 'plugin', name: 'name', description: 'private-description', version: '1', enabled: true, revision: '1' })), cursor: null } });
            f.read({ name: 'om_chart_providers_list', output: { providers: [] } });
            const addons = await f.call({ operation: 'explain', topic: 'addons' });
            expect(addons).toMatchObject({ value: { output: { facts: [{ status: 'available', truncated: true }, { data: [], truncated: false }] } } });
            expect(JSON.stringify(addons)).not.toContain('plugin-5'); expect(JSON.stringify(addons)).not.toContain('private-description');
            expect(f.reads.map(read => [read.name, read.input])).toEqual([['integrations_list', { limit: 5 }], ['addons_list', { limit: 5 }], ['om_chart_providers_list', {}]]);
            expect(f.reads.length).toBeLessThanOrEqual(3);
        } finally { await f.tools.dispose({}); }
    });

    it('never invokes a write, unadmitted read, recursive guide or unrelated inventory for facts', async () => {
        const f = fixture();
        try {
            f.read({ name: 'om_media_list', policy: 'write', output: { items: [], cursor: null } });
            expect(await f.call({ operation: 'explain', topic: 'media' })).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }] } } });
            f.read({ name: 'om_media_list', effects: ['read', 'write'], output: { items: [], cursor: null } });
            expect(await f.call({ operation: 'explain', topic: 'media' })).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }] } } });
            f.read({ name: 'om_media_list', effects: [], output: { items: [], cursor: null } });
            expect(await f.call({ operation: 'explain', topic: 'media' })).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }] } } });
            f.read({ name: 'om_media_list', unavailableReason: 'SECRET missing binding' });
            const result = await f.call({ operation: 'explain', topic: 'media' });
            expect(result).toMatchObject({ value: { output: { capabilities: [{ tool: 'om_media_list', status: 'unavailable' }] } } });
            expect(JSON.stringify(result)).not.toContain('SECRET');
            f.removed.add('om_contacts_resolve');
            const contacts = await f.call({ operation: 'explain', topic: 'contacts' });
            expect(contacts).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
            expect(f.reads).toEqual([]);
        } finally { await f.tools.dispose({}); }
    });

    it('projects media IDs only and rejects foreign asset scopes', async () => {
        const f = fixture();
        try {
            f.read({ name: 'om_media_list', output: { items: [{ record: { id: 'asset', workspaceId: 'a', title: 'SECRET' }, blob: { storageKey: 'SECRET' } }], cursor: 'more' } });
            const result = await f.call({ operation: 'explain', topic: 'media' });
            expect(result).toMatchObject({ value: { output: { facts: [{ data: [{ assetId: 'asset' }], truncated: true }] } } });
            expect(JSON.stringify(result)).not.toContain('SECRET');
            f.read({ name: 'om_media_list', output: { items: [{ record: { id: 'asset', workspaceId: 'b' } }], cursor: null } });
            expect(await f.call({ operation: 'explain', topic: 'media' })).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }] } } });
        } finally { await f.tools.dispose({}); }
    });

    it('returns validated allowance settings and keeps output under the tool envelope', async () => {
        const f = fixture();
        try {
            const result = await f.call({ operation: 'explain', topic: 'creative' });
            expect(result).toMatchObject({ value: { output: { facts: [{ tool: 'om_allowance_get', status: 'available', data: { amount: { minorUnits: 1000, currency: 'USD' } } }] } } });
            expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(64512);
            const aborted = new AbortController(); aborted.abort();
            expect(await runOmSiteGuide({ context: agent, input: { operation: 'overview' }, catalog, tools: f.tools, ids: f.ids, definitions: f.definitions, authorize: f.authorize }, { signal: aborted.signal })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
        } finally { await f.tools.dispose({}); }
    });

    it('projects only chart identities/kinds and rejects malformed charts or allowance', async () => {
        const f = fixture();
        try {
            f.read({ name: 'addons_list', unavailableReason: 'Fixture add-ons unavailable' });
            const javascript = '/api/addons/v1/chart-assets/' + 'a'.repeat(64) + '/provider.js';
            f.read({ name: 'om_chart_providers_list', output: { providers: Array.from({ length: 6 }, (_, n) => ({ id: 'chart-' + n, pluginId: 'charts', version: '1', digest: 'a'.repeat(64), contractVersion: 1, kinds: ['bar'], javascript })) } });
            const result = await f.call({ operation: 'explain', topic: 'addons' });
            expect(result).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }, { status: 'available', truncated: true }] } } });
            expect(JSON.stringify(result)).not.toContain(javascript); expect(JSON.stringify(result)).not.toContain('chart-5');
            f.read({ name: 'om_chart_providers_list', output: { providers: [{ id: 'malformed' }] } });
            expect(await f.call({ operation: 'explain', topic: 'addons' })).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }, { status: 'unavailable' }] } } });
            f.read({ name: 'om_allowance_get', output: { amount: { minorUnits: -1, currency: 'USD' }, dayTimezone: 'UTC', revision: 0 } });
            expect(await f.call({ operation: 'explain', topic: 'settings' })).toMatchObject({ value: { output: { facts: [{ status: 'unavailable' }] } } });
        } finally { await f.tools.dispose({}); }
    });

    it('advertises the resource and returns the same fresh overview as the catalog tool', async () => {
        const f = fixture();
        try {
            const initialized = await f.rpc({ method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } } });
            expect(initialized.body).toMatchObject({ result: { capabilities: { resources: {}, tools: {} } } });
            expect((await f.rpc({ method: 'resources/list', params: {} })).body).toMatchObject({ result: { resources: [{ uri: 'jini://site-guide', mimeType: 'application/json' }] } });
            expect((await f.rpc({ method: 'resources/list' })).body).toMatchObject({ result: { resources: [{ uri: 'jini://site-guide', mimeType: 'application/json' }] } });
            const direct = value({ outcome: await f.call({ operation: 'overview' }) });
            const response = await f.rpc({ method: 'resources/read', params: { uri: 'jini://site-guide' } });
            const contents = (response.body as { result: { contents: { text: string }[] } }).result.contents;
            expect(JSON.parse(contents[0].text)).toEqual((direct as Extract<ToolResult, { status: 'completed' }>).output);
            f.catalog({ input: { ...catalog, version: '1.0.1' } });
            const fresh = await f.rpc({ method: 'resources/read', params: { uri: 'jini://site-guide' } });
            expect(JSON.stringify(fresh.body)).toContain('1.0.1');
            expect((await f.rpc({ method: 'resources/read', params: { uri: 'file:///secret' } })).body).toMatchObject({ error: { code: -32602 } });
            f.revoke();
            expect((await f.rpc({ method: 'resources/read', params: { uri: 'jini://site-guide' } })).body).toMatchObject({ error: { code: -32603 } });
        } finally { await f.tools.dispose({}); }
    });

    it('discovers and reads the built-in guide over existing owner HTTP and CLI without a card', async () => {
        const f = fixture(); const stdout: string[] = [];
        const runtime: CliRuntime = { env: { OM_SERVER_URL: 'http://fixture.test', OM_OWNER_TOKEN: 'fixture' }, clock: f.clock, ids: f.ids,
            deadline: { create() { return { signal: new AbortController().signal, dispose() {} }; } },
            stdout: { write({ text }) { stdout.push(text); } }, stderr: { write() {} }, async confirm() { throw new Error('Guide must not ask for approval'); },
            async *readPrompt() { yield new TextEncoder().encode('{"operation":"overview"}'); },
            fetch: (async (url: URL, init?: RequestInit) => {
                const response = await handleOwnerRequest({ context: owner, services: f.services, request: { method: init?.method === 'POST' ? 'POST' : 'GET',
                    path: url.pathname, query: Object.fromEntries(url.searchParams), body: init?.body ? JSON.parse(String(init.body)) : undefined } });
                return new Response(JSON.stringify(response.body), { status: response.status });
            }) as typeof fetch };
        try {
            for (const argv of [['tools', 'list', '--json'], ['tools', 'show', 'site_guide', '--json'], ['tools', 'call', 'site_guide', '--input-file', '-', '--json']]) {
                expect((await runOmCli({ argv, runtime })).ok).toBe(true);
            }
            expect(stdout[0]).toContain('site_guide'); expect(stdout[1]).toContain('"effects":["read"]'); expect(stdout[2]).toContain('"operation":"overview"');
            const definitions = value({ outcome: await f.definitions({ context: owner }) });
            expect(definitions.find(tool => tool.name === 'site_guide')?.policy).toBe('read');
            expect(value({ outcome: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
        } finally { await f.tools.dispose({}); }
    });
});

it.each([
    ['activity', ['om_leads_list', 'om_leads_get', 'om_leads_history', 'om_leads_set_stage', 'om_alerts_list', 'om_alerts_acknowledge'], /Leads.*Alerts/i],
    ['conversations', ['om_conversations_list', 'om_conversations_get', 'om_conversations_create', 'om_conversation_rename', 'om_conversations_delete'], /exact.*Using/i],
    ['safety', ['om_approvals_list', 'om_approvals_get'], /human/i],
    ['creative', ['om_brand_get', 'om_brand_confirmed', 'om_brand_save_draft', 'om_brand_confirm'], /Brand profile/i],
    ['integrations', ['om_message_connections', 'om_message_preview', 'om_message_send'], /Advanced/i],
    ['measurement', ['om_measure_grants_list', 'om_measure_grant', 'om_measure_revoke_grant'], /revoke/i],
    ['forms-events', ['om_web_events_snippet', 'om_tracking_readiness'], /Tracking setup/i],
    ['media', ['om_media_update_details', 'om_media_trash', 'om_media_restore', 'om_media_purge'], /Delete forever.*exact card/i],
    ['addons', ['addons_install'], /Using shows.*future turns/i],
    ['settings', ['om_workspace_language_get', 'om_workspace_language_set', 'om_dev_events_list', 'page.navigate', 'page.find_elements', 'page.select_option', 'page.click'], /Developer.*Appearance/i],
] as const)('explains %s without dispatching its newly documented actions', async (topic, names, prose) => {
    const f = fixture();
    try {
        for (const name of names) f.read({ name });
        const result = value({ outcome: await f.call({ operation: 'explain', topic }) });
        expect(result).toMatchObject({ output: { topic: { explanation: expect.stringMatching(prose) }, capabilities: expect.arrayContaining(names.map(tool => expect.objectContaining({ tool }))) } });
        expect(f.reads.map(read => read.name).filter(name => names.some(tool => tool === name))).toEqual([]);
        for (const name of names) f.hiddenForAgent.add(name);
        const filtered = JSON.stringify(await f.call({ operation: 'explain', topic }));
        for (const name of names) expect(filtered).not.toContain(name);
        expect(value({ outcome: await f.services.confirmations.list({ context: owner, query: { limit: 100 } }) }).items).toEqual([]);
    } finally { await f.tools.dispose({}); }
});

it('explains local access and points to both settings commands', async () => {
    const references = await readSiteGuideReferences({ topic: 'local-access',
        read: async ({ path }) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8') });
    expect(references).toMatchObject({ topics: [{ id: 'local-access', title: 'Local access',
        explanation: expect.stringMatching(/Read settings\.local_access\.get again/), tools: ['settings.local_access.get', 'settings.local_access.set'] }] });
    expect(JSON.stringify(references)).not.toContain('approval card');
    const f = fixture();
    f.read({ name: 'settings.local_access.get', output: { localAccess: 'locked' } });
    f.read({ name: 'settings.local_access.set', policy: 'write' });
    try {
        expect(await f.call({ operation: 'explain', topic: 'local-access' })).toMatchObject({ ok: true, value: { output: {
            route: 'settings', facts: [{ tool: 'settings.local_access.get', data: { localAccess: 'locked' } }],
        } } });
    } finally { await f.tools.dispose({}); }
});

it('keeps the rest of the guide when one reference cannot be read', async () => {
    const reported: string[] = [];
    const guide = await readSiteGuideReferences({ unreadable: ({ id }) => reported.push(id), read: async ({ path }) => {
        if (path.endsWith('/docs.json')) return 'not json';
        return readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
    } }) as { topics: { id: string }[] };
    const ids = guide.topics.map(topic => topic.id);
    expect(ids).toContain('slides');
    expect(ids).not.toContain('docs');
    expect(reported).toEqual(['docs']);
});

it('lists every playbook reference in the index, as a guide topic or not', async () => {
    const root = new URL('../../../content/agent-plugins/om-playbook/skills/om-playbook/references/', import.meta.url);
    const index = JSON.parse(readFileSync(new URL('index.json', root), 'utf8')) as { topics: Record<string, string>; notGuideTopics: string[] };
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.json') && file !== 'index.json').map(file => file.slice(0, -5));
    expect(files.sort()).toEqual([...Object.values(index.topics), ...index.notGuideTopics].sort());
});

it('answers an unknown topic with the topics that exist', async () => {
    const paths: string[] = [];
    const result = await readSiteGuideReferences({ topic: 'nothing', read: async ({ path }) => { paths.push(path); return readFileSync(new URL('../../../' + path, import.meta.url), 'utf8'); } }) as { topics: { id: string }[] };
    expect(result.topics.map(topic => topic.id)).toContain('calendar');
    expect(paths[0]).toMatch(/\/index\.json$/);
});

it('explains the browser inbox and points to the privacy and results tools', () => {
    expect(catalog.topics).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'inbox', explanation: expect.stringContaining('read-only request'),
            tools: ['page.navigate', 'page.find_elements'] }),
        expect.objectContaining({ id: 'settings', tools: expect.arrayContaining(['om_privacy_request_erasure', 'om_privacy_status']) }),
        expect.objectContaining({ id: 'measurement', tools: expect.arrayContaining(['om_results_overview']) }),
        expect.objectContaining({ id: 'creative', explanation: expect.stringContaining('Creative → Saved text') }),
    ]));
});
