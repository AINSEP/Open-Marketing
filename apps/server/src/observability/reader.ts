/** Percentiles and one trace's spans, read from the local store's `spans` table over its own connection.
 * Exact from stored spans. Reads are paged with a yield between pages, so requests keep being served. */
import { setImmediate as yieldToRequests } from 'node:timers/promises';
import type Database from 'better-sqlite3';
import type { ObservabilityGroup, ObservabilitySummary, ObservabilityWindow, TraceDetail, TraceSpan } from '@open-marketing/contracts';

const windows: Readonly<Record<ObservabilityWindow, number>> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000 };
const pageSize = 5000;
const maxRows = 200_000;
const maxGroups = 500;
const maxTraceSpans = 500;

type Row = { row: number; kind: string; name: string; trace_id: string; started_at: number; ended_at: number; failed: number; attributes: string };
type DetailRow = Omit<Row, 'row' | 'ended_at'> & { span_id: string; parent_span_id: string | null; ended_at: number | null; outcome: string | null };
type Sample = { durationMs: number; traceId: string; startedAt: number; failed: boolean };

function attributesOf(text: string): TraceSpan['attributes'] {
    try {
        const value: unknown = JSON.parse(text);
        if (typeof value !== 'object' || value === null) return {};
        return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => typeof item === 'string' ? [[key, item.slice(0, 256)]]
            : typeof item === 'number' || typeof item === 'boolean' ? [[key, item]] : []));
    } catch { return {}; }
}

/** The summary's name and label for one stored span, whatever kind recorded it. */
export function spanKey(required: { kind: string; name: string; attributes: TraceSpan['attributes'] }): { name: string; label: string } {
    const { kind, name, attributes } = required;
    const label = String(attributes['om.label'] ?? '');
    if (name.startsWith('http ')) return { name: 'http', label };
    if (kind === 'http.outbound') return { name: 'outbound.call', label: String(attributes['server.address'] ?? '') };
    if (kind === 'db.query') return { name: 'db.query', label: String(attributes['db.operation'] ?? '') };
    if (kind === 'agent.run') return { name: 'agent.run', label };
    return { name: name.slice(0, 128), label: label.slice(0, 256) };
}

/** Nearest-rank percentile of an ascending list. */
export function percentile(required: { sorted: readonly number[]; rank: number }): number {
    const index = Math.max(0, Math.ceil(required.rank / 100 * required.sorted.length) - 1);
    return required.sorted[index] ?? 0;
}

function group({ key, samples }: { key: { name: string; label: string }; samples: Sample[] }): ObservabilityGroup {
    const sorted = samples.map(sample => sample.durationMs).sort((left, right) => left - right);
    const slowest = [...samples].sort((left, right) => right.durationMs - left.durationMs).slice(0, 5);
    return { ...key, count: samples.length, failures: samples.filter(sample => sample.failed).length,
        p50Ms: percentile({ sorted, rank: 50 }), p90Ms: percentile({ sorted, rank: 90 }),
        p95Ms: percentile({ sorted, rank: 95 }), p99Ms: percentile({ sorted, rank: 99 }),
        slowest: slowest.map(({ traceId, startedAt, durationMs, failed }) => ({ traceId, startedAt, durationMs, failed })) };
}

type Groups = Map<string, { key: { name: string; label: string }; samples: Sample[] }>;

function collect({ rows, groups }: { rows: readonly Row[]; groups: Groups }): void {
    for (const row of rows) {
        const attributes = attributesOf(row.attributes);
        const key = spanKey({ kind: row.kind, name: row.name, attributes });
        const id = key.name + '\n' + key.label;
        const entry = groups.get(id) ?? { key, samples: [] };
        groups.set(id, entry);
        const measured = attributes['om.duration_ms'];
        entry.samples.push({ traceId: row.trace_id, startedAt: row.started_at, failed: row.failed !== 0,
            durationMs: Math.max(0, typeof measured === 'number' ? measured : row.ended_at - row.started_at) });
    }
}

export function createTraceReader(required: { open: () => Database.Database; now: () => number }) {
    let connection: Database.Database | undefined;
    /** Undefined until the store has created its schema. */
    function database(): Database.Database | undefined {
        connection ??= required.open();
        const table = connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='spans'").get();
        if (table) connection.exec('CREATE INDEX IF NOT EXISTS om_spans_by_time ON spans (started_at)');
        return table ? connection : undefined;
    }

    async function readGroups({ db, from }: { db: Database.Database; from: number }): Promise<{ groups: Groups; truncated: boolean }> {
        const page = db.prepare<[number, number, number, number], Row>(`SELECT rowid AS row, kind, name, trace_id, started_at, ended_at, failed, attributes FROM spans
            WHERE started_at >= ? AND ended_at IS NOT NULL AND (started_at, rowid) < (?, ?) ORDER BY started_at DESC, rowid DESC LIMIT ?`);
        const groups: Groups = new Map();
        let before: [number, number] = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
        for (let read = 0; read < maxRows; read += pageSize) {
            const rows = page.all(from, ...before, pageSize);
            collect({ rows, groups });
            if (rows.length < pageSize) return { groups, truncated: false };
            const last = rows.at(-1)!;
            before = [last.started_at, last.row];
            await yieldToRequests();
        }
        return { groups, truncated: true };
    }

    async function summary({ window }: { window: ObservabilityWindow }): Promise<ObservabilitySummary> {
        const to = required.now();
        const from = Math.max(0, to - windows[window]);
        const db = database();
        const read = db ? await readGroups({ db, from }) : { groups: new Map() as Groups, truncated: false };
        const groups = [...read.groups.values()].map(group).sort((left, right) => right.p95Ms - left.p95Ms);
        return { window, from, to, recording: true, truncated: read.truncated || groups.length > maxGroups, groups: groups.slice(0, maxGroups) };
    }

    function trace({ traceId }: { traceId: string }): TraceDetail {
        const rows = database()?.prepare<[string, number], DetailRow>(`SELECT span_id, parent_span_id, trace_id, kind, name, started_at, ended_at, outcome, failed, attributes
            FROM spans WHERE trace_id = ? ORDER BY started_at, rowid LIMIT ?`).all(traceId, maxTraceSpans + 1) ?? [];
        return { traceId, truncated: rows.length > maxTraceSpans, spans: rows.slice(0, maxTraceSpans).map(traceSpan) };
    }

    return { summary, trace, close(): void { if (connection?.open) connection.close(); connection = undefined; } };
}
export type TraceReader = ReturnType<typeof createTraceReader>;

function traceSpan(row: DetailRow): TraceSpan {
    const attributes = attributesOf(row.attributes);
    const measured = attributes['om.duration_ms'];
    const elapsed = row.ended_at === null ? null : Math.max(0, row.ended_at - row.started_at);
    const linked = attributes['om.parent_span_id'];
    return { spanId: row.span_id, parentSpanId: row.parent_span_id ?? (typeof linked === 'string' ? linked : null),
        ...spanKey({ kind: row.kind, name: row.name, attributes }), startedAt: row.started_at,
        durationMs: typeof measured === 'number' ? measured : elapsed, outcome: row.outcome, failed: row.failed !== 0, attributes };
}
