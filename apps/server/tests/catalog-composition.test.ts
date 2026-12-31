import { insertSchedule } from '../src/composition/organic-schedule-store.js';
import { bindTextErasure } from '../src/composition/text-erasure.js';
import { createSqlOutboxStore } from '@open-marketing/jobs';
import { createJiniMediaAdapter } from '@open-marketing/media-library';
import { rollbackUploadedMedia } from '@jini-ai/cms/media';
import { catalogMediaRepos } from '../src/composition/media-record-store.js';
import { DEFAULT_GC_GRACE_MS } from '@jini-ai/cms/media';
import { omInputExamples } from '../src/om-tools/input-examples.js';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { bindHostedConnectors } from '../src/composition/hosted-connectors.js';
import { connectorCatalogDefinitions } from '../src/om-tools/connectors.js';
import { createOAuthUrlGuard } from '@jini-ai/oauth';
import { META_TOOLS, scriptedCall } from '@jini-ai/mcp';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createMemoryBrowserDriver } from '@open-marketing/browser';
import { removeStateRoot } from './state-root.js';
import { createSqlContactRepo } from '@open-marketing/contacts';
import { createSubjectLane } from '../src/composition/subject-lane.js';
/** Written-only A4b regressions: real in-memory SQLite and public feature services, no vendor I/O. */
import Database from 'better-sqlite3';
import sharp from 'sharp';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { globSync, readFileSync } from 'node:fs';
import * as noteFilesystem from 'node:fs/promises';
import { createNoteStore } from '@jini-ai/memory';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { localImportFailureText, toolFailureDetailSchema } from '@open-marketing/contracts';
import type { CallContext, ClockPort, IdPort, NeutralCampaignLaunch, ObserverEvent, Outcome, ToolCall, ToolResult, UnitOfWork } from '@open-marketing/contracts';
import { createSqlToolOperationStore } from '../src/tool-operations.js';
import { createMemoryAccountDispatchLock, createMemorySafetyAudit, createMemorySpendPolicy, createMemoryConfirmationExchange, createSqlConfirmationExchange, createSqlSafetyRepo, digestArguments } from '@open-marketing/safety';
import { createSqlCampaignRepo, createMemoryCampaignJob } from '@open-marketing/campaigns';
import { createSqlMeasureRepo, createSqlTrackedLink } from '@open-marketing/measure';
import type { MeasureSqlDatabase } from '@open-marketing/measure';
import { createMediaSharing, createMediaShareStore } from '@open-marketing/media-library';
import type { GenerationPollRequest, GenerationStatus } from '@open-marketing/creative';
import { bindLocalAccessSettings } from '../src/composition/local-access-settings.js';
import { bindServerDatabase, provisionWorkspace } from '../src/composition/database.js';
import { migrationManifest } from '../src/composition/migrations.js';
import { bindIdentity, createVisitTokens } from '../src/composition/identity.js';
import { bindOwnerLanguage } from '../src/owner-language.js';
import { bindManualLeads } from '../src/composition/manual-leads.js';
import { bindOrganicSchedules } from '../src/composition/organic-schedules.js';
import { publicationReview } from '../src/composition/organic-image-review.js';
import { bindLocalImport } from '../src/composition/local-import.js';
import { createNodeGuardedReaderFilesystem } from '@jini-ai/platform/fs/guarded-reader';
import { bindLeadImport } from '../src/composition/lead-import.js';
import { bindLeadConversions } from '../src/composition/lead-conversions.js';
import { bindForms, seedSandboxForm } from '../src/composition/forms.js';
import { bindPrivacy } from '../src/composition/privacy.js';
import type { WorkbookRef } from '@jini-ai/office/spreadsheets';
import { createSqlCollectionsHost } from '../src/collections/sql.js';
import { addedSkillUses, databaseUses, outsideMediaUses, workspaceNoteUses, type MediaUseSource } from '../src/composition/media-use.js';
import { bindCatalogAudit, bindCatalogScope, bindCatalogMeasure, bindCatalogMedia, createCatalogMediaEffects, sandboxPlatformReports } from '../src/composition/catalog.js';
import { bindSandboxCampaigns, bindCampaignJobs, bindPausedCampaignDeployment } from '../src/composition/campaigns.js';
import { bindSandboxCreative } from '../src/composition/creative.js';
import * as creativeComposition from '../src/composition/creative.js';
import type { SandboxImageRenderer } from '../src/composition/creative-sandbox.js';
import { bootServer, type BootedServer } from '../src/composition/index.js';
import { bundledScheduler, createNodeBootIo } from '../src/composition/serve.js';
import { bindSchedulerTools } from '../src/composition/scheduler.js';
import { createFormWorkers } from '../src/composition/workers.js';
import { buildOmToolDefinitions, createOmTools } from '../src/om-tools.js';
import type { OmFeatureServices } from '../src/om-tools.js';
import { handleOwnerRequest } from '../src/inbound/owner.js';
import type { OwnerServices } from '../src/inbound/owner.js';
import { bindAgentPluginBackends, bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';
import { toolSideEffects, type OmToolDefinition } from '../src/om-tool-types.js';
import { bindAccountTool } from '../src/composition/account-binding.js';
import { adChoicesTool } from '../src/composition/ad-choices.js';
import { setupCheckTool } from '../src/composition/setup-check.js';
import { bindCampaignActivation } from '../src/composition/campaign-activation.js';
import { createIntegrationConnectionCard } from '../src/integration-connection-card.js';
import { siteGuideDefinition } from '../src/site-guide.js';
import { routeDispositions } from '../src/inbound/route-parity.js';
import { mountedRouteVariants, parityFailures, studioToolReferences } from './route-parity.js';
import { bindOffice } from '../src/composition/office.js';
import { bindOfficeDocumentFiles, bindOfficeFiles, bindOfficeLibrary, listOfficeLibrary } from '../src/composition/office-files.js';
import { bindOfficeDocuments } from '../src/composition/office-docs.js';
import { officeDocumentTools } from '../src/composition/office-doc-tools.js';
import { bindOfficeSheets, officeSheetTools } from '../src/composition/office-sheets.js';
import { officePdfTools } from '../src/composition/office-pdf.js';
import { bindPostDrafts } from '../src/composition/post-drafts.js';
import { bindSavedReports } from '../src/composition/saved-reports.js';
import { bindAudience } from '../src/composition/audience-segments.js';

const expectedEffects = {
    om_diagnostic_export_set: 'external',
    om_status: 'none', om_approvals_list: 'none', integrations_plugin_secret_status: 'none',
    om_resume_account: 'local', om_browser_stop: 'local', om_browser_settings: 'local', om_browser_handoff: 'local',
    om_browser_tabs: 'local', om_runs_cancel: 'local', 'page.click': 'local',
    om_message_send: 'external', integrations_disconnect: 'external', om_campaign_pause: 'external-stop',
} as const;

function effectFailures({ definitions }: { definitions: readonly OmToolDefinition[] }): string[] {
    return Object.entries(expectedEffects).flatMap(([name, expected]) => {
        const definition = definitions.find(tool => tool.name === name);
        const actual = definition ? toolSideEffects({ definition }) : 'missing';
        return actual === expected ? [] : [name + ': expected ' + expected + ', actual ' + actual];
    });
}

/** Captured approval evidence; each fixture owns its audit records. */
function answerAudit() {
    const answers: unknown[] = [];
    return { answers, async recordAnswer(input: { answer: unknown }) {
        answers.push(structuredClone(input.answer));
        return { ok: true as const, value: undefined };
    } };
}

function value<T>(required: { result: Outcome<T> }): T { if (!required.result.ok) throw new Error('Fixture precondition: ' + required.result.error.message); return required.result.value; }
/** The smallest package the upload check accepts as a presentation. */
function presentationBytes(): Buffer {
    const namespace = 'http://schemas.openxmlformats.org';
    return Buffer.from(zipSync({
        '[Content_Types].xml': strToU8(`<Types xmlns="${namespace}/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`),
        '_rels/.rels': strToU8(`<Relationships xmlns="${namespace}/package/2006/relationships"><Relationship Id="rId1" Type="${namespace}/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`),
        'ppt/presentation.xml': strToU8(`<presentation xmlns="${namespace}/presentationml/2006/main"/>`),
    }, { level: 0 }));
}
const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQx8AAAAASUVORK5CYII=', 'base64');
const imageUrl = 'https://fixture.invalid/generated.png';
async function fixture(required: { durableTools?: boolean; decodeWithSharp?: boolean; render?: SandboxImageRenderer; publisher?: OmToolDefinition; localImportPrompt?: (input: { stateRoot: string }) => string } = {}) {
    const native = new Database(':memory:'); native.pragma('foreign_keys = ON');
    for (const entry of migrationManifest) native.exec(readFileSync(new URL('../../../' + entry.path, import.meta.url), 'utf8'));
    const clock: ClockPort = { now: () => 1792000000123 }; const ids: IdPort = { next: () => randomUUID() }; const observer = { observe() {} };
    const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
    const agent: CallContext = { ...owner, runId: 'run', principal: { kind: 'agent', runId: 'run', agentInstanceId: 'instance' } };
    const database = bindServerDatabase({ native, observer, context: owner });
    await provisionWorkspace({ database: database.workspace, scope: owner.scope });
    const safetyDb = database.unit;
    const confirmations = required.durableTools ? createSqlConfirmationExchange({ ...answerAudit(), db: safetyDb, clock, ids }) : createMemoryConfirmationExchange({ ...answerAudit(), clock, ids });
    const safety = createSqlSafetyRepo({ db: safetyDb, clock, ids, observer, ownerTimezone: 'UTC' });
    const campaignDb = database.workspace;
    const campaigns = createSqlCampaignRepo({ db: campaignDb });
    const visits = createVisitTokens({ key: new Uint8Array([1, 2, 3]), clock, ids });
    const subjectLane = createSubjectLane({ resolveSubject: createSqlContactRepo({ uow: database.unit }).get });
    const identity = bindIdentity({ unit: database.unit, subjectLane, tokens: visits.tokens, clock, ids, observer, digestKey: new Uint8Array([1, 2, 3]) });
    const forms = bindForms({ database, subjectLane, clock, ids, observer, digestKey: new Uint8Array([1, 2, 3]), tokens: visits.tokens });
    await seedSandboxForm({ binding: forms, context: owner, clock, ids });
    const measureDb: MeasureSqlDatabase = database.workspace;
    const measureRepo = createSqlMeasureRepo({ database: measureDb, jobs: { async enqueue() { return { ok: false, error: { code: 'forbidden', message: 'Fixture conversion denied', retryable: false } }; } } });
    const links = createSqlTrackedLink({ database: measureDb, ids, baseUrl: 'https://sandbox.example.test/l/', allowedOrigins: ['https://sandbox.example.test'] });
    const reports = sandboxPlatformReports({ clock, ids });
    const conversions = bindLeadConversions({ database: measureDb, identity, leads: forms.leads, clock, ids, observer, links, reports });
    const privacy = bindPrivacy({ unit: database.unit, subjectLane, identity, subjects: forms.subjects, measure: measureRepo, clock, ids, observer });
    const audit = bindCatalogAudit({ unit: database.unit, clock, ids, observer });
    const stateRoot = await mkdtemp(join(tmpdir(), 'om-creative-media-'));
    const fetched: string[] = [];
    let rejectImport = false;
    const nativeMediaEffects = createCatalogMediaEffects({ stateRoot, clock });
    const mediaEffects = { ...nativeMediaEffects,
        outboundGuard: { async send(input: { request: { url: string } }) {
            if (input.request.url !== imageUrl) throw new Error('Unconfigured fixture URL');
            fetched.push(input.request.url);
            if (rejectImport) throw new Error('Fixture import unavailable');
            return { status: 200, headers: {}, bodyText: '', bodyBytes: imageBytes, bodyBytesTruncated: false, finalUrl: imageUrl };
        } }, decode: required.decodeWithSharp ? nativeMediaEffects.decode : async () => ({ width: 1, height: 1, frames: 1 }) };
    const media = bindCatalogMedia({ db: campaignDb, context: owner, clock, ids, observer, audit, effects: mediaEffects });
    const creative = bindSandboxCreative({ unit: database.unit, media, safetyRepo: safety, confirmations, clock, ids, observer, audit, render: required.render });
    const ownerLanguage = bindOwnerLanguage({ db: campaignDb });
    const manual = bindManualLeads({ language: ownerLanguage, unit: database.unit, reads: database.reads, clock, ids, observer, digestKey: new Uint8Array([1, 2, 3]), tokens: visits.tokens, subjectLane });
    const readLocalImport = bindLocalImport({ stateRoot, filesystem: createNodeGuardedReaderFilesystem({}), async runScope() { return { conversationId: 'fixture-conversation', prompt: required.localImportPrompt?.({ stateRoot }) ?? '' }; } });
    const leadEntry = { ...manual, ...bindLeadImport({ manual, readLocalImport, read: media.readAttachment, canRead: async ({ context }) => context.principal.kind === 'owner' }) };
    const organicSchedules = bindOrganicSchedules({ unit: database.unit, clock, ids, observer, owner, media,
        definitions: async () => ({ ok: true, value: required.publisher ? [required.publisher] : [] }),
        dispatch: input => tools.dispatch(input), operation: input => tools.operation(input) });
    const workspaceMemory = { stateRoot, notes: createNoteStore({ validTypes: ['fact'], defaultType: 'fact' },
        { filesystem: noteFilesystem, now: () => clock.now({}), ids: () => ids.next({}) }) };
    const services: OwnerServices & OmFeatureServices = { workspaceMemory, organicSchedules, campaigns, safety, confirmations, ownerLanguage, contacts: identity.contacts, forms: forms.forms, leads: conversions.leads, leadConversions: conversions.settings, leadEntry, readLocalImport, webEvents: identity.webEvents,
        privacy: privacy.privacy, audit, creative, media, ...bindCatalogScope({ database, safetyDb, clock, ids, observer, timezone: 'UTC' }),
        campaignWorkflow: bindSandboxCampaigns({ unit: database.unit, repo: campaigns, safety, clock, ids, observer, audit, media }),
        measure: bindCatalogMeasure({ repo: measureRepo, links, reports, clock, observer }) };
    const tools: ReturnType<typeof createOmTools> = createOmTools({ clock, observer, confirmations,
        store: required.durableTools ? createSqlToolOperationStore({ unit: database.unit, clock }) : undefined, authorize: () => ({ ok: true, value: undefined }),
        definitions: async input => {
            const base = await buildOmToolDefinitions({ ...input, services });
            return base.ok && required.publisher ? { ok: true, value: [...base.value, required.publisher] } : base;
        } });
    let scheduled: (() => void) | undefined;
    let settled: (() => void) | undefined;
    const workers = createFormWorkers({ organicSchedules, collectMediaBlobs: media.collectMediaBlobs, unit: database.unit, forms, creative, clock, ids, observer, context: owner,
        schedule(input) { scheduled = input.callback; settled?.(); settled = undefined; return () => { scheduled = undefined; }; } });
    async function call(input: { name: string; input: unknown; operationId?: string; choice?: 'allow' | 'always_allow' }): Promise<ToolResult> {
        const call: ToolCall = { name: input.name, input: input.input as ToolCall['input'], operationId: input.operationId ?? ids.next({}) };
        const initial = value({ result: await tools.dispatch({ context: agent, call }) });
        if (initial.status !== 'pending') return initial;
        const card = value({ result: await tools.card({ context: agent, operationId: call.operationId }) });
        if (!card) throw new Error('Pending card missing');
        value({ result: await tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: input.choice ?? 'allow' } }) });
        // A tool that prepares its own review keeps running in the background after the answer.
        const result = await vi.waitFor(async () => {
            const current = value({ result: await tools.operation({ context: agent, operationId: call.operationId }) });
            if (current.status === 'pending') throw new Error('Catalog call is still running: ' + call.name);
            return current;
        });
        if (result.status !== 'completed') throw new Error('Catalog call failed: ' + JSON.stringify(result));
        return { status: 'completed', output: result.output };
    }
    return { native, database, safety, ids, observer, owner, agent, services, tools, call, visits, identity, workers, forms, clock, fetched, media, stateRoot,
        failImport(input: { reject: boolean }) { rejectImport = input.reject; },
        reopenMedia: (input: { uses?: MediaUseSource[] } = {}) => bindCatalogMedia({ db: campaignDb, context: owner, clock, ids, observer, audit, effects: mediaEffects,
            uses: [workspaceNoteUses({ stateRoot, filesystem: noteFilesystem }), ...input.uses ?? []] }),
        mediaBlobStore: nativeMediaEffects.blobStore,
        readMediaBlob: (input: { storageKey: string }) => createCatalogMediaEffects({ stateRoot, clock }).blobStore.get(input),
        async tick() { const done = new Promise<void>(resolve => { settled = resolve; }); scheduled!(); await done; },
        async close() { tools.dispose({}); await workers.stop({}); privacy.participants.dispose({}); native.close(); await removeStateRoot({ path: stateRoot }); } };
}

