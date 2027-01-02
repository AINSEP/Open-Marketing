/** Written-only I1 integration coverage; the Coordinator builds public dist exports before execution. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { scriptedCall } from '@jini-ai/mcp';
import { request as httpRequest } from 'node:http';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createSqlCampaignRepo } from '@open-marketing/campaigns';
import { createNoopTracker } from '@jini-ai/observability';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import Database from 'better-sqlite3';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { bundledFixtureAddons } from './addon-roster.js';
import { createFixture } from './boot-fixture.js';
import { join } from 'node:path';
import { confirmationCardSchema, localAccessGetTool, localAccessSetTool, toolPageSchema } from '@open-marketing/contracts';
import type { CallContext, CampaignDeploymentRequired } from '@open-marketing/contracts';
import { createSqlConfirmationExchange, digestArguments } from '@open-marketing/safety';
import type { ServerBootIo } from '../src/composition/index.js';
import { createNodeAgentEffects } from '../src/composition/agent.js';
import { loadCliEnvironment } from '../src/composition/cli.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { calendarPluginId } from '../src/composition/calendar.js';
import { bundledCalendar } from '../src/composition/serve.js';
import { localApprover, readLocalOwner, writeLocalEndpoint } from '../src/composition/local-auth.js';
import { runOmCli } from '../src/cli/index.js';
import { createNodeHttpListener, serveBuildIdentity, serveStudioAsset } from '../src/inbound/http.js';
import { migrationManifest } from '../src/composition/migrations.js';
import { createOAuthUrlGuard, type OAuthHttpPorts } from '@jini-ai/oauth';
import { oauthCallbackPath, oauthMetadataSchema } from '../src/integration-oauth-contracts.js';

it('commits owner identity and audit together through boot HTTP, rejecting agent tokens and rolling back audit/update faults', async () => {
    const f = await createFixture({});
    try {
        const booted = await f.start({});
        if (!booted.ok) throw new Error(booted.error.message);
        const credentials = await readLocalOwner({ fs, stateRoot: f.stateRoot });
        if (!credentials.ok) throw new Error(credentials.error.message);
        const approver = localApprover({ credentials: credentials.value });
        expect(approver.kind).toBe('local_token');
        expect(JSON.stringify(approver)).not.toContain(credentials.value.token);
        if (approver.kind !== 'local_token') throw new Error('Expected local reference');
        expect(approver.deviceId).not.toBe(approver.tokenId);
        const context: CallContext = { scope: { ownerId: credentials.value.ownerId, workspaceId: credentials.value.workspaceId },
            principal: { kind: 'owner', ownerId: credentials.value.ownerId }, correlationId: 'identity-correlation', traceId: 'identity-trace' };
        const native = f.handles[0];
        const { unit } = bindServerDatabase({ native, context, observer: f.observer });
        const cards = createSqlConfirmationExchange({ ...f, db: unit, async recordAnswer() { throw new Error('Seed-only adapter cannot answer'); } });
        const args = { action: 'fixture_write' };
        const digest = digestArguments({ arguments: args });
        if (!digest.ok) throw new Error(digest.error.message);
        const presented = await cards.present({ context, request: { arguments: args, pluginDigest: 'b'.repeat(64), schemaFingerprint: 'c'.repeat(64),
            envelope: { operationId: 'identity-operation', connectionId: 'fixture', accountId: null, effects: ['write'], argumentsDigest: digest.value, moneyExposure: null, requiredLimit: null } } });
        if (!presented.ok) throw new Error(presented.error.message);
        const card = presented.value;
        const origin = new URL(booted.value.studioUrl).origin;
        const languageUrl = origin + '/api/workspace/language';
        const { authorization } = await lockLocalAccess({ studioUrl: booted.value.studioUrl });
        const headers = { authorization, 'content-type': 'application/json' };
        const saveLanguage = (input: { locale: string }) => fetch(languageUrl, { method: 'POST', headers, body: JSON.stringify(input) });
        expect(await (await fetch(languageUrl, { headers })).json()).toEqual({ ok: true, value: { locale: 'en' } });
        expect((await fetch(languageUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"locale":"es"}' })).status).toBe(401);
        expect((await saveLanguage({ locale: 'invalid' })).status).toBe(400);
        expect(await (await saveLanguage({ locale: 'es' })).json()).toEqual({ ok: true, value: { locale: 'es' } });
        expect(await (await fetch(languageUrl, { headers })).json()).toEqual({ ok: true, value: { locale: 'es' } });
        const approval = await fetch(origin + '/api/safety/approvals/' + card.cardId, { headers });
        expect(approval.headers.get('Content-Language')).toBe('es');
        expect(await approval.json()).toEqual({ ok: true, value: card });
        const path = '/api/safety/approvals/' + card.cardId + '/answer';
        const body = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
        const post = (input: { authorization: string }) => fetch(origin + path, { method: 'POST', headers: { authorization: input.authorization, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        expect((await post({ authorization: 'Bearer ' + 'c'.repeat(64) })).status).toBe(401);
        native.exec("CREATE TRIGGER approval_audit_fault BEFORE INSERT ON audit_entry WHEN NEW.kind='approval' BEGIN SELECT RAISE(ABORT, 'fixture'); END");
        expect((await post({ authorization })).status).toBe(503);
        expect(native.prepare('SELECT status FROM safety_confirmations WHERE card_id=?').get(card.cardId)).toEqual({ status: 'pending' });
        expect(native.prepare("SELECT COUNT(*) AS count FROM audit_entry WHERE kind='approval'").get()).toEqual({ count: 0 });
        native.exec('DROP TRIGGER approval_audit_fault');
        native.exec("CREATE TRIGGER approval_update_fault BEFORE UPDATE ON safety_confirmations BEGIN SELECT RAISE(ABORT, 'fixture'); END");
        expect((await post({ authorization })).status).toBe(503);
        expect(native.prepare("SELECT COUNT(*) AS count FROM audit_entry WHERE kind='approval'").get()).toEqual({ count: 0 });
        native.exec('DROP TRIGGER approval_update_fault');
        expect((await post({ authorization })).status).toBe(200);
        const stored = JSON.parse((native.prepare('SELECT payload FROM safety_confirmations WHERE card_id=?').get(card.cardId) as { payload: string }).payload);
        expect(stored.answer).toEqual({ response: body, approver, answeredAt: 1000 });
        const audit = native.prepare("SELECT payload, context_json FROM audit_entry WHERE kind='approval'").all() as { payload: string; context_json: string }[];
        expect(audit).toHaveLength(1);
        expect(JSON.parse(audit[0].payload)).toMatchObject({ approval: { response: body, approver } });
        expect(JSON.stringify(audit)).not.toContain(credentials.value.token);
        await booted.value.stop({});
        const restarted = await f.start({});
        expect(restarted.ok).toBe(true);
        const readAgain = await readLocalOwner({ fs, stateRoot: f.stateRoot });
        if (!readAgain.ok) throw new Error(readAgain.error.message);
        expect(localApprover({ credentials: readAgain.value })).toEqual(approver);
        expect(JSON.parse((f.handles[1].prepare('SELECT payload FROM safety_confirmations WHERE card_id=?').get(card.cardId) as { payload: string }).payload).answer).toEqual(stored.answer);
    } finally { await f.close(); }
});

it('keeps other tools available and reports a failed calendar manifest in the plugin inventory', async () => {
    const fixture = await createFixture({});
    try {
        const result = await fixture.start({ io: { calendar: { plugin: {
            manifest: { schemaVersion: 1, tools: [{ effect: 'invalid' }] },
            modules: {}, createSqliteCalendarStore() { throw new Error('Invalid calendar must not open a store'); },
        } } } });
        if (!result.ok) throw new Error(result.error.message);
        const origin = new URL(result.value.studioUrl).origin;
        const launched = await fetch(result.value.studioUrl, { redirect: 'manual' });
        const cookie = launched.headers.get('set-cookie')?.split(';')[0] ?? '';
        const status = await fetch(origin + '/api/tools/describe/om_status', { headers: { cookie } });
        expect(await status.json()).toMatchObject({ ok: true, value: { name: 'om_status' } });
        const calendar = await fetch(origin + '/api/tools/describe/om_calendar_list_events', { headers: { cookie } });
        expect(await calendar.json()).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
        const plugins = await fetch(origin + '/api/addons/v1/packages?kind=agent-plugin&limit=100', { headers: { cookie } });
        expect(await plugins.json()).toMatchObject({ ok: true, value: { items: expect.arrayContaining([
            expect.objectContaining({ id: 'calendar', catalogFailed: true }),
        ]) } });
        expect(fixture.events).toContainEqual(expect.objectContaining({ operation: 'tool.catalog.calendar', outcome: 'unavailable' }));
    } finally { await fixture.close(); }
}, 60000);

it('discovers the bundled event tools and reports a healthy catalog on startup and restart', async () => {
    const fixture = await createFixture({});
    try {
        const calendar = await bundledCalendar({ projectRoot: fixture.io.projectRoot });
        expect(calendar).toBeDefined();
        const addonEffects = bundledFixtureAddons({ io: fixture.io, pluginIds: [calendarPluginId] });
        for (const launch of ['first start', 'restart']) {
            const result = await fixture.start({ io: { calendar, addonEffects } });
            if (!result.ok) throw new Error(result.error.message);
            const { origin } = new URL(result.value.studioUrl);
            const bootstrap = await fetch(result.value.studioUrl, { redirect: 'manual' });
            const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0] ?? '';
            const profile = await fetch(origin + '/api/tools?query=calendar&limit=100', { headers: { cookie } });
            const catalog = z.object({ ok: z.literal(true), value: toolPageSchema }).parse(await profile.json());
            const names = catalog.value.items.map(item => item.name);
            expect(names, launch).toContain('om_calendar_list_events');
            // No calendar account can be connected yet, so the online calendar tools must not be offered.
            expect(names.filter(name => name.includes('remote')), launch).toEqual([]);
            const inventory = await fetch(origin + '/api/addons/v1/packages?kind=agent-plugin&limit=100', { headers: { cookie } });
            const body = await inventory.json();
            expect(body, launch).toMatchObject({ ok: true, value: { items: [{ id: calendarPluginId, enabled: true, builtIn: true }] } });
            expect(body.value.items[0].catalogFailed, launch).toBeUndefined();
            expect((await fetch(origin + '/api/addons/v1/calendar-page', { headers: { cookie } })).status, launch).toBe(200);
            await result.value.stop({});
        }
    } finally { await fixture.close(); }
}, 60000);

it('boots on SQLite, serves built studio, publishes desktop readiness and shares CLI discovery', async () => {
    const fixture = await createFixture({});
    const records: { name: string; options: unknown; outcome?: unknown }[] = [];
    const tracker: Tracker = { ...createNoopTracker({}), async trace({ name, run }, options) {
        const record: typeof records[number] = { name, options };
        records.push(record);
        return run({ setOutcome(outcome) { record.outcome = outcome; } });
    } };
    try {
        const result = await fixture.start({ tracker });
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error.message);
        expect(fixture.ready).toEqual(['OM_READY ' + JSON.stringify({ studioUrl: result.value.studioUrl })]);
        const url = new URL(result.value.studioUrl);
        const origin = url.origin;
        expect(url.hostname).toBe('127.0.0.1');
        expect(Number(url.port)).toBeGreaterThan(0);
        const native = fixture.handles[0];
        expect(native.pragma('journal_mode', { simple: true })).toBe('wal');
        expect(native.pragma('foreign_keys', { simple: true })).toBe(1);
        expect(native.pragma('busy_timeout', { simple: true })).toBe(5000);
        expect(migrationManifest.slice(-30)).toEqual([
            { version: 28, feature: 'measure', local: 5, path: 'features/measure/migrations/0005_measurement_grants.sql' },
            { version: 29, feature: 'measure', local: 6, path: 'features/measure/migrations/0006_metrics_partition.sql' },
            { version: 30, feature: 'server', local: 7, path: 'apps/server/migrations/0007_workspace_account_identity.sql' },
            { version: 31, feature: 'server', local: 8, path: 'apps/server/migrations/0008_chat_store_compatibility.sql' },
            { version: 32, feature: 'server', local: 9, path: 'apps/server/migrations/0009_assistant_run_retention.sql' },
            { version: 33, feature: 'media-library', local: 2, path: 'features/media-library/migrations/0002_media_shares.sql' },
            { version: 34, feature: 'leads', local: 2, path: 'features/leads/migrations/0002_manual_lead_profile.sql' },
            { version: 35, feature: 'server', local: 10, path: 'apps/server/migrations/0010_organic_schedules.sql' },
            { version: 36, feature: 'leads', local: 3, path: 'features/leads/migrations/0003_lead_tags.sql' },
            { version: 37, feature: 'server', local: 11, path: 'apps/server/migrations/0011_email_drafts.sql' },
            { version: 38, feature: 'server', local: 12, path: 'apps/server/migrations/0012_collections.sql' },
            { version: 39, feature: 'server', local: 13, path: 'apps/server/migrations/0013_reports_audience.sql' },
            { version: 40, feature: 'server', local: 14, path: 'apps/server/migrations/0014_assistant_event_log.sql' },
            { version: 41, feature: 'server', local: 15, path: 'apps/server/migrations/0015_hosted_connectors.sql' },
            { version: 42, feature: 'server', local: 16, path: 'apps/server/migrations/0016_post_drafts.sql' },
            { version: 43, feature: 'leads', local: 4, path: 'features/leads/migrations/0004_enquiry_profile.sql' },
            { version: 44, feature: 'workspaces', local: 2, path: 'features/workspaces/migrations/0002_binding_login_account.sql' },
            { version: 45, feature: 'server', local: 17, path: 'apps/server/migrations/0017_alert_redaction.sql' },
            { version: 46, feature: 'server', local: 18, path: 'apps/server/migrations/0018_text_erasure.sql' },
            { version: 47, feature: 'server', local: 19, path: 'apps/server/migrations/0019_saved_copy.sql' },
            { version: 48, feature: 'server', local: 20, path: 'apps/server/migrations/0020_chat_history.sql' },
            { version: 49, feature: 'server', local: 21, path: 'apps/server/migrations/0021_tool_operation_receipts.sql' },
            { version: 50, feature: 'server', local: 22, path: 'apps/server/migrations/0022_run_receipts.sql' },
            { version: 51, feature: 'server', local: 23, path: 'apps/server/migrations/0023_record_retention.sql' },
            { version: 52, feature: 'safety', local: 3, path: 'features/safety/migrations/0003_paid_sending_settled.sql' },
            { version: 53, feature: 'server', local: 24, path: 'apps/server/migrations/0024_media_blob_gc.sql' },
            { version: 54, feature: 'server', local: 25, path: 'apps/server/migrations/0025_media_purged_copy.sql' },
            { version: 55, feature: 'server', local: 26, historical: true, path: 'apps/server/migrations/0026_contact_sync.sql' },
            { version: 56, feature: 'server', local: 27, path: 'apps/server/migrations/0027_chat_usage.sql' },
            { version: 57, feature: 'jobs', local: 2, path: 'features/jobs/migrations/0002_terminal_reason.sql' },
        ]);
        expect(native.prepare('SELECT version FROM om_schema_migrations ORDER BY version').all()).toEqual(migrationManifest.map(({ version }) => ({ version })));
        expect(native.prepare('SELECT id FROM om_connector_vault_migrations').all()).toEqual([{ id: '0000_secrets_vault_schema' }]);
        // The historical ledger step still runs. Only an active CRM initializes the two tables.
        for (const table of ['server_contact_sync_map', 'server_contact_sync_cursor']) {
            expect(native.prepare('SELECT name FROM sqlite_master WHERE name=?').get(table)).toBeUndefined();
        }
        for (const table of ['contact_subject', 'web_event', 'privacy_request', 'lead', 'lead_stage_event', 'server_alert_notice', 'server_alert_ack', 'measure_metrics_partition', 'measure_metrics_reach', 'brand_revision', 'brand_current', 'server_media_share', 'server_organic_schedule', 'lead_tag_event', 'server_email_draft', 'server_saved_report', 'server_audience_segment', 'server_alert_redaction', 'server_text_erasure']) {
            expect(native.prepare('SELECT name FROM sqlite_master WHERE name=?').get(table)).toEqual({ name: table });
        }
        expect((await fetch(origin + '/health')).status).toBe(200);
        expect((await fetch(origin + '/health', { headers: { 'x-correlation-id': 'fixture-correlation', 'x-trace-id': 'fixture-trace' } })).status).toBe(200);
        expect(fixture.events).toContainEqual({ operation: 'server.http.request', outcome: '200', correlationId: 'fixture-correlation', traceId: 'fixture-trace' });
        expect((await fetch(origin + '/')).status).toBe(200);
        const bootstrap = await fetch(result.value.studioUrl, { redirect: 'manual' });
        expect(bootstrap.status).toBe(303);
        expect(bootstrap.headers.get('location')).toBe('/');
        const cookieHeader = bootstrap.headers.get('set-cookie') ?? '';
        expect(cookieHeader).toContain('HttpOnly');
        expect(cookieHeader).toContain('SameSite=Strict');
        const cookie = cookieHeader.split(';')[0];
        expect((await fetch(result.value.studioUrl, { redirect: 'manual' })).status).toBe(401);
        const studio = await fetch(origin + '/', { headers: { cookie } });
        expect(studio.headers.get('content-type')).toContain('text/html');
        expect(await studio.text()).toContain('OM fixture studio');
        expect(await (await fetch(origin + '/assets/app.js', { headers: { cookie } })).text()).toBe('console.log("fixture")');
        const owner = await readLocalOwner({ fs, stateRoot: fixture.stateRoot });
        if (!owner.ok) throw new Error(owner.error.message);
        expect((await fetch(origin + '/api/status', { headers: { cookie } })).status).toBe(200);
        // Every request is timed under its route template, the sign-in page and assets included.
        expect(records).toContainEqual({ name: 'http GET /api/status',
            options: { attributes: { 'om.label': 'GET /api/status', 'http.route': 'GET /api/status', 'http.method': 'GET' } },
            outcome: { outcome: 'responded', failed: false, attributes: { 'http.status_code': 200, 'om.db.count': expect.any(Number), 'om.db.ms': expect.any(Number) } } });
        expect(records.map(record => record.name)).toEqual(expect.arrayContaining(['http GET /health', 'http GET /bootstrap', 'http GET /:studioAsset']));
        const recorded = JSON.stringify(records);
        expect(recorded).not.toContain(owner.value.token);
        expect(recorded).not.toContain(cookie);
        const catalog = await fetch(origin + '/api/addons/v1/packages?kind=agent-plugin&limit=100', { headers: { cookie } });
        expect(catalog.status).toBe(200);
        expect(await catalog.json()).toMatchObject({ ok: true, value: { items: expect.arrayContaining([
            expect.objectContaining({ id: 'spreadsheets', kind: 'agent-plugin', builtIn: true }),
        ]) } });
        const spreadsheet = await fetch(origin + '/api/tools/describe/mcp_d0866ce44d127dc9_spreadsheet_tables', { headers: { cookie } });
        expect(await spreadsheet.json()).toMatchObject({ ok: true, value: { name: 'mcp_d0866ce44d127dc9_spreadsheet_tables', effects: ['read'] } });
        const configured = await loadCliEnvironment({ env: { OM_STATE_ROOT: fixture.stateRoot }, fs, home: fixture.directory });
        expect(configured.ok).toBe(true);
        if (!configured.ok) throw new Error(configured.error.message);
        expect(configured.value.OM_SERVER_URL).toBe(origin);
        const output: string[] = [];
        const cli = await runOmCli({ argv: ['status', '--json'], runtime: {
            env: configured.value, fetch, ids: fixture.ids, clock: fixture.clock,
            deadline: { create: () => ({ signal: AbortSignal.timeout(15000), dispose() {} }) },
            stdout: { write: ({ text }) => { output.push(text); } }, stderr: { write() {} },
            confirm: async () => false, readPrompt: async function* () {},
        } });
        expect(cli.ok).toBe(true);
        expect(JSON.parse(output.join(''))).toEqual({ ok: true, value: { ready: true, mode: 'local' } });
        expect((await fs.stat(join(fixture.stateRoot, 'owner.json'))).mode & 0o777).toBe(0o600);
        expect(fixture.events.some(event => event.operation === 'server.db.query' && event.outcome === 'succeeded')).toBe(true);
        expect(configured.value.OM_OWNER_TOKEN).toBeUndefined();
        expect(JSON.stringify(fixture.events)).not.toContain(owner.value.token);
        expect(await result.value.stop({})).toEqual({ ok: true, value: undefined });
        expect(await result.value.stop({})).toEqual({ ok: true, value: undefined });
        expect(native.open).toBe(false);
        await expect(fetch(origin + '/health')).rejects.toThrow();
    } finally { await fixture.close(); }
});

it('restarts without migration drift or owner/workspace changes; isolated roots reject each other', async () => {
    const fixture = await createFixture({});
    try {
        const first = await fixture.start({});
        if (!first.ok) throw new Error(first.error.message);
        const credentials = await readLocalOwner({ fs, stateRoot: fixture.stateRoot });
        if (!credentials.ok) throw new Error(credentials.error.message);
        await lockWithoutCredentials({ origin: new URL(first.value.studioUrl).origin });
        await first.value.stop({});
        const restarted = await fixture.start({});
        if (!restarted.ok) throw new Error(restarted.error.message);
        expect(new URL(restarted.value.studioUrl).origin).toBe(new URL(first.value.studioUrl).origin);
        expect(await readLocalOwner({ fs, stateRoot: fixture.stateRoot })).toEqual(credentials);
        expect(fixture.handles[1].prepare('SELECT * FROM workspace').all()).toEqual([{ owner_id: credentials.value.ownerId, workspace_id: credentials.value.workspaceId }]);
        expect(fixture.handles[1].prepare('SELECT COUNT(*) AS count FROM om_schema_migrations').get()).toEqual({ count: migrationManifest.length });
        const otherRoot = join(fixture.directory, 'other-state');
        const other = await fixture.start({ env: { OM_STATE_ROOT: otherRoot } });
        if (!other.ok) throw new Error(other.error.message);
        await lockWithoutCredentials({ origin: new URL(other.value.studioUrl).origin });
        const otherCredentials = await readLocalOwner({ fs, stateRoot: otherRoot });
        if (!otherCredentials.ok) throw new Error(otherCredentials.error.message);
        expect(otherCredentials.value.token).not.toBe(credentials.value.token);
        expect(otherCredentials.value.workspaceId).not.toBe(credentials.value.workspaceId);
        const firstBootstrap = await fetch(restarted.value.studioUrl, { redirect: 'manual' });
        const otherBootstrap = await fetch(other.value.studioUrl, { redirect: 'manual' });
        const firstCookie = firstBootstrap.headers.get('set-cookie')?.split(';')[0];
        const otherCookie = otherBootstrap.headers.get('set-cookie')?.split(';')[0];
        expect(firstCookie).toBeTruthy();
        expect(otherCookie).toBeTruthy();
        expect(firstCookie?.split('=')[0]).not.toBe(otherCookie?.split('=')[0]);
        const sharedBrowserCookies = `${firstCookie}; ${otherCookie}`;
        expect((await fetch(new URL('/api/status', restarted.value.studioUrl), { headers: { cookie: sharedBrowserCookies } })).status).toBe(200);
        expect((await fetch(new URL('/api/status', other.value.studioUrl), { headers: { cookie: sharedBrowserCookies } })).status).toBe(200);
        const wrongOwner = await fetch(new URL('/api/status', other.value.studioUrl), { headers: { authorization: 'Bearer ' + credentials.value.token } });
        expect(wrongOwner.status).toBe(401);
        expect(fixture.handles[2].prepare('SELECT * FROM workspace').all()).toEqual([{ owner_id: otherCredentials.value.ownerId, workspace_id: otherCredentials.value.workspaceId }]);
    } finally { await fixture.close(); }
});

it('rejects bad configuration, unavailable assets and failed migrations without readiness or leaked handles', async () => {
    const fixture = await createFixture({});
    try {
        for (const env of [{ OM_MODE: 'production' }, { OM_HOST: '0.0.0.0' }, { OM_STATE_ROOT: 'relative' }, { OM_PORT: '65536' }]) {
            expect((await fixture.start({ env })).ok).toBe(false);
        }
        expect(fixture.handles).toHaveLength(0);
        expect((await fixture.start({ io: { studioRoot: join(fixture.directory, 'missing') } })).ok).toBe(false);
        expect(fixture.handles).toHaveLength(0);
        expect(fixture.events).toContainEqual(expect.objectContaining({ operation: 'server.boot', outcome: 'failed', vendorMessage: 'studio assets' }));
        const brokenRoot = join(fixture.directory, 'broken-project');
        for (const entry of migrationManifest) {
            const destination = join(brokenRoot, entry.path);
            await fs.mkdir(join(destination, '..'), { recursive: true });
            await fs.writeFile(destination, entry.version === 16 ? 'BROKEN SQL;' : await fs.readFile(join(fixture.io.projectRoot, entry.path)));
        }
        const broken = await fixture.start({ io: { projectRoot: brokenRoot } });
        expect(broken.ok).toBe(false);
        expect(fixture.ready).toHaveLength(0);
        expect(fixture.handles[0].open).toBe(false);
        const probe = new Database(join(fixture.stateRoot, 'om.sqlite'));
        try { expect(probe.prepare("SELECT name FROM sqlite_master WHERE name='workspace'").all()).toEqual([]); }
        finally { probe.close(); }
    } finally { await fixture.close(); }
});

it('starts the three-minute sign-in window at readiness after slow boot', async () => {
    const fixture = await createFixture({});
    try {
        const result = await fixture.start({ io: { catalogEvidence: async () => { fixture.advance({ milliseconds: 80000 }); } } });
        if (!result.ok) throw new Error(result.error.message);
        fixture.advance({ milliseconds: 179999 });
        expect((await fetch(result.value.studioUrl, { redirect: 'manual' })).status).toBe(303);
        expect((await fetch(result.value.studioUrl, { redirect: 'manual' })).status).toBe(401);
        await result.value.stop({});
        const unused = await fixture.start({});
        if (!unused.ok) throw new Error(unused.error.message);
        fixture.advance({ milliseconds: 180000 });
        expect((await fetch(unused.value.studioUrl, { redirect: 'manual' })).status).toBe(401);
    } finally { await fixture.close(); }
});

it('shows sign-in recovery in a second browser without issuing an owner cookie', async () => {
    const fixture = await createFixture({});
    try {
        const result = await fixture.start({});
        if (!result.ok) throw new Error(result.error.message);
        const { studioUrl } = result.value;
        const origin = new URL(studioUrl).origin;
        const navigation = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };
        await lockWithoutCredentials({ origin });
        const first = await fetch(studioUrl, { headers: navigation, redirect: 'manual' });
        expect(first.status).toBe(303);
        const cookie = first.headers.get('set-cookie')!.split(';')[0];

        const sessionUrl = origin + '/api/safety/approval-session';
        expect(await (await fetch(sessionUrl)).json()).toEqual({ ok: true, value: { signedIn: false } });
        expect(await (await fetch(sessionUrl, { headers: { cookie } })).json()).toEqual({ ok: true, value: { signedIn: true } });
        expect((await fetch(origin + '/signin', { headers: { ...navigation, cookie }, redirect: 'manual' })).status).toBe(303);
        for (const url of [studioUrl, origin + '/', origin + '/signin']) {
            const recovery = await fetch(url, { headers: navigation, redirect: 'manual' });
            expect(recovery.status).toBe(401);
            expect(recovery.headers.get('content-type')).toContain('text/html');
            expect(recovery.headers.get('cache-control')).toBe('no-store');
            expect(recovery.headers.get('set-cookie')).toBeNull();
            const body = await recovery.text();
            expect(body).toContain('Get a new sign-in link');
            expect(body).toContain('press <kbd>Enter</kbd>');
            expect(body).toContain('run the same start command again.');
            expect(body).not.toContain('desktop:dev');
            expect(body).toContain('var(--jini-text)');
            expect(body).not.toContain(new URL(studioUrl).searchParams.get('token'));
        }

        const api = await fetch(origin + '/api/status', { headers: navigation });
        expect(api.status).toBe(401);
        expect(await api.json()).toMatchObject({ error: { code: 'unauthenticated' } });
        const authenticated = await fetch(origin + '/', { headers: { ...navigation, cookie } });
        expect(await authenticated.text()).toContain('OM fixture studio');
    } finally { await fixture.close(); }
});

it('authenticates before body reads, enforces Host/Origin and expiry, and leaves local effects unavailable', async () => {
    const fixture = await createFixture({});
    try {
        const result = await fixture.start({});
        if (!result.ok) throw new Error(result.error.message);
        const origin = new URL(result.value.studioUrl).origin;
        const { cookie, authorization } = await lockLocalAccess({ studioUrl: result.value.studioUrl });
        const malformed = await fetch(origin + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not json' });
        expect(malformed.status).toBe(401);
        expect((await malformed.json()).error.code).toBe('unauthenticated');
        expect(await statusWithHost({ url: origin + '/health', host: 'evil.example' })).toBe(403);
        expect((await fetch(origin + '/api/runs', { method: 'POST', headers: { cookie, origin: 'https://evil.example' }, body: 'bad' })).status).toBe(403);
        expect((await fetch(origin + '/api/runs', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: 'bad' })).status).toBe(403);
        expect((await fetch(origin + '/api/status', { headers: { cookie, authorization: 'Basic invalid' } })).status).toBe(401);
        const effect = await fetch(origin + '/api/runs', { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: 'bad' });
        expect(effect.status).toBe(400);
        expect((await effect.json()).error.code).toBe('invalid_input');
        fixture.advance({ milliseconds: 60000 });
        expect((await fetch(result.value.studioUrl, { redirect: 'manual' })).status).toBe(401);
        expect((await fetch(origin + '/api/status', { headers: { cookie } })).status).toBe(200);
        expect((await fetch(origin + '/api/status', { headers: { cookie: cookie + '; ' + cookie } })).status).toBe(401);
    } finally { await fixture.close(); }
});

it('does not read static traversal, sensitive files or symlinks outside built studio', async () => {
    const fixture = await createFixture({});
    try {
        await fs.writeFile(join(fixture.directory, 'outside.js'), 'private fixture data');
        await fs.symlink(join(fixture.directory, 'outside.js'), join(fixture.studioRoot, 'assets', 'escape.js'));
        for (const path of ['/assets/%2e%2e/%2e%2e/outside.js', '/assets/escape.js', '/owner.json', '/assets/%00.js', '/assets/%5c..%5coutside.js']) {
            const response = await serveStudioAsset({ request: { method: 'GET', path }, fs, studioRoot: fixture.studioRoot });
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(JSON.stringify(response.body)).not.toContain('private fixture data');
        }
    } finally { await fixture.close(); }
});

// Root: OM never set a cache header, so the transport's no-store default applied to every built file.
it('lets the browser keep content-hashed files and nothing else', async () => {
    const fixture = await createFixture({});
    try {
        for (const name of ['index-BLUvuZdU.js', 'Allura-Regular-DYozU5_8.ttf']) await fs.writeFile(join(fixture.studioRoot, 'assets', name), 'fixture');
        const started = await fixture.start({});
        if (!started.ok) throw new Error(started.error.message);
        const { origin } = new URL(started.value.studioUrl);
        const bootstrap = await fetch(started.value.studioUrl, { redirect: 'manual' });
        const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0] ?? '';
        const caching = async ({ path }: { path: string }) => {
            const response = await fetch(origin + path, { headers: { cookie } });
            return { status: response.status, cache: response.headers.get('cache-control') };
        };
        const kept = { status: 200, cache: 'private, max-age=31536000, immutable' };
        expect(await caching({ path: '/assets/index-BLUvuZdU.js' })).toEqual(kept);
        expect(await caching({ path: '/assets/Allura-Regular-DYozU5_8.ttf' })).toEqual(kept);
        expect(await caching({ path: '/assets/app.js' })).toEqual({ status: 200, cache: 'no-store' });
        expect(await caching({ path: '/' })).toEqual({ status: 200, cache: 'no-store' });
        expect(await caching({ path: '/assets/index-MissingX.js' })).toEqual({ status: 404, cache: 'no-store' });
    } finally { await fixture.close(); }
});

// Root: nothing in OM or the transport compressed a reply, so every first opening moved the whole app at full size (bug 8485).
it('sends the compressed copy of a hashed file only to a browser that takes it', async () => {
    const fixture = await createFixture({});
    try {
        const studioRoot = await fs.realpath(fixture.studioRoot);
        const assets = join(studioRoot, 'assets');
        for (const name of ['index-BLUvuZdU.js', 'alone-BLUvuZdU.js', 'app.js']) await fs.writeFile(join(assets, name), 'full');
        for (const name of ['index-BLUvuZdU.js.br', 'app.js.br']) await fs.writeFile(join(assets, name), 'packed');
        const get = async ({ name, accept }: { name: string; accept?: string }) => {
            const response = await serveStudioAsset({ request: { method: 'GET', path: '/assets/' + name, headers: { 'accept-encoding': accept } }, fs, studioRoot });
            return [response.status, String(response.body), response.contentType, response.headers?.['content-encoding']];
        };
        const script = 'text/javascript; charset=utf-8';
        expect(await get({ name: 'index-BLUvuZdU.js', accept: 'gzip, deflate, br, zstd' })).toEqual([200, 'packed', script, 'br']);
        for (const accept of [undefined, 'gzip', 'gzip, br;q=0']) expect(await get({ name: 'index-BLUvuZdU.js', accept })).toEqual([200, 'full', script, undefined]);
        expect(await get({ name: 'alone-BLUvuZdU.js', accept: 'br' })).toEqual([200, 'full', script, undefined]);
        expect(await get({ name: 'app.js', accept: 'br' })).toEqual([200, 'full', script, undefined]);
        expect((await get({ name: 'index-BLUvuZdU.js.br', accept: 'br' }))[0]).toBe(404);
    } finally { await fixture.close(); }
});

// Root: the single-page fallback decided by file extension only (bug 8036).
it('opens a page address containing a dot and never serves the page for bare /api', async () => {
    const fixture = await createFixture({});
    try {
        const studioRoot = await fs.realpath(fixture.studioRoot);
        const get = ({ path }: { path: string }) => serveStudioAsset({ request: { method: 'GET', path, headers: { accept: 'text/html,*/*' } }, fs, studioRoot });
        expect((await get({ path: '/campaigns/spring.sale' })).status).toBe(200);
        expect((await get({ path: '/api' })).status).toBe(404);
        expect((await get({ path: '/assets/missing.js' })).status).toBe(404);
    } finally { await fixture.close(); }
});

