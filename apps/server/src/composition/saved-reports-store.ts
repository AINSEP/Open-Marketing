import { toolPage } from './tool-page.js';
import { toolFailureDetails } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from './local-auth.js';
import { chartSpecSchema } from '@jini-ai/ui/charts';
import { idSchema, type CallContext, type Outcome, type SqlSession } from '@open-marketing/contracts';

/** Columns a refresh can fill from saved campaign results. Spend is in account currency major units. */
export const refreshableReportKeys = ['spend', 'impressions', 'clicks', 'conversions', 'leads'] as const;
export const reportKey = z.strictObject({ reportId: idSchema.describe('Saved report ID from the Reports list.'), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1).describe('Current revision of the report.') });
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
export const saveInput = z.strictObject({ name: z.string().trim().min(1).max(120).regex(/^[^\r\n]+$/).describe('Name shown in the Reports list.'), spec: reportSpecSchema.describe('Chart specification from the chat.'),
    source: reportSourceSchema.optional().describe('Optional saved campaign data source for refresh.'), edit: reportKey.optional().describe('Existing report and revision to replace.') });
const stored = z.strictObject({ name: saveInput.shape.name, spec: z.record(z.string(), z.unknown()), source: reportSourceSchema.optional(), refreshedAt: z.number().int().nonnegative().optional() });
const row = z.strictObject({ reportId: idSchema, revision: reportKey.shape.revision, payload: z.string().max(60_000), updatedAt: z.number().int().nonnegative() });

type Spec = z.infer<typeof reportSpecSchema>;
type Payload = z.infer<typeof stored>;
export type SavedReport = Payload & { reportId: string; revision: number; updatedAt: number; spec: Spec };
type Scope = { context: CallContext };
type Query = Scope & { session: SqlSession };
const columns = 'report_id AS reportId, revision, payload, updated_at AS updatedAt';
const scopeValues = ({ context }: Scope) => [context.scope.ownerId, context.scope.workspaceId];
export const stale = () => localFailure<never>({ code: 'conflict', message: 'This report changed. List reports again and use its current revision.' });
// A listed detail, so the chat shows it instead of the general "unavailable" reason.
export const missing = () => localFailure<never>({ code: 'unavailable', message: toolFailureDetails.report_not_found });

const invalid = () => localFailure<never>({ code: 'invalid_input', message: 'The saved chart cannot be read.' });

function decode({ value }: { value: unknown }) {
    try { return readRow({ value }); }
    catch { /* Ignoring this is safe because every caller reports an unreadable row as invalid or unavailable. */ return undefined; }
}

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

export async function current(input: Query & { reportId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_saved_report WHERE owner_id=$1 AND workspace_id=$2 AND report_id=$3',
        values: [...scopeValues(input), input.reportId] });
    if (!result.rows[0]) return missing();
    const report = decode({ value: result.rows[0] });
    return report ? { ok: true as const, value: report } : invalid();
}

function prepare(report: SavedReport): Outcome<string> {
    if (report.spec.data.length > 500) return localFailure({ code: 'invalid_input', message: 'Saved charts support at most 500 rows.' });
    const spec = admitSpec(report);
    if (!spec.ok) return spec;
    const { reportId, revision, updatedAt, ...data } = report;
    const payload = JSON.stringify(data);
    if (payload.length > 60_000) return localFailure({ code: 'invalid_input', message: 'A saved chart must fit within 60,000 characters.' });
    if (!decode({ value: { reportId, revision, updatedAt, payload } })) return invalid();
    return { ok: true, value: payload };
}

export async function write(input: Query & { report: SavedReport; prior: number }): Promise<Outcome<SavedReport>> {
    const payload = prepare(input.report);
    if (!payload.ok) return payload;
    const { reportId, revision, updatedAt } = input.report;
    const result = await input.session.query({ text: 'UPDATE server_saved_report SET revision=$4, payload=$5, updated_at=$6 WHERE owner_id=$1 AND workspace_id=$2 AND report_id=$3 AND revision=$7 RETURNING revision',
        values: [...scopeValues(input), reportId, revision, payload.value, updatedAt, input.prior] });
    return result.rows.length ? { ok: true, value: input.report } : stale();
}