it('keeps the asset and rendition if a restore lands at the approved purge delete', async () => {
    const f = await fixture();
    try {
        const uploaded = value({ result: await f.media.uploadImage({ context: f.owner, bytes: imageBytes, filename: 'race.png', contentTypes: ['image/png'] }) });
        const input = { assetId: uploaded.record.id };
        value({ result: await f.media.trash({ context: f.owner, ...input }) });
        const query = f.database.workspace.query;
        let restored = false;
        vi.spyOn(f.database.workspace, 'query').mockImplementation(async statement => {
            if (!restored && statement.text.includes('DELETE FROM server_media_record') && statement.values?.includes(input.assetId)
                && !statement.values.includes('rendition')) {
                restored = true;
                value({ result: await f.reopenMedia().restore({ context: f.owner, ...input }) });
            }
            return query(statement);
        });
        const call = { name: 'om_media_purge', input, operationId: 'restore-race' };
        expect(await f.tools.dispatch({ context: f.agent, call })).toMatchObject({ value: { status: 'pending' } });
        const card = value({ result: await f.tools.card({ context: f.agent, operationId: call.operationId }) })!;
        value({ result: await f.tools.answer({ context: f.owner,
            approver: { kind: 'local_token', ownerId: f.owner.scope.ownerId, deviceId: 'fixture', tokenId: 'fixture' },
            response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
        await vi.waitFor(async () => {
            const result = value({ result: await f.tools.operation({ context: f.agent, operationId: call.operationId }) });
            expect(result.status).not.toBe('pending');
        });
        expect(restored).toBe(true);
        expect(await f.tools.operation({ context: f.agent, operationId: call.operationId })).toMatchObject({ value: { status: 'unknown', error: { code: 'conflict' } } });
        expect(await f.media.get({ context: f.owner, ...input })).toMatchObject({ ok: true, value: { record: { status: 'active' } } });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM server_media_record WHERE kind='rendition' AND json_extract(payload,'$.assetId')=?").get(input.assetId)).toEqual({ count: 1 });
    } finally { await f.close(); }
});

it('collects purged source bytes after grace and preserves a source still used by a trashed asset', async () => {
    const f = await fixture();
    const start = f.clock.now({});
    const clock = vi.spyOn(f.clock, 'now');
    try {
        const upload = ({ filename, bytes = imageBytes }: { filename: string; bytes?: Buffer }) =>
            f.media.uploadLibraryFile({ context: f.owner, bytes, filename });
        const shared = value({ result: await upload({ filename: 'shared.png' }) });
        const sibling = value({ result: await upload({ filename: 'sibling.png' }) });
        const orphan = value({ result: await upload({ filename: 'orphan.png', bytes: Buffer.concat([imageBytes, Buffer.from([1])]) }) });
        expect(shared.record.id).not.toEqual(sibling.record.id);
        expect(shared.blob.storageKey).toEqual(sibling.blob.storageKey);
        for (const asset of [shared, sibling, orphan]) value({ result: await f.media.trash({ context: f.owner, assetId: asset.record.id }) });
        for (const asset of [shared, orphan]) value({ result: await f.media.purge({ context: f.owner, assetId: asset.record.id }) });
        // A stale tombstone must be harmless even if it predates the shared ownership check.
        f.native.prepare("UPDATE server_media_record SET payload=json_set(payload,'$.status','tombstoned','$.tombstonedAt',?) WHERE kind='blob' AND record_key=?")
            .run(new Date(start).toISOString(), sibling.blob.sha256);
        value({ result: f.workers.start({}) });
        clock.mockReturnValue(start + DEFAULT_GC_GRACE_MS - 1);
        await f.tick();
        expect(Buffer.from(await f.readMediaBlob(orphan.blob))).toEqual(Buffer.concat([imageBytes, Buffer.from([1])]));
        clock.mockReturnValue(start + DEFAULT_GC_GRACE_MS + 60 * 60_000);
        vi.spyOn(f.mediaBlobStore, 'remove').mockRejectedValueOnce(new Error('Fixture unlink interrupted'));
        await f.tick();
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM server_media_record WHERE kind='blob' AND record_key=?").get(orphan.blob.sha256)).toEqual({ count: 0 });
        expect(f.native.prepare('SELECT sha256 FROM server_media_blob_gc').all()).toEqual([{ sha256: orphan.blob.sha256 }]);
        await f.reopenMedia().collectMediaBlobs();
        expect(f.native.prepare('SELECT sha256 FROM server_media_blob_gc').all()).toEqual([]);
        await expect(f.readMediaBlob(orphan.blob)).rejects.toThrow();
        expect(Buffer.from(await f.readMediaBlob(sibling.blob))).toEqual(imageBytes);
        expect(await f.media.get({ context: f.owner, assetId: sibling.record.id })).toMatchObject({ ok: true, value: { record: { status: 'trashed' } } });
    } finally { await f.close(); }
});

it('restarts the grace period for bytes whose live owner was left on an old tombstone', async () => {
    const f = await fixture();
    const start = f.clock.now({});
    const clock = vi.spyOn(f.clock, 'now');
    try {
        const owner = value({ result: await f.media.uploadLibraryFile({ context: f.owner, bytes: imageBytes, filename: 'raced.png' }) });
        // The state an upload leaves when another purge of the same bytes tombstones the hash before its row is saved.
        f.native.prepare("UPDATE server_media_record SET payload=json_set(payload,'$.status','tombstoned','$.tombstonedAt',?) WHERE kind='blob' AND record_key=?")
            .run(new Date(start).toISOString(), owner.blob.sha256);
        clock.mockReturnValue(start + 3 * DEFAULT_GC_GRACE_MS);
        await f.reopenMedia().collectMediaBlobs();
        value({ result: await f.media.trash({ context: f.owner, assetId: owner.record.id }) });
        value({ result: await f.media.purge({ context: f.owner, assetId: owner.record.id }) });
        await f.reopenMedia().collectMediaBlobs();
        expect(Buffer.from(await f.readMediaBlob(owner.blob))).toEqual(imageBytes);
        clock.mockReturnValue(start + 5 * DEFAULT_GC_GRACE_MS);
        await f.reopenMedia().collectMediaBlobs();
        await expect(f.readMediaBlob(owner.blob)).rejects.toThrow();
    } finally { await f.close(); }
});

it('retains both unlink failures when the recorder throws', async () => {
    const f = await fixture();
    const start = f.clock.now({});
    const clock = vi.spyOn(f.clock, 'now');
    try {
        const uploads = [];
        for (const last of [1, 2]) {
            uploads.push(value({ result: await f.media.uploadLibraryFile({ context: f.owner,
                bytes: Buffer.concat([imageBytes, Buffer.from([last])]), filename: `file-${last}.png` }) }));
        }
        for (const asset of uploads) {
            value({ result: await f.media.trash({ context: f.owner, assetId: asset.record.id }) });
            value({ result: await f.media.purge({ context: f.owner, assetId: asset.record.id }) });
        }
        const error = new Error('Fixture unlink refused');
        vi.spyOn(f.mediaBlobStore, 'remove').mockRejectedValue(error);
        const record = vi.fn(() => { throw Error('offline'); });
        clock.mockReturnValue(start + DEFAULT_GC_GRACE_MS + 60 * 60_000);
        await expect(f.reopenMedia().collectMediaBlobs({ reporter: { record } })).rejects.toThrow('Fixture unlink refused');
        expect(record.mock.calls).toEqual(Array(2).fill([{ error, operation: 'media.cleanup', step: 'unlink' }]));
    } finally { await f.close(); }
});

it('unlinks the other purged files when one unlink keeps failing', async () => {
    const f = await fixture();
    const start = f.clock.now({});
    const clock = vi.spyOn(f.clock, 'now');
    try {
        const uploads = [];
        for (const last of [1, 2]) {
            uploads.push(value({ result: await f.media.uploadLibraryFile({ context: f.owner,
                bytes: Buffer.concat([imageBytes, Buffer.from([last])]), filename: `file-${last}.png` }) }));
        }
        for (const asset of uploads) {
            value({ result: await f.media.trash({ context: f.owner, assetId: asset.record.id }) });
            value({ result: await f.media.purge({ context: f.owner, assetId: asset.record.id }) });
        }
        const remove = f.mediaBlobStore.remove.bind(f.mediaBlobStore);
        let stuck: string | undefined;
        vi.spyOn(f.mediaBlobStore, 'remove').mockImplementation(async input => {
            stuck ??= input.storageKey;
            if (input.storageKey === stuck) throw new Error('Fixture unlink refused');
            await remove(input);
        });
        clock.mockReturnValue(start + DEFAULT_GC_GRACE_MS + 60 * 60_000);
        await expect(f.reopenMedia().collectMediaBlobs()).rejects.toThrow('Fixture unlink refused');
        const left = uploads.find(asset => asset.blob.storageKey === stuck)!;
        const freed = uploads.find(asset => asset.blob.storageKey !== stuck)!;
        expect(f.native.prepare('SELECT sha256 FROM server_media_blob_gc').all()).toEqual([{ sha256: left.blob.sha256 }]);
        await expect(f.readMediaBlob(freed.blob)).rejects.toThrow();
    } finally { await f.close(); }
});

type UseFixture = Awaited<ReturnType<typeof fixture>>;
const officeRef = ({ id }: { id: string }) => 'LIB:' + id;
async function completed({ f, name, input }: { f: UseFixture; name: string; input: unknown }) {
    expect(await f.call({ name, input })).toMatchObject({ status: 'completed' });
}
const kit = (required: { logoAssetIds?: string[]; assetIds?: string[] }) => ({ business: { name: 'Plum', facts: [] }, offers: [],
    audience: { pains: [], goals: [] }, voice: { use: [], avoid: [] }, colours: [], fonts: [], logoAssetIds: [], assetIds: [], prohibitedClaims: [], ...required });
/** One entry per place that keeps a Library file ID. Each writes it the way the product does. */
const libraryUses: { use: string; save(required: { f: UseFixture; id: string }): Promise<unknown> }[] = [
    { use: 'a brand kit logo', save: ({ f, id }) => completed({ f, name: 'om_brand_save_draft', input: { kit: kit({ logoAssetIds: [id] }), expectedRevision: 0 } }) },
    { use: 'a brand kit asset', save: ({ f, id }) => completed({ f, name: 'om_brand_save_draft', input: { kit: kit({ assetIds: [id] }), expectedRevision: 0 } }) },
    { use: 'a social post draft', save: async ({ f, id }) => value({ result: await bindPostDrafts({ unit: f.database.unit, clock: f.clock })
        .save({ context: f.owner, operationId: 'use-draft', request: { text: 'Picture post', mediaAssetIds: [id] } }) }) },
    { use: 'a campaign ad', async save({ f, id }) {
        const campaign = structuredClone(omInputExamples.om_campaign_save_local) as unknown as { ads: { creativeId: string }[]; creativeDigest: string };
        campaign.ads[0]!.creativeId = id;
        campaign.creativeDigest = createHash('sha256').update(imageBytes).digest('hex');
        await completed({ f, name: 'om_campaign_save_local', input: campaign });
    } },
    { use: 'an Office slide chart (LIB:)', async save({ f, id }) {
        const office = bindOffice({ db: f.native, unit: f.database.unit, ids: f.ids, files: bindOfficeFiles({ media: f.media, openCapture: async () => { throw new Error('No browser'); } }) });
        value({ result: await office.run({ id: 'deck.create', actor: 'user', context: f.owner, value: { title: 'Report', slides: [{ title: 'Spend', notes: 'Costs.', layout: 'chart',
            source: { reference: officeRef({ id }), worksheet: 'Sheet1', range: 'A1:B3', headers: true } }] } }) });
    } },
    { use: 'an Office document (LIB:)', async save({ f, id }) {
        const documents = await bindOfficeDocuments({ ...f.database, ids: f.ids })({ context: f.owner });
        await documents.create({ title: 'Notes', markdown: 'Picture ' + officeRef({ id }) });
    } },
    { use: 'an Office spreadsheet cell (LIB:)', async save({ f, id }) {
        const { port } = await bindOfficeSheets(f.database)({ context: f.owner });
        await port.importFile({ ref: 'uses' as WorkbookRef, file: { name: 'uses.csv', bytes: Buffer.from('picture\n' + officeRef({ id })), mimeType: 'text/csv' } });
    } },
    { use: 'a collection entry', async save({ f, id }) {
        const collections = createSqlCollectionsHost({ kernel: f.database.kernel, workspaceId: f.owner.scope.workspaceId, clock: f.clock, ids: f.ids });
        const run = async (required: { name: string; input: unknown }) => {
            const tool = collections.tools.find(entry => entry.name === required.name)!;
            expect(await tool.invoke({ context: f.owner, input: required.input })).toMatchObject({ ok: true });
        };
        await run({ name: 'collections_content_type_define', input: { key: 'influencer', label: 'Influencers', fields: [{ name: 'photo', kind: 'text', required: true, queryable: false }] } });
        await run({ name: 'collections_entry_create', input: { type: 'influencer', slug: 'ada', title: 'Ada', fieldsJson: { ext: { site: { photo: id } } } } });
    } },
    { use: 'a chat attachment', async save({ f, id }) {
        f.native.exec("INSERT INTO ai_chats(id,scope_id,owner_kind,owner_id,created_at,updated_at) VALUES ('chat','scope','user','owner',0,0)");
        f.native.prepare(`INSERT INTO ai_chat_messages(id,conversation_id,role,content,attachments_json,position,created_at)
            VALUES ('message','chat','user','Picture',?,0,0)`).run(JSON.stringify([{ assetId: id }]));
    } },
    { use: 'a pending send approval', async save({ f, id }) {
        const { ownerId, workspaceId } = f.owner.scope;
        const payload = { card: { arguments: { tool: 'om_message_send', input: { assetId: id, text: 'om_media_purge' } } } };
        f.native.prepare("INSERT INTO safety_confirmations VALUES (?,?,'send','pending',?,?)")
            .run(ownerId, workspaceId, f.clock.now({}) + 2 * DEFAULT_GC_GRACE_MS, JSON.stringify(payload));
    } },
    { use: 'a workspace memory note', save: ({ f, id }) => completed({ f, name: 'om_memory_save', input: { name: 'Logo', fact: 'Always use ' + officeRef({ id }) } }) },
];

it.each([{ batch: false }, { batch: true }])('collects a permanently deleted file after grace despite stored owner approvals (batch=$batch)', async ({ batch }) => {
    const f = await fixture({ durableTools: true });
    try {
        const context = f.owner;
        const { record, blob } = value({ result: await f.media.uploadLibraryFile({ context, bytes: imageBytes, filename: 'delete.png' }) });
        if (batch) {
            const other = value({ result: await f.media.uploadLibraryFile({ context, bytes: imageBytes, filename: 'second.png' }) });
            await completed({ f, name: 'om_media_trash_batch', input: { assetIds: [record.id, other.record.id] } });
            await completed({ f, name: 'om_media_empty_trash', input: {} });
        } else {
            const input = { assetId: record.id };
            await completed({ f, name: 'om_media_trash', input });
            await completed({ f, name: 'om_media_purge', input });
        }
        expect(f.native.prepare("SELECT count(*) FROM safety_confirmations WHERE status='answered'").pluck().get()).toBe(2);
        // Retired receipts keep the exact result, including IDs from the move to Trash.
        f.native.exec(`INSERT INTO om_retired_tool_operation SELECT owner_id,workspace_id,operation_id,
            json_remove(payload,'$.call.input','$.request.arguments','$.card') FROM server_tool_operations`);
        await f.media.collectMediaBlobs();
        expect(Buffer.from(await f.readMediaBlob(blob))).toEqual(imageBytes);
        vi.spyOn(f.clock, 'now').mockReturnValue(f.clock.now({}) + DEFAULT_GC_GRACE_MS + 1);
        await f.reopenMedia().collectMediaBlobs();
        await expect(f.readMediaBlob(blob)).rejects.toThrow();
    } finally { await f.close(); }
});

/** Upload one picture, save one use of it, delete it for good and run the collector after the grace period. */
async function purgeAfterUse(required: { save?: (input: { f: UseFixture; id: string }) => Promise<unknown> }) {
    const f = await fixture();
    const start = f.clock.now({});
    const uploaded = value({ result: await f.media.uploadLibraryFile({ context: f.owner, bytes: imageBytes, filename: 'used.png' }) });
    const id = uploaded.record.id;
    await required.save?.({ f, id });
    value({ result: await f.media.trash({ context: f.owner, assetId: id }) });
    value({ result: await f.media.purge({ context: f.owner, assetId: id }) });
    const clock = vi.spyOn(f.clock, 'now').mockReturnValue(start + DEFAULT_GC_GRACE_MS + 60 * 60_000);
    const collect = () => f.reopenMedia().collectMediaBlobs();
    return { f, id, clock, start, collect, blob: uploaded.blob };
}

/** Upload a picture, crop it and delete it for good through the assistant's tools, then pass the grace period. */
async function purgeCroppedPicture(required: { save?: (input: { f: UseFixture; id: string }) => Promise<unknown> }) {
    const f = await fixture({ decodeWithSharp: true });
    const start = f.clock.now({});
    const png = await sharp({ create: { width: 1200, height: 628, channels: 3, background: '#4499dd' } }).png().toBuffer();
    const uploaded = value({ result: await f.media.uploadLibraryFile({ context: f.owner, bytes: png, filename: 'cropped.png' }) });
    const id = uploaded.record.id;
    await completed({ f, name: 'om_media_crop', input: { request: { assetId: id, placement: 'ad-square', presetVersion: 1 } } });
    const rows = f.native.prepare("SELECT json_extract(payload,'$.storageKey') AS storageKey FROM server_media_record WHERE kind='rendition'").all() as { storageKey: string }[];
    const copy = rows.find(row => row.storageKey !== uploaded.blob.storageKey)!;
    expect((await f.readMediaBlob(copy)).byteLength).toBeGreaterThan(0);
    await required.save?.({ f, id });
    value({ result: await f.media.trash({ context: f.owner, assetId: id }) });
    await completed({ f, name: 'om_media_purge', input: { assetId: id } });
    const clock = vi.spyOn(f.clock, 'now');
    /** The first run notices the copy and starts its grace period, the second removes what is due. */
    async function collectAfterGrace() {
        for (const periods of [1, 3]) {
            clock.mockReturnValue(start + periods * DEFAULT_GC_GRACE_MS + 60 * 60_000);
            await f.reopenMedia().collectMediaBlobs();
        }
    }
    return { f, copy, original: uploaded.blob, collectAfterGrace };
}

describe('cropped copies of a file deleted forever', () => {
    it('removes the cropped copy with the original', async () => {
        const { f, copy, original, collectAfterGrace } = await purgeCroppedPicture({});
        try {
            await collectAfterGrace();
            await expect(f.readMediaBlob(original)).rejects.toThrow();
            await expect(f.readMediaBlob(copy)).rejects.toThrow();
        } finally { await f.close(); }
    });

    it('keeps the cropped copy of a file that a draft still uses', async () => {
        const { f, copy, original, collectAfterGrace } = await purgeCroppedPicture({ save: ({ f, id }) => libraryUses
            .find(entry => entry.use === 'a social post draft')!.save({ f, id }) });
        try {
            await collectAfterGrace();
            expect((await f.readMediaBlob(original)).byteLength).toBeGreaterThan(0);
            expect((await f.readMediaBlob(copy)).byteLength).toBeGreaterThan(0);
        } finally { await f.close(); }
    });
});

describe('deleted Library files that something still uses', () => {
    it.each(libraryUses)('keeps the bytes used by $use', async ({ save }) => {
        const { f, collect, blob } = await purgeAfterUse({ save });
        try {
            await collect();
            await collect();
            expect(Buffer.from(await f.readMediaBlob(blob))).toEqual(imageBytes);
        } finally { await f.close(); }
    });

    it('keeps the bytes used by a scheduled picture post', async () => {
        const f = await organicFixture({ image: true });
        const start = f.clock.now({});
        try {
            const { record, blob } = await scheduleImage({ f, blobName: 'picture.png' });
            await f.answer({ operationId: 'scheduled-image', choice: 'allow' });
            const media = f.services.media!;
            value({ result: await media.trash({ context: f.owner, assetId: record.id }) });
            value({ result: await media.purge({ context: f.owner, assetId: record.id }) });
            f.clock.now = () => start + DEFAULT_GC_GRACE_MS + 60 * 60_000;
            await f.reopenMedia().collectMediaBlobs();
            expect(Buffer.from(await f.readMediaBlob(blob))).toEqual(imageBytes);
        } finally { await f.close(); }
    });

    it('removes the bytes once the last use is gone', async () => {
        let draft: { draftId: string; revision: number } | undefined;
        const drafts = ({ f }: { f: UseFixture }) => bindPostDrafts({ unit: f.database.unit, clock: f.clock });
        const { f, collect, blob } = await purgeAfterUse({ async save({ f, id }) {
            draft = value({ result: await drafts({ f }).save({ context: f.owner, operationId: 'use-draft', request: { text: 'Picture post', mediaAssetIds: [id] } }) });
        } });
        try {
            await collect();
            expect(Buffer.from(await f.readMediaBlob(blob))).toEqual(imageBytes);
            value({ result: await drafts({ f }).remove({ context: f.owner, key: { draftId: draft!.draftId, revision: draft!.revision } }) });
            await collect();
            await expect(f.readMediaBlob(blob)).rejects.toThrow();
        } finally { await f.close(); }
    });

    it('keeps bytes whose deleted Library IDs are unknown', async () => {
        const { f, collect, blob } = await purgeAfterUse({});
        try {
            // Files deleted before this version left a tombstoned blob and no record of the IDs that used it.
            f.native.prepare('DELETE FROM server_media_purged_asset').run();
            await collect();
            expect(Buffer.from(await f.readMediaBlob(blob))).toEqual(imageBytes);
        } finally { await f.close(); }
    });

    it('keeps files stored before the upgrade, whose earlier IDs are unknown', () => {
        const native = new Database(':memory:');
        const run = ({ path }: { path: string }) => native.exec(readFileSync(new URL('../../../' + path, import.meta.url), 'utf8'));
        try {
            const earlier = migrationManifest.filter(entry => entry.version < 53);
            for (const entry of earlier) run(entry);
            native.prepare("INSERT INTO server_media_record VALUES ('owner','w','blob','old-bytes',?)").run(JSON.stringify({ workspaceId: 'w' }));
            run({ path: 'apps/server/migrations/0024_media_blob_gc.sql' });
            expect(native.prepare('SELECT sha256, asset_id FROM server_media_purged_asset').all()).toEqual([{ sha256: 'old-bytes', asset_id: '' }]);
        } finally { native.close(); }
    });

    it('finds a file named by an added skill, and reports none for folders that do not exist', async () => {
        const stateRoot = await mkdtemp(join(tmpdir(), 'om-media-use-'));
        const source = addedSkillUses({ stateRoot, filesystem: noteFilesystem });
        try {
            expect(await source.mentions({ ids: ['file-id'] })).toBe(false);
            expect(await workspaceNoteUses({ stateRoot, filesystem: noteFilesystem }).mentions({ ids: ['file-id'] })).toBe(false);
            await mkdir(join(stateRoot, 'addons', 'scope', 'skills', 'brand'), { recursive: true });
            await writeFile(join(stateRoot, 'addons', 'scope', 'skills', 'brand', 'SKILL.md'), 'Use LIB:file-id in emails.');
            expect(await source.mentions({ ids: ['file-id'] })).toBe(true);
            expect(await source.mentions({ ids: ['another-id'] })).toBe(false);
        } finally { await removeStateRoot({ path: stateRoot }); }
    });

    it('asks routines once they open, and keeps files while expected routines are not open', async () => {
        let open: MediaUseSource | undefined;
        const ask = async ({ routinesExpected }: { routinesExpected: boolean }) => {
            const uses = outsideMediaUses({ stateRoot: '/unused', filesystem: undefined, routinesExpected, routines: () => open });
            return Promise.all(uses.map(source => source.mentions({ ids: ['file-id'] })));
        };
        expect(await ask({ routinesExpected: true })).toEqual([true]);
        expect(await ask({ routinesExpected: false })).toEqual([false]);
        open = { mentions: async () => false };
        expect(await ask({ routinesExpected: true })).toEqual([false]);
    });

    it('finds a file named in any column of a database', async () => {
        const native = new Database(':memory:');
        try {
            native.exec('CREATE TABLE "odd name" (first TEXT, "second x" BLOB)');
            native.prepare('INSERT INTO "odd name" VALUES (?,?)').run(null, Buffer.from('logo file-id'));
            const source = databaseUses({ query: async ({ text, values = [] }) => ({
                rows: native.prepare(text).all(...values.length ? [Object.fromEntries(values.map((value, index) => [index + 1, value]))] : []) }) });
            expect(await source.mentions({ ids: ['missing', 'file-id'] })).toBe(true);
            expect(await source.mentions({ ids: ['missing'] })).toBe(false);
        } finally { native.close(); }
    });

    it('keeps the bytes when an outside store mentions the file or cannot be read', async () => {
        const { f, id, blob } = await purgeAfterUse({});
        try {
            const asked: (readonly string[])[] = [];
            const records = vi.spyOn(f.observer, 'observe');
            await f.reopenMedia({ uses: [{ async mentions({ ids }) { asked.push(ids); return true; } }] }).collectMediaBlobs();
            const broken = f.reopenMedia({ uses: [{ async mentions() { throw new Error('Fixture store unreadable'); } }] });
            await expect(broken.collectMediaBlobs()).rejects.toThrow('Fixture store unreadable');
            expect(asked).toEqual([[id]]);
            expect(records).toHaveBeenCalledWith(expect.objectContaining({ operation: 'server.media.cleanup', outcome: 'still_referenced' }));
            expect(Buffer.from(await f.readMediaBlob(blob))).toEqual(imageBytes);
        } finally { await f.close(); }
    });
});

it('purges and collects a file in a Library of more than 1,000 media rows', async () => {
    const f = await fixture();
    const start = f.clock.now({});
    try {
        const uploaded = value({ result: await f.media.uploadLibraryFile({ context: f.owner, bytes: imageBytes, filename: 'one.png' }) });
        const stored = f.native.prepare("SELECT payload FROM server_media_record WHERE kind='media'").pluck().get() as string;
        const copy = f.native.prepare("INSERT INTO server_media_record SELECT owner_id, workspace_id, kind, ?, ? FROM server_media_record WHERE kind='media' AND record_key=?");
        for (let index = 0; index < 1001; index++) {
            const id = 'copy-' + index;
            copy.run(id, JSON.stringify({ ...JSON.parse(stored), id, slug: id, source: { ...JSON.parse(stored).source, sha256: createHash('sha256').update(id).digest('hex') } }), uploaded.record.id);
        }
        value({ result: await f.media.trash({ context: f.owner, assetId: uploaded.record.id }) });
        expect(await f.media.purge({ context: f.owner, assetId: uploaded.record.id })).toMatchObject({ ok: true });
        vi.spyOn(f.clock, 'now').mockReturnValue(start + DEFAULT_GC_GRACE_MS + 60 * 60_000);
        await f.reopenMedia().collectMediaBlobs();
        await expect(f.readMediaBlob(uploaded.blob)).rejects.toThrow();
    } finally { await f.close(); }
});

it('stores a Jini 0.7.4 image upload and original rendition through the SQL media boundary', async () => {
    const f = await fixture();
    try {
        const media = f.reopenMedia();
        const digest = createHash('sha256').update(imageBytes).digest('hex');
        const input = { context: f.owner, bytes: imageBytes, filename: 'attachment.png', kind: 'media' as const, contentTypes: ['image/png'] };
        const staged = value({ result: await media.uploadAttachment({ ...input, batchId: 'fixture-selection' }) });
        expect(staged.record).toMatchObject({ captions: null });
        const stored = f.native.prepare("SELECT payload FROM server_media_record WHERE kind='rendition' AND json_extract(payload,'$.assetId')=?")
            .get(staged.record.id) as { payload: string };
        expect(JSON.parse(stored.payload)).toMatchObject({ transformName: 'original', sha256: digest });
        value({ result: await media.rollbackAttachments({ context: f.owner, batchId: 'fixture-selection' }) });
        const uploaded = value({ result: await media.uploadAttachment(input) });
        const read = value({ result: await f.reopenMedia().readAttachment({ context: f.owner, assetId: uploaded.record.id, maxBytes: 1024 }) });
        expect(read.asset.blob.sha256).toBe(digest);
        expect(Buffer.from(read.bytes)).toEqual(imageBytes);
    } finally { await f.close(); }
});

const failedRender: SandboxImageRenderer = async () => ({ ok: false, error: { code: 'unavailable', message: 'No fixture image', retryable: false } });

/** Synthetic persisted provider observation; no tools/list or vendor acceptance is implied. */
async function unknownCreative(required: { fixture: Awaited<ReturnType<typeof fixture>>; generationId: string; prompt?: string }): Promise<GenerationStatus> {
    const f = required.fixture;
    await f.call({ name: 'om_creative_generate', operationId: required.generationId,
        input: { prompt: required.prompt ?? 'Fixture image', surface: 'image', model: 'sandbox', rightsEvidenceId: 'fixture-rights', deadlineAt: f.clock.now({}) + 60000 } });
    await f.workers.processOne();
    const row = f.native.prepare('SELECT status_json FROM creative_generation_request WHERE generation_id=?').get(required.generationId) as { status_json: string };
    const original = JSON.parse(row.status_json) as GenerationStatus;
    const status: GenerationStatus = { ...original, state: 'unknown', providerJobId: 'fixture-job',
        operation: { schemaVersion: 1, id: original.asyncOperationId!, providerId: 'fixture', routeKey: 'fixture',
            ownerRef: JSON.stringify([f.owner.scope.ownerId, f.owner.scope.workspaceId, original.generationId]), status: 'unknown',
            attempts: 1, maxAttempts: 1, deadlineAt: original.request.deadlineAt, nextPollAt: f.clock.now({}), leaseOwner: null, leaseExpiresAt: null,
            state: { jobId: 'fixture-job' }, result: null, error: { code: 'DEADLINE_EXPIRED', message: 'Synthetic unknown outcome' }, createdAt: f.clock.now({}), updatedAt: f.clock.now({}) } };
    f.native.prepare('UPDATE creative_generation_request SET status_json=? WHERE generation_id=?').run(JSON.stringify(status), required.generationId);
    return status;
}

describe('shared generation completion', () => {
    for (const mode of ['outcome', 'throw'] as const) it('reaches boot readiness after creative recovery ' + mode, async () => {
        const directory = await mkdtemp(join(tmpdir(), 'om-recovery-'));
        const studioRoot = join(directory, 'studio');
        const events: ObserverEvent[] = [];
        let server: BootedServer | undefined;
        const bind = creativeComposition.bindSandboxCreative;
        const spy = vi.spyOn(creativeComposition, 'bindSandboxCreative').mockImplementation(input => {
            const binding = bind(input);
            binding.service.recover = async () => {
                if (mode === 'throw') throw new Error('Opaque recovery failure');
                return { ok: false, error: { code: 'unavailable', message: 'Recovery unavailable', retryable: true } };
            };
            return binding;
        });
        try {
            await mkdir(studioRoot); await writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Fixture</title>');
            const ids = { next: () => randomUUID() };
            const io = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)), studioRoot, ready() {} });
            const booted = await bootServer({ env: { OM_STATE_ROOT: join(directory, 'state'), OM_PORT: '0' }, ids,
                clock: { now: () => 1792000000123 }, observer: { observe(event) { events.push(event); } }, io: { ...io, schedule: () => () => {},
                    agentEffects: { runtime: { ids, env: {}, async fetch(url) {
                        if (new URL(String(url)).pathname !== '/internal/v1/health') throw new Error('Unexpected fixture agent request');
                        return Response.json({ ok: true, value: { protocolVersion: 1, ready: true, runtime: 'available' } });
                    },
                        deadline: { create: () => ({ signal: new AbortController().signal, dispose() {} }) } },
                        async launch() { return { ok: true, value: { origin: 'http://127.0.0.1:9999', pid: 1, async stop() { return { ok: true, value: undefined }; } } }; } } } });
            server = value({ result: booted });
            expect(events).toContainEqual(expect.objectContaining({ operation: 'server.boot', outcome: 'ready' }));
            expect(events).toContainEqual(expect.objectContaining({ operation: 'server.boot.creative', outcome: 'unavailable' }));
        } finally { spy.mockRestore(); await server?.stop({}); await removeStateRoot({ path: directory }); }
    });
    for (const authority of ['revoked', 'expired'] as const) it('does not fetch a verified URL again when authority is ' + authority, async () => {
        const f = await fixture({ render: failedRender });
        try {
            const saved = await unknownCreative({ fixture: f, generationId: 'url-authority' });
            const { prompt, surface, model, rightsEvidenceId, deadlineAt } = saved.request;
            const creative = f.services.creative!;
            const effect = value({ result: await creative.prepareEffect({ context: f.owner, call: { name: 'om_creative_generate', operationId: saved.request.operationId,
                input: { prompt, surface, model, rightsEvidenceId, deadlineAt } } }) });
            const card = value({ result: await creative.safety.prepareApproval({ context: f.owner, request: effect }) });
            value({ result: await f.services.confirmations!.confirm({ context: f.owner, approver: { kind: 'local_token', ownerId: f.owner.scope.ownerId, deviceId: 'fixture', tokenId: 'fixture-token' },
                response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
            const unknown = { ...saved, request: { ...saved.request, approvalId: card.cardId } };
            f.native.prepare('UPDATE creative_generation_request SET status_json=? WHERE generation_id=?').run(JSON.stringify(unknown), unknown.generationId);
            const input = { context: { ...f.owner, principal: { kind: 'service' as const, serviceId: 'fixture-verifier' } }, generationId: unknown.generationId,
                completion: { asyncOperationId: unknown.asyncOperationId!, providerJobId: 'fixture-job',
                    output: { kind: 'url' as const, sourceUrl: imageUrl, expectedDigest: createHash('sha256').update(imageBytes).digest('hex') } } };
            f.failImport({ reject: true });
            expect(await f.services.creative!.service.ingestVerifiedCompletion(input)).toMatchObject({ ok: false });
            expect(f.fetched).toEqual([imageUrl]);
            f.failImport({ reject: false });
            if (authority === 'revoked') value({ result: await f.services.confirmations!.revoke({ context: f.owner, cardId: unknown.request.approvalId! }) });
            else { const now = f.clock.now({}); f.clock.now = () => now + 300001; }
            expect(await f.services.creative!.service.refreshJob(input)).toMatchObject({ ok: false, error: { code: authority === 'revoked' ? 'forbidden' : 'expired' } });
            expect(f.fetched).toEqual([imageUrl]);
            const row = f.native.prepare('SELECT status_json FROM creative_generation_request WHERE generation_id=?').get(unknown.generationId) as { status_json: string };
            expect(JSON.parse(row.status_json)).toMatchObject({ verifiedCompletion: input.completion, assetIds: [], operation: { status: 'unknown' } });
            expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='creative.generate'").get()).toEqual({ count: 1 });
        } finally { await f.close(); }
    });
    for (const length of [16000, 16001, 32768]) it('preserves prompt evidence and imports at prompt length ' + length, async () => {
        const f = await fixture({ render: failedRender });
        try {
            const prompt = 'p'.repeat(length);
            const unknown = await unknownCreative({ fixture: f, generationId: 'long-prompt', prompt });
            const input = { context: { ...f.owner, principal: { kind: 'service' as const, serviceId: 'fixture-verifier' } }, generationId: unknown.generationId,
                completion: { asyncOperationId: unknown.asyncOperationId!, providerJobId: 'fixture-job',
                    output: { kind: 'url' as const, sourceUrl: imageUrl, expectedDigest: createHash('sha256').update(imageBytes).digest('hex') } } };
            const completed = value({ result: await f.services.creative!.service.ingestVerifiedCompletion(input) });
            expect(completed.request.prompt).toBe(prompt);
            expect(completed.assetIds).toHaveLength(1);
            const evidence = f.native.prepare("SELECT payload FROM om_media_evidence WHERE kind='provenance' AND operation_id=?").all(unknown.request.operationId) as { payload: string }[];
            expect(evidence.length).toBeGreaterThan(0);
            for (const row of evidence) expect(JSON.parse(row.payload)).toMatchObject({ generationId: unknown.generationId, quoteId: unknown.quote.quoteId,
                prompt: length <= 16000 ? prompt : null });
            expect(value({ result: await f.services.creative!.service.refreshJob(input) }).request.prompt).toBe(prompt);
            expect(f.fetched).toEqual([imageUrl]);
        } finally { await f.close(); }
    });
    it('polls a bounded creative page on empty outbox ticks and carries its cursor to the next tick', async () => {
        const f = await fixture();
        try {
            const requests: GenerationPollRequest[] = [];
            const creative = f.services.creative!;
            creative.service = { ...creative.service, async pollDue(input) {
                requests.push(input.request);
                return { ok: true, value: { claimed: requests.length === 2 ? 1 : 0, completed: 0, failed: 0, pending: 0, unknown: 0, reconcileCursor: requests.length === 1 ? 'next-generation' : null } };
            } };
            value({ result: f.workers.start({}) });
            await f.tick(); await f.tick(); await f.tick();
            expect(requests).toHaveLength(3);
            expect(requests[0]).toMatchObject({ limit: 1, leaseMs: 60000 });
            expect(requests[0].cursor).toBeUndefined();
            expect(requests[1].cursor).toBe('next-generation');
            expect(requests[2].cursor).toBeUndefined();
            expect(f.native.prepare('SELECT COUNT(*) AS count FROM job').get()).toEqual({ count: 0 });
        } finally { await f.close(); }
    });
    it('rests an empty outbox for three ticks, even when the clock does not move', async () => {
        const f = await fixture();
        try {
            let claims = 0;
            const transaction = f.database.unit.transaction.bind(f.database.unit);
            Object.assign(f.database.unit, { transaction: (input: Parameters<typeof transaction>[0]) => { claims += 1; return transaction(input); } });
            const creative = f.services.creative!;
            creative.service = { ...creative.service, async pollDue() {
                return { ok: true, value: { claimed: 0, completed: 0, failed: 0, pending: 0, unknown: 0, reconcileCursor: null } };
            } };
            value({ result: f.workers.start({}) });
            await f.tick();
            const first = claims;
            await f.tick(); await f.tick(); await f.tick();
            expect(claims).toBe(first);
            await f.tick();
            expect(claims).toBeGreaterThan(first);
        } finally { await f.close(); }
    });
    it('waits five seconds after a creative poll that found nothing due', async () => {
        const f = await fixture();
        try {
            let now = f.clock.now({}); let polls = 0;
            Object.assign(f.clock, { now: () => now });
            const creative = f.services.creative!;
            creative.service = { ...creative.service, async pollDue() {
                polls += 1;
                return { ok: true, value: { claimed: 0, completed: 0, failed: 0, pending: 0, unknown: 0, reconcileCursor: null } };
            } };
            value({ result: f.workers.start({}) });
            await f.tick(); await f.tick(); now += 4999; await f.tick();
            expect(polls).toBe(1);
            now += 1; await f.tick();
            expect(polls).toBe(2);
        } finally { await f.close(); }
    });
    it('waits five seconds after a creative poll that failed', async () => {
        const f = await fixture();
        try {
            let now = f.clock.now({}); let polls = 0;
            Object.assign(f.clock, { now: () => now });
            const creative = f.services.creative!;
            creative.service = { ...creative.service, async pollDue() {
                polls += 1;
                return { ok: false, error: { code: 'unavailable', message: 'Generation runtime unavailable', retryable: false } };
            } };
            value({ result: f.workers.start({}) });
            await f.tick(); await f.tick(); now += 4999; await f.tick();
            expect(polls).toBe(1);
            now += 1; await f.tick();
            expect(polls).toBe(2);
        } finally { await f.close(); }
    });
    it('imports a verified URL into canonical SQL/file media and preserves asset identity across retry and rebind', async () => {
        const f = await fixture({ render: failedRender });
        try {
            const unknown = await unknownCreative({ fixture: f, generationId: 'late-url' });
            const worker = { ...f.owner, principal: { kind: 'service' as const, serviceId: 'fixture-verifier' } };
            const input = { context: worker, generationId: unknown.generationId,
                completion: { asyncOperationId: unknown.asyncOperationId!, providerJobId: 'fixture-job',
                    output: { kind: 'url' as const, sourceUrl: imageUrl, expectedDigest: createHash('sha256').update(imageBytes).digest('hex') } } };
            const first = value({ result: await f.services.creative!.service.ingestVerifiedCompletion(input) });
            const duplicate = value({ result: await f.services.creative!.service.ingestVerifiedCompletion(input) });
            expect(duplicate.assetIds).toEqual(first.assetIds);
            expect(first.assetIds).toHaveLength(1);
            expect(duplicate.operation).toEqual(unknown.operation);
            const assets = value({ result: await f.reopenMedia().list({ context: f.owner, query: { limit: 100 } }) });
            expect(assets.items.map(asset => asset.record.id)).toEqual(first.assetIds);
            expect(Buffer.from(await f.readMediaBlob({ storageKey: assets.items[0].blob.storageKey }))).toEqual(imageBytes);
            const status = value({ result: await f.services.creative!.service.refreshJob({ context: f.owner, generationId: unknown.generationId }) });
            expect(status.assetIds).toEqual(first.assetIds);
            expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='creative.generate'").get()).toEqual({ count: 1 });
        } finally { await f.close(); }
    });
    it('retains verified byte output and returns an explicit unsupported boundary without inventing an asset', async () => {
        const f = await fixture({ render: failedRender });
        try {
            const unknown = await unknownCreative({ fixture: f, generationId: 'late-bytes' });
            const input = { context: { ...f.owner, principal: { kind: 'service' as const, serviceId: 'fixture-verifier' } }, generationId: unknown.generationId,
                completion: { asyncOperationId: unknown.asyncOperationId!, providerJobId: 'fixture-job',
                    output: { kind: 'bytes' as const, result: { bytesBase64: imageBytes.toString('base64'), providerNote: 'fixture' } } } };
            expect(await f.services.creative!.service.ingestVerifiedCompletion(input)).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
            expect(await f.services.creative!.service.refreshJob(input)).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
            const row = f.native.prepare('SELECT status_json FROM creative_generation_request WHERE generation_id=?').get(unknown.generationId) as { status_json: string };
            expect(JSON.parse(row.status_json)).toMatchObject({ verifiedCompletion: input.completion, assetIds: [], operation: { status: 'unknown' } });
            expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='creative.generate'").get()).toEqual({ count: 1 });
        } finally { await f.close(); }
    });
});

function assertCatalogParity({ definitions }: { definitions: readonly OmToolDefinition[] }): void {
    const mounted = mountedRouteVariants();
    expect(parityFailures({ mounted, definitions })).toEqual([]);
    expect(routeDispositions.get('POST /api/dev/events')).toMatchObject({ kind: 'exempt', reason: 'inbound-callback' });
    expect(parityFailures({ mounted, definitions: definitions.filter(tool => tool.name !== 'om_resume_account') }))
        .toEqual([expect.stringContaining('om_resume_account')]);
    for (const name of ['integrations_plugin_secret_clear', 'integrations_oauth_client_clear']) {
        expect(parityFailures({ mounted, definitions: definitions.filter(tool => tool.name !== name) })).toEqual([expect.stringContaining(name)]);
        expect(parityFailures({ mounted, definitions: definitions.map(tool => tool.name === name ? { ...tool, policy: 'write', effects: ['write'] } : tool) }))
            .toEqual([expect.stringContaining('Sensitive operation lacks an effect binding')]);
    }
    const omitted = definitions.filter(tool => tool.name !== 'addons_uninstall' && tool.name !== 'om_media_purge');
    expect(parityFailures({ mounted, definitions: omitted }).sort()).toEqual([
        expect.stringContaining('addons_uninstall'), expect.stringContaining('om_media_purge'),
    ]);
    expect(effectFailures({ definitions })).toEqual([]);
    expect(effectFailures({ definitions: definitions.map(tool => tool.name === 'om_browser_stop' ? { ...tool, sideEffects: 'none' } : tool) }))
        .toEqual(['om_browser_stop: expected local, actual none']);
    const rejectsResume = definitions.map(tool => tool.name === 'om_browser_handoff' ? { ...tool,
        parse: ({ input }: { input: unknown }) => (input as { op?: string }).op === 'resume'
            ? { ok: false as const, error: { code: 'invalid_input' as const, message: 'Needs take-over', retryable: false } }
            : tool.parse({ input }),
    } : tool);
    expect(parityFailures({ mounted, definitions: rejectsResume })).toEqual([expect.stringContaining('handoff [resume]')]);
    const references = studioToolReferences();
    const unknown = references.filter(ref => !definitions.some(tool => tool.name === ref.name));
    expect(unknown).toEqual([]);
}

it('reports new and stale mounted routes, and refuses typed exemptions for sensitive operations', () => {
    const added = mountedRouteVariants({ ownerSource: "switch (required.request.method + ' ' + required.request.path) { case 'POST /api/new': break; }" });
    expect(added).toContain('POST /api/new');
    const sensitive = new Set(['POST /api/spend']);
    const dispositions = new Map(routeDispositions);
    dispositions.set('POST /api/spend', { kind: 'exempt', reason: 'human-act', detail: 'synthetic exemption' });
    const failures = parityFailures({ mounted: ['POST /api/new', 'POST /api/spend'], definitions: [], dispositions, gaps: {}, sensitive });
    expect(failures).toContain('Unclassified: POST /api/new');
    expect(failures).toContain('Sensitive route exempted: POST /api/spend');
    expect(failures).toContain('Stale parity evidence: GET /api/status');
    const secret = 'POST /api/addons/v1/integrations/plugin-secret';
    expect(routeDispositions.get(secret + ' [values=object]')).toMatchObject({ kind: 'exempt', reason: 'secret-once' });
    const clear = secret + ' [values=null]';
    const purge = 'POST /api/media/:id/purge';
    dispositions.set(clear, { kind: 'exempt', reason: 'secret-once', detail: 'invalid classification' });
    dispositions.set(purge, { kind: 'exempt', reason: 'human-act', detail: 'invalid classification' });
    const refused = parityFailures({ mounted: [clear, purge], definitions: [], dispositions, gaps: {} });
    expect(refused).toContain('Sensitive route exempted: ' + clear);
    expect(refused).toContain('Sensitive route exempted: ' + purge);
});

it('discovers entries added directly to browser dispatch and boot ingress', () => {
    const browserSource = readFileSync(new URL('../src/composition/browser.ts', import.meta.url), 'utf8')
        .replace('[browserRoutes.state]:', "'POST /api/browser/test-only': input => service.state(input, input.options),\n        [browserRoutes.state]:");
    const bootSource = readFileSync(new URL('../src/composition/index.ts', import.meta.url), 'utf8')
        .replace('if (isSandboxProxyRequest', "if (required.request.method === 'POST' && required.request.path === '/test-only') return sandboxProxyResponse({ origin });\n    if (isSandboxProxyRequest");
    const mounted = mountedRouteVariants({ browserSource, bootSource });
    expect(parityFailures({ mounted, definitions: [] })).toEqual(expect.arrayContaining([
        'Unclassified: POST /api/browser/test-only', 'Unclassified: POST /test-only',
    ]));
});

it('ratchets route variant counts and rejects stale baseline entries', () => {
    const route = 'POST /api/sandbox-fixture';
    const required = { definitions: [], dispositions: new Map(), gaps: { [route]: 1 } };
    expect(parityFailures({ ...required, mounted: [route] })).toEqual([]);
    expect(parityFailures({ ...required, mounted: [route, route] })).toEqual(['Unclassified: ' + route]);
    expect(parityFailures({ ...required, mounted: [] })).toEqual(['Stale parity evidence: ' + route]);
});

it('rejects unknown Studio tool IDs through constants, wrappers, spreads and data-action', () => {
    const source = `const id = 'fixture_unknown_constant';
        api.tool({ call: { name: id, input: {} } });
        function invoke(required: { name: 'fixture_unknown_wrapper' }) { api.tool({ call: { name: required.name, input: {} } }); }
        invoke({ name: 'fixture_unknown_wrapper' });
        const call = { name: 'fixture_unknown_spread', input: {} };
        api.tool({ call: { ...call, operationId: 'operation' } });
        const action = 'fixture_unknown_action';
        const element = <button data-action={action} />;
        api.tool({ call: external });`;
    expect(studioToolReferences({ sources: [{ file: 'fixture.tsx', source }] }).map(ref => ref.name)).toEqual([
        'fixture_unknown_constant', 'fixture_unknown_wrapper', 'fixture_unknown_spread', 'fixture_unknown_action', '<unresolved>',
    ]);
});

it('recognizes the exact optional catalog forwarder without exempting other optional calls', () => {
    const file = 'apps/studio/src/shared/api/tool-operation.ts';
    const source = `api.tool?.({ call: attempt.call, signal, trace });
        api.tool?.({ call: external });`;
    expect(studioToolReferences({ sources: [{ file, source }] }).map(ref => ref.name)).toEqual(['<unresolved>']);
});

const unavailable = async (): Promise<Outcome<never>> => ({
    ok: false, error: { code: 'unavailable', message: 'Catalog fixture has no external bindings', retryable: false },
});

function catalogAddonFixture(): NonNullable<Parameters<typeof buildOmToolDefinitions>[0]['addons']> {
    return {
        addons: { list: async () => ({ ok: true, value: { items: [], cursor: null } }),
            install: unavailable, setEnabled: unavailable, uninstall: unavailable, describe: unavailable },
        integrations: { list: unavailable, disconnect: unavailable, oauthStatus: unavailable, startOAuth: unavailable,
            pluginSecretStatus: unavailable, conversionSettings: unavailable, setConversionSettings: unavailable },
        observer: { observe() {} },
    };
}

function bootOnlyDefinitions({ fixture: f }: { fixture: Awaited<ReturnType<typeof fixture>> }): OmToolDefinition[] {
    // These definitions are constructed for inspection without calling any vendor or frontend.
    const common = { ...f, unit: f.database.unit, confirmations: f.services.confirmations! };
    const activation = bindCampaignActivation({ ...common, jobs: bindAgentPluginJobs(common), open: unavailable, deployment: unavailable,
        accountLocks: createMemoryAccountDispatchLock({ ids: f.ids }),
        host: { mode: 'desktop', drafts: f.services.campaigns, repo: f.safety, ids: f.ids,
            audit: createMemorySafetyAudit({}), policy: createMemorySpendPolicy({}), billingProof: unavailable } });
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} },
        clock: { nowMs: () => f.clock.now({}) }, idGenerator: { newId: () => f.ids.next({}) }, defaultChannel: 'mcp-ui' });
    const connection = createIntegrationConnectionCard({ ids: f.ids, readCredentialCards: unavailable,
        integrations: { connect: unavailable, list: unavailable, setOAuthClient: unavailable, setPluginSecret: unavailable },
        addons: { setEnabled: unavailable }, frontend: { async surface() { throw new Error('Unexpected fixture surface'); } }, surfaceExchanges });
    return [activation.definition, connection, adChoicesTool({ context: f.owner, ids: f.ids }),
        setupCheckTool({ repo: { listAccountBindings: unavailable } }),
        bindAccountTool({ ...f, context: f.owner, repo: f.services.accountBindings! as Parameters<typeof bindAccountTool>[0]['repo'] })];
}