it('workspace transaction adapter joins supplied sessions, rolls back denials and reports overlapping work as busy', async () => {
    const fixture = await createFixture({});
    const native = new Database(':memory:');
    try {
        const database = bindServerDatabase({ native, observer: fixture.observer, context: {
            scope: { ownerId: 'fixture-owner', workspaceId: randomUUID() }, principal: { kind: 'owner', ownerId: 'fixture-owner' }, correlationId: 'test-correlation', traceId: 'test-trace',
        } });
        native.exec('CREATE TABLE probe (value INTEGER)');
        const denied = await database.workspace.transaction({ work: async ({ session }) => {
            await session.query({ text: 'INSERT INTO probe VALUES ($1)', values: [1] });
            return { ok: false as const, error: { code: 'conflict' as const, message: 'fixture rejection', retryable: false } };
        } });
        expect(denied.ok).toBe(false);
        expect(native.prepare('SELECT * FROM probe').all()).toEqual([]);
        await database.unit.transaction({ work: async ({ session }) => {
            await session.transaction({ work: async ({ session: joined }) => {
                expect(joined).toBe(session);
                await joined.query({ text: 'INSERT INTO probe VALUES ($1)', values: [2] });
            } });
            await expect(database.workspace.query({ text: 'SELECT * FROM probe' })).rejects.toMatchObject({ code: 'connection_busy' });
        } });
        expect(native.prepare('SELECT * FROM probe').all()).toEqual([{ value: 2 }]);
    } finally { native.close(); await fixture.close(); }
});

