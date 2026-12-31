import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createSqliteFixture } from '@open-marketing/om-db/testing';
import type { CallContext } from '@open-marketing/contracts';
import type { CampaignResults } from '@open-marketing/measure';
import type { Lead } from '@open-marketing/leads';
import { bindServerDatabase } from '../src/composition/database.js';
import { csvCell, reportCsv } from '../src/composition/report-csv.js';
import { bindSavedReports, rollingDays } from '../src/composition/saved-reports.js';
import { createSubjectLane } from '../src/composition/subject-lane.js';
import { bindAudience, segmentQuery } from '../src/composition/audience-segments.js';
import { savedReportDefinitions } from '../src/om-tools/reports.js';
import { audienceDefinitions } from '../src/om-tools/audience.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'c', traceId: 't' };
const day = 86_400_000;
const now = Date.UTC(2026, 11, 16, 15);
const clock = { now: () => now };
const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

function unit() {
    const { native, close } = createSqliteFixture({ migrations: [readFileSync(new URL('../migrations/0013_reports_audience.sql', import.meta.url), 'utf8')] });
    closers.push(close);
    return bindServerDatabase({ native, observer: { observe() {} }, context }).unit;
}
type Value<R> = R extends { ok: true; value: infer V } ? V : never;
function ok<R extends { ok: boolean }>(outcome: R): Value<R> {
    if (!outcome.ok) throw new Error(JSON.stringify(outcome));
    return (outcome as unknown as { value: Value<R> }).value;
}
const spec = { kind: 'bar', categoryKey: 'campaign', series: [{ key: 'spend', label: 'Spend (USD)' }, { key: 'clicks' }],
    data: [{ campaign: 'Spring', spend: 12.5, clicks: 40 }, { campaign: '=HYPERLINK("http://x","y")', spend: 3, clicks: 1 }] };
const source = { kind: 'campaign_results' as const, pluginId: 'example-ads', connectionId: 'conn', accountId: 'acct', lastDays: 7 };

