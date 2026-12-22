/** Saved reports: a chart made in chat, pinned by name, optionally refreshed from saved ad results.
 * Server-owned like email drafts. The chart spec is Jini's provider-neutral spec, so Studio draws it
 * with the same chart path and default provider as chat. */
import { z } from 'zod';
import { chartSpecSchema } from '@jini-ai/ui/charts';
import { idSchema, type CallContext, type CallOptions, type ClockPort, type Outcome, type SqlSession, type UnitOfWork } from '@open-marketing/contracts';
import type { CampaignResults, CampaignResultsQuery } from '@open-marketing/measure';
import { localFailure } from './local-auth.js';
import { reportCsv } from './report-csv.js';

/** Columns a refresh can fill from saved campaign results. Spend is in account currency major units. */
export const refreshableReportKeys = ['spend', 'impressions', 'clicks', 'conversions', 'leads'] as const;
const reportKey = z.strictObject({ reportId: idSchema.describe('Saved report ID from the Reports list.'), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1).describe('Current revision of the report.') });
const chartValue: z.ZodType = z.lazy(() => z.union([z.string().max(500), z.number(), z.boolean(), z.null(), z.array(chartValue).max(50), z.record(z.string().max(100), chartValue)]));
/** Bounded input shape; Jini's chartSpecSchema then admits it exactly as chat does. */
export const reportSpecSchema = z.object({
    kind: z.string().min(1).max(40).describe('Chart type in the saved chart spec.'), data: z.array(z.record(z.string().max(100), chartValue)).max(500).describe('Exact rows of chart data.'),
    categoryKey: z.string().max(100).optional().describe('Key for the row category labels.'), series: z.array(z.strictObject({ key: z.string().max(100).describe('Data key for the series.'), label: z.string().max(200).optional().describe('Displayed series label.'), color: z.string().max(50).optional().describe('Optional series colour.') })).min(1).max(12).describe('Chart series in display order.'),
    title: z.string().max(200).optional().describe('Optional heading inside the chart.'), description: z.string().max(1000).optional().describe('Optional caption for the chart.'),
}).loose();
/** A rolling window over one connected ad account. One row per campaign, keyed `campaign`. */
export const reportSourceSchema = z.strictObject({ kind: z.literal('campaign_results').describe('Refresh from stored campaign results.'), pluginId: idSchema.describe('Plugin providing the recorded metrics.'), connectionId: idSchema.describe('Saved reporting connection ID.'), accountId: idSchema.describe('Bound reporting account ID.'),
    lastDays: z.number().int().min(1).max(31).describe('Number of completed calendar days to include on refresh.') });
const saveInput = z.strictObject({ name: z.string().trim().min(1).max(120).regex(/^[^\r\n]+$/).describe('Name shown in the Reports list.'), spec: reportSpecSchema.describe('Chart specification from the chat.'),
    source: reportSourceSchema.optional().describe('Optional saved campaign data source for refresh.'), edit: reportKey.optional().describe('Existing report and revision to replace.') });
const getInput = z.strictObject({ reportId: idSchema.describe('Saved report to load.'), refresh: z.boolean().optional().describe('Reload and save the rows from the report’s configured data source.') });
const stored = z.strictObject({ name: saveInput.shape.name, spec: z.record(z.string(), z.unknown()), source: reportSourceSchema.optional(), refreshedAt: z.number().int().nonnegative().optional() });
const row = z.strictObject({ reportId: idSchema, revision: reportKey.shape.revision, payload: z.string().max(60_000), updatedAt: z.number().int().nonnegative() });

type Spec = z.infer<typeof reportSpecSchema>;
type Payload = z.infer<typeof stored>;
export type SavedReport = Payload & { reportId: string; revision: number; updatedAt: number; spec: Spec };
type Scope = { context: CallContext };
type Query = Scope & { session: SqlSession };
export type ReportResults = (required: { context: CallContext; query: CampaignResultsQuery }, optional?: CallOptions) => Promise<Outcome<CampaignResults>>;
export type SavedReportsDeps = { unit: UnitOfWork; clock: ClockPort; results?: ReportResults };

const columns = 'report_id AS reportId, revision, payload, updated_at AS updatedAt';
const scopeValues = ({ context }: Scope) => [context.scope.ownerId, context.scope.workspaceId];
const stale = () => localFailure<never>({ code: 'conflict', message: 'This report changed. List reports again and use its current revision.' });
const missing = () => localFailure<never>({ code: 'unavailable', message: 'No saved report with that ID in this workspace.' });

function readRow({ value }: { value: unknown }): SavedReport {
    const { payload, ...identity } = row.parse(value);
    const data = stored.parse(JSON.parse(payload));
    return { ...identity, ...data, spec: reportSpecSchema.parse(data.spec) };
}