async function parityCatalog({ fixture: f }: { fixture: Awaited<ReturnType<typeof fixture>> }): Promise<{
    services: typeof f.services; definitions: readonly OmToolDefinition[];
}> {
    const campaignDeployment = bindPausedCampaignDeployment({ unit: f.database.unit, repo: f.services.campaigns,
        clock: f.clock, ids: f.ids, observer: f.observer,
        inspect: unavailable, prepare: unavailable, definitions: unavailable, execute: unavailable, read: unavailable });
    const driver = createMemoryBrowserDriver({ pages: {} });
    const browser = { service: {} as never, capabilities: async () => ({ ok: true as const, value: driver.capabilities({}) }), setPostingAccount: unavailable };
    const reporting = { results: unavailable, enqueue: unavailable, defaultAccount: unavailable };
    const mediaSharing = createMediaSharing({ media: f.reopenMedia(), providers: [], clock: f.clock,
        store: createMediaShareStore({ db: f.database.workspace }), jobs: { run: unavailable },
        connections: { current: async () => undefined, token: unavailable }, locked: ({ work }) => work() });
    const localAccess = await bindLocalAccessSettings({ db: f.database.workspace, scope: f.owner.scope, ownerKey: 'fixture-local-owner-key',
        sealFile: { async read() { return undefined; }, async rotate() { throw new Error('Unexpected fixture seal rotation'); } } });
    const diagnostics: OwnerServices['observability'] = {
        exportSettings: { get: () => ({ ok: true, value: { settings: { enabled: false }, environmentConfigured: false } }),
            set: unavailable, validate: unavailable, storeCredential: unavailable },
        async summary() { throw new Error('Unexpected fixture summary'); },
        trace() { throw new Error('Unexpected fixture trace'); },
        record() { throw new Error('Unexpected fixture span'); },
    };
    const services = { ...f.services, observability: diagnostics, tracking: { snippet: unavailable, readiness: unavailable }, reporting, mediaSharing, localAccess,
        formSettings: { forms: f.forms.forms, publications: f.forms.publications, clock: f.clock, ids: f.ids },
        alerts: { list: unavailable, acknowledge: unavailable }, budgetAlerts: { get: unavailable, setSwitch: unavailable, setLink: unavailable }, usage: { settings: () => ({ enabled: true }), setSettings: async ({ enabled }: { enabled: boolean }) => ({ enabled }) }, browser, campaignDeployment, campaignPause: unavailable,
        postDrafts: bindPostDrafts({ unit: f.database.unit, clock: f.clock }),
        savedReports: bindSavedReports({ unit: f.database.unit, clock: f.clock }), audience: bindAudience({ unit: f.database.unit, clock: f.clock, leads: f.services.leads! }) };
    const providerSettings = { unit: { transaction: unavailable }, addons: { list: unavailable }, agentPluginState: unavailable } as never;
    const addons = catalogAddonFixture();
    const backends = bindAgentPluginBackends({ addons: addons.addons, mode: 'read_only', unit: f.database.unit,
        clock: f.clock, state: async () => null, integrations: { list: unavailable } } as unknown as Parameters<typeof bindAgentPluginBackends>[0]);
    const base = value({ result: await buildOmToolDefinitions({ context: f.owner, services, providerSettings, addons,
        siteGuide: siteGuideDefinition({ invoke: unavailable }) }) });
    const office = bindOffice({ db: f.native, unit: f.database.unit, ids: f.ids,
        files: bindOfficeFiles({ media: f.media, openCapture: async () => { throw new Error('The catalog fixture has no browser'); } }) });
    expect(base.some(tool => tool.name === 'om_account_bind')).toBe(false);
    const documents = bindOfficeDocuments({ ...f.database, ids: f.ids });
    const documentTools = officeDocumentTools({ documents, files: bindOfficeDocumentFiles({ media: f.media, env: process.env, platform: process.platform }) });
    const library = bindOfficeLibrary({ media: f.media });
    const sheetTools = officeSheetTools({ sheets: bindOfficeSheets(f.database), library, ids: f.ids });
    const listLibrary = listOfficeLibrary({ media: f.media });
    const pdfTools = officePdfTools({ library: { ...library, listPdfs: input => listLibrary({ ...input, pattern: /\.pdf$/iu }) } });
    const hosted = bindHostedConnectors({ kernel: f.database.kernel, workspaceId: f.owner.scope.workspaceId, principalId: f.owner.scope.ownerId,
        clock: f.clock, observer: f.observer, origin: () => null, loadKey: async () => new Uint8Array(32),
        http: { guard: createOAuthUrlGuard({ assertAllowed() {} }), fetchFn: async () => { throw new Error('Unexpected connector transport'); } } });
    const connectorTools = connectorCatalogDefinitions({ hosted, catalog: {
        list: async () => ({ listings: [], dropped: 0, stale: false, nextCursor: null }), find: async () => undefined,
    } });
    // The Automations page calls these; only their definitions are needed, so no scheduler runs.
    const scheduler = await bundledScheduler({ projectRoot: fileURLToPath(new URL('../../..', import.meta.url)) });
    const schedulerTools = value({ result: bindSchedulerTools({ plugin: scheduler!.plugin, port: () => ({}), timeZone: 'UTC', now: () => f.clock.now({}) }) });
    const definitions = [...base, ...value({ result: await backends.definitions({ context: f.owner }) }), ...office.definitions,
        ...documentTools, ...sheetTools, ...pdfTools, ...connectorTools, ...schedulerTools, ...bootOnlyDefinitions({ fixture: f })];
    return { services, definitions };
}