describe('report CSV', () => {
    it('neutralizes spreadsheet formulas, quotes separators, and keeps numbers numeric', () => {
        for (const hostile of ['=1+1', '+1', '-1+2', '@SUM(A1)', '\tx', '\rx', '  =1']) expect(csvCell({ value: hostile }).replace(/^"/, '')).toMatch(/^'/);
        expect(csvCell({ value: -3.5 })).toBe('-3.5');
        expect(csvCell({ value: 'a,"b"' })).toBe('"a,""b"""');
        expect(csvCell({ value: null })).toBe('');
        expect(reportCsv({ columns: [{ key: 'a', label: 'A' }], rows: [{ a: 1 }] })).toBe('A\r\n1\r\n');
    });
});

describe('saved reports', () => {
    it('pins a chat chart, lists it, exports CSV, and refuses a stale edit', async () => {
        const reports = bindSavedReports({ unit: unit(), clock, library: { save: async ({ file }) => {
            expect(Buffer.from(file.bytes).toString()).toContain('Spring,12.5,40');
            return { libraryId: 'asset', reference: 'LIB:asset', name: file.name, path: '/api/media/asset/content' };
        } } });
        const saved = ok(await reports.save({ context, operationId: 'report-1', value: { name: 'Spend by campaign', spec } }));
        expect(saved).toMatchObject({ reportId: 'report-1', revision: 1, name: 'Spend by campaign' });
        expect(ok(await reports.list({ context })).items.map(item => item.name)).toEqual(['Spend by campaign']);
        expect(ok(await reports.list({ context: { ...context, scope: { ownerId: 'owner', workspaceId: 'other' } } })).items).toEqual([]);
        const exported = ok(await reports.exportCsv({ context, value: { reportId: 'report-1' } }));
        expect(exported).toMatchObject({ rows: 2, files: [{ libraryId: 'asset', name: 'Spend-by-campaign.csv' }] });
        expect(ok(await reports.get({ context, value: { reportId: 'report-1' } }))).toMatchObject({
            columns: ['campaign', 'spend', 'clicks'], rows: spec.data });
        expect(exported.filename).toBe('Spend-by-campaign.csv');
        expect(exported.csv).toBe('campaign,Spend (USD),clicks\r\nSpring,12.5,40\r\n"\'=HYPERLINK(""http://x"",""y"")",3,1\r\n');
        expect(ok(await reports.save({ context, value: { name: 'Renamed', spec, edit: { reportId: 'report-1', revision: 1 } } })).revision).toBe(2);
        expect(await reports.save({ context, value: { name: 'Again', spec, edit: { reportId: 'report-1', revision: 1 } } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(ok(await reports.remove({ context, value: { reportId: 'report-1', revision: 2 } }))).toEqual({ reportId: 'report-1', deleted: true });
        expect(await reports.get({ context, value: { reportId: 'report-1' } })).toMatchObject({ ok: false });
    });

    it('lists the newest report first, and pages past one deleted in between', async () => {
        let at = now;
        const reports = bindSavedReports({ unit: unit(), clock: { now: () => at } });
        for (const [index, reportId] of ['b', 'c', 'a', 'd'].entries()) {
            // The last two share a save time, so their order falls back to the ID.
            at = now + Math.min(index, 2);
            ok(await reports.save({ context, operationId: reportId, value: { name: 'Report ' + reportId, spec } }));
        }
        const first = ok(await reports.list({ context, limit: 2 }));
        expect(first.items.map(item => item.reportId)).toEqual(['a', 'd']);
        ok(await reports.remove({ context, value: { reportId: 'd', revision: 1 } }));
        const next = ok(await reports.list({ context, limit: 2, cursor: first.cursor! }));
        expect(next.items.map(item => item.reportId)).toEqual(['c', 'b']);
        expect(next.cursor).toBeNull();
        expect(await reports.list({ context, cursor: 'made-up' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    });

    it('rejects a spec Jini cannot draw and a refreshable report with non-refreshable series', async () => {
        const reports = bindSavedReports({ unit: unit(), clock });
        expect(await reports.save({ context, operationId: 'r', value: { name: 'Bad', spec: { ...spec, series: [{ key: 'ctr' }] }, source } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await reports.get({ context, value: { reportId: 'r' } })).toMatchObject({ ok: false });
    });

    it('refreshes a sourced report from saved campaign results over a rolling window', async () => {
        const queries: unknown[] = [];
        const results = async (input: { query: unknown }) => {
            queries.push(input.query);
            return { ok: true as const, value: { campaigns: [{ campaign: { pluginId: 'example-ads', accountId: 'acct', vendorCampaignId: 'Fall' },
                metrics: { spend: '2500000', clicks: '9', impressions: null }, verifiedLeads: { status: 'available', count: 2 } }] } as unknown as CampaignResults };
        };
        const reports = bindSavedReports({ unit: unit(), clock, results });
        ok(await reports.save({ context, operationId: 'r', value: { name: 'Live', spec, source } }));
        const legacy = { reportId: 'r', refresh: true };
        expect(await reports.get({ context, value: legacy })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await reports.exportCsv({ context, value: legacy })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(ok(await reports.get({ context, value: { reportId: 'r' } })).revision).toBe(1);
        const refreshed = ok(await reports.refresh({ context, operationId: 'update', value: { reportId: 'r', revision: 1 } }));
        expect(queries).toEqual([{ pluginId: 'example-ads', connectionId: 'conn', accountId: 'acct', days: { start: '2026-12-09', end: '2026-12-16' } }]);
        expect(refreshed.spec.data).toEqual([{ campaign: 'Fall', spend: 2.5, impressions: null, clicks: 9, conversions: null, leads: 2 }]);
        expect(refreshed).toMatchObject({ revision: 2, refreshedAt: now });
        expect(await reports.refresh({ context, operationId: 'update', value: { reportId: 'r', revision: 1 } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(ok(await reports.get({ context, value: { reportId: 'r' } })).revision).toBe(2);
        const plain = bindSavedReports({ unit: unit(), clock });
        ok(await plain.save({ context, operationId: 'p', value: { name: 'Static', spec } }));
        expect(await plain.refresh({ context, operationId: 'update', value: { reportId: 'p', revision: 1 } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    });

    it('uses half-open UTC days', () => {
        expect(rollingDays({ now, lastDays: 1 })).toEqual({ start: '2026-12-15', end: '2026-12-16' });
    });

    it('declares reads, a write, and a carded destructive delete', async () => {
        const definitions = savedReportDefinitions({ savedReports: bindSavedReports({ unit: unit(), clock }) });
        expect(Object.fromEntries(definitions.map(item => [item.name, item.policy]))).toEqual({ om_reports_save: 'write', om_reports_list: 'read',
            om_reports_get: 'read', om_reports_refresh: 'write', om_reports_export_csv: 'write', om_reports_delete: 'destructive' });
    });
});

function lead(required: { id: string; subjectId: string; name: string; stage?: Lead['stage']; tags?: string[]; createdAt?: number }): Lead {
    return { scope: context.scope, leadId: required.id, subjectId: required.subjectId, source: { kind: 'manual', ref: required.id }, occurredAt: 1, createdAt: required.createdAt ?? now - day,
        attribution: { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' }, stage: required.stage ?? 'new', revision: 1, lastEventId: 'e',
        erased: false, manual: { name: required.name, source: 'Expo', consent: 'unknown' }, ...(required.tags ? { tags: required.tags } : {}) };
}

describe('audience segments', () => {
    const people = [lead({ id: 'a', subjectId: 's1', name: 'Ada', stage: 'won', tags: ['LA', '25-34'] }), lead({ id: 'b', subjectId: 's2', name: 'Bo', tags: ['LA'] }),
        lead({ id: 'c', subjectId: 's1', name: 'Ada again', stage: 'won', tags: ['LA', '25-34'] })];
    const leads = { async list(input: { query: Record<string, unknown> & { tag?: string; stage?: string } }) {
        const items = people.filter(item => (!input.query.tag || item.tags?.includes(input.query.tag)) && (!input.query.stage || item.stage === input.query.stage));
        return { ok: true as const, value: { items, cursor: null } };
    } } as never;

    it('turns rules into the leads query, with a rolling creation window', () => {
        expect(segmentQuery({ rules: { stage: 'won', createdWithinDays: 30, tags: ['LA', '25-34'] }, now }))
            .toEqual({ stage: 'won', tag: 'LA', createdAt: { start: now - 30 * day, end: now + 1 } });
    });

    it('saves a segment, evaluates members with every tag, and deletes by revision', async () => {
        const audience = bindAudience({ unit: unit(), clock, leads });
        ok(await audience.save({ context, operationId: 'seg', value: { name: 'LA 25-34', rules: { tags: ['LA', '25-34'] } } }));
        const members = ok(await audience.members({ context, value: { segmentId: 'seg' } }));
        expect(members.items.map(item => item.leadId)).toEqual(['a', 'c']);
        expect(members.truncated).toBe(false);
        expect(ok(await audience.list({ context })).items).toEqual([{ segmentId: 'seg', revision: 1, name: 'LA 25-34', rules: { tags: ['LA', '25-34'] } }]);
        expect(await audience.remove({ context, value: { segmentId: 'seg', revision: 2 } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        ok(await audience.remove({ context, value: { segmentId: 'seg', revision: 1 } }));
        expect(await audience.members({ context, value: { segmentId: 'seg' } })).toMatchObject({ ok: false });
    });

    it('sends each distinct contact once, only with a consent-checked email hash, and returns counts only', async () => {
        const uploads: unknown[] = [];
        const contacts = { async identifiersFor(input: { subjectId: string; destination: string; purpose: string }) {
            expect(input).toMatchObject({ destination: 'example-ads', purpose: 'custom_audience' });
            return input.subjectId === 's1' ? { ok: true as const, value: { subjectId: 's1', identifiers: { email: 'f'.repeat(64) }, identifierDigests: {} } }
                : { ok: false as const, error: { code: 'forbidden' as const, message: 'No consent', retryable: false } };
        } };
        const upload = { async addMember(input: Record<string, unknown>) { uploads.push(input); return { ok: true as const, value: { status: 'accepted' as const } }; } };
        const audience = bindAudience({ unit: unit(), clock, leads, contacts, upload });
        ok(await audience.save({ context, operationId: 'seg', value: { name: 'LA', rules: { tags: ['LA'] } } }));
        const sent = ok(await audience.send({ context, value: { segmentId: 'seg', pluginId: 'example-ads', connectionId: 'conn', accountId: 'acct', audienceId: 'aud' } }));
        expect(sent).toMatchObject({ accepted: 1, not_permitted: 1, no_email: 0, failed: 0 });
        expect(uploads).toEqual([expect.objectContaining({ pluginId: 'example-ads', input: { audienceId: 'aud', emailSha256: 'f'.repeat(64) } })]);
        expect(JSON.stringify(sent)).not.toContain('f'.repeat(64));
    });

    it('shares only permitted contacts from the reviewed audience revision', async () => {
        const emailSha256 = 'a'.repeat(64);
        const uploaded: string[] = [];
        const subjectLane = createSubjectLane({ resolveSubject: async ({ subjectId }) => ({ ok: true, value: {
            scope: context.scope, subjectId, createdAt: now, creationOrder: 0, mergedInto: null, lineage: [],
        } }) });
        const audience = bindAudience({ unit: unit(), clock, leads, subjectLane, contacts: {
            async identifiersFor(input) {
                expect(input).toMatchObject({ destination: 'example-ads', purpose: 'custom_audience' });
                return input.subjectId === 's1' ? { ok: true, value: { subjectId: 's1', identifiers: { email: emailSha256 }, identifierDigests: {} } }
                    : { ok: false, error: { code: 'forbidden', message: 'No consent', retryable: false } };
            },
        } });
        const { segmentId, name, revision } = ok(await audience.save({ context, operationId: 'exclusion', value: { name: 'Existing subscribers', rules: { tags: ['LA'] } } }));
        const selection = { segmentId, name, revision };
        const request = { context, selection, pluginId: 'example-ads', async add(input: { emailSha256: string }) {
            uploaded.push(input.emailSha256);
            return { ok: true as const, value: undefined };
        } };
        expect(await audience.sendCampaignExclusion(request)).toEqual({ ok: true, value: undefined });
        expect(uploaded).toEqual([emailSha256]);
        ok(await audience.save({ context, value: { edit: { segmentId, revision }, name, rules: { stage: 'won' } } }));
        expect(await audience.sendCampaignExclusion(request)).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(uploaded).toEqual([emailSha256]);
    });

    it('cards delete and send, and the send review names the destination and contact count', async () => {
        const audience = bindAudience({ unit: unit(), clock, leads });
        ok(await audience.save({ context, operationId: 'seg', value: { name: 'LA', rules: { tags: ['LA'] } } }));
        const definitions = audienceDefinitions({ audience });
        const send = definitions.find(item => item.name === 'om_audience_segment_send')!;
        expect(send.policy).toBe('destructive');
        expect(definitions.find(item => item.name === 'om_audience_segment_delete')!.policy).toBe('destructive');
        const review = await send.prepareReview!({ context, input: { segmentId: 'seg', pluginId: 'example-ads', connectionId: 'conn', accountId: 'acct', audienceId: 'aud' } });
        expect(review).toMatchObject({ ok: true, value: { reviewFacts: expect.arrayContaining([{ label: 'Contacts', value: '2' }, { label: 'Audience', value: 'aud' }]) } });
        expect(await audience.send({ context, value: { segmentId: 'seg', pluginId: 'p', connectionId: 'c', accountId: 'a', audienceId: 'x' } })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    });
});

it.each([501, 450])('rejects unreadable campaign refreshes of %i rows before writing', async size => {
    const campaigns = Array.from({ length: size }, () => ({ campaign: { vendorCampaignId: size === 501 ? 'x' : 'x'.repeat(100) },
        metrics: {}, verifiedLeads: { status: 'unavailable' } }));
    const reports = bindSavedReports({ unit: unit(), clock, results: async () => ({ ok: true, value: { campaigns } as unknown as CampaignResults }) });
    ok(await reports.save({ context, operationId: 'r', value: { name: 'Live', spec, source } }));
    expect(await reports.refresh({ context, operationId: 'update', value: { reportId: 'r', revision: 1 } }))
        .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(ok(await reports.get({ context, value: { reportId: 'r' } }))).toMatchObject({ revision: 1, spec });
});

it('isolates a malformed stored chart and preserves paging', async () => {
    const db = unit();
    const reports = bindSavedReports({ unit: db, clock });
    for (const operationId of ['a', 'b']) ok(await reports.save({ context, operationId, value: { name: 'Live', spec } }));
    await db.transaction({ work: async ({ session }) => {
        await session.query({ text: "UPDATE server_saved_report SET payload='{}' WHERE report_id='a'", values: [] });
    } });
    const first = ok(await reports.list({ context, limit: 1 }));
    expect(first.cursor).toBeTruthy();
    expect(ok(await reports.list({ context, cursor: first.cursor! })).items.map(item => item.reportId)).toEqual(['b']);
    expect(await reports.get({ context, value: { reportId: 'a' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});