/** Admit the spec with Jini's own chart schema; a refreshable report must chart only refreshable columns. */
function admitSpec({ spec, source }: { spec: Spec; source?: z.infer<typeof reportSourceSchema> }): Outcome<Spec> {
    if (!chartSpecSchema.safeParse(spec).success) return localFailure({ code: 'invalid_input', message: 'Pass the chart spec drawn in chat: kind, data rows, categoryKey and series.' });
    if (!source) return { ok: true, value: spec };
    const keys = new Set<string>(refreshableReportKeys);
    if (spec.categoryKey !== 'campaign' || !spec.series.every(series => keys.has(series.key)))
        return localFailure({ code: 'invalid_input', message: 'A refreshable report uses categoryKey "campaign" and series from: ' + refreshableReportKeys.join(', ') + '.' });
    return { ok: true, value: spec };
}

async function current(input: Query & { reportId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_saved_report WHERE owner_id=$1 AND workspace_id=$2 AND report_id=$3',
        values: [...scopeValues(input), input.reportId] });
    return result.rows[0] ? readRow({ value: result.rows[0] }) : null;
}

async function write(input: Query & { report: SavedReport; prior: number }) {
    const { reportId, revision, updatedAt, ...data } = input.report;
    const result = await input.session.query({ text: 'UPDATE server_saved_report SET revision=$4, payload=$5, updated_at=$6 WHERE owner_id=$1 AND workspace_id=$2 AND report_id=$3 AND revision=$7 RETURNING revision',
        values: [...scopeValues(input), reportId, revision, JSON.stringify(data), updatedAt, input.prior] });
    return result.rows.length === 1;
}

async function save(input: Query & { value: z.infer<typeof saveInput>; operationId?: string; now: number }): Promise<Outcome<SavedReport>> {
    const { edit, ...data } = input.value;
    const spec = admitSpec(data);
    if (!spec.ok) return spec;
    if (edit) {
        const prior = await current({ ...input, reportId: edit.reportId });
        if (!prior) return missing();
        if (prior.revision !== edit.revision) return stale();
        const report = { ...data, reportId: edit.reportId, revision: edit.revision + 1, updatedAt: input.now };
        return await write({ ...input, report, prior: edit.revision }) ? { ok: true as const, value: report } : stale();
    }
    if (!input.operationId) return localFailure({ code: 'invalid_input', message: 'A stable report operation ID is required.' });
    const result = await input.session.query({ text: 'INSERT INTO server_saved_report(owner_id,workspace_id,report_id,revision,payload,updated_at) VALUES ($1,$2,$3,1,$4,$5) ON CONFLICT DO NOTHING RETURNING revision',
        values: [...scopeValues(input), input.operationId, JSON.stringify(data), input.now] });
    return result.rows.length ? { ok: true as const, value: { ...data, reportId: input.operationId, revision: 1, updatedAt: input.now } } : stale();
}

/** Newest first, so a report someone just saved is on the first page. The cursor carries the last
 * row's save time as well as its ID, so paging still works after that row is deleted. */
async function list(input: Query & { cursor?: string; limit?: number }): Promise<Outcome<{ items: SavedReport[]; cursor: string | null }>> {
    const limit = input.limit ?? 50;
    const after = readListCursor({ cursor: input.cursor });
    if (!after) return localFailure({ code: 'invalid_input', message: 'Unknown report page. List reports again without a cursor.' });
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_saved_report WHERE owner_id=$1 AND workspace_id=$2 AND (updated_at<$3 OR (updated_at=$3 AND report_id>$4)) ORDER BY updated_at DESC, report_id LIMIT $5',
        values: [...scopeValues(input), after.updatedAt, after.reportId, limit + 1] });
    const items = result.rows.slice(0, limit).map(value => readRow({ value }));
    const last = items.at(-1);
    return { ok: true, value: { items, cursor: last && result.rows.length > limit ? last.updatedAt + ':' + last.reportId : null } };
}

function readListCursor({ cursor }: { cursor?: string }): { updatedAt: number; reportId: string } | undefined {
    if (cursor === undefined) return { updatedAt: Number.MAX_SAFE_INTEGER, reportId: '' };
    const match = /^(\d{1,15}):(.+)$/.exec(cursor);
    return match ? { updatedAt: Number(match[1]), reportId: match[2] } : undefined;
}

async function remove(input: Query & { value: z.infer<typeof reportKey> }) {
    const result = await input.session.query({ text: 'DELETE FROM server_saved_report WHERE owner_id=$1 AND workspace_id=$2 AND report_id=$3 AND revision=$4 RETURNING report_id',
        values: [...scopeValues(input), input.value.reportId, input.value.revision] });
    return result.rows.length ? { ok: true as const, value: { reportId: input.value.reportId, deleted: true } } : stale();
}