describe('real feature catalog composition', () => {
    it('uploads an owner PNG and persists the original rendition digest', async () => {
        const png = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#4499dd' } }).png().toBuffer();
        const f = await fixture({ decodeWithSharp: true });
        try {
            const upload = ({ name, batch }: { name: string; batch?: string }) => handleOwnerRequest({ context: f.owner, services: f.services, request: {
                method: 'POST', path: '/api/attachments', query: { name, ...(batch ? { batch } : {}) },
                async readRawBody() { return { ok: true, value: png }; },
            } });
            const response = await upload({ name: 'fixture.png' });
            expect(response).toMatchObject({ status: 200, body: { ok: true } });
            expect(await upload({ name: 'staged.png', batch: 'fixture-batch' })).toMatchObject({ status: 200, body: { ok: true } });
            const { items } = value({ result: await f.reopenMedia().list({ context: f.owner, query: { limit: 10 } }) });
            expect(items).toHaveLength(1);
            const [asset] = items;
            expect(response.body).toEqual({ ok: true, value: { path: asset.record.id, name: 'fixture.png', kind: 'image', size: png.length } });
            expect(asset.record.captions).toBeNull();
            const reader = f.native.prepare("SELECT payload FROM server_media_record WHERE kind='rendition' ORDER BY record_key").pluck();
            const renditions = reader.all().map(payload => JSON.parse(String(payload)));
            const original = { transformName: 'original', storageKey: asset.blob.storageKey, sha256: createHash('sha256').update(png).digest('hex') };
            expect(renditions).toMatchObject([original, original]);
            expect(renditions).toContainEqual(expect.objectContaining({ assetId: asset.record.id }));
            expect(Buffer.from(await f.readMediaBlob({ storageKey: asset.blob.storageKey }))).toEqual(png);
        } finally { await f.close(); }
    });

    it.each([null, 'commit_failed', 'rollback_failed', 'release_after_failure'])('preserves measure denials only after checked rollback: %s', async code => {
        const f = await fixture();
        try {
            const repo = createSqlMeasureRepo({ database: { ...f.database.workspace, async transaction(input) {
                try { return await f.database.workspace.transaction(input); }
                catch (error) {
                    if (!code) throw error;
                    throw Object.assign(new Error('Uncertain cleanup', { cause: error instanceof Error ? error.cause : error }), { code });
                }
            } }, jobs: { async enqueue() {
                return { ok: false, error: { code: 'forbidden', message: 'Fixture conversion denied', retryable: false } };
            } } });
            const event = { eventId: 'denied', definitionId: 'signup', subjectId: 'subject', occurredAt: 100,
                destination: 'account:google', purpose: 'conversion_measurement', identifierDigests: { click_id: 'a'.repeat(64) } };
            expect(await repo.appendConversion({ source: { sourceId: 'fixture', scope: f.owner.scope, authenticationRevision: 1, context: f.owner }, event }))
                .toMatchObject({ ok: false, error: { code: code ? 'unavailable' : 'forbidden' } });
            expect(f.native.prepare('SELECT COUNT(*) AS count FROM measure_conversion_event').get()).toEqual({ count: 0 });
            const result = await f.database.unit.transaction({ work: async ({ session }) => {
                await session.query({ text: 'INSERT INTO workspace_connection_scope(owner_id,workspace_id,connection_id) VALUES($1,$2,$3)', values: [f.owner.scope.ownerId, f.owner.scope.workspaceId, 'rolled-back'] });
                return session.transaction({ work: async ({ session: joined }) => {
                    expect(joined).toBe(session);
                    return { ok: false as const, error: { code: 'conflict' as const, message: 'Denied', retryable: false } };
                } });
            } });
            expect(result.ok).toBe(false);
            expect(f.native.prepare('SELECT connection_id FROM workspace_connection_scope').all()).toEqual([]);
        } finally { await f.close(); }
    });
    it('saves and retrieves a multi-destination neutral draft locally without remote creation or outbox intent', async () => {
        const f = await fixture();
        try {
            const before = f.native.prepare('SELECT id FROM job').all();
            const { record } = value({ result: await f.reopenMedia().uploadAttachment({ context: f.owner, bytes: imageBytes,
                filename: 'campaign.png', kind: 'media', contentTypes: ['image/png'] }) });
            const campaign: NeutralCampaignLaunch = { schemaVersion: 2, operationId: 'local-neutral', name: 'Traffic', objective: 'traffic', schedule: { window: { start: 1792100000000, end: 1792200000000 }, timezone: 'UTC' }, audience: { countries: ['US'] }, ads: [{ creativeId: record.id, destinationUrl: 'https://sandbox.example.test/offer' }], creativeDigest: createHash('sha256').update(imageBytes).digest('hex'), targets: ['meta-ads', 'linkedin-ads'].map(pluginId => ({ pluginId, connectionId: 'unconnected', accountId: '123', dailyBudget: { minorUnits: 500, currency: 'USD' }, expectedExposure: { minorUnits: 2000, currency: 'USD' } })) };
            const result = await f.call({ name: 'om_campaign_save_local', input: campaign });
            expect(result.status).toBe('completed');
            const saved = (result as unknown as { output: { campaignId: string; campaign: unknown } }).output;
            expect(saved.campaign).toEqual(campaign);
            expect(await f.call({ name: 'om_campaign_get_local', input: { campaignId: saved.campaignId } })).toMatchObject({ status: 'completed', output: saved });
            expect(f.native.prepare('SELECT id FROM job').all()).toEqual(before);
        } finally { await f.close(); }
    });
    it('rejects a connection ID used as a plugin ID before reviewing a neutral draft', async () => {
        const f = await fixture();
        const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture denied', retryable: false } });
        const addon = { id: 'fixture-ads', kind: 'agent-plugin' as const, name: 'Fixture Ads', description: '', version: '1', revision: 'fixture-revision', enabled: false };
        const addons = { observer: { observe() {} }, addons: {
            async list() { return { ok: true as const, value: { items: [addon], cursor: null } }; },
            describe: unavailable, install: unavailable, setEnabled: unavailable, uninstall: unavailable,
        }, integrations: { list: unavailable, disconnect: unavailable } };
        const now = 1792000000123;
        const tools = createOmTools({ definitions: input => buildOmToolDefinitions({ ...input, services: f.services, addons }),
            clock: { now: () => now }, observer: addons.observer, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }) });
        try {
            const campaign = { schemaVersion: 2, operationId: 'draft', name: 'Traffic', objective: 'traffic', schedule: { window: { start: now, end: now + 86400000 }, timezone: 'UTC' },
                audience: { countries: ['US'] }, ads: [{ destinationUrl: 'https://fixture.invalid/offer' }] };
            const budget = { currency: 'USD', minorUnits: 500 };
            const target = { connectionId: 'fixture-connection', accountId: '123', dailyBudget: budget, expectedExposure: budget };
            const call = { name: 'om_campaign_save_local', operationId: 'swapped-id', input: { ...campaign, targets: [{ ...target, pluginId: target.connectionId }] } };
            expect(await tools.dispatch({ context: f.owner, call })).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('targets.pluginId') } });
            expect(await tools.card({ context: f.owner, operationId: call.operationId })).toEqual({ ok: true, value: null });
            const corrected = { ...call, operationId: 'correct-id', input: { ...campaign, targets: [{ ...target, pluginId: addon.id }] } };
            expect(await tools.dispatch({ context: f.owner, call: corrected })).toMatchObject({ ok: true, value: { status: 'completed' } });
        } finally { await tools.dispose({}); await f.close(); }
    });
    it('checks plugin IDs for a wrapped draft without state and skips the check for a paused plan', async () => {
        const f = await fixture();
        const unavailable = async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'Fixture denied', retryable: false } });
        const addon = { id: 'fixture-ads', kind: 'agent-plugin' as const, name: 'Fixture Ads', description: '', version: '1', revision: 'fixture-revision', enabled: false };
        const addons = { observer: { observe() {} }, addons: {
            async list() { return { ok: true as const, value: { items: [addon], cursor: null } }; },
            describe: unavailable, install: unavailable, setEnabled: unavailable, uninstall: unavailable,
        }, integrations: { list: unavailable, disconnect: unavailable } };
        const now = 1792000000123;
        const tools = createOmTools({ definitions: input => buildOmToolDefinitions({ ...input, services: f.services, addons }),
            clock: { now: () => now }, observer: addons.observer, confirmations: f.services.confirmations, authorize: () => ({ ok: true, value: undefined }) });
        try {
            const budget = { currency: 'USD', minorUnits: 500 };
            const plan = { schemaVersion: 2, operationId: 'wrapped', name: 'Traffic', objective: 'traffic', schedule: { window: { start: now, end: now + 86400000 }, timezone: 'UTC' },
                audience: { countries: ['US'] }, ads: [{ destinationUrl: 'https://fixture.invalid/offer' }] };
            const target = { pluginId: 'unknown-plugin', connectionId: 'fixture-connection', accountId: '123', dailyBudget: budget, expectedExposure: budget };
            const unknown = { ...plan, targets: [target] };
            const known = { ...plan, targets: [{ ...target, pluginId: addon.id }] };
            const save = ({ operationId, input }: { operationId: string; input: ToolCall['input'] }) =>
                tools.dispatch({ context: f.owner, call: { name: 'om_campaign_save_local', operationId, input } });
            for (const [operationId, extra] of [['cost', { targetCostPerLead: budget }], ['offer', { offer: 'Spring offer' }]] as const) {
                expect(await save({ operationId, input: { campaign: unknown, ...extra } }))
                    .toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('targets.pluginId') } });
            }
            expect(await save({ operationId: 'known', input: { campaign: known, offer: 'Spring offer' } }))
                .toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(await save({ operationId: 'paused', input: { state: 'paused', campaign: { ...unknown, operationId: 'wrapped-paused' } } }))
                .toMatchObject({ ok: true, value: { status: 'completed' } });
        } finally { await tools.dispose({}); await f.close(); }
    });
    it('checks mounted route variants, Studio references and side effects against actual catalog bindings', async () => {
        const f = await fixture();
        try {
            const { services, definitions } = await parityCatalog({ fixture: f });
            assertCatalogParity({ definitions });
            const tools = createOmTools({ clock: f.clock, observer: { observe() {} }, confirmations: f.services.confirmations!,
                authorize: ({ context }) => context.scope.workspaceId === f.owner.scope.workspaceId ? { ok: true, value: undefined }
                    : { ok: false, error: { code: 'forbidden', message: 'Foreign scope', retryable: false } },
                definitions: async () => ({ ok: true, value: definitions }) });
            try {
                for (const name of ['om_assistant_cli_launches', 'om_browser_backends_list', 'om_browser_backend_get', 'om_browser_state']) {
                    const reply = await handleOwnerRequest({ request: { method: 'GET', path: '/api/tools/describe/' + name }, context: f.owner, services: { ...services, tools } });
                    expect(reply).toMatchObject({ status: 200, body: { ok: true, value: { name } } });
                    expect(await tools.describe({ context: f.agent, name })).toMatchObject({ ok: true, value: { name } });
                }
                const status = await tools.dispatch({ context: f.agent, call: { name: 'om_status', operationId: 'agent-status', input: {} } });
                expect(status).toMatchObject({ ok: true, value: { status: 'completed', output: { ready: true } } });
                expect(await tools.dispatch({ context: f.agent, call: { name: 'om_lead_conversions_get', operationId: 'lead-conversion-status', input: {} } }))
                    .toMatchObject({ ok: true, value: { status: 'completed', output: { enabled: false, hasAccountAccess: false } } });
                expect(await tools.dispatch({ context: f.agent, call: { name: 'om_lead_conversions_set', operationId: 'lead-conversion-change', input: { enabled: true } } }))
                    .toMatchObject({ ok: true, value: { status: 'completed', output: { enabled: true, hasAccountAccess: false } } });
                const stop = { name: 'om_lead_conversions_set', operationId: 'stop-conversions', input: { enabled: false } };
                const delegated: CallContext = { ...f.agent, runId: 'delegate', principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'delegate' } };
                expect(await tools.dispatch({ context: delegated, call: { ...stop, operationId: 'delegated-stop' } }))
                    .toMatchObject({ ok: true, value: { status: 'completed' } });
                expect(await tools.dispatch({ context: f.agent, call: stop })).toMatchObject({ ok: true, value: { status: 'completed', output: { enabled: false } } });
                expect(await tools.card({ context: f.agent, operationId: stop.operationId })).toEqual({ ok: true, value: null });
                const unavailableFrontend = await tools.dispatch({ context: f.agent, call: {
                    name: 'page.find_elements', operationId: 'agent-frontend', input: {} } });
                expect(unavailableFrontend).toMatchObject({ ok: false, error: { code: 'not_implemented', retryable: false } });
            } finally { await tools.dispose({}); }
            const missing = await handleOwnerRequest({ request: { method: 'POST', path: '/api/browser/stop' }, context: f.owner, services: f.services });
            expect(missing.status).toBe(503);
            for (const name of ['om_contacts_resolve', 'om_forms_publish', 'om_jobs_get', 'om_jobs_list', 'om_jobs_cancel', 'om_workspaces_list', 'om_audit_list', 'om_creative_generate', 'om_creative_status', 'om_creative_cancel', 'om_measure_report_cac', 'om_paid_sending_allowance_set']) {
                expect(definitions.some(tool => tool.name === name)).toBe(true);
            }
        } finally { await f.close(); }
    });
    it('returns an empty result for an unknown contact identifier', async () => {
        const f = await fixture();
        try {
            expect(await f.call({ name: 'om_contacts_resolve', input: { identifier: { kind: 'email', raw: 'absent@example.test' } } }))
                .toMatchObject({ status: 'completed', output: { found: false } });
        } finally { await f.close(); }
    });
    it('reviews the exact resume epoch and ends the halt only after the owner answers', async () => {
        const f = await fixture();
        try {
            f.services.accountLabel = async () => ({ ok: true, value: 'Sandbox Ads' });
            const accountId = 'sandbox-account';
            const halt = value({ result: await f.safety.halt({ context: f.owner, adAccountId: accountId }) });
            const call = { name: 'om_resume_account', operationId: 'resume-fixture', input: { accountId, haltEpoch: halt.epoch } };
            expect(await f.tools.dispatch({ context: f.agent, call })).toMatchObject({ ok: true, value: { status: 'pending' } });
            const card = value({ result: await f.tools.card({ context: f.agent, operationId: call.operationId }) });
            expect(card).toMatchObject({ allowedChoices: ['allow', 'cancel'], arguments: { tool: call.name, input: call.input },
                reviewTitle: 'Resume ads on Sandbox Ads. Paused campaigns stay paused until you turn them on.' });
            expect(await f.safety.snapshot({ context: f.owner, accountId })).toMatchObject({ ok: true, value: { halted: true } });
            if (!card) throw new Error('Resume card missing');
            expect(await f.tools.answer({ context: f.owner,
                approver: { kind: 'local_token', ownerId: f.owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
                response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' },
            })).toMatchObject({ ok: true });
            await vi.waitFor(async () => expect(await f.tools.operation({ context: f.agent, operationId: call.operationId }))
                .toMatchObject({ ok: true, value: { status: 'completed', output: { accountId, status: 'resumed' } } }));
            expect(await f.safety.snapshot({ context: f.owner, accountId })).toMatchObject({ ok: true, value: { halted: false } });
        } finally { await f.close(); }
    });
    it('halts an account from chat without a card', async () => {
        const f = await fixture();
        const tools = createOmTools({ clock: f.clock, observer: { observe() {} }, confirmations: f.services.confirmations,
            definitions: input => buildOmToolDefinitions({ ...input, services: f.services }), authorize: () => ({ ok: true, value: undefined }) });
        try {
            const call = { name: 'om_halt_account', operationId: 'halt-fixture', input: { accountId: 'sandbox-account' } };
            const delegated: CallContext = { ...f.agent, runId: 'delegate', principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'delegate' } };
            expect(await tools.dispatch({ context: delegated, call: { ...call, operationId: 'delegated-halt' } }))
                .toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(await tools.dispatch({ context: f.agent, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
            expect(value({ result: await tools.card({ context: f.agent, operationId: call.operationId }) })).toBeNull();
            expect(await f.safety.snapshot({ context: f.owner, accountId: 'sandbox-account' })).toMatchObject({ ok: true, value: { halted: true } });
        } finally { await tools.dispose({}); await f.close(); }
    });
    it('pauses a deployed campaign from the owner assistant tool surface without a card', async () => {
        const f = await fixture();
        const pause = vi.fn(async ({ campaignId }: { campaignId: string }) => ({ ok: true as const, value: { campaignId, status: 'paused' as const, remoteCampaigns: 1 } }));
        const services = { ...f.services, campaignPause: pause };
        const tools = createOmTools({ clock: f.clock, observer: { observe() {} }, confirmations: services.confirmations,
            definitions: input => buildOmToolDefinitions({ ...input, services }), authorize: () => ({ ok: true, value: undefined }) });
        const name = 'om_campaign_pause';
        const input = { campaignId: 'live-campaign' };
        try {
            const delegated: CallContext = { ...f.agent, runId: 'delegate', principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'delegate' } };
            expect(await tools.dispatch({ context: delegated, call: { name, input, operationId: 'delegated-pause' } }))
                .toMatchObject({ ok: true, value: { status: 'completed' } });
            const result = await tools.model.call({ callContext: f.agent, operationId: 'pause-live', name: META_TOOLS.execute, input: scriptedCall(name, input).input });
            expect(result, JSON.stringify(result)).toMatchObject({ structuredContent: { status: 'completed' } });
            expect(pause).toHaveBeenCalledTimes(2);
            expect(await tools.card({ context: f.agent, operationId: 'pause-live' })).toEqual({ ok: true, value: null });
        } finally { await tools.dispose({}); await f.close(); }
    });
    it('calls real contacts, form publication/preview, visitor verification and privacy services', async () => {
        const f = await fixture();
        try {
            const subject = await f.call({ name: 'om_contacts_upsert', input: { identifiers: [{ kind: 'email', raw: 'fixture@example.test' }] } });
            expect(subject.status).toBe('completed');
            const subjectId = (subject as unknown as { output: { subjectId: string } }).output.subjectId;
            expect(await f.call({ name: 'om_contacts_resolve', input: { identifier: { kind: 'email', raw: 'fixture@example.test' } } })).toMatchObject({ status: 'completed', output: { subjectId } });
            await f.call({ name: 'om_forms_publish', input: { publication: { publicationId: 'custom', formDefinitionId: 'custom-definition', slug: 'custom', version: 1, fields: [{ id: 'email', label: 'Email', type: 'email', required: true }], consent: [], publishedAt: f.clock.now({}) } } });
            expect(await f.call({ name: 'om_forms_preview', input: { slug: 'custom' } })).toMatchObject({ status: 'completed', output: { publicationId: 'custom' } });
            expect(await f.call({ name: 'om_forms_submissions', input: { publicationId: 'custom', page: { limit: 100 } } })).toMatchObject({ status: 'completed', output: { items: [] } });
            const issued = f.visits.issue({ context: f.owner });
            value({ result: await f.identity.webRepo.saveVisit({ context: f.owner, visit: issued.visit }) });
            expect(await f.call({ name: 'om_web_events_bind_visitor', input: { visitToken: issued.token, subjectId } })).toMatchObject({ status: 'completed' });
            const wrong = { ...f.owner, scope: { ...f.owner.scope, workspaceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' } };
            expect(await f.services.webEvents!.bindVisitor({ context: wrong, visitToken: issued.token, subjectId })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            const request = await f.call({ name: 'om_privacy_request_erasure', input: { subjectId } });
            expect(request).toMatchObject({ status: 'completed', output: { status: 'pending' } });
            const requestId = (request as unknown as { output: { requestId: string } }).output.requestId;
            expect(await f.call({ name: 'om_privacy_status', input: { requestId } })).toMatchObject({ status: 'completed', output: { requestId } });
        } finally { await f.close(); }
    });
    it('redacts structured backend failures before returning creative tool results', async () => {
        const f = await fixture();
        try {
            const binding = f.services.creative!;
            binding.service = { ...binding.service, async refreshJob() { return { ok: false, error: { code: 'unavailable', retryable: true, message: 'remote fixture-secret-do-not-display' } }; } };
            const definitions = value({ result: await buildOmToolDefinitions({ context: f.owner, services: f.services }) });
            const status = definitions.find(tool => tool.name === 'om_creative_status')!;
            const result = await status.invoke({ context: f.owner, input: { generationId: 'fixture' } });
            expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
            expect(JSON.stringify(result)).not.toContain('fixture-secret');
        } finally { await f.close(); }
    });
    it('creates paused sandbox campaigns, proposals and scoped links/reports without enabling launch', async () => {
        const f = await fixture();
        try {
            const creativeDigest = value({ result: digestArguments({ arguments: ['sandbox-creative'] }) });
            const draft = { operationId: 'draft-operation', connectionId: 'sandbox-campaigns', accountId: 'sandbox-account', name: 'Sandbox', objective: 'awareness', creativeIds: ['sandbox-creative'], creativeDigest, placements: ['feed'] };
            expect(omInputExamples.om_campaign_create_paused).toMatchObject({ connectionId: draft.connectionId, accountId: draft.accountId,
                creativeIds: draft.creativeIds, creativeDigest: draft.creativeDigest });
            expect(omInputExamples.om_campaign_create_paused).not.toHaveProperty('operationId');
            const created = await f.call({ name: 'om_campaign_create_paused', input: draft });
            expect(created).toMatchObject({ status: 'completed', output: { operationId: draft.operationId, desiredState: 'paused', observedState: 'paused' } });
            const campaignId = (created as unknown as { output: { campaignId: string } }).output.campaignId;
            expect(await f.call({ name: 'om_campaign_propose_launch', input: { campaignId, flight: { window: { start: f.clock.now({}), end: f.clock.now({}) + 10000 }, expectedExposure: { currency: 'USD', minorUnits: 10 }, timezone: 'UTC' } } })).toMatchObject({ status: 'completed', output: { campaignId } });
            expect(await f.call({ name: 'om_campaign_reconcile', input: { operationId: draft.operationId } })).toMatchObject({ status: 'completed', output: { status: 'submitted' } });
            expect(await f.call({ name: 'om_measure_create_link', input: { destinationUrl: 'https://sandbox.example.test/offer', campaignId, utm: { utm_source: 'fixture' } } })).toMatchObject({ status: 'completed' });
            expect(await f.call({ name: 'om_measure_report_cac', input: { definitionId: 'signup', accountId: 'sandbox-account', attributionWindow: '7d', window: { start: f.clock.now({}) - 1000, end: f.clock.now({}) }, currency: 'USD', timezone: 'UTC', attributionModel: 'last-touch-v1' } })).toMatchObject({ status: 'completed', output: { spend: { minorUnits: 0 }, conversions: 0, cacMinorUnits: null } });
            const definitions = value({ result: await buildOmToolDefinitions({ context: f.owner, services: f.services }) });
            expect(definitions.find(tool => tool.name === 'om_campaign_create_paused')?.policy).toBe('write');
            expect(definitions.some(tool => tool.name === 'om_campaign_launch')).toBe(false);
            expect(await f.tools.dispatch({ context: f.owner, call: { name: 'om_halt_account', operationId: 'halt-sandbox', input: { accountId: 'sandbox-account' } } }))
                .toMatchObject({ ok: true, value: { output: { remoteStatus: 'pending' } } });
            expect(await f.services.campaignWorkflow!.createPaused({ context: f.owner, draft: { ...draft, operationId: 'after-halt' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        } finally { await f.close(); }
    });
    it('completes a sandbox image in the outbox worker and persists one readable Media asset', async () => {
        const f = await fixture({ decodeWithSharp: true });
        try {
            const generationId = 'sandbox-image';
            const input = { prompt: 'Bicycle tune-up', surface: 'image', model: 'sandbox', rightsEvidenceId: 'fixture-rights', deadlineAt: f.clock.now({}) + 60000 };
            expect(await f.call({ name: 'om_creative_generate', operationId: generationId, input })).toMatchObject({ output: { generationId, status: 'pending' } });
            await f.workers.processOne();
            expect(f.native.prepare("SELECT state FROM job WHERE operation='creative.generate'").all()).toEqual([{ state: 'succeeded' }]);
            const media = f.reopenMedia();
            const list = value({ result: await media.list({ context: f.owner, query: { limit: 10 } }) });
            expect(list.items).toHaveLength(1);
            const assetId = list.items[0]!.record.id;
            const downloaded = value({ result: await media.readImage({ context: f.owner, assetId, maxBytes: 100000 }) });
            expect(await sharp(Buffer.from(downloaded.bytes)).metadata()).toMatchObject({ format: 'png' });
            expect(f.fetched).toEqual([]);
            expect(await f.call({ name: 'om_creative_status', input: { generationId } })).toMatchObject({ output: { state: 'succeeded', assetIds: [assetId] } });
            expect(await f.call({ name: 'om_creative_generate', operationId: generationId, input })).toMatchObject({ status: 'completed' });
            await f.workers.processOne();
            expect(value({ result: await media.list({ context: f.owner, query: { limit: 10 } }) }).items.map(({ record }) => record.id)).toEqual([assetId]);
        } finally { await f.close(); }
    });
    it('projects current generation state and charge evidence independently of a past failed operation', async () => {
        const f = await fixture({ render: failedRender });
        try {
            const generationId = 'updated-generation';
            const input = { prompt: 'Fixture', surface: 'image', model: 'sandbox', rightsEvidenceId: 'fixture-rights', deadlineAt: f.clock.now({}) + 60000 };
            await f.call({ name: 'om_creative_generate', operationId: generationId, input });
            await f.workers.processOne();
            const binding = f.services.creative!;
            const saved = value({ result: await binding.service.refreshJob({ context: f.owner, generationId }) });
            expect(saved.operation?.status).toBe('failed');
            const statuses: GenerationStatus[] = [
                { ...saved, state: 'cancelled' },
                { ...saved, state: 'succeeded' },
                { ...saved, operation: { ...saved.operation!, providerId: 'fixture' } },
                { ...saved, actualCost: { currency: 'USD', minorUnits: 12 } },
            ];
            for (const status of statuses) {
                binding.service = { ...binding.service, async refreshJob() { return { ok: true, value: status }; } };
                const result = await f.call({ name: 'om_creative_status', input: { generationId } });
                expect(result).toMatchObject({ output: { state: status.state, actualCost: status.actualCost } });
                expect(result).not.toHaveProperty('output.reason');
                if (status.state === 'failed') expect(result).not.toHaveProperty('output.chargeStatus');
                else expect(result).toHaveProperty('output.chargeStatus', 'not_charged');
            }
        } finally { await f.close(); }
    });
    it('reports a typed missing generation without looking up an external charge', async () => {
        const f = await fixture();
        try {
            expect(await f.tools.dispatch({ context: f.agent, call: { name: 'om_creative_status', operationId: 'status-read',
                input: { generationId: 'missing-generation' } } }))
                .toMatchObject({ ok: false, error: { code: 'unavailable', reason: 'not_found', retryable: false } });
            expect(f.fetched).toEqual([]);
        } finally { await f.close(); }
    });
    it('reports a failed sandbox render and its no-charge status without exposing renderer details', async () => {
        const f = await fixture({ render: async () => ({
            ok: false, error: { code: 'unavailable', retryable: false, message: 'fixture-private-renderer-detail' },
        }) });
        try {
            const generationId = 'failed-sandbox-render';
            const input = { prompt: 'Fixture', surface: 'image', model: 'sandbox', rightsEvidenceId: 'fixture-rights', deadlineAt: f.clock.now({}) + 60000 };
            expect(await f.call({ name: 'om_creative_generate', operationId: generationId, input })).toMatchObject({ output: { generationId } });
            await f.workers.processOne();
            const result = await f.call({ name: 'om_creative_status', input: { generationId } });
            expect(result).toMatchObject({ status: 'completed', output: { state: 'failed', reason: 'render_failed', chargeStatus: 'not_charged', assetIds: [] } });
            expect(JSON.stringify(result)).not.toContain('fixture-private-renderer-detail');
            expect(f.fetched).toEqual([]);
        } finally { await f.close(); }
    });
    it('keeps the render result when a status read overlaps dispatch', async () => {
        const generationId = 'poll-during-render';
        let poll: () => Promise<ToolResult>;
        let observed: ToolResult | undefined;
        const f = await fixture({ render: async () => {
            observed = await poll();
            return failedRender();
        } });
        try {
            poll = () => f.call({ name: 'om_creative_status', input: { generationId } });
            const input = { prompt: 'Fixture', surface: 'image', model: 'sandbox', rightsEvidenceId: 'fixture-rights', deadlineAt: f.clock.now({}) + 60000 };
            await f.call({ name: 'om_creative_generate', operationId: generationId, input });
            await f.workers.processOne();
            expect(observed).toMatchObject({ output: { dispatchState: 'dispatching', state: 'pending' } });
            expect(await poll()).toMatchObject({ output: { state: 'failed', reason: 'render_failed' } });
        } finally { await f.close(); }
    });
    it('reports a rejected sandbox render and its no-charge status without exposing renderer details', async () => {
        const f = await fixture({ render: async () => { throw new Error('fixture-private-renderer-detail'); } });
        try {
            const generationId = 'rejected-sandbox-render';
            const input = { prompt: 'Fixture', surface: 'image', model: 'sandbox', rightsEvidenceId: 'fixture-rights', deadlineAt: f.clock.now({}) + 60000 };
            expect(await f.call({ name: 'om_creative_generate', operationId: generationId, input })).toMatchObject({ output: { generationId } });
            await f.workers.processOne();
            const result = await f.call({ name: 'om_creative_status', input: { generationId } });
            expect(result).toMatchObject({ status: 'completed', output: { state: 'failed', reason: 'render_failed', chargeStatus: 'not_charged', assetIds: [] } });
            expect(JSON.stringify(result)).not.toContain('fixture-private-renderer-detail');
            expect(f.fetched).toEqual([]);
        } finally { await f.close(); }
    });
    it('queues zero-cost creative intent without a card and respects cancellation before dispatch', async () => {
        const f = await fixture();
        try {
            const input = { prompt: 'Local fixture', surface: 'image', model: 'sandbox', rightsEvidenceId: 'fixture-rights', deadlineAt: f.clock.now({}) + 60000 };
            const call: ToolCall = { name: 'om_creative_generate', operationId: 'generation-one', input };
            expect(value({ result: await f.tools.dispatch({ context: f.agent, call }) }).status).toBe('completed');
            expect(value({ result: await f.tools.card({ context: f.agent, operationId: call.operationId }) })).toBeNull();
            expect(f.native.prepare('SELECT COUNT(*) AS count FROM creative_generation_request').get()).toEqual({ count: 1 });
            expect(value({ result: await f.tools.operation({ context: f.agent, operationId: call.operationId }) })).toMatchObject({ status: 'completed', output: { generationId: call.operationId } });
            expect(await f.call({ name: 'om_creative_status', input: { generationId: call.operationId } })).toMatchObject({ output: { state: 'pending', dispatchState: 'queued' } });
            expect(await f.call({ name: 'om_creative_cancel', input: { generationId: call.operationId } })).toMatchObject({ output: { state: 'cancelled', actualCost: null } });
            await f.workers.processOne();
            expect(await f.call({ name: 'om_creative_status', input: { generationId: call.operationId } })).toMatchObject({ output: { state: 'cancelled', assetIds: [] } });
            expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='creative.generate'").get()).toEqual({ count: 1 });
            expect(await f.call({ name: 'om_paid_sending_allowance_get', input: {} })).toMatchObject({ output: { dailyLimit: { minorUnits: 500 } } });
            expect(await f.call({ name: 'om_jobs_list', input: { limit: 100 } })).toMatchObject({ output: { items: [{ handler: 'creative.generate', state: 'failed' }] } });
        } finally { await f.close(); }
    });
});

it('returns a successful campaign dispatch fence when the clock advances after the transaction', async () => {
    const f = await fixture();
    try {
        let now = f.clock.now({});
        const unit: UnitOfWork = { async transaction(request) {
            const result = await f.database.unit.transaction(request);
            const dispatched = f.native.prepare("SELECT state FROM job WHERE operation='campaign.create'").get() as { state: string } | undefined;
            if (dispatched?.state === 'dispatching') now += 60000;
            return result;
        } };
        const jobs = bindCampaignJobs({ unit, repo: f.services.campaigns, clock: { now: () => now }, ids: f.ids, observer: f.observer });
        const draft = { operationId: 'dispatch-clock', connectionId: 'sandbox-campaigns', accountId: 'sandbox-account', name: 'Fixture', objective: 'awareness', creativeIds: ['sandbox-creative'], creativeDigest: 'a'.repeat(64), placements: ['feed'] };
        const saved = value({ result: await f.services.campaigns.save({ context: f.owner, draft }) });
        value({ result: await jobs.enqueue({ context: f.owner, operationId: draft.operationId, argumentsDigest: createHash('sha256').update(JSON.stringify(draft)).digest('hex'), intent: { kind: 'create', campaignId: saved.campaignId, draft } }) });
        const key = { context: f.owner, operationId: draft.operationId };
        expect(await jobs.claim(key)).toMatchObject({ ok: true, value: { status: 'dispatching' } });
        expect(await jobs.finish({ ...key, status: 'submitted' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await jobs.get(key)).toMatchObject({ ok: true, value: { status: 'dispatching' } });
    } finally { await f.close(); }
});

for (const adapter of ['memory', 'sql'] as const) it('campaign jobs shared creation suite / ' + adapter, async () => {
    const f = await fixture();
    try {
        const jobs = adapter === 'memory' ? createMemoryCampaignJob({}) : bindCampaignJobs({ unit: f.database.unit, repo: f.services.campaigns, clock: f.clock, ids: f.ids, observer: f.observer });
        const draft = { operationId: 'shared-draft', connectionId: 'sandbox-campaigns', accountId: 'sandbox-account', name: 'Fixture', objective: 'awareness', creativeIds: ['sandbox-creative'], creativeDigest: 'a'.repeat(64), placements: ['feed'] };
        const saved = value({ result: await f.services.campaigns.save({ context: f.owner, draft }) });
        const input = { context: f.owner, operationId: draft.operationId, argumentsDigest: createHash('sha256').update(JSON.stringify(draft)).digest('hex'), intent: { kind: 'create' as const, campaignId: saved.campaignId, draft } };
        // CampaignJobPort reads/claims carry only the scoped operation key; finish adds status.
        const key = { context: input.context, operationId: input.operationId };
        expect(await jobs.enqueue({ ...input, operationId: 'different-operation' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await jobs.enqueue({ ...input, argumentsDigest: 'b'.repeat(64) })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await jobs.enqueue({ ...input, intent: { ...input.intent, draft: { ...draft, name: 'Changed' } } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await jobs.get({ context: input.context, operationId: input.operationId })).toEqual({ ok: true, value: null });
        const first = value({ result: await jobs.enqueue(input) });
        expect(await jobs.enqueue(input)).toEqual({ ok: true, value: first });
        expect(await jobs.get(input)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await jobs.claim(input)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await jobs.finish({ ...input, status: 'submitted' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(value({ result: await jobs.get({ context: input.context, operationId: input.operationId }) })).toMatchObject({ status: 'queued', intent: input.intent });
        const foreign: CallContext = { ...f.owner, scope: { ownerId: 'other', workspaceId: f.owner.scope.workspaceId }, principal: { kind: 'owner', ownerId: 'other' } };
        expect(await jobs.get({ context: foreign, operationId: input.operationId })).toEqual({ ok: true, value: null });
        const claims = await Promise.all([jobs.claim(key), jobs.claim(key)]);
        expect(claims.filter(result => result.ok && result.value !== null)).toHaveLength(1);
        if (adapter === 'sql') {
            const expired = bindCampaignJobs({ unit: f.database.unit, repo: f.services.campaigns, clock: { now: () => f.clock.now({}) + 60000 }, ids: f.ids, observer: f.observer });
            expect(await expired.finish({ ...key, status: 'submitted' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
            expect(value({ result: await jobs.get(key) })).toMatchObject({ status: 'dispatching' });
        }
        value({ result: await jobs.finish({ ...key, status: 'unknown' }) });
        expect(value({ result: await jobs.get(key) })).toMatchObject({ status: 'unknown' });
        value({ result: await f.services.campaigns.observe({ context: f.owner, state: { campaignId: saved.campaignId, state: 'paused', observedAt: f.clock.now({}), providerReference: 'fixture-readback' } }) });
        value({ result: await jobs.finish({ ...key, status: 'submitted' }) });
        expect(await jobs.finish({ ...key, status: 'submitted' })).toEqual({ ok: true, value: undefined });
        expect(value({ result: await jobs.get({ context: input.context, operationId: input.operationId }) })).toMatchObject({ status: 'submitted', intent: input.intent });
        expect(await jobs.claim(key)).toEqual({ ok: true, value: null });
    } finally { await f.close(); }
});

it('accepts parsed sandbox quotes and rejects changed price provenance before enqueue', async () => {
    const f = await fixture();
    try {
        const creative = f.services.creative!;
        const effect = value({ result: await creative.prepareEffect({ context: f.owner, call: { name: 'om_creative_generate', operationId: 'quote-provenance',
            input: { prompt: 'Fixture', surface: 'image', model: 'sandbox', rightsEvidenceId: 'rights', deadlineAt: f.clock.now({}) + 60000 } } }) });
        const generation = effect.generation!;
        expect(await creative.safety.assessGeneration({ context: f.owner, ...generation })).toMatchObject({ ok: true });
        expect(await creative.safety.assessGeneration({ context: f.owner, ...generation, request: { ...generation.request, configurationDigest: 'b'.repeat(64) } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        for (const quote of [
            { ...generation.quote, argumentsDigest: 'b'.repeat(64) },
            { ...generation.quote, modelConfigurationDigest: 'b'.repeat(64) },
            { ...generation.quote, pricingEvidenceId: 'substituted-evidence' },
            { ...generation.quote, upperBound: { currency: 'USD', minorUnits: 1 } },
        ]) {
            expect(await creative.safety.assessGeneration({ context: f.owner, request: generation.request, quote })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        }
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='creative.generate'").get()).toEqual({ count: 0 });
    } finally { await f.close(); }
});

it('creative worker sends unknown outcomes to reconciliation instead of blind retries', async () => {
    const f = await fixture();
    try {
        await f.call({ name: 'om_creative_generate', operationId: 'unknown-generation', input: { prompt: 'Fixture', surface: 'image', model: 'sandbox', rightsEvidenceId: 'rights', deadlineAt: f.clock.now({}) + 60000 } });
        f.services.creative!.dispatchQueued = async () => ({ ok: false, error: { code: 'unavailable', message: 'Fixture outcome unknown', retryable: false } });
        expect(await f.workers.processOne()).toMatchObject({ kind: 'completed', state: 'reconcile' });
        expect(await f.workers.processOne()).toEqual({ kind: 'idle' });
        expect(await f.call({ name: 'om_jobs_list', input: { limit: 100 } })).toMatchObject({ output: { items: [{ state: 'reconcile', attempts: 1 }] } });
    } finally { await f.close(); }
});

it('refuses expired sandbox quotes at the deadline and afterwards without dispatch or enqueue', async () => {
    const f = await fixture();
    try {
        const creative = f.services.creative!;
        const effect = value({ result: await creative.prepareEffect({ context: f.owner, call: { name: 'om_creative_generate', operationId: 'expired-quote',
            input: { prompt: 'Fixture', surface: 'image', model: 'sandbox', rightsEvidenceId: 'rights', deadlineAt: f.clock.now({}) + 60000 } } }) });
        expect(await creative.safety.assessGeneration({ context: f.owner, ...effect.generation! })).toMatchObject({ ok: true, value: { kind: 'normal_write' } });
        const card = value({ result: await creative.safety.prepareApproval({ context: f.owner, request: effect }) });
        value({ result: await f.services.confirmations!.confirm({ context: f.owner, approver: { kind: 'local_token', ownerId: f.owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' }, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }) });
        let dispatches = 0;
        for (const now of [effect.generation!.quote.expiresAt, effect.generation!.quote.expiresAt + 1]) {
            f.clock.now = () => now;
            expect(await creative.safety.assessGeneration({ context: f.owner, ...effect.generation! })).toMatchObject({ ok: false, error: { code: 'expired' } });
            expect(await creative.safety.prepareApproval({ context: f.owner, request: effect })).toMatchObject({ ok: false, error: { code: 'expired' } });
            expect(await creative.safety.withDispatch({ context: f.owner, request: { ...effect, approvalId: card.cardId, policyRevision: 0 },
                async dispatch() { dispatches++; return { ok: true, value: undefined }; } })).toMatchObject({ ok: false, error: { code: 'expired' } });
        }
        expect(dispatches).toBe(0);
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM creative_generation_request').get()).toEqual({ count: 0 });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='creative.generate'").get()).toEqual({ count: 0 });
    } finally { await f.close(); }
});

it('real boot injects direct chart inventory into the catalog as providers enable and disable', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'om-catalog-charts-'));
    let server: BootedServer | undefined;
    try {
        const studioRoot = join(directory, 'studio'); await mkdir(studioRoot);
        await writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Chart fixture</title>');
        const io = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)), studioRoot, ready() {} });
        const boot = async () => value({ result: await bootServer({ env: { OM_STATE_ROOT: join(directory, 'state'), OM_PORT: '0' }, io: { ...io, schedule: () => () => {} },
            clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} } }) });
        async function connect() {
            server = await boot();
            const origin = new URL(server.studioUrl).origin;
            const bootstrap = await fetch(server.studioUrl, { redirect: 'manual' });
            return { origin, headers: { cookie: bootstrap.headers.get('set-cookie')!.split(';')[0], origin, 'content-type': 'application/json' } };
        }
        let { origin, headers } = await connect();
        let sequence = 0;
        const inventory = async () => {
            const response = await fetch(origin + '/api/tools/call', { method: 'POST', headers,
                body: JSON.stringify({ name: 'om_chart_providers_list', input: {}, operationId: 'chart-read-' + ++sequence }) });
            expect(response.status).toBe(200);
            return (await response.json()).value.output;
        };
        const http = async () => (await (await fetch(origin + '/api/addons/v1/chart-providers', { headers })).json()).value;
        const setEnabled = (input: { enabled: boolean }) => fetch(origin + '/api/addons/v1/set-enabled', { method: 'POST', headers,
            body: JSON.stringify({ kind: 'plugin', id: 'charts-recharts', enabled: input.enabled }) });
        const initial = await http();
        expect(initial.providers).toHaveLength(3);
        expect(initial.providers).toContainEqual(expect.objectContaining({ id: 'plugin.recharts' }));
        expect(await inventory()).toEqual(initial);
        expect((await setEnabled({ enabled: false })).status).toBe(200);
        const disabled = await http();
        expect(disabled.providers).toHaveLength(2);
        expect(disabled.providers).not.toContainEqual(expect.objectContaining({ id: 'plugin.recharts' }));
        expect(await inventory()).toEqual(disabled);
        expect((await setEnabled({ enabled: true })).status).toBe(200);
        const enabled = await http();
        expect(enabled.providers).toHaveLength(3);
        expect(await inventory()).toEqual(enabled);
        expect((await setEnabled({ enabled: false })).status).toBe(200);
        await server!.stop({});
        await seedPriorECharts({ root: join(directory, 'state') });
        seedLegacyChartDisable({ file: join(directory, 'state', 'om.sqlite') });
        ({ origin, headers } = await connect());
        const restored = await http();
        expect(restored.providers).toContainEqual(expect.objectContaining({ id: 'plugin.echarts', kinds: expect.arrayContaining(['pie', 'combo']) }));
        expect(restored.providers).not.toContainEqual(expect.objectContaining({ id: 'plugin.recharts' }));
    } finally { await server?.stop({}); await removeStateRoot({ path: directory }); }
});

/** Recreate the earlier built-in catalog revision and its pre-pie manifest. */
async function seedPriorECharts({ root }: { root: string }) {
    const path = join(root, globSync('addons/*/plugins/charts-echarts/0.1.2/jini.plugin.json', { cwd: root })[0]!);
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.browserProviders[0].kinds = ['line', 'bar', 'funnel', 'heatmap'];
    await writeFile(path, JSON.stringify(manifest));
    const db = new Database(join(root, 'om.sqlite'));
    try {
        db.prepare("UPDATE addon_package SET summary=json_set(summary, '$.revision', ?) WHERE kind='plugin' AND addon_id='charts-echarts'")
            .run('feb8cf431938e9a8c93aace4926ed7865877a217beb2e49b9d5347da523294ee');
    } finally { db.close(); }
}

/** Simulate an old seed and an existing installation beyond the general audit page cap. */
function seedLegacyChartDisable({ file }: { file: string }) {
    const db = new Database(file);
    try {
        db.exec(`UPDATE addon_package SET summary=json_set(summary, '$.enabled', json('false'))
          WHERE kind='plugin' AND addon_id='charts-echarts';
          INSERT INTO audit_entry (entry_id,owner_id,workspace_id,sequence,operation_id,kind,arguments_digest,recorded_at,payload,context_json)
          WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<1001),
          last AS (SELECT owner_id,workspace_id,context_json,MAX(sequence) AS latest FROM audit_entry GROUP BY owner_id,workspace_id)
          SELECT 'unrelated-'||i,owner_id,workspace_id,latest+i,'unrelated-'||i,'intent',printf('%064x',0),1000,
            json_object('operationId','unrelated-'||i,'kind','intent','argumentsDigest',printf('%064x',0),'references',json_array()),
            context_json FROM n,last;`);
    } finally { db.close(); }
}

it('privacy purges a lead through the registered participant and prevents later stage changes', async () => {
    const f = await fixture();
    try {
        const subject = value({ result: await f.identity.contacts.upsert({ context: f.owner, identifiers: [{ kind: 'email', raw: 'lead-erasure@example.test' }] }) });
        const lead = value({ result: await f.forms.leads.capture({ context: f.owner, subjectId: subject.subjectId,
            source: { kind: 'manual', ref: 'erase-lead' }, occurredAt: f.clock.now({}),
            attribution: { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' } }) });
        const privacy = f.services.privacy!;
        const erasure = value({ result: await privacy.requestErasure({ context: f.owner, subjectId: subject.subjectId }) });
        expect(erasure.participants).toEqual(expect.arrayContaining([expect.objectContaining({ participantId: 'leads' })]));
        value({ result: await privacy.advance({ context: f.owner, requestId: erasure.requestId }) });
        value({ result: await privacy.advance({ context: f.owner, requestId: erasure.requestId }) });
        value({ result: await privacy.advance({ context: f.owner, requestId: erasure.requestId }) });
        expect(await f.forms.leads.get({ context: f.owner, leadId: lead.leadId })).toMatchObject({ ok: true, value: { erased: true, subjectId: null } });
        expect(await f.forms.leads.setStage({ context: f.owner, leadId: lead.leadId, to: 'won', expectedRevision: 1, changeId: 'after-erasure' }))
            .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    } finally { await f.close(); }
});

it('retains suppression and merge lineage when erasing through a merged subject ID', async () => {
    const f = await fixture();
    const context = f.owner;
    const addresses = ['root-erasure@example.test', 'merged-erasure@example.test'];
    try {
        const subjects = [];
        const leads = [];
        for (const raw of addresses) {
            const subject = value({ result: await f.identity.contacts.upsert({ context, identifiers: [{ kind: 'email', raw }] }) });
            subjects.push(subject);
            leads.push(value({ result: await f.forms.leads.capture({ context, subjectId: subject.subjectId,
                source: { kind: 'manual', ref: subject.subjectId }, occurredAt: f.clock.now({}),
                attribution: { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' } }) }));
        }
        const [root, merged] = subjects;
        value({ result: await f.identity.contacts.merge({ context, sourceSubjectId: merged.subjectId, targetSubjectId: root.subjectId }) });
        const scoped = { context, subjectId: merged.subjectId };
        const original = value({ result: await f.identity.contactsRepo.get(scoped) });
        expect(original?.subjectId).toBe(root.subjectId);
        expect(original?.lineage.map(item => item.sourceSubjectId)).toEqual([merged.subjectId]);
        const identifiers = value({ result: await f.identity.contactsRepo.identifiersFor(scoped) });
        const suppressions = identifiers.map(({ identifierDigest, keyVersion }) =>
            ({ identifierDigest, keyVersion, purpose: '*', topic: '*', reason: 'erasure' }));
        expect(suppressions).toHaveLength(2);

        const privacy = f.services.privacy!;
        const request = value({ result: await privacy.requestErasure(scoped) });
        const input = { context, requestId: request.requestId };
        const planned = value({ result: await privacy.advance(input) });
        expect(planned.phase).toBe('externalRemoval');
        expect(planned.retainedSuppression).toEqual(suppressions);
        for (const phase of ['purgeLocal', 'attest', 'attest']) {
            expect(await privacy.advance(input)).toMatchObject({ ok: true, value: { phase } });
        }

        const complete = value({ result: await privacy.status(input) });
        expect(complete.status).toBe('complete');
        expect(complete.retainedSuppression).toEqual(suppressions);
        expect(await f.identity.contactsRepo.get(scoped)).toEqual({ ok: true, value: original });
        for (const lead of leads) {
            expect(await f.forms.leads.get({ context, leadId: lead.leadId })).toMatchObject({ ok: true, value: { erased: true, subjectId: null } });
        }
        for (const raw of addresses) {
            expect(await f.identity.contacts.upsert({ context, identifiers: [{ kind: 'email', raw }] })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        }
    } finally { await f.close(); }
});

it('lead tools isolate scope and owner stage CAS appends history without an approval card', async () => {
    const f = await fixture();
    try {
        const leads = f.forms.leads;
        const lead = value({ result: await leads.capture({ context: f.owner, subjectId: 'lead-subject',
            source: { kind: 'manual', ref: 'owner-stage' }, occurredAt: f.clock.now({}),
            attribution: { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' } }) });
        value({ result: await leads.capture({ context: { ...f.owner, scope: { ...f.owner.scope, workspaceId: 'other-workspace' } },
            subjectId: 'foreign-subject', source: { kind: 'manual', ref: 'foreign' }, occurredAt: f.clock.now({}),
            attribution: lead.attribution }) });
        expect(await f.call({ name: 'om_leads_list', input: { query: { page: { limit: 50 } } } }))
            .toMatchObject({ status: 'completed', output: { items: [{ leadId: lead.leadId }], cursor: null } });
        expect(await f.call({ name: 'om_leads_get', input: { leadId: lead.leadId } })).toMatchObject({ status: 'completed', output: { leadId: lead.leadId } });
        const input = { leadId: lead.leadId, to: 'qualified', expectedRevision: 2, changeId: 'owner-change' };
        expect(await handleOwnerRequest({ context: f.owner, services: f.services, request: { method: 'POST', path: '/api/leads/stage', body: input } }))
            .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict' } } });
        expect(await handleOwnerRequest({ context: f.owner, services: f.services, request: { method: 'POST', path: '/api/leads/stage', body: { ...input, expectedRevision: 1 } } }))
            .toMatchObject({ status: 200, body: { ok: true, value: { stage: 'qualified', revision: 2, conversionSharing: 'not_shared' } } });
        expect(await f.call({ name: 'om_leads_history', input: { leadId: lead.leadId, page: { limit: 50 } } }))
            .toMatchObject({ status: 'completed', output: { items: [{ to: 'new', revision: 1 }, { to: 'qualified', revision: 2, eventId: 'owner-change' }] } });
        expect(await handleOwnerRequest({ context: f.owner, services: { ...f.services, leads: undefined }, request: { method: 'POST', path: '/api/leads/stage', body: input } }))
            .toMatchObject({ status: 503, body: { ok: false, error: { code: 'unavailable' } } });
    } finally { await f.close(); }
});

it('searches persisted media across pages and rejects cursors outside the selected filter or workspace', async () => {
    const f = await fixture();
    try {
        const media = f.reopenMedia();
        const assets = [];
        for (const filename of ['one.png', 'two.png', 'three.png']) {
            assets.push(value({ result: await media.uploadAttachment({ context: f.owner, bytes: imageBytes,
                filename, kind: 'media', contentTypes: ['image/png'] }) }));
        }
        const [first, second, third] = assets.sort((a, b) => a.record.id.localeCompare(b.record.id, 'en'));
        for (const item of [second, third]) value({ result: await media.updateDetails({ context: f.owner, assetId: item.record.id, details: { alt: 'Needle' } }) });
        const input = { limit: 1, query: ' NEEDLE ' };
        expect(await f.call({ name: 'om_media_list', input })).toMatchObject({ output: { items: [{ record: { id: second.record.id } }], cursor: second.record.id } });
        expect(await f.call({ name: 'om_media_list', input: { ...input, cursor: second.record.id } })).toMatchObject({ output: { items: [{ record: { id: third.record.id } }], cursor: null } });
        expect(await f.tools.dispatch({ context: f.agent, call: { name: 'om_media_list', operationId: 'wrong-filter', input: { ...input, cursor: first.record.id } } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await f.tools.dispatch({ context: f.agent, call: { name: 'om_media_list', operationId: 'wrong-status', input: { ...input, status: 'trash', cursor: second.record.id } } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await f.call({ name: 'om_media_list', input: { ...input, query: '  ' } })).toMatchObject({ output: { items: [{ record: { id: first.record.id } }] } });
        const foreign = { ...f.owner, scope: { ...f.owner.scope, workspaceId: 'foreign' } };
        expect(await media.list({ context: foreign, query: input })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    } finally { await f.close(); }
});

it('adds a named manual lead with declared consent without creating sending authority', async () => {
    const f = await fixture();
    try {
        const input = { name: 'Riley Finch', email: 'riley@example.test', source: 'Trade show', consent: 'unknown' };
        const added = await f.call({ name: 'om_leads_add', input, operationId: 'manual-lead' });
        expect(added).toMatchObject({ status: 'completed', output: { stage: 'new', source: { kind: 'manual' }, manual: { name: 'Riley Finch', source: 'Trade show', consent: 'unknown' } } });
        expect(await f.call({ name: 'om_leads_add', input, operationId: 'manual-lead' })).toEqual(added);
        expect(await f.call({ name: 'om_leads_list', input: { query: { page: { limit: 50 } } } }))
            .toMatchObject({ status: 'completed', output: { items: [(added as { output: unknown }).output], cursor: null } });
        const subject = value({ result: await f.identity.contacts.resolve({ context: f.owner, identifier: { kind: 'email', raw: input.email } }) });
        const policy = value({ result: await f.identity.policy.snapshot({ context: f.owner, subjectId: subject.subjectId }) });
        expect(policy.consents).toEqual([]);
        expect(JSON.stringify(added)).not.toContain(input.email);
    } finally { await f.close(); }
});

it('normalizes national phones and keeps lead and contact records with a rejected phone', async () => {
    const f = await fixture();
    try {
        expect(await f.call({ name: 'om_leads_add', input: { name: 'Pat', phone: '(415) 555-0123',
            source: 'Conference', consent: 'unknown' } })).toMatchObject({ status: 'completed' });
        expect(await f.call({ name: 'om_contacts_resolve', input: { identifier: { kind: 'phone', raw: '415-555-0123' } } }))
            .toMatchObject({ status: 'completed', output: { subjectId: expect.any(String) } });
        expect(await f.call({ name: 'om_leads_add', input: { name: 'Riley', email: 'riley@example.test', phone: '555-0102',
            source: 'Referral', consent: 'unknown' } })).toMatchObject({ status: 'completed', output: {
                manual: { name: 'Riley' }, warnings: [{ path: 'phone', reason: 'needs a valid number with an area code or country code' }],
            } });
        expect(await f.call({ name: 'om_contacts_upsert', input: { identifiers: [
            { kind: 'email', raw: 'sam@example.test' }, { kind: 'phone', raw: '(555) 010-2222' },
        ] } })).toMatchObject({ status: 'completed', output: { subjectId: expect.any(String),
            warnings: [{ path: 'identifiers[1].raw', reason: 'needs a valid number with an area code or country code' }],
        } });
        await f.services.ownerLanguage!.write({ scope: f.owner.scope, locale: 'fr' });
        expect(await f.call({ name: 'om_leads_add', input: { name: 'Camille', phone: '06 12 34 56 78',
            source: 'Conference', consent: 'unknown' } })).toMatchObject({ status: 'completed' });
        expect(await f.call({ name: 'om_contacts_resolve', input: { identifier: { kind: 'phone', raw: '+33612345678' } } }))
            .toMatchObject({ status: 'completed', output: { subjectId: expect.any(String) } });
    } finally { await f.close(); }
});

it('remembers a workspace fact in OM and reads it back', async () => {
    const f = await fixture();
    try {
        const saved = await f.call({ name: 'om_memory_save', input: { name: 'Plum launch', fact: 'Launch on January 10.' } });
        expect(saved).toMatchObject({ status: 'completed', output: { id: expect.any(String), name: 'Plum launch' } });
        const { id } = z.object({ id: z.string() }).parse(saved.status === 'completed' ? saved.output : undefined);
        expect(await f.call({ name: 'om_memory_get', input: { id } })).toMatchObject({
            status: 'completed', output: { id, name: 'Plum launch', body: expect.stringMatching(/^Launch on January 10\.\s*$/) },
        });
        expect(await f.call({ name: 'om_memory_list', input: {} })).toMatchObject({
            status: 'completed', output: { items: [{ id, name: 'Plum launch' }] },
        });
    } finally { await f.close(); }
});

it('continues listing workspace facts beyond the first 100 topics', async () => {
    const f = await fixture();
    try {
        const savedIds: string[] = [];
        for (let index = 0; index < 101; index++) {
            const saved = await f.call({ name: 'om_memory_save', input: { name: 'Fixture topic ' + index, fact: 'Fixture fact' } });
            if (saved.status !== 'completed') throw new Error('Fixture fact was not saved');
            savedIds.push(z.object({ id: z.string() }).parse(saved.output).id);
        }
        const page = z.object({ items: z.array(z.object({ id: z.string() })), cursor: z.string().nullable().optional() });
        const first = await f.call({ name: 'om_memory_list', input: {} });
        if (first.status !== 'completed') throw new Error('First page did not complete');
        const { items, cursor } = page.parse(first.output);
        expect(items).toHaveLength(100);
        expect(cursor).toEqual(expect.any(String));
        const next = await f.call({ name: 'om_memory_list', input: { cursor } });
        if (next.status !== 'completed') throw new Error('Second page did not complete');
        const last = page.parse(next.output);
        expect(last.cursor).toBeNull();
        expect([...items, ...last.items].map(item => item.id).sort()).toEqual(savedIds.sort());
    } finally { await f.close(); }
});

it('lists the scoped organic schedule without posting', async () => {
    const f = await fixture();
    try {
        expect(await f.call({ name: 'om_posts_list', input: {} })).toEqual({ status: 'completed', output: { items: [], cursor: null } });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='organic.review'").get()).toEqual({ count: 0 });
    } finally { await f.close(); }
});

it('imports a scoped CSV attachment into Leads without treating reported consent as send permission', async () => {
    const f = await fixture();
    try {
        const file = Buffer.from('name,email,phone,source,consent\r\n"River, Jun",river@example.test,,Conference,unknown\r\nSam,,+14155550123,Referral,not_granted\r\n');
        const staged = value({ result: await f.services.media!.uploadAttachment!({ context: f.owner, bytes: file, filename: 'leads.csv',
            kind: 'document', contentTypes: ['image/png'] }) });
        const imported = await f.tools.dispatch({ context: f.owner, call: { name: 'om_leads_import', operationId: 'lead-import',
            input: { attachmentId: staged.record.id } } });
        expect(imported).toMatchObject({ ok: true, value: { status: 'completed', output: { added: 2 } } });
        const inbox = await f.call({ name: 'om_leads_list', input: { query: { page: { limit: 50 } } } });
        expect(inbox).toMatchObject({ status: 'completed', output: { items: expect.arrayContaining([
            expect.objectContaining({ manual: { name: 'River, Jun', source: 'Conference', consent: 'unknown' } }),
            expect.objectContaining({ manual: { name: 'Sam', source: 'Referral', consent: 'not_granted' } }),
        ]) } });
        const subject = value({ result: await f.identity.contacts.resolve({ context: f.owner, identifier: { kind: 'phone', raw: '+14155550123' } }) });
        const policy = value({ result: await f.identity.policy.snapshot({ context: f.owner, subjectId: subject.subjectId }) });
        expect(policy.consents).toEqual([]);
    } finally { await f.close(); }
});

it('imports lead rows directly and reports invalid rows without losing the rest', async () => {
    const f = await fixture();
    try {
        const call = { name: 'om_leads_import', operationId: 'lead-import-rows', input: { rows: [
            { name: 'River', source: 'Conference', email: 'river@example.test' },
            { name: 'Sam', source: 'Referral', email: 'invalid' },
            { name: 'River again', source: 'Conference', email: 'river@example.test' },
        ] } };
        const result = await f.tools.dispatch({ context: f.owner, call });
        expect(result).toMatchObject({ ok: true, value: { status: 'completed', output: {
            added: 1, rejected: [{ row: 2, reason: 'invalid_input' }, { row: 3, reason: 'conflict' }], cancelled: false,
        } } });
        expect(await f.tools.dispatch({ context: f.owner, call })).toEqual(result);
    } finally { await f.close(); }
});

it('adds each person once however often a lead file repeats or returns them', async () => {
    const f = await fixture();
    try {
        const file = Buffer.from('name,email,source\r\nRiver,river@example.test,Conference\r\nRiver again,River@example.test,Referral\r\n');
        const staged = value({ result: await f.services.media!.uploadAttachment!({ context: f.owner, bytes: file, filename: 'repeats.csv',
            kind: 'document', contentTypes: ['image/png'] }) });
        const run = ({ operationId }: { operationId: string }) => f.tools.dispatch({ context: f.owner,
            call: { name: 'om_leads_import', operationId, input: { attachmentId: staged.record.id } } });
        expect(await run({ operationId: 'repeat-1' })).toMatchObject({ ok: true, value: { output: { added: 1, rejected: [{ row: 3, reason: 'conflict' }] } } });
        expect(await run({ operationId: 'repeat-2' })).toMatchObject({ ok: true, value: { output: { added: 0, rejected: [{ row: 2, reason: 'conflict' }, { row: 3, reason: 'conflict' }] } } });
        const sheet = join(f.stateRoot, 'repeats.csv');
        const workspaceId = createHash('sha256').update(JSON.stringify([f.agent.scope, 'fixture-conversation'])).digest('hex');
        await mkdir(join(f.stateRoot, 'cli-workspaces', '.om-session-' + workspaceId), { recursive: true });
        await writeFile(sheet, file);
        expect(await f.tools.dispatch({ context: f.owner, call: { name: 'om_leads_import', operationId: 'repeat-path', input: { path: sheet } } }))
            .toMatchObject({ ok: true, value: { output: { added: 0 } } });
        expect(await f.call({ name: 'om_leads_list', input: { query: { page: { limit: 50 } } } })).toMatchObject({ output: { items: [{ manual: { name: 'River' } }] } });
    } finally { await f.close(); }
});

it('imports an owner-named CSV path and a generated image into the Media library', async () => {
    const f = await fixture();
    try {
        const sheet = join(f.stateRoot, 'path-leads.csv');
        const workspaceId = createHash('sha256').update(JSON.stringify([f.agent.scope, 'fixture-conversation'])).digest('hex');
        const workspace = join(f.stateRoot, 'cli-workspaces', '.om-session-' + workspaceId);
        await mkdir(workspace, { recursive: true });
        const image = join(workspace, 'generated.png');
        await writeFile(sheet, 'name,email,source\nRiley,riley@example.test,Conference\n');
        await writeFile(image, imageBytes);
        expect(await f.tools.dispatch({ context: f.owner, call: { name: 'om_leads_import', operationId: 'path-leads',
            input: { path: sheet } } })).toMatchObject({ ok: true, value: { status: 'completed', output: { added: 1 } } });
        expect(await f.tools.dispatch({ context: f.agent, call: { name: 'media_import_file', operationId: 'path-image',
            input: { path: image } } })).toMatchObject({ ok: true, value: { status: 'completed', output: {
                assetId: expect.any(String), displayUrl: expect.stringMatching(/^\/api\/media\/.+\/content$/),
            } } });
        expect(await f.tools.dispatch({ context: f.owner, call: { name: 'om_media_list', operationId: 'path-list', input: {} } }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { items: [expect.any(Object)] } } });
    } finally { await f.close(); }
});

it('tells the assistant how to save a graphic it wrote outside the conversation folder', async () => {
    const f = await fixture();
    try {
        const workspaceId = createHash('sha256').update(JSON.stringify([f.agent.scope, 'fixture-conversation'])).digest('hex');
        const workspace = join(f.stateRoot, 'cli-workspaces', '.om-session-' + workspaceId);
        await mkdir(workspace, { recursive: true });
        await mkdir(join(f.stateRoot, 'Graphics'));
        const outside = join(f.stateRoot, 'Graphics', 'post.png');
        await writeFile(outside, imageBytes);
        const refused = await f.tools.dispatch({ context: f.agent, call: { name: 'media_import_file', operationId: 'outside-image', input: { path: outside } } });
        const result = refused.ok ? refused.value : refused;
        expect(result).toMatchObject({ error: { code: 'forbidden', message: localImportFailureText.outside } });
        expect(toolFailureDetailSchema.safeParse(localImportFailureText.outside).success).toBe(true);
        await writeFile(join(workspace, 'post.png'), imageBytes);
        expect(await f.tools.dispatch({ context: f.agent, call: { name: 'media_import_file', operationId: 'copied-image', input: { path: 'post.png' } } }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { displayUrl: expect.stringMatching(/^\/api\/media\/.+\/content$/) } } });
    } finally { await f.close(); }
});

it('imports a video named by the user and returns the Media entry it created', async () => {
    const f = await fixture({ localImportPrompt: ({ stateRoot }) => 'Save "' + join(stateRoot, 'chosen.mp4') + '" to Media' });
    try {
        const workspaceId = createHash('sha256').update(JSON.stringify([f.agent.scope, 'fixture-conversation'])).digest('hex');
        await mkdir(join(f.stateRoot, 'cli-workspaces', '.om-session-' + workspaceId), { recursive: true });
        const path = join(f.stateRoot, 'chosen.mp4');
        const unrelated = join(f.stateRoot, 'unrelated.mp4');
        const bytes = Buffer.from('000000186674797069736f6d0000000069736f6d6d703432', 'hex');
        await writeFile(path, bytes);
        await writeFile(unrelated, bytes);
        const invoke = ({ source, operationId }: { source: string; operationId: string }) =>
            f.tools.dispatch({ context: f.agent, call: { name: 'media_import_file', operationId, input: { path: source } } });
        const denied = await invoke({ source: unrelated, operationId: 'unrelated-video' });
        expect(denied).toMatchObject({ ok: false });
        const receipt = value({ result: await invoke({ source: path, operationId: 'chosen-video' }) });
        expect(receipt).toMatchObject({ status: 'completed', output: { assetId: expect.any(String) } });
        const output = z.object({ output: z.object({ assetId: z.string(), displayUrl: z.string() }) }).parse(receipt).output;
        expect(output.displayUrl).toBe('/api/media/' + output.assetId + '/content');
        const listing = await f.tools.dispatch({ context: f.owner, call: { name: 'om_media_list', operationId: 'video-list', input: {} } });
        expect(listing).toMatchObject({ ok: true, value: { status: 'completed', output: { items: [{ record: { id: output.assetId, kind: 'video' } }] } } });
    } finally { await f.close(); }
});

it('imports a CSV beyond the first page with stable row positions', async () => {
    const f = await fixture();
    try {
        const rows = Array.from({ length: 501 }, (_, index) => `Lead ${index},lead${index}@example.test,Referral`);
        const bytes = Buffer.from(['name,email,source', ...rows].join('\n'));
        const staged = value({ result: await f.services.media!.uploadAttachment!({ context: f.owner, bytes, filename: 'many-leads.csv',
            kind: 'document', contentTypes: ['image/png'] }) });
        const call = { name: 'om_leads_import', operationId: 'lead-page-1', input: { attachmentId: staged.record.id } };
        expect(await f.tools.dispatch({ context: f.owner, call })).toMatchObject({
            ok: true, value: { status: 'completed', output: { added: 500, rejected: [], next: { cursor: '500', sheet: 0 } },
        } });
        expect(await f.tools.dispatch({ context: f.owner, call: { ...call, operationId: 'lead-page-2', input: { ...call.input, cursor: '500', sheet: 0 } } }))
            .toMatchObject({ ok: true, value: { status: 'completed', output: { added: 1, rejected: [] } } });
    } finally { await f.close(); }
});

const organicTool = 'vendor_fixture_organic_publish_v1';
const organicPublisher = { tool: organicTool, connectionId: 'fake-connection', accountId: 'fake-account', arguments: { text: 'Fixtures only' } };

async function organicFixture(required: { publish?: () => Promise<Outcome<unknown>>; image?: true } = {}) {
    const publish = vi.fn(required.publish ?? (async () => ({ ok: true as const, value: { status: 'published', postId: 'fake-post' } })));
    const tool = required.image ? 'vendor_fixture_organic_publish_image_v1' : organicTool;
    const definition: OmToolDefinition = {
        name: tool, description: 'Fixture organic publisher', capability: 'Organic publish',
        typedCapability: required.image ? 'organic.publish-image.v1' : 'organic.publish.v1',
        effects: ['publish'], policy: 'write', revision: 'fixture-a', ownerOnly: true, inputSchema: { type: 'object' },
        parse: ({ input }) => ({ ok: true, value: input }), invoke: publish,
    };
    const f = await fixture({ publisher: definition });
    if (required.image) definition.prepareReview = async ({ context, input }) => {
        const call = input as { accountId: string; arguments: { text: string; image: { assetId: string; sha256: string } } };
        const card = await publicationReview({ context, media: f.services.media, ...call.arguments.image, caption: call.arguments.text, account: call.accountId });
        return card.ok ? { ok: true, value: card.value } : card;
    };
    const initial = f.clock.now({});
    const input = { publisher: { ...organicPublisher, tool }, scheduledAt: initial + 60_000, timeZone: 'America/Los_Angeles' };
    const approver = { kind: 'local_token' as const, ownerId: f.owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
    /** Dispatch without answering any card. */
    const dispatch = (request: { name: string; input: unknown; operationId: string; context?: CallContext }) =>
        f.tools.dispatch({ context: request.context ?? f.agent, call: { name: request.name, operationId: request.operationId, input: request.input as ToolCall['input'] } });
    async function answer(required: { operationId: string; choice: 'allow' | 'cancel' }) {
        const card = value({ result: await f.tools.card({ context: f.owner, operationId: required.operationId }) })!;
        value({ result: await f.tools.answer({ context: f.owner, approver, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: required.choice } }) });
        await vi.waitFor(async () => expect(value({ result: await f.tools.operation({ context: f.owner, operationId: required.operationId }) }).status).not.toBe('pending'));
    }
    async function due(required: { at: number }) {
        f.clock.now = () => required.at;
        while ((await f.workers.processOne()).kind !== 'idle') { /* drain every due job */ }
    }
    const items = async () => value({ result: await f.services.organicSchedules!.list({ context: f.owner }) }).items;
    const cards = async () => value({ result: await f.services.confirmations.list({ context: f.owner, query: { limit: 100 } }) }).items;
    return { ...f, publish, definition, initial, input, dispatch, answer, due, items, cards };
}

it('asks once when the assistant schedules a post, then publishes it at the due time with no card', async () => {
    const f = await organicFixture();
    try {
        const pending = value({ result: await f.dispatch({ name: 'om_posts_schedule', operationId: 'organic-auto', input: f.input }) });
        expect(pending).toMatchObject({ status: 'pending' });
        expect(await f.items()).toEqual([]);
        const card = value({ result: await f.tools.card({ context: f.owner, operationId: 'organic-auto' }) });
        expect(card?.allowedChoices).toEqual(['allow', 'cancel']);
        expect(card?.arguments).toMatchObject({ tool: 'om_posts_schedule', input: f.input });
        expect(card?.reviewFacts).toEqual(expect.arrayContaining([
            { label: 'Post text', value: 'Fixtures only' },
            { label: 'Account', value: expect.stringContaining('fake-account') },
            { label: 'Publishes at', value: expect.stringContaining('America/Los_Angeles') },
            { label: 'Media', value: 'None (text only)' },
        ]));
        await f.answer({ operationId: 'organic-auto', choice: 'allow' });
        expect(f.publish).not.toHaveBeenCalled();
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).toHaveBeenCalledTimes(1);
        expect(f.publish.mock.calls[0]).toMatchObject([{ input: { connectionId: 'fake-connection', accountId: 'fake-account', arguments: { text: 'Fixtures only' } } }]);
        expect(await f.cards()).toEqual([]);
        expect(await f.items()).toMatchObject([{ scheduleId: 'organic-auto', state: 'published' }]);
    } finally { await f.close(); }
});

it.each(['allow', 'cancel'] as const)('holds the assistant’s direct social post for a card and then answers %s', async choice => {
    const f = await organicFixture({ image: true });
    try {
        Object.assign(f.definition, { ownerOnly: false });
        const { record, blob } = value({ result: await f.services.media!.uploadImage({ context: f.owner, bytes: imageBytes,
            filename: 'picture.png', contentTypes: ['image/png'] }) });
        const input = { connectionId: 'fake-connection', accountId: 'fake-account',
            arguments: { text: 'Fixtures only', image: { assetId: record.id, sha256: blob.sha256 } } };
        expect(value({ result: await f.dispatch({ name: f.definition.name, operationId: 'direct-post', input }) })).toMatchObject({ status: 'pending' });
        const card = value({ result: await f.tools.card({ context: f.owner, operationId: 'direct-post' }) });
        expect(card?.allowedChoices).toEqual(['allow', 'cancel']);
        expect(card?.arguments).toMatchObject({ picture: { assetId: record.id, sha256: blob.sha256, caption: 'Fixtures only' } });
        expect(f.publish).not.toHaveBeenCalled();
        await f.answer({ operationId: 'direct-post', choice });
        expect(f.publish).toHaveBeenCalledTimes(choice === 'allow' ? 1 : 0);
    } finally { await f.close(); }
});

async function scheduleImage({ f, blobName }: { f: Awaited<ReturnType<typeof organicFixture>>; blobName: string }) {
    const { record, blob } = value({ result: await f.services.media!.uploadImage({ context: f.owner, bytes: imageBytes,
        filename: blobName, contentTypes: ['image/png'] }) });
    value({ result: await f.dispatch({ name: 'om_posts_schedule', operationId: 'scheduled-image',
        input: { ...f.input, imageAssetId: record.id, imageMode: 'publish' } }) });
    return { record, blob };
}

it('approves the scheduled image once and sends its exact asset reference at the due time', async () => {
    const f = await organicFixture({ image: true });
    try {
        const { record, blob } = await scheduleImage({ f, blobName: 'picture.png' });
        const card = value({ result: await f.tools.card({ context: f.owner, operationId: 'scheduled-image' }) });
        expect(card?.allowedChoices).toEqual(['allow', 'cancel']);
        expect(card?.arguments).toMatchObject({ input: { imageAssetId: record.id },
            picture: { assetId: record.id, sha256: blob.sha256, caption: 'Fixtures only' } });
        expect(card?.reviewFacts).toEqual(expect.arrayContaining([
            { label: 'Account', value: expect.stringContaining('fake-account') },
            { label: 'Publishes at', value: expect.stringContaining('America/Los_Angeles') },
        ]));
        expect(card?.reviewFacts).toContainEqual({ label: 'Media', value: record.title });
        expect(await f.items()).toEqual([]);
        await f.answer({ operationId: 'scheduled-image', choice: 'allow' });
        await f.due({ at: f.initial + 59_999 });
        expect(f.publish).not.toHaveBeenCalled();
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: expect.objectContaining({
            arguments: { text: 'Fixtures only', image: { assetId: record.id, sha256: blob.sha256 } },
        }) }));
        expect(await f.cards()).toEqual([]);
        expect(await f.items()).toMatchObject([{ scheduleId: 'scheduled-image', state: 'published' }]);
    } finally { await f.close(); }
});

it('keeps an approved image from publishing after the saved asset is trashed', async () => {
    const f = await organicFixture({ image: true });
    try {
        const { record } = await scheduleImage({ f, blobName: 'picture.png' });
        await f.answer({ operationId: 'scheduled-image', choice: 'allow' });
        value({ result: await f.services.media!.trash({ context: f.owner, assetId: record.id }) });
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.items()).toMatchObject([{ scheduleId: 'scheduled-image', state: 'review_unavailable' }]);
    } finally { await f.close(); }
});

it('does not schedule an image publication with a text-only publisher', async () => {
    const f = await organicFixture();
    try {
        const { record } = value({ result: await f.services.media!.uploadImage({ context: f.owner, bytes: imageBytes,
            filename: 'picture.png', contentTypes: ['image/png'] }) });
        const result = await f.dispatch({ name: 'om_posts_schedule', operationId: 'unsupported-image',
            input: { ...f.input, imageAssetId: record.id, imageMode: 'publish' } });
        expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.items()).toEqual([]);
    } finally { await f.close(); }
});

const longCaption = 'Picture caption. '.repeat(200).trim();

async function approvedImage(required: { caption?: string } = {}) {
    const f = await organicFixture({ image: true });
    const { record, blob } = value({ result: await f.services.media!.uploadImage({ context: f.owner, bytes: imageBytes,
        filename: 'picture.png', contentTypes: ['image/png'] }) });
    const caption = required.caption ?? 'Fixtures only';
    const input = { ...f.input, publisher: { ...f.input.publisher, arguments: { text: caption } }, imageAssetId: record.id, imageMode: 'publish' as const };
    value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId: 'picture', input }) });
    const picture = { assetId: record.id, sha256: blob.sha256, caption };
    const sent = { input: { arguments: { text: caption, image: { assetId: record.id, sha256: blob.sha256 } } } };
    return { f, record, blob, picture, sent };
}
type ImageSchedule = Awaited<ReturnType<typeof approvedImage>>;

async function scheduledImage(required: { caption?: string } = {}) {
    const post = await approvedImage(required);
    await post.f.answer({ operationId: 'picture', choice: 'allow' });
    return post;
}

/** The owner's own scheduling of a picture still shows the picture and the whole caption first. */
it('cards the owner’s own picture scheduling with the picture and the whole caption', async () => {
    const { f, picture } = await approvedImage({ caption: longCaption });
    try {
        const card = value({ result: await f.tools.card({ context: f.owner, operationId: 'picture' }) });
        expect(card?.arguments.picture).toEqual(picture);
        expect(await f.items()).toEqual([]);
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
    } finally { await f.close(); }
});

it('publishes an approved picture once after the publisher revision changes and the job runs twice', async () => {
    const { f, sent } = await scheduledImage({ caption: longCaption });
    try {
        Object.assign(f.definition, { revision: 'fixture-b' });
        await f.due({ at: f.initial + 60_000 });
        f.native.prepare("UPDATE server_organic_schedule SET state='scheduled'").run();
        value({ result: await f.services.organicSchedules!.offerReview({ context: f.owner, key: { scheduleId: 'picture', revision: 1 } }) });
        expect(f.publish).toHaveBeenCalledTimes(1);
        expect(f.publish.mock.calls[0]).toMatchObject([sent]);
    } finally { await f.close(); }
});

it('shows a fresh card with the picture and caption when the post is over an hour late', async () => {
    const { f, picture, sent } = await scheduledImage({ caption: longCaption });
    try {
        await f.due({ at: f.initial + 60_000 + 60 * 60_000 + 1 });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.items()).toMatchObject([{ state: 'awaiting_approval' }]);
        expect((await f.cards()).length).toBe(1);
        const [{ reviewOperationId }] = await f.items();
        const card = value({ result: await f.tools.card({ context: f.owner, operationId: reviewOperationId }) });
        expect(card?.arguments.picture).toEqual(picture);
        await f.answer({ operationId: reviewOperationId, choice: 'allow' });
        await vi.waitFor(() => expect(f.publish).toHaveBeenCalledTimes(1));
        expect(f.publish.mock.calls[0]).toMatchObject([sent]);
    } finally { await f.close(); }
});

it.each([
    ['the image was deleted for good', async ({ f, record }: ImageSchedule) => {
        value({ result: await f.services.media!.trash({ context: f.owner, assetId: record.id }) });
        value({ result: await f.services.media!.purge({ context: f.owner, assetId: record.id }) });
    }],
    ['the image bytes were replaced', async ({ f }: ImageSchedule) => {
        const media = f.services.media!;
        const read = media.readImage.bind(media);
        const bytes = new Uint8Array([9, 9, 9]);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        media.readImage = async (required, optional) => {
            const result = await read(required, optional);
            return result.ok ? { ok: true, value: { bytes, asset: { ...result.value.asset, blob: { ...result.value.asset.blob, sha256 } } } } : result;
        };
    }],
    ['the destination changed', async ({ f }: ImageSchedule) => {
        Object.assign(f.definition, { sourcePackage: { id: 'other', name: 'Another destination' } });
    }],
])('sends nothing and shows the review as unavailable after %s', async (_case, change) => {
    const post = await scheduledImage();
    const { f } = post;
    try {
        await change(post);
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.cards()).toEqual([]);
        expect(await f.items()).toMatchObject([{ scheduleId: 'picture', state: 'review_unavailable' }]);
    } finally { await f.close(); }
});

it('keeps the approval when only the image’s title changes', async () => {
    const { f } = await scheduledImage();
    try {
        const media = f.services.media!;
        const read = media.readImage.bind(media);
        media.readImage = async (required, optional) => {
            const result = await read(required, optional);
            return result.ok ? { ok: true, value: { ...result.value, asset: { ...result.value.asset, record: { ...result.value.asset.record, title: 'Renamed' } } } } : result;
        };
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
});

it('moves an approved picture post without another card', async () => {
    const { f, sent } = await scheduledImage({ caption: longCaption });
    try {
        const move = await f.dispatch({ name: 'om_posts_reschedule', operationId: 'move-picture',
            input: { scheduleId: 'picture', revision: 1, scheduledAt: f.initial + 120_000, timeZone: 'UTC' } });
        expect(move).toMatchObject({ value: { status: 'completed' } });
        expect(await f.tools.card({ context: f.owner, operationId: 'move-picture' })).toEqual({ ok: true, value: null });
        await f.due({ at: f.initial + 120_000 });
        expect(f.publish).toHaveBeenCalledTimes(1);
        expect(f.publish.mock.calls[0]).toMatchObject([sent]);
    } finally { await f.close(); }
});

it('cards a picture the assistant tries to publish directly, and publishes nothing until it is allowed', async () => {
    const { f, record, blob, picture } = await approvedImage();
    try {
        const call = { name: f.definition.name, operationId: 'direct', input: { operationId: 'direct', connectionId: 'fake-connection', accountId: 'fake-account',
            arguments: { text: 'Fixtures only', image: { assetId: record.id, sha256: blob.sha256 } } } };
        for (const context of [f.agent, { ...f.agent, runId: 'unattended-run' }]) {
            const operationId = call.operationId + (context.runId ?? '');
            expect(value({ result: await f.dispatch({ ...call, context, operationId }) })).toMatchObject({ status: 'pending' });
            expect(value({ result: await f.tools.card({ context: f.owner, operationId }) })?.arguments.picture).toEqual(picture);
        }
        expect(f.publish).not.toHaveBeenCalled();
    } finally { await f.close(); }
});

it('never gives a picture schedule to a text-only publisher when the owner schedules it', async () => {
    const f = await organicFixture();
    try {
        const { record } = value({ result: await f.services.media!.uploadImage({ context: f.owner, bytes: imageBytes,
            filename: 'picture.png', contentTypes: ['image/png'] }) });
        const result = await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId: 'text-only',
            input: { ...f.input, imageAssetId: record.id, imageMode: 'publish' } });
        expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.items()).toEqual([]);
    } finally { await f.close(); }
});

it('never schedules or sends a post whose card the owner declined', async () => {
    const f = await organicFixture();
    try {
        value({ result: await f.dispatch({ name: 'om_posts_schedule', operationId: 'organic-no', input: f.input }) });
        await f.answer({ operationId: 'organic-no', choice: 'cancel' });
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.items()).toEqual([]);
    } finally { await f.close(); }
});

it('treats the owner’s own scheduling and time change as the approval, and a cancelled post never sends', async () => {
    const f = await organicFixture();
    try {
        for (const operationId of ['owner-kept', 'owner-cancelled'])
            expect(value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId, input: f.input }) })).toMatchObject({ status: 'completed' });
        value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_reschedule', operationId: 'move',
            input: { scheduleId: 'owner-kept', revision: 1, scheduledAt: f.initial + 120_000, timeZone: 'UTC' } }) });
        value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_cancel', operationId: 'drop', input: { scheduleId: 'owner-cancelled', revision: 1 } }) });
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
        await f.due({ at: f.initial + 120_000 });
        expect(f.publish).toHaveBeenCalledTimes(1);
        expect(await f.cards()).toEqual([]);
    } finally { await f.close(); }
});

it('lets the assistant move an approved post without losing its approval', async () => {
    const f = await organicFixture();
    try {
        value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId: 'moved', input: f.input }) });
        const input = { scheduleId: 'moved', revision: 1, scheduledAt: f.initial + 120_000, timeZone: 'UTC' };
        expect(value({ result: await f.dispatch({ name: 'om_posts_reschedule', operationId: 'move-post', input }) })).toMatchObject({ status: 'completed' });
        expect(await f.cards()).toEqual([]);
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
        await f.due({ at: f.initial + 120_000 });
        expect(f.publish).toHaveBeenCalledTimes(1);
        expect(await f.cards()).toEqual([]);
    } finally { await f.close(); }
});

it('does not take a model-drawn surface button as the owner’s own approval', async () => {
    const f = await organicFixture();
    try {
        const surface = { ...f.owner, runId: 'fixture-run' };
        expect(value({ result: await f.dispatch({ context: surface, name: 'om_posts_schedule', operationId: 'button', input: f.input }) })).toMatchObject({ status: 'pending' });
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
    } finally { await f.close(); }
});

it.each([
    ['a schedule saved before automatic publishing', "json_remove(payload,'$.approval')"],
    ['changed text', "json_set(payload,'$.publisher.arguments.text','Other words')"],
    ['a changed account', "json_set(payload,'$.publisher.accountId','other-account')"],
])('keeps the card at the due time for %s', async (_case, change) => {
    const f = await organicFixture();
    try {
        value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId: 'carded', input: f.input }) });
        f.native.prepare('UPDATE server_organic_schedule SET payload=' + change).run();
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.items()).toMatchObject([{ state: 'awaiting_approval' }]);
        expect(await f.cards()).toHaveLength(1);
    } finally { await f.close(); }
});

it('publishes an approved post after a publisher revision-only change', async () => {
    const f = await organicFixture();
    try {
        value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId: 'republished', input: f.input }) });
        Object.assign(f.definition, { revision: 'fixture-b' });
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).toHaveBeenCalledTimes(1);
        expect(await f.cards()).toEqual([]);
    } finally { await f.close(); }
});

it.each([
    ['exactly one hour', 60 * 60_000, 1, 0],
    ['more than one hour', 60 * 60_000 + 1, 0, 1],
])('sends an approved post by itself only up to one hour late: %s past its time', async (_case, late, sends, cards) => {
    const f = await organicFixture();
    try {
        value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId: 'late', input: f.input }) });
        await f.due({ at: f.initial + 60_000 + late });
        expect(f.publish).toHaveBeenCalledTimes(sends);
        expect(await f.cards()).toHaveLength(cards);
    } finally { await f.close(); }
});

