/** Percentiles and one trace's spans, read from the local store's `spans` table over its own connection.
 * Exact from stored spans. Reads are paged with a yield between pages, so requests keep being served.
 * A file that cannot be read answers as not recording; the file is left as it is. */
import { statSync } from 'node:fs';
import { setImmediate as yieldToRequests } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { explainSteps, type Lookup } from './explain.js';
import type { AppStartupStepRow, ObservabilityReader, PagePaintFigure, PagePaintTotalsRow } from '@jini-ai/core/contracts/observability-module';
import { TraceTimingError } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';
import { assistantFailureDetailMaxChars } from '@open-marketing/contracts';
import type { FailureFacts } from '@jini-ai/core/contracts/observability';
import type { ObservabilityGroup, ObservabilitySummary, ObservabilitySummaryQuery, ObservabilityWindow, TraceDetail, TraceSpan } from '@open-marketing/contracts';
import { isLabelName, shownLabel } from './local-store.js';

const windows: Readonly<Record<ObservabilityWindow, number>> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000,
    '30d': 2_592_000_000, all: Number.MAX_SAFE_INTEGER };
const pageSize = 5000;
const maxRows = 200_000;
const maxGroups = 500;
const maxTraceSpans = 500;

type Row = { row: number; kind: string; name: string; trace_id: string; started_at: number; ended_at: number; outcome: string | null; failed: number; attributes: string };
type DetailRow = Omit<Row, 'row' | 'ended_at'> & { span_id: string; parent_span_id: string | null; ended_at: number | null };
/** `calls` is above one for a row the store folded repeats into. */
type Sample = { peakMs: number; durationMs: number; calls: number; traceId: string; startedAt: number; failed: boolean; left: boolean; vitals?: TraceSpan['attributes'] };

/** The person moved on before it finished. Never a failure, also for rows stored as one before. */
function wasLeft({ outcome }: { outcome: string | null }): boolean {
    return outcome === 'aborted';
}

function savedText({ name, text }: { name: string; text: string }): string {
    const kept = text.slice(0, 256);
    return isLabelName({ name }) ? shownLabel({ label: kept }) : kept;
}

function attributesOf({ text }: { text: string }): TraceSpan['attributes'] {
    try {
        const value: unknown = JSON.parse(text);
        if (typeof value !== 'object' || value === null) return {};
        return Object.fromEntries(Object.entries(value).flatMap(([key, item]): [string, string | number | boolean][] => typeof item === 'string' ? [[key, savedText({ name: key, text: item })]]
            : typeof item === 'number' || typeof item === 'boolean' ? [[key, item]] : []));
    } catch { /* Invalid trace metadata contributes no display fields. */ return {}; }
}

/** The summary's name and label for one stored span, whatever kind recorded it. */
export function spanKey(required: { kind: string; name: string; attributes: TraceSpan['attributes'] }): { name: string; label: string } {
    const { kind, name, attributes } = required;
    // A folded row keeps its name and `http.route`, not OM's own label or the host's attribute.
    const label = String(attributes['om.label'] ?? attributes['http.route'] ?? '');
    // The store keeps a request's method and route pattern only, also on a row it folded repeats into.
    if (kind === 'http.request') return { name: 'http', label: `${String(attributes['http.method'] ?? '')} ${String(attributes['http.route'] ?? 'unmatched')}` };
    // Rows saved by earlier versions, until retention removes them.
    if (name.startsWith('http ')) return { name: 'http', label: label || name.slice('http '.length) };
    if (kind === 'http.outbound') return { name: 'outbound.call', label: String(attributes['server.address'] ?? name.split(' ')[1] ?? '') };
    if (kind === 'db.query') return { name: 'db.query', label: [attributes['db.operation'], attributes['db.table']].filter(Boolean).join(' ') };
    if (kind === 'agent.run') return { name: 'agent.run', label };
    return { name: name.slice(0, 128), label: label.slice(0, 256) };
}