it('CLI requires a token for remote origins and boot rejects non-private owner identity', async () => {
    const fixture = await createFixture({});
    try {
        const result = await fixture.start({});
        if (!result.ok) throw new Error(result.error.message);
        const remote = await loadCliEnvironment({ env: { OM_STATE_ROOT: fixture.stateRoot, OM_SERVER_URL: 'https://example.test' }, fs, home: fixture.directory });
        expect(remote).toMatchObject({ ok: false, error: { code: 'unauthenticated' } });
        await fs.chmod(join(fixture.stateRoot, 'owner.json'), 0o644);
        expect((await loadCliEnvironment({ env: { OM_STATE_ROOT: fixture.stateRoot }, fs, home: fixture.directory })).ok).toBe(true);
        const before = fixture.ready.length;
        expect((await fixture.start({})).ok).toBe(false);
        expect(fixture.ready).toHaveLength(before);
    } finally { await fixture.close(); }
});

it('bind/readiness failures close SQLite and never publish another readiness line', async () => {
    const fixture = await createFixture({});
    try {
        const first = await fixture.start({});
        if (!first.ok) throw new Error(first.error.message);
        const port = new URL(first.value.studioUrl).port;
        const occupied = await fixture.start({ env: { OM_PORT: port, OM_STATE_ROOT: join(fixture.directory, 'occupied') } });
        expect(occupied.ok).toBe(false);
        expect(fixture.handles[1].open).toBe(false);
        expect(fixture.ready).toHaveLength(1);
        const failedReady = await fixture.start({ env: { OM_STATE_ROOT: join(fixture.directory, 'failed-ready') }, io: { ready() { throw new Error('Injected stdout failure'); } } });
        expect(failedReady.ok).toBe(false);
        expect(fixture.handles[2].open).toBe(false);
        // Only the running server's timing database stays open: one connection for each of its two trace providers,
        // which both open at start to record the launch.
        expect(fixture.sidecars.filter(handle => handle.open)).toHaveLength(2);
        expect(fixture.ready).toHaveLength(1);
        expect((await fetch(new URL('/health', first.value.studioUrl))).status).toBe(200);
    } finally { await fixture.close(); }
});