it('binds the card to the publisher it was shown for', async () => {
    const f = await organicFixture();
    try {
        value({ result: await f.dispatch({ name: 'om_posts_schedule', operationId: 'swapped', input: f.input }) });
        Object.assign(f.definition, { revision: 'fixture-b' });
        await f.answer({ operationId: 'swapped', choice: 'allow' });
        await f.due({ at: f.initial + 60_000 });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.cards()).toHaveLength(1);
    } finally { await f.close(); }
});

it('never sends again after an uncertain outcome, even when the due job runs twice', async () => {
    const f = await organicFixture({ publish: async () => ({ ok: false, error: { code: 'unavailable', message: 'Vendor reply lost', retryable: true } }) });
    try {
        value({ result: await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId: 'unsure', input: f.input }) });
        await f.due({ at: f.initial + 60_000 });
        expect(await f.items()).toMatchObject([{ state: 'unknown' }]);
        // A crash before the schedule row settled leaves it looking queued when the job is run again.
        f.native.prepare("UPDATE server_organic_schedule SET state='scheduled'").run();
        value({ result: await f.services.organicSchedules!.offerReview({ context: f.owner, key: { scheduleId: 'unsure', revision: 1 } }) });
        expect(f.publish).toHaveBeenCalledTimes(1);
        expect(await f.items()).toMatchObject([{ state: 'unknown' }]);
    } finally { await f.close(); }
});