/** Every add-on is copied in a start-up step of its own; one summary row stands for them all, and a trace still names each. */
function summaryKey(required: { name: string; label: string }): { name: string; label: string } {
    const copy = required.name === 'server.boot.phase' && required.label.startsWith('add-on copy: ');
    return copy ? { name: required.name, label: 'add-on copies' } : required;
}

const total = ({ values }: { values: readonly number[] }): number => values.reduce((sum, value) => sum + value, 0);

/** Nearest-rank percentile of an ascending list; `calls` says how many calls each entry stands for. */
export function percentile(required: { sorted: readonly number[]; rank: number }, optional: { calls?: readonly number[] } = {}): number {
    const calls = optional.calls ?? required.sorted.map(() => 1);
    const target = Math.max(1, Math.ceil(required.rank / 100 * total({ values: calls })));
    let seen = 0;
    const index = calls.findIndex(count => (seen += count) >= target);
    return required.sorted[index] ?? 0;
}

function group({ key, samples }: { key: { name: string; label: string }; samples: Sample[] }): ObservabilityGroup {
    // A left request's duration says when the person moved on, not how long the work takes, so it
    // stays out of the timings. Where nothing finished, those durations are the only floor there is.
    const finished = samples.filter(sample => !sample.left);
    const timed = finished.length > 0 ? finished : samples;
    const ascending = [...timed].sort((left, right) => left.durationMs - right.durationMs);
    const sorted = ascending.map(sample => sample.durationMs);
    const calls = ascending.map(sample => sample.calls);
    const at = ({ rank }: { rank: number }): number => percentile({ sorted, rank }, { calls });
    const slowest = [...timed].sort((left, right) => right.peakMs - left.peakMs).slice(0, 5);
    return { ...key, count: total({ values: samples.map(sample => sample.calls) }),
        failures: total({ values: samples.filter(sample => sample.failed).map(sample => sample.calls) }),
        p50Ms: at({ rank: 50 }), p90Ms: at({ rank: 90 }), p95Ms: at({ rank: 95 }), p99Ms: at({ rank: 99 }),
        slowest: slowest.map(({ traceId, startedAt, peakMs: durationMs, failed }) => ({ traceId, startedAt, durationMs, failed })) };
}

type Groups = Map<string, { key: { name: string; label: string }; samples: Sample[] }>;

function rankedGroups({ groups }: { groups: Groups }) {
    return [...groups.values()].map(entry => ({ samples: entry.samples, timing: group(entry) }))
        .sort((left, right) => right.timing.p95Ms - left.timing.p95Ms);
}

function vitalFigure({ samples, key }: { samples: Sample[]; key: string }): PagePaintFigure {
    const sorted = samples.map(sample => sample.vitals?.[`om.vital.${key}`])
        .filter(value => typeof value === 'number').sort((left, right) => left - right);
    if (!sorted.length) return { samples: 0, p50: null, p95: null };
    return { samples: sorted.length, p50: percentile({ sorted, rank: 50 }), p95: percentile({ sorted, rank: 95 }) };
}

/** Count every settled open as Details does. Only completed page draws supply paint metrics. */
function pageTotal({ samples, timing }: ReturnType<typeof rankedGroups>[number]): PagePaintTotalsRow {
    return { page: timing.label, views: timing.count, lastSeenAt: samples[0]!.startedAt,
        firstContentMs: vitalFigure({ samples, key: 'fcpMs' }), largestContentMs: vitalFigure({ samples, key: 'lcpMs' }),
        firstByteMs: vitalFigure({ samples, key: 'ttfbMs' }), interactionDelayMs: vitalFigure({ samples, key: 'inpMs' }),
        layoutShift: vitalFigure({ samples, key: 'cls' }) };
}

/** A folded row stands for `repeat.count` calls, each counted at their mean duration. */
function timing({ row, attributes }: { row: Row; attributes: TraceSpan['attributes'] }): { calls: number; durationMs: number; peakMs: number } {
    const repeat = attributes['repeat.count'];
    const calls = typeof repeat === 'number' && repeat > 1 ? repeat : 1;
    const spent = attributes['repeat.total_ms'];
    const measured = typeof spent === 'number' ? Math.round(spent / calls) : attributes['om.duration_ms'];
    const durationMs = Math.max(0, typeof measured === 'number' ? measured : row.ended_at - row.started_at);
    const peak = attributes['repeat.max_ms'];
    return { calls, durationMs, peakMs: calls > 1 && typeof peak === 'number' ? Math.max(durationMs, peak) : durationMs };
}