export async function save(input: Query & { value: z.infer<typeof saveInput>; operationId?: string; now: number }): Promise<Outcome<SavedReport>> {
    const { edit, ...data } = input.value;
    if (edit) {
        const prior = await current({ ...input, reportId: edit.reportId });
        if (!prior.ok) return prior;
        if (prior.value.revision !== edit.revision) return stale();
        const report = { ...data, reportId: edit.reportId, revision: edit.revision + 1, updatedAt: input.now };
        return write({ ...input, report, prior: edit.revision });
    }
    if (!input.operationId) return localFailure({ code: 'invalid_input', message: 'A stable report operation ID is required.' });
    const payload = prepare({ ...data, reportId: input.operationId, revision: 1, updatedAt: input.now });
    if (!payload.ok) return payload;
    const result = await input.session.query({ text: 'INSERT INTO server_saved_report(owner_id,workspace_id,report_id,revision,payload,updated_at) VALUES ($1,$2,$3,1,$4,$5) ON CONFLICT DO NOTHING RETURNING revision',
        values: [...scopeValues(input), input.operationId, payload.value, input.now] });
    return result.rows.length ? { ok: true as const, value: { ...data, reportId: input.operationId, revision: 1, updatedAt: input.now } } : stale();
}

/** Newest first, so a report someone just saved is on the first page. The cursor carries the last
 * row's save time as well as its ID, so paging still works after that row is deleted. */
export async function list(input: Query & { cursor?: string; limit?: number }): Promise<Outcome<{ items: SavedReport[]; unavailable?: string[]; columns: string[]; rows: Pick<SavedReport, 'name' | 'revision' | 'updatedAt'>[]; cursor: string | null }>> {
    const limit = input.limit ?? 50;
    const after = readListCursor({ cursor: input.cursor });
    if (!after) return localFailure({ code: 'invalid_input', message: 'Unknown report page. List reports again without a cursor.' });
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_saved_report WHERE owner_id=$1 AND workspace_id=$2 AND (updated_at<$3 OR (updated_at=$3 AND report_id>$4)) ORDER BY updated_at DESC, report_id LIMIT $5',
        values: [...scopeValues(input), after.updatedAt, after.reportId, limit + 1] });
    // Keep invalid records in cursor order until the page boundary has been chosen.
    const records = result.rows.map(value => decode({ value }) ?? {
        ...row.pick({ reportId: true, revision: true, updatedAt: true }).strip().parse(value), name: '',
    });
    const columnsForTable = ['name', 'revision', 'updatedAt'];
    const project = ({ name, revision, updatedAt }: Pick<SavedReport, 'name' | 'revision' | 'updatedAt'>) => ({ name, revision, updatedAt });
    const page = toolPage({ rows: records, limit, cursorOf: ({ row }) => row.updatedAt + ':' + row.reportId, table: { columns: columnsForTable, project: ({ row }) => project(row) } });
    const items = page.items.filter((item): item is SavedReport => 'spec' in item);
    const unavailable = page.items.filter(item => !('spec' in item)).map(item => item.reportId);
    return { ok: true, value: { items, cursor: page.cursor, ...(unavailable.length ? { unavailable } : {}), columns: columnsForTable, rows: items.map(project) } };
}

function readListCursor({ cursor }: { cursor?: string }): { updatedAt: number; reportId: string } | undefined {
    if (cursor === undefined) return { updatedAt: Number.MAX_SAFE_INTEGER, reportId: '' };
    const match = /^(\d{1,15}):(.+)$/.exec(cursor);
    return match ? { updatedAt: Number(match[1]), reportId: match[2] } : undefined;
}

export async function remove(input: Query & { value: z.infer<typeof reportKey> }) {
    const result = await input.session.query({ text: 'DELETE FROM server_saved_report WHERE owner_id=$1 AND workspace_id=$2 AND report_id=$3 AND revision=$4 RETURNING report_id',
        values: [...scopeValues(input), input.value.reportId, input.value.revision] });
    return result.rows.length ? { ok: true as const, value: { reportId: input.value.reportId, deleted: true } } : stale();
}