it('falls back to a new ephemeral port when the remembered loopback port is occupied', async () => {
    const fixture = await createFixture({});
    try {
        const first = await fixture.start({});
        if (!first.ok) throw new Error(first.error.message);
        const serverUrl = new URL(first.value.studioUrl).origin;
        const stateRoot = join(fixture.directory, 'other-endpoint');
        await fs.mkdir(stateRoot, { mode: 0o700 });
        await writeLocalEndpoint({ fs, stateRoot, serverUrl });
        const second = await fixture.start({ env: { OM_STATE_ROOT: stateRoot } });
        if (!second.ok) throw new Error(second.error.message);
        expect(new URL(second.value.studioUrl).origin).not.toBe(serverUrl);
        expect((await fetch(new URL('/health', second.value.studioUrl))).status).toBe(200);
    } finally { await fixture.close(); }
});

it('bounded lazy JSON transport validates bodies only when the authenticated handler asks', async () => {
    const fixture = await createFixture({});
    let reads = 0;
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, effects: fixture.io, ids: fixture.ids, observer: fixture.observer });
    try {
        const started = await listener.start({ handle: async request => {
            if (request.authorization !== 'Bearer fixture') return { status: 401, body: { ok: false } };
            reads++;
            const body = await request.readBody?.({});
            return { status: body?.ok ? 200 : 400, body };
        } });
        expect(started.ok).toBe(true);
        const origin = listener.origin({});
        if (!origin) throw new Error('Listener not bound');
        const endpoint = origin + '/fixture';
        expect((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'invalid' })).status).toBe(401);
        expect(reads).toBe(0);
        const headers = { authorization: 'Bearer fixture', 'content-type': 'application/json' };
        const valid = await fetch(endpoint, { method: 'POST', headers: { ...headers, 'x-request-id': 'body-fixture-request' }, body: '{"fixture":true}' });
        expect(valid.headers.get('x-request-id')).toBe('body-fixture-request');
        expect(await valid.json()).toEqual({ ok: true, value: { fixture: true } });
        const malformed = await fetch(endpoint, { method: 'POST', headers, body: 'invalid' });
        expect((await malformed.json()).error.code).toBe('invalid_input');
        const oversized = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ value: 'x'.repeat(131072) }) });
        expect((await oversized.json()).error.code).toBe('limit_exceeded');
        expect((await fetch(endpoint + '?x=1&x=2', { headers })).status).toBe(400);
    } finally { await listener.stop({}); await fixture.close(); }
});