/** UTC calendar days ending today (exclusive), the same half-open shape Measure reads. */
export function rollingDays(required: { now: number; lastDays: number }): { start: string; end: string } {
    const day = 86_400_000;
    const end = Math.floor(required.now / day) * day;
    return { start: new Date(end - required.lastDays * day).toISOString().slice(0, 10), end: new Date(end).toISOString().slice(0, 10) };
}

function count({ value }: { value?: string | null }): number | null {
    return value === undefined || value === null ? null : Number(value);
}

/** One chart row per campaign. Micros become major units; unknown values stay null, never 0. */
export function resultRows(required: { results: CampaignResults }): Record<string, string | number | null>[] {
    return required.results.campaigns.map(item => ({
        campaign: item.campaign.vendorCampaignId,
        spend: item.metrics.spend === undefined || item.metrics.spend === null ? null : Number(item.metrics.spend) / 1_000_000,
        impressions: count({ value: item.metrics.impressions }), clicks: count({ value: item.metrics.clicks }), conversions: count({ value: item.metrics.vendorConversions }),
        leads: item.verifiedLeads.status === 'available' ? item.verifiedLeads.count : null,
    }));
}

async function refresh(input: Scope & { report: SavedReport; deps: SavedReportsDeps; signal?: AbortSignal }): Promise<Outcome<SavedReport>> {
    const { report, deps } = input;
    if (!report.source) return localFailure({ code: 'invalid_input', message: 'This report was saved without an ad data source, so it shows the numbers it was saved with.' });
    if (!deps.results) return localFailure({ code: 'unavailable', message: 'Saved ad results are not available in this workspace.' });
    const now = deps.clock.now({});
    const { kind: _kind, lastDays, ...account } = report.source;
    const results = await deps.results({ context: input.context, query: { ...account, days: rollingDays({ now, lastDays }) } }, { signal: input.signal });
    if (!results.ok) return results;
    const next = { ...report, spec: { ...report.spec, data: resultRows({ results: results.value }) }, refreshedAt: now, revision: report.revision + 1, updatedAt: now };
    return input.deps.unit.transaction({ work: async ({ session }) => await write({ ...input, session, report: next, prior: report.revision }) ? { ok: true as const, value: next } : stale() });
}

async function read(input: Scope & { value: z.infer<typeof getInput>; deps: SavedReportsDeps; signal?: AbortSignal }): Promise<Outcome<SavedReport>> {
    const report = await input.deps.unit.transaction({ work: ({ session }) => current({ ...input, session, reportId: input.value.reportId }) });
    if (!report) return missing();
    return input.value.refresh ? refresh({ ...input, report }) : { ok: true, value: report };
}

/** The saved chart's rows as CSV: category first, then each series in chart order. */
export function savedReportCsv(required: { report: SavedReport }): { filename: string; csv: string; rows: number } {
    const { spec, name } = required.report;
    const keys = [...new Set([...(spec.categoryKey ? [spec.categoryKey] : []), ...spec.series.map(series => series.key)])];
    const csv = reportCsv({ columns: keys.map(key => ({ key, label: spec.series.find(series => series.key === key)?.label ?? key })), rows: spec.data });
    const filename = (name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-') || 'report').slice(0, 80) + '.csv';
    return { filename, csv, rows: spec.data.length };
}

/** Bind the saved-report store. Every method is workspace-scoped and revision-checked.
 * @example const reports = bindSavedReports({ unit, clock, results: reporting.results });
 * @complexity One bounded SQL statement per call, plus one saved-results read on refresh. */
export function bindSavedReports(deps: SavedReportsDeps) {
    return {
        save: (input: Scope & { value: z.infer<typeof saveInput>; operationId?: string }) => deps.unit.transaction({ work: ({ session }) => save({ ...input, session, now: deps.clock.now({}) }) }),
        list: (input: Scope & { cursor?: string; limit?: number }) => deps.unit.transaction({ work: ({ session }) => list({ ...input, session }) }),
        get: (input: Scope & { value: z.infer<typeof getInput> }, optional?: CallOptions) => read({ ...input, deps, signal: optional?.signal }),
        async exportCsv(input: Scope & { value: z.infer<typeof getInput> }, optional?: CallOptions) {
            const report = await read({ ...input, deps, signal: optional?.signal });
            return report.ok ? { ok: true as const, value: { reportId: report.value.reportId, ...savedReportCsv({ report: report.value }) } } : report;
        },
        remove: (input: Scope & { value: z.infer<typeof reportKey> }) => deps.unit.transaction({ work: ({ session }) => remove({ ...input, session }) }),
    };
}
export type SavedReports = ReturnType<typeof bindSavedReports>;
export const savedReportSchemas = { saveInput, getInput, reportKey };