it('shows an organic review cancelled through the jobs tool and frees its draft to be scheduled again', async () => {
    const tool = 'vendor_fixture_organic_publish_v1';
    const publish = vi.fn();
    const f = await fixture({ publisher: {
        name: tool, description: 'Fixture organic publisher', capability: 'Organic publish', typedCapability: 'organic.publish.v1',
        effects: ['publish'], policy: 'write', revision: 'fixture-a', ownerOnly: true, inputSchema: { type: 'object' },
        parse: ({ input }) => ({ ok: true, value: input }), invoke: publish,
    } });
    try {
        const drafts = bindPostDrafts({ unit: f.database.unit, clock: f.clock });
        const draft = value({ result: await drafts.save({ context: f.owner, operationId: 'fixture-draft', request: { text: 'Fixture caption' } }) });
        const publisher = { tool, connectionId: 'fixture-connection', accountId: 'fixture-account', arguments: { text: 'Fixture caption' } };
        const input = { draftId: draft.draftId, publisher, scheduledAt: f.clock.now({}) + 60_000, timeZone: 'UTC' };
        expect(await f.call({ name: 'om_posts_schedule', operationId: 'first-review', input })).toMatchObject({ status: 'completed' });
        const jobs = await f.call({ name: 'om_jobs_list', input: { limit: 100 } });
        if (jobs.status !== 'completed') throw new Error('Expected the review job');
        const { items } = z.object({ items: z.array(z.object({ jobId: z.string(), handler: z.string() })) }).parse(jobs.output);
        const jobId = items.find(item => item.handler === 'organic.review')!.jobId;
        expect(await f.call({ name: 'om_jobs_cancel', input: { jobId } })).toMatchObject({ status: 'completed', output: { cancelled: true } });

        expect.soft(await f.call({ name: 'om_posts_list', input: {} })).toMatchObject({ status: 'completed', output: { items: [
            expect.objectContaining({ scheduleId: 'first-review', state: 'cancelled' }),
        ] } });
        expect(await f.call({ name: 'om_posts_schedule', operationId: 'second-review', input }))
            .toMatchObject({ status: 'completed', output: { scheduleId: 'second-review', state: 'scheduled' } });
        expect(publish).not.toHaveBeenCalled();
    } finally { await f.close(); }
});

