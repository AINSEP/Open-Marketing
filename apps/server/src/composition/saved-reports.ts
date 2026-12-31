import { reportKey, saveInput, current, write, save, list, remove, stale, missing, type SavedReport } from './saved-reports-store.js';
export { refreshableReportKeys, reportSpecSchema, reportSourceSchema, type SavedReport } from './saved-reports-store.js';
/** Saved reports: a chart made in chat, pinned by name, optionally refreshed from saved ad results.
 * Server-owned like email drafts. The chart spec is Jini's provider-neutral spec, so Studio draws it
 * with the same chart path and default provider as chat. */
import { z } from 'zod';
import { idSchema, type CallContext, type CallOptions, type ClockPort, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import type { CampaignResults, CampaignResultsQuery } from '@open-marketing/measure';
import { localFailure } from './local-auth.js';
import type { bindOfficeLibrary } from './office-files.js';
import { reportCsv } from './report-csv.js';

const getInput = z.strictObject({ reportId: idSchema.describe('Saved report to load.') });
export type ReportResults = (required: { context: CallContext; query: CampaignResultsQuery }, optional?: CallOptions) => Promise<Outcome<CampaignResults>>;
export type SavedReportsDeps = { unit: UnitOfWork; clock: ClockPort; results?: ReportResults; library?: Pick<ReturnType<typeof bindOfficeLibrary>, 'save'> };

type Scope = { context: CallContext };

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
    if (!getInput.safeParse(input.value).success) return localFailure({ code: 'invalid_input', message: 'Use the refresh operation to update a saved report.' });
    const report = await input.deps.unit.transaction({ work: ({ session }) => current({ ...input, session, reportId: input.value.reportId }) });
    if (!report) return missing();
    return { ok: true, value: report };
}

function reportColumns({ spec }: SavedReport) {
    return [...new Set([...(spec.categoryKey ? [spec.categoryKey] : []), ...spec.series.map(series => series.key)])];
}

function table(report: SavedReport) {
    const columns = reportColumns(report);
    const rows = report.spec.data.map(row => Object.fromEntries(columns.map(key => {
        const cell = row[key];
        return [key, typeof cell === 'object' ? null : cell ?? null];
    })));
    return { ...report, columns, rows };
}

/** The saved chart's rows as CSV: category first, then each series in chart order. */
export function savedReportCsv(required: { report: SavedReport }): { filename: string; csv: string; rows: number } {
    const { spec, name } = required.report;
    const keys = reportColumns(required.report);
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
        async refresh(input: Scope & { value: z.infer<typeof reportKey>; operationId?: string }, optional?: CallOptions) {
            if (!input.operationId) return localFailure<never>({ code: 'invalid_input', message: 'A stable report operation ID is required.' });
            const prior = await read({ context: input.context, deps, value: { reportId: input.value.reportId } });
            if (!prior.ok) return prior;
            if (prior.value.revision !== input.value.revision) return stale();
            const updated = await refresh({ ...input, deps, report: prior.value, signal: optional?.signal });
            return updated.ok ? { ok: true as const, value: table(updated.value) } : updated;
        },
        async get(input: Scope & { value: z.infer<typeof getInput> }, optional?: CallOptions) {
            const report = await read({ ...input, deps, signal: optional?.signal });
            return report.ok ? { ok: true as const, value: table(report.value) } : report;
        },
        async exportCsv(input: Scope & { value: z.infer<typeof getInput> }, optional?: CallOptions) {
            const report = await read({ ...input, deps, signal: optional?.signal });
            if (!report.ok) return report;
            const value = { reportId: report.value.reportId, ...savedReportCsv({ report: report.value }) };
            if (!deps.library) return { ok: true as const, value };
            try {
                const file = await deps.library.save({ context: input.context, signal: optional?.signal,
                    file: { name: value.filename, mimeType: 'text/csv', bytes: Buffer.from(value.csv) } });
                return { ok: true as const, value: { ...value, files: [file] } };
            } catch {
                return localFailure<never>({ code: optional?.signal?.aborted ? 'cancelled' : 'unavailable', message: 'Could not save the CSV in the Library.' });
            }
        },
        remove: (input: Scope & { value: z.infer<typeof reportKey> }) => deps.unit.transaction({ work: ({ session }) => remove({ ...input, session }) }),
    };
}
export type SavedReports = ReturnType<typeof bindSavedReports>;
export const savedReportSchemas = { saveInput, getInput, reportKey };