it('returns retryable HTTP overload while 64 requests hold application slots', async () => {
    const fixture = await createFixture({});
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, effects: fixture.io, ids: fixture.ids, observer: fixture.observer });
    const admitted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let requests = 0;
    let held: Promise<Response[]> | undefined;
    try {
        expect((await listener.start({ handle: async () => {
            if (++requests === 64) admitted.resolve();
            await release.promise;
            return { status: 200, body: { ok: true } };
        } })).ok).toBe(true);
        const target = listener.origin({}) + '/fixture';
        held = Promise.all(Array.from({ length: 64 }, () => fetch(target)));
        const signal = AbortSignal.timeout(3000);
        await Promise.race([admitted.promise, held, new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))]);
        const rejected = await fetch(target);
        expect(rejected.status).toBe(503);
        expect(rejected.headers.get('retry-after')).toBe('1');
        expect(await rejected.json()).toMatchObject({ ok: false, error: { code: 'limit_exceeded', retryable: true } });
        expect(requests).toBe(64);
        release.resolve();
        expect((await held).every(response => response.status === 200)).toBe(true);
        expect((await fetch(target)).status).toBe(200);
    } finally {
        release.resolve();
        await Promise.allSettled(held ? [held] : []);
        await listener.stop({});
        await fixture.close();
    }
});

/** fetch() forbids overriding Host, so spoofed-Host checks use node:http directly. */
function statusWithHost(required: { url: string; host: string }): Promise<number | undefined> {
    return new Promise((resolve, reject) => {
        const request = httpRequest(required.url, { headers: { host: required.host } }, response => { response.resume(); resolve(response.statusCode); });
        request.on('error', reject);
        request.end();
    });
}

it.each(['allow', 'cancel'] as const)('requires one exact owner HTTP paused deployment card before vendor writes (owner chooses %s)', async choice => {
    const f = await createFixture({});
    const vendor = vi.fn<typeof fetch>(async () => Response.json({ id: 'fixture-campaign' }));
    const plan = { label: 'fixture-plan', mediaId: 'fixture-creative' };
    const review = { state: 'paused', dailyBudget: { currency: 'USD', minorUnits: 100 },
        window: { start: 100000, end: 200000 }, geography: 'US' };
    const receipt = { status: 'acknowledged', state: 'paused', entityIds: ['fixture-campaign'], references: { campaign: 'fixture-campaign' } };
    try {
        const booted = await f.start({ io: { agentPlugins: { ...f.io.agentPlugins!, fetch: vendor,
            async loadModule() { return {
                campaignDeploymentPlanSchema: z.strictObject({ label: z.literal(plan.label), mediaId: z.literal(plan.mediaId) }),
                async translateCampaign(input: { dependencies: CampaignDeploymentRequired['dependencies'] }) {
                    await input.dependencies.fetch('https://fixture.invalid/readiness', { method: 'GET' });
                    return { ok: true, value: plan, review };
                },
                async deployCampaignPaused(input: CampaignDeploymentRequired) {
                    for (const step of ['media', 'campaign', 'ad-set', 'ad'])
                        await input.dependencies.fetch('https://fixture.invalid/' + step, { method: 'POST' });
                    return { ok: true, value: receipt };
                },
                readCampaignDeployment: () => ({ ok: true, value: receipt }),
            }; },
        } } });
        if (!booted.ok) throw new Error(booted.error.message);
        const origin = new URL(booted.value.studioUrl).origin;
        const local = await readLocalOwner({ fs, stateRoot: f.stateRoot });
        if (!local.ok) throw new Error(local.error.message);
        const { ownerId, workspaceId } = local.value;
        const context: CallContext = { scope: { ownerId, workspaceId }, principal: { kind: 'owner', ownerId }, correlationId: 'fixture', traceId: 'fixture' };
        const headers = await approvalHeaders({ studioUrl: booted.value.studioUrl });
        const native = f.handles[0];
        const descriptor = await (await fetch(origin + '/api/tools/describe/om_campaign_deploy_paused', { headers })).json();
        expect(descriptor).toMatchObject({ ok: true, value: { name: 'om_campaign_deploy_paused', effects: ['write'],
            description: expect.stringMatching(/explicitly asks.*“Save it paused” means save locally, not send.*leaves ads off and incurs no ad spend.*separate exact approval/) } });
        expect((await fetch(origin + '/api/addons/v1/set-enabled', { method: 'POST', headers,
            body: JSON.stringify({ kind: 'agent-plugin', id: 'meta-ads', enabled: true }) })).status).toBe(200);
        native.prepare('INSERT INTO workspace_connection_scope (owner_id,workspace_id,connection_id) VALUES (?,?,?)').run(ownerId, workspaceId, 'fixture-connection');
        native.prepare('INSERT INTO workspace_account_binding (id,owner_id,workspace_id,connection_id,external_account_id,plugin_id) VALUES (?,?,?,?,?,?)')
            .run('fixture-binding', ownerId, workspaceId, 'fixture-connection', '123', 'meta-ads');
        const { workspace } = bindServerDatabase({ native, observer: f.observer, context });
        const saved = await createSqlCampaignRepo({ db: workspace }).saveNeutral({ context, campaign: {
            schemaVersion: 2, operationId: 'fixture-draft', name: 'Fixture campaign', objective: 'traffic',
            schedule: { window: review.window, timezone: 'UTC' },
            audience: { countries: ['US'] }, ads: [{ creativeId: 'fixture-creative', destinationUrl: 'https://fixture.invalid/landing' }],
            creativeDigest: 'a'.repeat(64), targets: [{ pluginId: 'meta-ads', connectionId: 'fixture-connection', accountId: '123',
                dailyBudget: review.dailyBudget, expectedExposure: review.dailyBudget }],
        } });
        if (!saved.ok) throw new Error(saved.error.message);
        const operationId = 'grouped-deploy';
        const deployed = await (await fetch(origin + '/api/tools/call', { method: 'POST', headers, body: JSON.stringify({
            name: 'om_campaign_deploy_paused', operationId, input: { campaignId: saved.value.campaignId },
        }) })).json();
        expect(vendor).not.toHaveBeenCalled();
        expect(deployed).toMatchObject({ ok: true, value: { status: 'pending', operationId, cardId: expect.any(String) } });
        const { cardId } = deployed.value;
        const cardUrl = origin + '/api/safety/approvals/' + cardId;
        const { value: card } = await (await fetch(cardUrl, { headers })).json();
        expect(card).toMatchObject({ cardId, operationId, classification: 'write', arguments: {
            tool: 'om_campaign_deploy_paused',
            review: expect.stringMatching(/campaign and its images to the listed ad accounts.*stays paused or in draft.*No spend.*separate approval/),
            campaign: { name: 'Fixture campaign',
                targets: [{ accountId: '123', connectionId: 'fixture-connection' }], ads: [{ creativeId: plan.mediaId }],
                creativeDigest: 'a'.repeat(64) },
        } });
        expect([...card.allowedChoices].sort()).toEqual(['allow', 'cancel']);
        expect(native.prepare('SELECT card_id FROM safety_confirmations').all()).toEqual([{ card_id: cardId }]);
        expect(await fetch(cardUrl + '/answer', { method: 'POST', headers,
            body: JSON.stringify({ cardId, operationId, argumentsDigest: card.argumentsDigest, choice }),
        })).toMatchObject({ status: 200 });
        const expected = choice === 'allow'
            ? { status: 'completed', output: { status: 'submitted', operationId } } : { status: 'cancelled' };
        // The approval answers immediately while the real vendor lane paces the fixture requests.
        await expect.poll(async () => (await fetch(origin + '/api/tools/operations/' + operationId, { headers })).json(), { timeout: 15_000 })
            .toMatchObject({ ok: true, value: expected });
        expect(vendor.mock.calls.map(([url]) => new URL(String(url)).pathname))
            .toEqual(choice === 'allow' ? ['/readiness', '/media', '/campaign', '/ad-set', '/ad'] : []);
        expect(native.prepare('SELECT card_id FROM safety_confirmations').all()).toEqual([{ card_id: cardId }]);
        expect(await (await fetch(cardUrl, { headers })).json()).toMatchObject({
            ok: true, value: { cardId, decision: choice === 'allow' ? 'approved' : 'denied' },
        });
        if (choice === 'cancel')
            expect(native.prepare("SELECT json_extract(record_json,'$.cancelledDeployment') AS operationId FROM campaign WHERE campaign_id=?").get(saved.value.campaignId))
                .toEqual({ operationId });
        const direct = await fetch(origin + '/api/tools/call', { method: 'POST', headers, body: JSON.stringify({
            name: 'vendor_meta_ads_campaign_deploy_paused', operationId: 'direct-deploy',
            input: { operationId: 'direct-deploy', connectionId: 'fixture-connection', accountId: '123', arguments: { plan } },
        }) });
        expect(await direct.json()).toMatchObject({ ok: true, value: { status: 'pending', operationId: 'direct-deploy', cardId: expect.any(String) } });
        expect(vendor).toHaveBeenCalledTimes(choice === 'allow' ? 5 : 0);
    } finally { await f.close(); }
});