it('keeps a due post review answerable while nobody is at the desk', async () => {
    const publish = vi.fn(async () => ({ ok: true as const, value: { status: 'published', postId: 'fake-post' } }));
    const tool = 'vendor_fixture_organic_publish_v1';
    const f = await fixture({ publisher: {
        name: tool, description: 'Fixture organic publisher', capability: 'Organic publish', typedCapability: 'organic.publish.v1',
        effects: ['publish'], policy: 'write', revision: 'fixture-a', ownerOnly: true, inputSchema: { type: 'object' },
        parse: ({ input }) => ({ ok: true, value: input }), invoke: publish,
    } });
    try {
        const initial = f.clock.now({});
        const publisher = { tool, connectionId: 'fake-connection', accountId: 'fake-account', arguments: { text: 'Fixtures only' } };
        const scheduled = await f.call({ name: 'om_posts_schedule', operationId: 'organic-away',
            input: { publisher, scheduledAt: initial + 60_000, timeZone: 'America/Los_Angeles' } });
        const { reviewOperationId: operationId } = z.object({ reviewOperationId: z.string() }).parse(scheduled.status === 'completed' ? scheduled.output : null);
        // Saved before posts published by themselves, so it still asks at the due time.
        f.native.prepare("UPDATE server_organic_schedule SET payload=json_remove(payload,'$.approval')").run();
        f.clock.now = () => initial + 60_000;
        await f.workers.processOne();
        // The owner comes back half an hour after the post came due.
        f.clock.now = () => initial + 31 * 60_000;
        const card = value({ result: await f.tools.card({ context: f.owner, operationId }) });
        value({ result: await f.tools.answer({ context: f.owner, approver: { kind: 'local_token', ownerId: f.owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
            response: { cardId: card!.cardId, operationId, argumentsDigest: card!.argumentsDigest, choice: 'allow' } }) });
        await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    } finally { await f.close(); }
});

it('stores a TSV attachment with its original filename and bytes', async () => {
    const f = await fixture();
    try {
        const bytes = Buffer.from('name\tsource\nPat\tReferral\n');
        const staged = value({ result: await f.services.media!.uploadAttachment!({ context: f.owner, bytes, filename: 'contacts.tsv',
            kind: 'document', contentTypes: ['image/png'] }) });
        expect(staged.record.originalFilename).toBe('contacts.tsv');
        const read = value({ result: await f.media.readAttachment({ context: f.owner, assetId: staged.record.id, maxBytes: bytes.length }) });
        expect(Buffer.from(read.bytes)).toEqual(bytes);
    } finally { await f.close(); }
});

it('renames a document that is in no folder by title alone and keeps its other details', async () => {
    const f = await fixture();
    try {
        const staged = value({ result: await f.services.media!.uploadAttachment!({ context: f.owner, bytes: Buffer.from('name\nPat\n'),
            filename: 'brief.csv', kind: 'document', contentTypes: ['image/png'] }) });
        const assetId = staged.record.id;
        const kept = { alt: 'Alternative', caption: 'Caption', credit: 'Credit' };
        const update = ({ operationId, details }: { operationId: string; details: Record<string, string> }) =>
            f.tools.dispatch({ context: f.owner, call: { name: 'om_media_update_details', operationId, input: { assetId, details } } });
        expect(await update({ operationId: 'describe', details: { title: 'brief', ...kept } })).toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await update({ operationId: 'rename', details: { title: 'Signed brief' } })).toMatchObject({
            ok: true, value: { status: 'completed', output: { title: 'Signed brief', filename: 'brief.csv', ...kept } },
        });
        expect(await listOfficeLibrary({ media: f.media })({ context: f.owner, pattern: /\.csv$/iu }))
            .toMatchObject({ items: [{ id: assetId, name: 'Signed brief.csv' }] });
        expect((await bindOfficeLibrary({ media: f.media }).read({ context: f.owner, reference: 'LIB:' + assetId })).name).toBe('Signed brief.csv');
    } finally { await f.close(); }
});