/** Launch-linked spans carry the app version even when their older commit tag is `release`. */
function releaseScope({ db, appVersion }: { db: Database.Database; appVersion?: string | undefined }) {
    if (appVersion === undefined) return { sql: '', bindings: [] };
    const linked = db.prepare(`SELECT 1 FROM pragma_table_info('spans') WHERE name = 'launch_id'
        AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'launches')`).get();
    return linked
        ? { sql: 'AND launch_id IN (SELECT launch_id FROM launches WHERE app_version = ?)', bindings: [appVersion] }
        : { sql: 'AND 0', bindings: [] };
}

function collect({ rows, groups }: { rows: readonly Row[]; groups: Groups }): void {
    for (const row of rows) {
        const attributes = attributesOf({ text: row.attributes });
        const key = summaryKey(spanKey({ kind: row.kind, name: row.name, attributes }));
        const id = key.name + '\n' + key.label;
        const entry = groups.get(id) ?? { key, samples: [] };
        groups.set(id, entry);
        const left = wasLeft(row);
        entry.samples.push({ traceId: row.trace_id, startedAt: row.started_at, left, failed: row.failed !== 0 && !left,
            ...(key.name === 'page.open' && row.outcome === 'ok' && { vitals: attributes }),
            ...timing({ row, attributes }) });
    }
}

/** Neither answer walks the file: the count is the span of row ids (near enough, since the oldest rows are pruned
 * first) and the last time comes from the end of the time index. */
function storedRecords({ db }: { db: Database.Database | undefined }): { records: number; lastRecordAt: number | null } {
    return db?.prepare<[], { records: number; lastRecordAt: number | null }>(
        `SELECT COALESCE((SELECT MAX(rowid) FROM spans) - (SELECT MIN(rowid) FROM spans) + 1, 0) AS records,
            (SELECT MAX(started_at) FROM spans) AS lastRecordAt`).get()
        ?? { records: 0, lastRecordAt: null };
}

/** The store's size with its write-ahead log; null when there is no file to measure. */
export function storeBytes({ path }: { path: string }): number | null {
    const sizes = [path, path + '-wal'].map(file => statSync(file, { throwIfNoEntry: false })?.size);
    return sizes[0] === undefined ? null : sizes[0] + (sizes[1] ?? 0);
}