it.each(['google-ads', 'meta-ads'])('authenticates %s management and enforces enabled state on the exact OAuth callback', async pluginId => {
    const f = await createFixture({});
    try {
        const scopes = oauthMetadataSchema.parse(JSON.parse(await fs.readFile(join(f.io.projectRoot,
            'content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/oauth.json'), 'utf8'))).provider.defaultScopes;
        const fetchFn = vi.fn<OAuthHttpPorts['fetchFn']>(async (_request, init) => {
            expect(init?.method).toBe('POST');
            return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'Bearer', expires_in: 3600 });
        });
        const pluginExchangeGet = vi.fn<OAuthHttpPorts['fetchFn']>(async (_request, init) => {
            expect(init?.method).toBe('GET');
            if (pluginExchangeGet.mock.calls.length === 3) return Response.json({ data: { app_id: 'fixture-client', type: 'USER', is_valid: true, expires_at: 3601, data_access_expires_at: 3601, scopes } });
            return Response.json({ access_token: 'fixture-access', token_type: 'Bearer', expires_in: 3600 });
        });
        const result = await f.start({ io: { oauth: { guard: createOAuthUrlGuard({ assertAllowed() {} }, { allowLoopbackHttp: true }), fetchFn, pluginExchangeGet } } });
        if (!result.ok) throw new Error(result.error.message);
        const origin = new URL(result.value.studioUrl).origin;
        const { authorization } = await lockLocalAccess({ studioUrl: result.value.studioUrl });
        const headers = { authorization, 'content-type': 'application/json', 'idempotency-key': 'oauth-start' };
        // Custom exchanges require an enabled plugin with its installed backend.
        if (pluginId === 'meta-ads') expect((await fetch(origin + '/api/addons/v1/set-enabled', {
            method: 'POST', headers, body: JSON.stringify({ kind: 'agent-plugin', id: pluginId, enabled: true }),
        })).status).toBe(200);
        const clientPath = '/api/addons/v1/integrations/oauth/client';
        expect((await fetch(origin + clientPath, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
        expect((await fetch(origin + clientPath, { method: 'POST', headers, body: JSON.stringify({ pluginId, client: { clientId: 'fixture-client', clientSecret: 'fixture-secret', ...(pluginId === 'meta-ads' ? { configId: '999' } : {}) } }) })).status).toBe(200);
        for (const suffix of ['start', 'callback']) expect((await fetch(origin + '/api/addons/v1/integrations/oauth/' + suffix,
            { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
        expect((await fetch(origin + '/api/addons/v1/integrations/oauth/status?transactionId=unknown')).status).toBe(401);
        expect((await fetch(origin + oauthCallbackPath + '/extra')).status).toBe(401);
        const operation = await (await fetch(origin + '/api/addons/v1/integrations/oauth/start', { method: 'POST', headers, body: JSON.stringify({ pluginId }) })).json();
        expect(operation).toMatchObject({ ok: true, value: { status: 'completed', output: { transactionId: expect.any(String) } } });
        expect(fetchFn).not.toHaveBeenCalled();
        expect(pluginExchangeGet).not.toHaveBeenCalled();
        const query = new URLSearchParams({ state: new URL(operation.value.output.authorizationUrl).searchParams.get('state')!, code: 'fixture-code' });
        expect((await fetch(origin + oauthCallbackPath + '?' + query + '&code=duplicate')).status).toBe(400);
        const callback = await fetch(origin + oauthCallbackPath + '?' + query);
        expect(callback.status, `OAuth exchange requests: POST=${fetchFn.mock.calls.length}, GET=${pluginExchangeGet.mock.calls.length}`).toBe(200);
        expect(callback.headers.get('referrer-policy')).toBe('no-referrer');
        expect(callback.headers.get('cache-control')).toBe('no-store');
        expect(await callback.text()).not.toMatch(/fixture-code|fixture-access|fixture-refresh/);
        expect((await fetch(origin + oauthCallbackPath + '?' + query)).status).toBe(400);
        // Meta exchanges the short token, extends it, then verifies the actual grant.
        expect(fetchFn).toHaveBeenCalledTimes(pluginId === 'meta-ads' ? 0 : 1);
        expect(pluginExchangeGet).toHaveBeenCalledTimes(pluginId === 'meta-ads' ? 3 : 0);
        const status = await (await fetch(origin + '/api/addons/v1/integrations/oauth/status?transactionId=' + operation.value.output.transactionId, { headers })).json();
        expect(status).toMatchObject({ value: { status: 'complete', connection: { status: 'saved' } } });
        expect(JSON.stringify(f.events)).not.toMatch(/fixture-code|fixture-access|fixture-refresh|fixture-secret/);
        await result.value.stop({});
        const restarted = await f.start({});
        if (!restarted.ok) throw new Error(restarted.error.message);
        const restartedOrigin = new URL(restarted.value.studioUrl).origin;
        const bootstrap = await fetch(restarted.value.studioUrl, { redirect: 'manual' });
        const restartHeaders = { cookie: bootstrap.headers.get('set-cookie')?.split(';')[0] ?? '' };
        expect(await (await fetch(restartedOrigin + '/api/addons/v1/integrations/oauth/status?pluginId=' + pluginId, { headers: restartHeaders })).json()).toMatchObject({ ok: true, value: { configured: true, clientId: 'fixture-client' } });
        expect((await fetch(restartedOrigin + '/api/addons/v1/integrations', { headers: restartHeaders })).status).toBe(200);
        expect((await fetch(restartedOrigin + oauthCallbackPath + '?' + query)).status).toBe(400);
    } finally { await f.close(); }
});


it('registers owner mail settings behind bearer and cookie Origin authentication', async () => {
    const f = await createFixture({});
    try {
        const booted = await f.start({});
        if (!booted.ok) throw new Error(booted.error.message);
        const origin = new URL(booted.value.studioUrl).origin;
        const { authorization, cookie } = await lockLocalAccess({ studioUrl: booted.value.studioUrl });
        const path = origin + '/api/addons/v1/provider-settings/mail';
        expect((await fetch(path)).status).toBe(401);
        const headers = { authorization, 'content-type': 'application/json' };
        const read = await fetch(path, { headers });
        expect(read.status).toBe(200);
        expect(await read.json()).toMatchObject({ ok: true, value: { selected: null } });
        const saved = await fetch(path, { method: 'POST', headers, body: JSON.stringify({ selected: null }) });
        expect(saved.status).toBe(200);
        expect(await saved.json()).toEqual({ ok: true, value: { selected: null } });
        expect((await fetch(path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
        for (const method of ['GET', 'POST']) {
            expect((await fetch(origin + '/api/addons/v1/integrations/developer-token', { method, headers })).status).toBe(404);
        }
    } finally { await f.close(); }
});

it('rejects invalid owner email before acquiring resources without echoing its value', async () => {
    const f = await createFixture({}); let acquired = false;
    try {
        const result = await f.start({ env: { OM_OWNER_EMAIL: 'not-an-email' }, io: {
            fs: { ...f.io.fs, async mkdir() { acquired = true; throw new Error('Unexpected filesystem acquisition'); } },
            openSqlite() { acquired = true; throw new Error('Unexpected database acquisition'); },
        } });
        expect(result).toEqual({ ok: false, error: { code: 'invalid_input', message: 'Invalid OM_OWNER_EMAIL', retryable: false } });
        expect(JSON.stringify(result)).not.toContain('not-an-email');
        expect(acquired).toBe(false);
        expect(f.ready).toEqual([]);
    } finally { await f.close(); }
});


it('keeps provider settings unavailable without add-on effects', async () => {
    const f = await createFixture({});
    try {
        const booted = await f.start({ io: { addonEffects: undefined } });
        if (!booted.ok) throw new Error(booted.error.message);
        const local = await readLocalOwner({ fs, stateRoot: f.stateRoot });
        if (!local.ok) throw new Error(local.error.message);
        const response = await fetch(new URL(booted.value.studioUrl).origin + '/api/addons/v1/provider-settings/mail', {
            headers: { authorization: 'Bearer ' + local.value.token },
        });
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    } finally { await f.close(); }
});

const localAccessPath = '/api/settings/local-access';

async function startLocalAccessFixture() {
    const fixture = await createFixture({});
    const { runtime } = createNodeAgentEffects({ stateRoot: fixture.stateRoot, projectRoot: fixture.io.projectRoot, ids: fixture.ids });
    const io: Partial<ServerBootIo> = { addonEffects: undefined, agentEffects: {
        runtime: { ...runtime, async fetch() { return Response.json({ ok: true, value: { protocolVersion: 1, ready: true, runtime: 'available' } }); } },
        async launch() { return { ok: true, value: { origin: 'http://127.0.0.1:1', pid: 1, async stop() { return { ok: true, value: undefined }; } } }; },
    } };
    const booted = await fixture.start({ io });
    if (!booted.ok) { await fixture.close(); throw new Error(booted.error.message); }
    return { fixture, io, server: booted.value, origin: new URL(booted.value.studioUrl).origin };
}

function localAccessRequest({ origin, path = localAccessPath, headers, body }: {
    origin: string; path?: string; headers?: import('node:http').OutgoingHttpHeaders; body?: string;
}) {
    return new Promise<{ status: number | undefined; headers: import('node:http').IncomingHttpHeaders; body: string }>((resolve, reject) => {
        const request = httpRequest(origin + path, { method: body === undefined ? 'GET' : 'POST', headers }, response => {
            response.setEncoding('utf8');
            let text = '';
            response.on('data', chunk => { text += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: text }));
            response.on('error', reject);
        });
        request.on('upgrade', (_response, socket) => { socket.destroy(); reject(new Error('Unexpected WebSocket upgrade')); });
        request.on('error', reject);
        request.end(body);
    });
}

async function lockWithoutCredentials({ origin }: { origin: string }) {
    const result = await localAccessRequest({ origin, headers: { origin, 'content-type': 'application/json' }, body: '{"localAccess":"locked"}' });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ ok: true, value: { localAccess: 'locked' } });
    expect(result.headers['set-cookie']).toBeUndefined();
}

async function approvalHeaders({ studioUrl }: { studioUrl: string }) {
    const bootstrap = await fetch(studioUrl, { redirect: 'manual' });
    const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error('Missing Studio bootstrap cookie');
    return { cookie, origin: new URL(studioUrl).origin, 'content-type': 'application/json' };
}

async function lockLocalAccess({ studioUrl }: { studioUrl: string }) {
    const origin = new URL(studioUrl).origin;
    const bootstrap = await fetch(studioUrl, { redirect: 'manual' });
    const studioCookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
    if (!studioCookie) throw new Error('Missing Studio bootstrap cookie');
    const result = await localAccessRequest({ origin, headers: { cookie: studioCookie, origin, 'content-type': 'application/json' }, body: '{"localAccess":"locked"}' });
    expect(result.status).toBe(200);
    const cookie = result.headers['set-cookie']?.[0];
    expect(cookie).toMatch(/^om_owner_\d+=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
    expect(result.headers['cache-control']).toContain('no-store');
    const { value } = z.object({ value: z.object({ localAccess: z.literal('locked'), mcpToken: z.string().regex(/^[a-f0-9]{64}$/) }) }).parse(JSON.parse(result.body));
    if (!cookie) throw new Error('Missing lock cookie');
    return { cookie: cookie.split(';')[0], authorization: 'Bearer ' + value.mcpToken };
}

it('local access defaults to open and accepts a same-origin JSON mutation without a cookie', async () => {
    const { fixture, origin } = await startLocalAccessFixture();
    try {
        const answer = await localAccessRequest({ origin, path: '/api/safety/approvals/fixture/answer',
            headers: { origin, 'content-type': 'application/json' }, body: '{}' });
        expect(answer.status).toBe(401);
        const changed = await localAccessRequest({ origin, path: '/api/workspace/language',
            headers: { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json; charset=utf-8' }, body: '{"locale":"es"}' });
        expect(changed.status).toBe(200);
        expect(JSON.parse((await localAccessRequest({ origin })).body)).toEqual({ ok: true, value: { localAccess: 'open' } });
        const rpc = await localAccessRequest({ origin, path: '/api/mcp', headers: { 'content-type': 'application/json' },
            body: '{"jsonrpc":"2.0","id":"external-catalog","method":"tools/list"}' });
        expect(JSON.parse(rpc.body)).toMatchObject({ result: { tools: expect.any(Array) } });
    } finally { await fixture.close(); }
});

it('requires sign-in for connector grant revocation even in open mode', async () => {
    const { fixture, origin } = await startLocalAccessFixture();
    try {
        const response = await localAccessRequest({ origin, path: '/api/connectors/grants',
            headers: { origin, 'content-type': 'application/json' }, body: '{"operationId":"fixture"}' });
        expect(response.status).toBe(401);
    } finally { await fixture.close(); }
});

it.each(['open', 'locked'] as const)('local access enforces HTTP and WebSocket checks in %s mode', async mode => {
    const { fixture, origin, server } = await startLocalAccessFixture();
    try {
        const credentials = mode === 'locked' ? await lockLocalAccess({ studioUrl: server.studioUrl }) : undefined;
        const headers = { ...(credentials && { cookie: credentials.cookie }), origin, 'content-type': 'application/json' };
        const path = '/api/workspace/language';
        const body = '{"locale":"es"}';
        const upgrade = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };
        for (const rejected of [{ origin: 'http://127.0.0.1:1' }, { origin: 'https://foreign.example' }, { origin: 'null' },
            { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { host: 'localhost:' + new URL(origin).port }]) {
            expect((await localAccessRequest({ origin, path, headers: { ...headers, ...rejected }, body })).status).toBe(403);
            expect((await localAccessRequest({ origin, path, headers: { ...headers, ...rejected, ...upgrade } })).status).toBe(403);
        }
        for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', '']) {
            expect((await localAccessRequest({ origin, path, headers: { ...headers, 'content-type': contentType }, body: 'locale=es' })).status).toBe(415);
        }
        const accepted = await localAccessRequest({ origin, path, headers: { ...headers, 'sec-fetch-site': 'none',
            'access-control-request-private-network': 'true' }, body });
        expect(accepted.status).toBe(200);
        expect(Object.keys(accepted.headers).filter(name => name.startsWith('access-control-'))).toEqual([]);
        expect((await localAccessRequest({ origin, path, headers: { ...headers, ...upgrade } })).status).toBe(426);
        if (mode === 'locked') {
            for (const unauthorized of [{}, { cookie: credentials?.cookie.replace(/=.*/, '=wrong') ?? '' }, { authorization: 'Bearer wrong' }]) {
                const deniedHeaders = { origin, ...unauthorized };
                expect((await localAccessRequest({ origin, path, headers: deniedHeaders })).status).toBe(401);
                expect((await localAccessRequest({ origin, path, headers: { ...deniedHeaders, ...upgrade } })).status).toBe(401);
            }
        }
    } finally { await fixture.close(); }
});

it('local access returns working lock credentials and ignores an unconfirmed disk edit across launch', async () => {
    const { fixture, io, origin, server } = await startLocalAccessFixture();
    try {
        const { cookie, authorization } = await lockLocalAccess({ studioUrl: server.studioUrl });
        expect((await localAccessRequest({ origin, path: '/api/status', headers: { cookie } })).status).toBe(200);
        const rpc = { origin, path: '/api/mcp', body: '{"jsonrpc":"2.0","id":"external-catalog","method":"tools/list"}' };
        const headers = { 'content-type': 'application/json' };
        for (const unauthorized of [{}, { authorization: 'Bearer wrong' }, { cookie }]) {
            expect((await localAccessRequest({ ...rpc, headers: { ...headers, ...unauthorized } })).status).toBe(401);
        }
        expect(JSON.parse((await localAccessRequest({ ...rpc, headers: { ...headers, authorization } })).body)).toMatchObject({ result: { tools: expect.any(Array) } });
        const edited = fixture.handles[0].prepare("UPDATE om_owner_settings SET value_json = ? WHERE key = 'localAccess'").run(JSON.stringify('open'));
        expect(edited.changes).toBe(1);
        expect((await localAccessRequest({ origin, path: '/api/status' })).status).toBe(401);
        await server.stop({});
        const rebooted = await fixture.start({ io });
        if (!rebooted.ok) throw new Error(rebooted.error.message);
        const restarted = new URL(rebooted.value.studioUrl).origin;
        expect((await localAccessRequest({ origin: restarted, path: '/api/status', headers: { cookie } })).status).toBe(401);
        expect((await localAccessRequest({ ...rpc, origin: restarted, headers: { ...headers, authorization } })).status).toBe(401);
        const bootstrap = await localAccessRequest({ origin: restarted, path: new URL(rebooted.value.studioUrl).pathname + new URL(rebooted.value.studioUrl).search });
        const newCookie = bootstrap.headers['set-cookie']?.[0]?.split(';')[0];
        expect(newCookie).toBeTruthy();
        expect(JSON.parse((await localAccessRequest({ origin: restarted, headers: { cookie: newCookie ?? '' } })).body)).toMatchObject({ ok: true, value: { localAccess: 'locked' } });
    } finally { await fixture.close(); }
});

it('local access listener rejects disallowed fetch sites and content types before invoking the application', async () => {
    const fixture = await createFixture({});
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, effects: fixture.io, ids: fixture.ids, observer: fixture.observer });
    const handle = vi.fn(async () => ({ status: 200, body: {} }));
    try {
        expect(await listener.start({ handle })).toMatchObject({ ok: true });
        const origin = listener.origin({});
        if (!origin) throw new Error('Missing fixture listener origin');
        const path = '/api/workspace/language';
        expect((await localAccessRequest({ origin, path, headers: { origin, 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
        expect((await localAccessRequest({ origin, path, headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'locale=es' })).status).toBe(415);
        const navigation = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
        for (const [page, headers] of [[path, navigation], ['/', { ...navigation, 'sec-fetch-dest': 'iframe' }], ['/', { ...navigation, origin: 'https://foreign.example' }]] as const) {
            expect((await localAccessRequest({ origin, path: page, headers })).status).toBe(403);
        }
        expect(handle).not.toHaveBeenCalled();
        // A link or an extension may open a Studio page from another site.
        expect((await localAccessRequest({ origin, path: '/', headers: navigation })).status).toBe(200);
    } finally { await listener.stop({}); await fixture.close(); }
});

it.each(['delete', 'replay'] as const)('local access stays locked after a saved setting %s', async tamper => {
    const { fixture, io, origin, server } = await startLocalAccessFixture();
    try {
        const native = fixture.handles[0];
        const sql = "SELECT value_json AS mode FROM om_owner_settings WHERE key = 'localAccess'";
        const open = z.object({ mode: z.string() }).parse(native.prepare(sql).get());
        await lockWithoutCredentials({ origin });
        if (tamper === 'delete') native.prepare("DELETE FROM om_owner_settings WHERE key = 'localAccess'").run();
        else native.prepare("UPDATE om_owner_settings SET value_json = ? WHERE key = 'localAccess'").run(open.mode);
        await server.stop({});
        const rebooted = await fixture.start({ io });
        if (!rebooted.ok) throw new Error(rebooted.error.message);
        expect((await fetch(new URL('/api/status', rebooted.value.studioUrl))).status).toBe(401);
    } finally { await fixture.close(); }
});

it('local access CLI discovery needs no owner secret in open mode', async () => {
    const { fixture, origin } = await startLocalAccessFixture();
    try {
        const configured = await loadCliEnvironment({ env: { OM_STATE_ROOT: fixture.stateRoot }, fs, home: fixture.directory });
        expect(configured).toMatchObject({ ok: true, value: { OM_SERVER_URL: origin } });
        if (!configured.ok) throw new Error(configured.error.message);
        expect(configured.value.OM_OWNER_TOKEN).toBeUndefined();
        const requested = vi.fn<typeof fetch>(async (input, init) => {
            expect(new Headers(init?.headers).has('authorization')).toBe(false);
            return fetch(input, init);
        });
        const served = await runOmCli({ argv: ['status'], runtime: {
            env: configured.value, fetch: requested, ids: fixture.ids, clock: fixture.clock,
            deadline: { create: () => ({ signal: AbortSignal.timeout(5000), dispose() {} }) },
            stdout: { write() {} }, stderr: { write() {} }, confirm: async () => false, readPrompt: async function* () {},
        } });
        expect(served.ok).toBe(true);
        expect(requested).toHaveBeenCalledOnce();
    } finally { await fixture.close(); }
});

it('local access MCP clients get independent operation IDs and the Studio launch stays signed in', async () => {
    const { fixture, origin, server } = await startLocalAccessFixture();
    const clients = ['first', 'second'].map(name => new Client({ name, version: '1.0.0' }));
    const url = new URL('/api/mcp', origin);
    try {
        const launched = await fetch(server.studioUrl, { redirect: 'manual' });
        const cookie = launched.headers.get('set-cookie')?.split(';')[0];
        expect(cookie).toBeTruthy();
        const [first, second] = clients;
        await first.connect(new StreamableHTTPClientTransport(url));
        await second.connect(new StreamableHTTPClientTransport(url));
        const get = scriptedCall(localAccessGetTool, {});
        const set = scriptedCall(localAccessSetTool, { localAccess: 'locked' });
        const read = await first.callTool({ name: get.name, arguments: get.input });
        const lock = await second.callTool({ name: set.name, arguments: set.input });
        expect(read).toMatchObject({ structuredContent: { status: 'completed' } });
        expect(lock).toMatchObject({ structuredContent: { status: 'completed' } });
        expect(read).toMatchObject({ content: [{ type: 'text', text: '{"status":"completed","output":{"localAccess":"open"}}' }] });
        expect(lock).toMatchObject({ content: [{ type: 'text', text: '{"status":"completed","output":{"localAccess":"locked"}}' }] });
        expect((await fetch(origin + '/api/status')).status).toBe(401);
        expect((await fetch(origin + '/api/status', { headers: { cookie: cookie ?? '' } })).status).toBe(200);
    } finally {
        await Promise.allSettled(clients.map(client => client.close()));
        await fixture.close();
    }
});

it('local access reopens through its tool and stays open across launch', async () => {
    const { fixture, io, origin, server } = await startLocalAccessFixture();
    try {
        const { authorization } = await lockLocalAccess({ studioUrl: server.studioUrl });
        const headers = { authorization, 'content-type': 'application/json' };
        const input = { localAccess: 'open' };
        expect((await localAccessRequest({ origin, headers, body: JSON.stringify(input) })).status).toBe(403);
        const posted = await localAccessRequest({ origin, path: '/api/tools/call', headers,
            body: JSON.stringify({ name: localAccessSetTool, input, operationId: 'owner-open-local-access' }) });
        expect(JSON.parse(posted.body)).toEqual({ ok: true, value: { status: 'completed', output: { localAccess: 'open' } } });
        expect(JSON.parse((await localAccessRequest({ origin })).body)).toEqual({ ok: true, value: { localAccess: 'open' } });
        await server.stop({});
        const rebooted = await fixture.start({ io });
        if (!rebooted.ok) throw new Error(rebooted.error.message);
        expect((await fetch(new URL('/api/status', rebooted.value.studioUrl))).status).toBe(200);
    } finally { await fixture.close(); }
});

it('opens a single-use bootstrap link in an existing browser tab', async () => {
    const { fixture, origin, server } = await startLocalAccessFixture();
    try {
        const url = new URL(server.studioUrl);
        const path = url.pathname + url.search;
        const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
        expect((await localAccessRequest({ origin, path, headers: { ...headers, 'sec-fetch-dest': 'iframe' } })).status).toBe(403);
        expect((await localAccessRequest({ origin, path, headers, body: '{}' })).status).toBe(403);
        const accepted = await localAccessRequest({ origin, path, headers });
        expect(accepted.status).toBe(200);
        expect(accepted.body).toContain('Continue to Open Marketing');
        expect(accepted.headers['set-cookie']).toBeDefined();
        expect((await localAccessRequest({ origin, path, headers })).status).toBe(401);
    } finally { await fixture.close(); }
});

const bootstrapChromium = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();
it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(bootstrapChromium))('completes a cross-site bootstrap navigation in Chromium', async () => {
    const browser = await chromium.launch({ executablePath: bootstrapChromium });
    const { fixture, origin, server } = await startLocalAccessFixture();
    try {
        await lockWithoutCredentials({ origin });
        const page = await browser.newPage();
        const initiator = 'http://localhost:9123/';
        await page.route(initiator, route => route.fulfill({ contentType: 'text/html', body: '<title>Existing tab</title>' }));
        await page.goto(initiator);
        await page.evaluate(url => { window.location.href = url; }, server.studioUrl);
        await page.waitForURL(origin + '/', { timeout: 5000 });
        expect(await page.title()).toBe('OM fixture studio');
        expect(await page.evaluate(async () => (await fetch('/api/status')).status)).toBe(200);
    } finally {
        await browser.close();
        await fixture.close();
    }
}, 20000);

it('asks again from its own origin when a signed-in owner opens a locked Studio from another site', async () => {
    const { fixture, origin } = await startLocalAccessFixture();
    try {
        await lockWithoutCredentials({ origin });
        const headers = { accept: 'text/html', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
        const landing = await localAccessRequest({ origin, path: '/?tab=a', headers });
        expect(landing.status).toBe(200);
        expect(landing.body).toContain('url=/?tab=a&amp;om_landed=1');
        // A signed-out owner reaches the sign-in page on the second try, so there is no loop.
        expect((await localAccessRequest({ origin, path: '/?tab=a&om_landed=1', headers })).status).toBe(401);
        expect((await localAccessRequest({ origin, path: '/', headers: { ...headers, 'sec-fetch-site': 'same-origin' } })).status).toBe(401);
    } finally { await fixture.close(); }
});

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(bootstrapChromium))('opens a locked Studio for a signed-in owner who follows a link from another site', async () => {
    const browser = await chromium.launch({ executablePath: bootstrapChromium });
    const { fixture, origin, server } = await startLocalAccessFixture();
    try {
        await lockWithoutCredentials({ origin });
        const page = await browser.newPage();
        await page.goto(server.studioUrl);
        const initiator = 'http://localhost:9123/';
        await page.route(initiator, route => route.fulfill({ contentType: 'text/html', body: '<title>Existing tab</title>' }));
        await page.goto(initiator);
        await page.evaluate(url => { window.location.href = url; }, origin + '/');
        await page.waitForURL(origin + '/?om_landed=1', { timeout: 5000 });
        await page.waitForFunction(() => document.title === 'OM fixture studio', undefined, { timeout: 5000 });
    } finally {
        await browser.close();
        await fixture.close();
    }
}, 20000);

it('local access rejects cross-site OAuth navigation and presents a same-origin continuation', async () => {
    const { fixture, origin } = await startLocalAccessFixture();
    try {
        const path = oauthCallbackPath + '?code=fixture-code&state=fixture-state';
        const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
        const landing = await localAccessRequest({ origin, path, headers });
        expect(landing.status).toBe(403);
        expect(landing.headers['content-type']).toContain('text/html');
        expect(landing.headers['referrer-policy']).toBe('no-referrer');
        expect(landing.body).toContain('Almost done');
        expect(landing.body).toContain('<a href="">Finish connecting</a>');
        expect(landing.body).toContain('one more click');
        expect(landing.body).not.toContain('fixture-');
        const denied = await localAccessRequest({ origin, path, headers: { ...headers, origin: 'null' } });
        expect(denied.headers['content-type']).toContain('application/json');
    } finally { await fixture.close(); }
});

it('publishes lead-form edits as a new version and refuses edits to a stale publication', async () => {
    const f = await createFixture({});
    try {
        const booted = await f.start({ io: { addonEffects: bundledFixtureAddons({ io: f.io, pluginIds: [] }) } });
        if (!booted.ok) throw new Error(booted.error.message);
        const headers = await approvalHeaders({ studioUrl: booted.value.studioUrl });
        const origin = new URL(booted.value.studioUrl).origin;
        const call = async ({ name, input }: { name: string; input: unknown }) => (await fetch(origin + '/api/tools/call', {
            method: 'POST', headers, body: JSON.stringify({ name, input, operationId: randomUUID() }),
        })).json();
        const listed = await call({ name: 'om_forms_list', input: {} });
        expect(listed).toMatchObject({ ok: true, value: { status: 'completed', output: [{ slug: 'lead' }] } });
        const missing = await call({ name: 'om_forms_get', input: { slug: 'absent-form' } });
        expect(missing).toMatchObject({ ok: true, value: { status: 'completed', output: { found: false } } });
        const read = await call({ name: 'om_forms_get', input: { slug: 'lead' } });
        expect(read).toMatchObject({ ok: true, value: { status: 'completed', output: { slug: 'lead', version: 1 } } });
        const prior = read.value.output;
        const fields = (prior.fields as { id: string; label: string; required: boolean }[]).map(({ id, label, required }) =>
            ({ id, label: id === 'email' ? 'Work email' : label, required }));
        const input = { slug: prior.slug, expectedPublicationId: prior.publicationId, fields };
        const pending = await call({ name: 'om_forms_edit', input });
        expect(pending).toMatchObject({ ok: true, value: { status: 'pending' } });
        const { cardId, operationId } = pending.value;
        const cardUrl = origin + '/api/safety/approvals/' + cardId;
        const card = confirmationCardSchema.parse((await (await fetch(cardUrl, { headers })).json()).value);
        expect(card.operationId).toBe(operationId);
        expect((await fetch(cardUrl + '/answer', { method: 'POST', headers, body: JSON.stringify({
            cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
        }) })).status).toBe(200);
        const edited = await call({ name: 'om_forms_get', input: { slug: 'lead' } });
        expect(edited).toMatchObject({ ok: true, value: { status: 'completed', output: {
            slug: 'lead', version: 2, consent: prior.consent, fields: [{ id: 'email', label: 'Work email' }, ...prior.fields.slice(1)],
        } } });
        expect(edited.value.output.publicationId).not.toBe(prior.publicationId);
        const stale = await call({ name: 'om_forms_edit', input });
        expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await call({ name: 'om_forms_list', input: {} })).toEqual({ ok: true, value: { status: 'completed', output: [{ slug: 'lead', publicationId: edited.value.output.publicationId, fieldCount: fields.length, responseCount: expect.any(Number) }] } });
    } finally { await f.close(); }
});

it('reports a build identity that changes only when Studio is rebuilt', async () => {
    const fixture = await createFixture({});
    try {
        const studioRoot = await fs.realpath(fixture.studioRoot);
        const read = async () => (await serveBuildIdentity({ fs, studioRoot })).body;
        const first = await read();
        expect(first).toEqual({ buildIdentity: expect.stringMatching(/^[0-9a-f]{64}$/) });
        expect(await read()).toEqual(first);
        await fs.appendFile(join(studioRoot, 'index.html'), '<!-- newer build -->');
        expect(await read()).not.toEqual(first);
    } finally { await fixture.close(); }
});

it('explains an explicitly disabled trace store at startup', async () => {
    const f = await createFixture({});
    try {
        expect(await f.start({ env: { OM_TRACE: 'off' } })).toMatchObject({ ok: true });
        expect(f.events).toContainEqual(expect.objectContaining({ operation: 'server.boot.trace', outcome: 'disabled_by_configuration' }));
    } finally { await f.close(); }
});