it('lists pictures and presentations for the Slides pickers', async () => {
    const f = await fixture({ decodeWithSharp: true });
    try {
        const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#4499dd' } }).png().toBuffer();
        const upload = async ({ filename, bytes, kind }: { filename: string; bytes: Buffer; kind: 'media' | 'document' }) =>
            value({ result: await f.services.media!.uploadAttachment!({ context: f.owner, bytes, filename, kind, contentTypes: ['image/png'] }) }).record.id;
        const picture = await upload({ filename: 'banner.png', bytes: png, kind: 'media' });
        const deck = await upload({ filename: 'pitch.pptx', bytes: presentationBytes(), kind: 'document' });
        const list = listOfficeLibrary({ media: f.media });
        expect((await list({ context: f.owner, pattern: 'image' })).items.map(({ id }) => id)).toEqual([picture]);
        expect((await list({ context: f.owner, pattern: /\.pptx$/iu })).items.map(({ id }) => id)).toEqual([deck]);
    } finally { await f.close(); }
});

it('imports a verified XLSX worksheet and erases the local profile with its contact', async () => {
    const f = await fixture();
    try {
        const workbook = new ExcelJS.Workbook();
        workbook.addWorksheet('Previous').addRow(['name', 'email', 'source']);
        const sheet = workbook.addWorksheet('Leads');
        sheet.addRow(['name', 'email', 'source', 'consent']);
        sheet.addRow(['Cameron Doe', 'cameron@example.test', 'Expo', 'reported_granted']);
        const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
        const staged = value({ result: await f.services.media!.uploadAttachment!({ context: f.owner, bytes, filename: 'leads.xlsx',
            kind: 'document', contentTypes: ['image/png'] }) });
        const result = await f.tools.dispatch({ context: f.owner, call: { name: 'om_leads_import',
            operationId: 'xlsx-leads', input: { attachmentId: staged.record.id, sheet: 1 } } });
        expect(result).toMatchObject({ ok: true, value: { status: 'completed', output: { added: 1, rejected: [] } } });
        const subject = value({ result: await f.identity.contacts.resolve({ context: f.owner, identifier: { kind: 'email', raw: 'cameron@example.test' } }) });
        expect(value({ result: await f.identity.policy.snapshot({ context: f.owner, subjectId: subject.subjectId }) }).consents).toEqual([]);
        const erased = await f.forms.leads.purgeSubject({ context: f.owner, subjectId: subject.subjectId });
        expect(erased.ok).toBe(true);
        const list = await f.call({ name: 'om_leads_list', input: { query: { page: { limit: 50 } } } });
        expect(list).toMatchObject({ output: { items: [], cursor: null } });
        expect(JSON.stringify(list)).not.toContain('Cameron Doe');
    } finally { await f.close(); }
});

function fillLibrary({ native }: Awaited<ReturnType<typeof fixture>>) {
    native.exec(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<1001),
        seed AS (SELECT * FROM server_media_record WHERE kind='media' LIMIT 1)
        INSERT INTO server_media_record(owner_id, workspace_id, kind, record_key, payload)
        SELECT owner_id, workspace_id, kind, printf('extra-%04d',n),
            json_set(payload,'$.id',printf('extra-%04d',n),'$.slug',printf('extra-%04d',n),'$.title',printf('Photo %04d',n),'$.source.sha256',printf('%064x',n))
        FROM seed, nums`);
}

it('purges and rolls back above 1000 rows while provisional uploads still own the bytes', async () => {
    const f = await fixture();
    try {
        const context = f.owner, { workspaceId } = context.scope;
        const upload = () => f.media.uploadLibraryFile({ context, bytes: imageBytes, filename: 'shared.png' });
        const first = value({ result: await upload() }), second = value({ result: await upload() });
        const sql = { context, db: f.database.workspace };
        await catalogMediaRepos({ ...sql, batchId: 'pending' }).mediaRepo.save({ ...first.record, id: 'pending', slug: 'pending' });
        fillLibrary(f);
        const repos = catalogMediaRepos({ ...sql, publishedOnly: true });
        await rollbackUploadedMedia({ input: { workspaceId, media: second.record }, deps: { ...repos, clock: { nowMs: () => f.clock.now({}) } } });
        value({ result: await f.media.trash({ context, assetId: first.record.id }) });
        value({ result: await f.media.purge({ context, assetId: first.record.id }) });
        expect(await repos.blobRepo.findByHash({ workspaceId, sha256: first.blob.sha256 })).toMatchObject({ status: 'active' });
        expect(await repos.mediaRepo.findById({ workspaceId, id: second.record.id })).toBeNull();
    } finally { await f.close(); }
});

it('lists, searches and finds published content above 1000 rows', async () => {
    const f = await fixture();
    try {
        const context = f.owner, scope = context.scope;
        const { record } = value({ result: await f.media.uploadLibraryFile({ context, bytes: imageBytes, filename: 'published.png' }) });
        fillLibrary(f);
        const db = f.database.workspace;
        const repos = catalogMediaRepos({ context, db, publishedOnly: true });
        await catalogMediaRepos({ context, db, batchId: 'batch' }).mediaRepo.save({ ...record, id: '000', slug: 'provisional' });
        const dependencies = { ...createCatalogMediaEffects(f), ...repos, clock: { nowMs: () => f.clock.now({}) }, idGen: { newId: () => f.ids.next({}) } };
        const adapter = createJiniMediaAdapter({ dependencies, scope });
        expect.soft(await adapter.findByDigest({ context, contentDigest: record.source.sha256 })).toMatchObject({ ok: true, value: { record: { id: record.id } } });
        f.native.prepare("UPDATE server_media_record SET payload=json_set(payload,'$.source.sha256',?) WHERE record_key LIKE 'extra-%'").run(record.source.sha256);
        expect.soft(await f.media.list({ context, query: { limit: 2 } })).toMatchObject({ ok: true, value: { items: [expect.anything(), expect.anything()] } });
        const query = { query: 'pHoTo 100', limit: 1 };
        expect.soft(await f.media.list({ context, query })).toMatchObject({ ok: true, value: { cursor: 'extra-1000', items: [{ record: { id: 'extra-1000' } }] } });
        expect(await f.media.list({ context, query: { ...query, cursor: 'extra-1000' } }))
            .toMatchObject({ ok: true, value: { cursor: null, items: [{ record: { id: 'extra-1001' } }] } });
        const assetId = 'extra-1001';
        value({ result: await f.media.trash({ context, assetId }) });
        f.native.exec("UPDATE server_media_record SET payload=json_set(payload,'$.status','trashed') WHERE record_key LIKE 'extra-%'");
        expect(await f.media.list({ context, query: { ...query, status: 'trashed', cursor: 'extra-1000' } }))
            .toMatchObject({ ok: true, value: { cursor: null, items: [{ record: { id: assetId } }] } });
        value({ result: await f.media.purge({ context, assetId }) });
        expect(await repos.mediaRepo.findById({ workspaceId: scope.workspaceId, id: assetId })).toBeNull();
    } finally { await f.close(); }
});

it('advances the deleted copy queue past a failing batch and still collects due originals', async () => {
    const { f, blob } = await purgeAfterUse({});
    try {
        const { ownerId, workspaceId } = f.owner.scope;
        const add = f.native.prepare('INSERT INTO server_media_purged_copy VALUES (?, ?, ?)');
        for (let n = 0; n < 17; n++) add.run(ownerId, workspaceId, n.toString(16).padStart(64, '0'));
        f.native.exec(`CREATE TRIGGER fail_copy BEFORE INSERT ON server_media_record
            WHEN NEW.kind='blob' AND NEW.record_key < '${'1'.padStart(63, '0')}0'
            BEGIN SELECT RAISE(ABORT, 'copy write failed'); END`);
        const media = f.reopenMedia();
        await expect(media.collectMediaBlobs()).rejects.toThrow();
        await expect(f.readMediaBlob(blob)).rejects.toThrow();
        await media.collectMediaBlobs();
        expect(f.native.prepare('SELECT COUNT(*) FROM server_media_purged_copy').pluck().get()).toBe(16);
    } finally { await f.close(); }
});

it('retains a pending unlink when a use appears after the delete pass', async () => {
    const { f, blob, collect } = await purgeAfterUse({});
    try {
        let checks = 0;
        await f.reopenMedia({ uses: [{ mentions: async () => ++checks > 1 }] }).collectMediaBlobs();
        expect(Buffer.from(await f.readMediaBlob(blob))).toEqual(imageBytes);
        await collect();
        await expect(f.readMediaBlob(blob)).rejects.toThrow();
    } finally { await f.close(); }
});

it('keeps complete published image counts and pages Trash beyond 1000 rows', async () => {
    const f = await fixture();
    try {
        const context = f.owner;
        const { record } = value({ result: await f.media.uploadLibraryFile({ context, bytes: imageBytes, filename: 'seed.png' }) });
        fillLibrary(f);
        f.native.prepare("UPDATE server_media_record SET payload=json_set(payload,'$.source.sha256',?) WHERE record_key LIKE 'extra-%'").run(record.source.sha256);
        expect(await f.media.listPublishedImages({ context })).toHaveLength(1002);
        const { mediaRepo } = catalogMediaRepos({ context, db: f.database.workspace });
        expect(await mediaRepo.listBySha256!({ workspaceId: context.scope.workspaceId, sha256: record.source.sha256 })).toHaveLength(1002);
        f.native.exec("UPDATE server_media_record SET payload=json_set(payload,'$.status','trashed') WHERE record_key LIKE 'extra-%'");
        const query = { status: 'trashed' as const, limit: 1, cursor: 'extra-0999' };
        const page = value({ result: await f.media.list({ context, query }) });
        expect(page.cursor).toBe('extra-1000');
        expect(await f.media.list({ context, query: { ...query, cursor: page.cursor! } }))
            .toMatchObject({ ok: true, value: { cursor: null, items: [{ record: { id: 'extra-1001' } }] } });
        expect(await f.media.listPublishedImages({ context })).toHaveLength(1);
    } finally { await f.close(); }
});

it('continues long scheduled posts without losing a caption at the page boundary', async () => {
    const f = await fixture();
    try {
        const text = '春'.repeat(9000);
        const publisher = { tool: 'publish', connectionId: 'connection', accountId: 'account', arguments: { text } };
        const data = { publisher, scheduledAt: Date.UTC(2028, 1, 29), timeZone: 'Asia/Tokyo', publisherRevision: 'one' };
        for (const scheduleId of ['a', 'b', 'c']) {
            await f.database.unit.transaction({ work: ({ session }) => insertSchedule({ context: f.owner, session, scheduleId,
                jobId: 'job-' + scheduleId, revision: 1, state: 'cancelled', data }) });
        }
        const first = await f.call({ name: 'om_posts_list', input: {} });
        expect(first).toMatchObject({ status: 'completed', output: { items: [{ scheduleId: 'a', publisher }, { scheduleId: 'b', publisher }], cursor: 'b' } });
        expect(await f.call({ name: 'om_posts_list', input: { cursor: 'b' } })).toMatchObject({
            status: 'completed', output: { items: [{ scheduleId: 'c', publisher }], cursor: null } });
    } finally { await f.close(); }
});

it.each([{ name: 'Draft.md', mimeType: 'text/markdown;charset=utf-8' }, { name: 'Budget.csv', mimeType: 'text/csv' }])(
    'saves a blank Office export as a readable file named $name', async ({ name, mimeType }) => {
        const f = await fixture();
        try {
            const library = bindOfficeLibrary({ media: f.media });
            const context = f.owner;
            const saved = await library.save({ context, file: { name, mimeType, bytes: new Uint8Array() } });
            const file = await library.read({ context, reference: saved.reference });
            expect(file.name).toBe(name);
            expect(new TextDecoder().decode(file.bytes)).toBe('\n');
        } finally { await f.close(); }
    });

it('embeds a linked Office picture in the exported document', async () => {
    const f = await fixture({ decodeWithSharp: true });
    try {
        const context = f.owner;
        const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#4499dd' } }).png().toBuffer();
        const picture = value({ result: await f.services.media!.uploadAttachment!({ context, bytes,
            filename: 'banner.png', kind: 'media', contentTypes: ['image/png'] }) });
        const documents = await bindOfficeDocuments({ ...f.database, ids: f.ids })({ context });
        const doc = await documents.create({ title: 'Brief',
            html: '<p>Campaign</p><span data-library-image="library-image:' + picture.record.id + '" aria-label="Banner"></span>' });
        const files = bindOfficeDocumentFiles({ media: f.media, env: {}, platform: 'linux' });
        const saved = await files.exportDocument({ context, doc, format: 'docx' });
        const file = await bindOfficeLibrary({ media: f.media }).read({ context, reference: saved.reference });
        const entries = Object.entries(unzipSync(file.bytes));
        expect(entries.some(([path, data]) => path.startsWith('word/media/') && bytes.equals(data))).toBe(true);
    } finally { await f.close(); }
});

it.each([
    { late: false, expected: 'published' },
    { late: true, expected: 'awaiting_approval' },
])('shows the $expected operation when saving the post handoff fails', async ({ late, expected }) => {
    const f = await organicFixture();
    try {
        await f.call({ name: 'om_posts_schedule', operationId: 'lost-handoff', input: f.input });
        f.native.exec("CREATE TRIGGER stop_handoff BEFORE UPDATE ON server_organic_schedule BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
        const at = f.input.scheduledAt + (late ? 3_600_001 : 0);
        await f.due({ at });
        expect(await f.items()).toMatchObject([{ state: expected, ...(late ? { cardId: expect.any(String) } : {}) }]);
        await f.due({ at: at + 86_400_000 });
        expect(f.publish).toHaveBeenCalledTimes(late ? 0 : 1);
        expect(await f.items()).toMatchObject([{ state: late ? 'review_unavailable' : 'published' }]);
    } finally { await f.close(); }
});

it('reports uncertainty after a lost post lease without a receipt', async () => {
    const f = await organicFixture();
    try {
        await f.call({ name: 'om_posts_schedule', operationId: 'lost-lease', input: f.input });
        const now = f.input.scheduledAt;
        const store = createSqlOutboxStore({ database: f.database.unit });
        expect(await store.claim({ now, leaseToken: 'lease', leaseExpiresAt: now + 30_000, maxAttempts: 5 }))
            .toMatchObject({ operation: 'organic.review' });
        await f.due({ at: now + 31_000 });
        expect(f.publish).not.toHaveBeenCalled();
        expect(await f.items()).toMatchObject([{ state: 'unknown' }]);
    } finally { await f.close(); }
});

it('resumes idle background work after the clock moves back by days', async () => {
    const f = await fixture();
    const unit = f.database.unit;
    const creative = f.services.creative!;
    const textErasure = bindTextErasure({ unit, clock: f.clock, identity: f.identity });
    const poll = vi.spyOn(creative.service, 'pollDue');
    const erase = vi.spyOn(textErasure, 'advance');
    const collectMediaBlobs = vi.fn(f.media.collectMediaBlobs);
    let callback: () => void;
    let settled: () => void;
    const workers = createFormWorkers({ ...f, context: f.owner, unit, creative, textErasure, collectMediaBlobs,
        schedule(input) { callback = input.callback; settled?.(); return () => {}; } });
    const tick = () => new Promise<void>(resolve => { settled = resolve; callback(); });
    try {
        const original = f.clock.now({});
        f.clock.now = () => original + 3 * 86_400_000;
        value({ result: workers.start({}) });
        await tick();
        f.clock.now = () => original;
        await tick();
        await tick();
        expect([poll.mock.calls.length, erase.mock.calls.length, collectMediaBlobs.mock.calls.length]).toEqual([2, 2, 2]);
    } finally { await workers.stop({}); await f.close(); }
});

it('releases a draft when its post receipt survived a lost handoff', async () => {
    const f = await organicFixture();
    try {
        const drafts = bindPostDrafts({ unit: f.database.unit, clock: f.clock });
        const draft = value({ result: await drafts.save({ context: f.owner, operationId: 'draft', request: { text: 'Fixtures only' } }) });
        const input = { ...f.input, draftId: draft.draftId };
        await f.call({ name: 'om_posts_schedule', operationId: 'first-post', input });
        f.native.exec("CREATE TRIGGER stop_handoff BEFORE UPDATE ON server_organic_schedule BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
        await f.due({ at: input.scheduledAt });
        expect(f.publish).toHaveBeenCalledTimes(1);
        expect(await f.dispatch({ context: f.owner, name: 'om_posts_schedule', operationId: 'next-post',
            input: { ...input, scheduledAt: input.scheduledAt + 60_000 } })).toMatchObject({ ok: true, value: { status: 'completed' } });
    } finally { await f.close(); }
});