export function createTraceReader(required: { open: () => Database.Database; now: () => number },
    optional: { warn?: (input: { error: unknown }) => void; fileBytes?: () => number | null;
        failedAt?: () => number | null; exporting?: () => boolean } = {}) {
    const exporting = optional.exporting ?? (() => false);
    let connection: Database.Database | undefined;
    /** One warning per outage; a good read arms it again. */
    let warned = false;
    function close(): void {
        const held = connection;
        connection = undefined;
        try { held?.close(); } catch { /* A broken handle is dropped either way. */ }
    }
    /** Drops the handle so the next read opens the file again. */
    function unreadable({ error }: { error: unknown }): void {
        close();
        if (!warned) optional.warn?.({ error });
        warned = true;
    }
    /** Undefined until the store has created its schema. */
    function database(): Database.Database | undefined {
        connection ??= required.open();
        const table = connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='spans'").get();
        // The indexes only speed reads up, so a file that refuses writes is still read.
        try {
            if (table && !connection.readonly) connection.exec(`CREATE INDEX IF NOT EXISTS om_spans_by_time ON spans (started_at);
                CREATE INDEX IF NOT EXISTS om_spans_by_trace ON spans (trace_id, started_at)`);
        }
        catch { /* Read without them. */ }
        return table ? connection : undefined;
    }

    /** `name` narrows the read before the row and group limits, so other kinds of work cannot crowd it out. */
    async function readGroups({ db, from, to, appVersion, name }: { db: Database.Database; from: number; to: number; appVersion?: string | undefined; name?: string }): Promise<{ groups: Groups; truncated: boolean }> {
        const release = releaseScope({ db, appVersion });
        const sql = name === undefined ? release.sql : release.sql + ' AND name = ?';
        const bindings = name === undefined ? release.bindings : [...release.bindings, name];
        const page = db.prepare<(number | string)[], Row>(`SELECT rowid AS row, kind, name, trace_id, started_at, ended_at, outcome, failed, attributes FROM spans
            WHERE started_at BETWEEN ? AND ? AND ended_at IS NOT NULL ${sql}
                AND (started_at, rowid) < (?, ?) ORDER BY started_at DESC, rowid DESC LIMIT ?`);
        const groups: Groups = new Map();
        let before: [number, number] = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
        for (let read = 0; read < maxRows; read += pageSize) {
            const rows = page.all(from, to, ...bindings, ...before, pageSize);
            collect({ rows, groups });
            if (rows.length < pageSize) return { groups, truncated: false };
            const last = rows.at(-1)!;
            before = [last.started_at, last.row];
            await yieldToRequests();
        }
        return { groups, truncated: true };
    }

    /** A record that started after the last failed write shows that saving works again. */
    function unsaved({ lastRecordAt }: { lastRecordAt: number | null }): boolean {
        const failedAt = optional.failedAt?.() ?? null;
        return failedAt !== null && (lastRecordAt === null || lastRecordAt <= failedAt);
    }

    async function readSummary({ window, appVersion }: ObservabilitySummaryQuery, range: { from: number; to: number }): Promise<ObservabilitySummary> {
        const db = database();
        const read = db ? await readGroups({ db, ...range, appVersion }) : { groups: new Map() as Groups, truncated: false };
        const groups = rankedGroups(read).map(({ timing }) => timing);
        const stored = storedRecords({ db });
        const status = { ...stored, fileBytes: optional.fileBytes?.() ?? null, saveFailed: unsaved(stored), exporting: exporting() };
        return { window, ...range, recording: true, truncated: read.truncated || groups.length > maxGroups, groups: groups.slice(0, maxGroups), status };
    }

    function rangeOf({ window, since, until }: ObservabilitySummaryQuery) {
        const to = until ?? required.now();
        return { from: since ?? Math.max(0, to - windows[window]), to };
    }

    async function summary(query: ObservabilitySummaryQuery): Promise<ObservabilitySummary> {
        const { window } = query;
        const range = rangeOf(query);
        try {
            const result = await readSummary(query, range);
            warned = false;
            return result;
        } catch (error) {
            unreadable({ error });
            return { window, ...range, recording: false, truncated: false, groups: [],
                status: { lastRecordAt: null, records: 0, fileBytes: null, saveFailed: false, exporting: exporting() } };
        }
    }

    function readTrace({ traceId }: { traceId: string }): TraceDetail {
        const rows = database()?.prepare<[string, number], DetailRow>(`SELECT span_id, parent_span_id, trace_id, kind, name, started_at, ended_at, outcome, failed, attributes
            FROM spans WHERE trace_id = ? ORDER BY started_at, rowid LIMIT ?`).all(traceId, maxTraceSpans + 1) ?? [];
        return { traceId, truncated: rows.length > maxTraceSpans, spans: rows.slice(0, maxTraceSpans).map(traceSpan) };
    }

    function trace({ traceId }: { traceId: string }): TraceDetail {
        try {
            const result = readTrace({ traceId });
            warned = false;
            return result;
        } catch (error) {
            unreadable({ error });
            return { traceId, truncated: false, spans: [] };
        }
    }

    /** What the owner called off is not a failure: cancelled work, a request its caller dropped, and
     * whatever a stopped run's own work ends with after the Stop. Failures before the Stop still count. */
    function failureCounts({ start, recent, end }: { start: number; recent: number; end: number }) {
        try {
            const counts = database()?.prepare<[number, number, number, number, number], { recent: number; baseline: number }>(`
                WITH stopped AS (
                    SELECT trace_id, MIN(ended_at) AS stopped_at FROM spans
                    WHERE ended_at >= ? AND name = 'server.assistant.run' AND outcome = 'cancelled' GROUP BY trace_id)
                SELECT COUNT(*) FILTER (WHERE started_at >= ?) AS recent,
                       COUNT(*) FILTER (WHERE started_at < ?) AS baseline
                FROM spans LEFT JOIN stopped USING (trace_id)
                WHERE started_at >= ? AND started_at < ? AND failed <> 0 AND ended_at IS NOT NULL
                  AND COALESCE(outcome, '') NOT IN ('aborted', 'cancelled', 'canceled')
                  AND error_type IS NOT 'AbortError'
                  AND (stopped_at IS NULL OR ended_at < stopped_at)`)
                .get(start, recent, recent, start, end);
            warned = false;
            return counts;
        } catch (error) {
            unreadable({ error });
            return undefined;
        }
    }

    const pageTotals: NonNullable<ObservabilityReader['readPagePaintTotals']> = async (query = {}) => {
        const { limit = 100, appVersion } = query;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
            throw new TraceTimingError('sqlite_trace_invalid_timing_query', 'Page totals limit must be a whole number from 1 to 1000.');
        const range = rangeOf({ window: '24h', ...query });
        try {
            const db = database();
            if (!db) return { rows: [], truncated: false };
            const read = await readGroups({ db, ...range, appVersion, name: 'page.open' });
            const groups = rankedGroups(read);
            warned = false;
            const pages = groups.slice(0, maxGroups).sort((left, right) => right.timing.count - left.timing.count);
            return { rows: pages.slice(0, limit).map(pageTotal), truncated: read.truncated || groups.length > maxGroups || pages.length > limit };
        } catch (error) {
            unreadable({ error });
            return { rows: [], truncated: false, recording: false };
        }
    };

    /** Compare labels on finished timings, including files from before launch tracking. */
    function commits() {
        const limit = 500;
        try {
            const rows = database()?.prepare(`SELECT "commit" FROM (
                SELECT "commit", started_at FROM spans WHERE ended_at IS NOT NULL AND kind <> 'budget'
                UNION ALL SELECT "commit", started_at FROM tool_calls WHERE ended_at IS NOT NULL
                UNION ALL SELECT "commit", started_at FROM turns WHERE ended_at IS NOT NULL
                UNION ALL SELECT "commit", started_at FROM runs WHERE ended_at IS NOT NULL
            ) WHERE length("commit") BETWEEN 1 AND 128 AND "commit" = trim("commit")
            GROUP BY "commit" ORDER BY max(started_at) DESC, "commit" LIMIT ?`).all(limit + 1) ?? [];
            warned = false;
            return { rows: rows.slice(0, limit), truncated: rows.length > limit };
        } catch (error) {
            unreadable({ error });
            return { rows: [], truncated: false, recording: false };
        }
    }

    /** Jini stores a metadata-safe diagnostic separately from potentially captured model output.
     * Read only that column for failed runs on this page. Older files can have just the code. */
    function aiRuns({ read }: { read: NonNullable<ObservabilityReader['readAiRuns']> }): typeof read {
        return async query => {
            const page = await read(query);
            const failed = page.rows.filter(row => row.outcome === 'failed' && row.endedAt !== null);
            if (!failed.length) return page;
            try {
                const db = database();
                if (!db?.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name = 'diagnostic_message'").get()) return page;
                const messages = db.prepare<[number, string], { idx: number; text: string }>(`SELECT visible.key AS idx,
                    substr(r.diagnostic_message, 1, ?) AS text FROM json_each(?) visible JOIN runs r
                    ON r.trace_id = visible.value ->> 0 AND r.run_id = visible.value ->> 1 AND r.started_at = visible.value ->> 2
                    WHERE r.outcome = 'failed' AND r.diagnostic_message IS NOT NULL AND r.tags NOT LIKE '%"cli:%'`)
                    .all(assistantFailureDetailMaxChars, JSON.stringify(failed.map(row => [row.traceId, row.runId, row.startedAt])));
                const reasons = new Map(messages.map(({ idx, text }) => [failed[idx], text]));
                warned = false;
                return { ...page, rows: page.rows.map(row => {
                    const text = reasons.get(row);
                    if (!text || row.endedAt === null) return row;
                    const modelFailure: FailureFacts = { lastFailedAt: row.endedAt, stillFailing: true,
                        reasons: [{ text, count: 1, lastAt: row.endedAt }] };
                    return { ...row, modelFailure };
                }) };
            } catch (error) {
                unreadable({ error });
                return page;
            }
        };
    }

    /** Join only the launches in Jini's bounded page. A separate page of recent launches can miss older steps. */
    function startup({ read }: { read: NonNullable<ObservabilityReader['readStartupSteps']> }): typeof read {
        return async query => {
            const page = await read(query);
            const groups = new Map<string, AppStartupStepRow[]>();
            // The store returns newest first. Keep legacy unlinked rows in the flat response only.
            for (const row of page.rows) {
                if (!row.launchId) continue;
                const steps = groups.get(row.launchId) ?? [];
                steps.push(row);
                groups.set(row.launchId, steps);
            }
            if (!groups.size) return { ...page, launches: [] };
            try {
                // Measure the entire launch even when the page ends mid-launch. Phases overlap their children.
                const launches = database()?.prepare<[string], { launchId: string; appVersion: string | null;
                    computerModel: string | null; os: string; arch: string; startedAt: number; totalMs: number; stepCount: number }>(`
                    WITH bounds AS (
                        SELECT launch_id, min(started_at) AS first, max(started_at + duration_ms) AS last, count(*) AS stepCount
                        FROM startup_steps WHERE launch_id IN (SELECT value FROM json_each(?)) GROUP BY launch_id
                    )
                    SELECT launch_id AS launchId, app_version AS appVersion, computer_model AS computerModel, os, arch,
                        first AS startedAt, last - first AS totalMs, stepCount
                    FROM bounds JOIN launches USING (launch_id) ORDER BY first DESC, launch_id`).all(JSON.stringify([...groups.keys()])) ?? [];
                const details = new Map(launches.map(({ launchId, appVersion, computerModel, os, arch }) =>
                    [launchId, { appVersion, computerModel, os, arch }]));
                warned = false;
                return { ...page, rows: page.rows.map(row => ({ ...row, ...details.get(row.launchId ?? '') })),
                    launches: launches.map(launch => ({ ...launch, steps: groups.get(launch.launchId)?.reverse() })) };
            } catch (error) {
                unreadable({ error });
                return { ...page, launches: [] };
            }
        };
    }

    function explain(key: Lookup): string {
        try {
            const db = database();
            return db ? explainSteps({ db, key }) : 'store unreadable';
        } catch (error) {
            unreadable({ error });
            return 'store unreadable';
        }
    }

    return { explain, summary, trace, failureCounts, pageTotals, commits, aiRuns, startup, close };
}
export type TraceReader = ReturnType<typeof createTraceReader>;

function traceSpan(row: DetailRow): TraceSpan {
    const attributes = attributesOf({ text: row.attributes });
    const measured = attributes['om.duration_ms'];
    const elapsed = row.ended_at === null ? null : Math.max(0, row.ended_at - row.started_at);
    const linked = attributes['om.parent_span_id'];
    return { spanId: row.span_id, parentSpanId: row.parent_span_id ?? (typeof linked === 'string' ? linked : null),
        ...spanKey({ kind: row.kind, name: row.name, attributes }), startedAt: row.started_at,
        durationMs: typeof measured === 'number' ? measured : elapsed, outcome: row.outcome, failed: row.failed !== 0 && !wasLeft(row), attributes };
}

export function explainFailure(input: Lookup & { path: string; recording?: boolean }): string {
    if (input.recording === false) return 'recording off';
    const reader = createTraceReader({ now: Date.now, open: () => new Database(input.path, { readonly: true, fileMustExist: true }) });
    try { return reader.explain(input); }
    finally { reader.close(); }
}
