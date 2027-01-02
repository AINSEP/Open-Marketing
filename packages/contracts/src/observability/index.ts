/** Timing wire data: what the browser sends and what the two read endpoints return.
 * Fixed labels and hex ids only: no URLs with ids, query text, arguments or names. */
import { z } from 'zod';
import { epochSchema } from '../values/index.js';

export const observabilityBrowserSpansPath = '/api/observability/browser-spans';
export const observabilitySummaryPath = '/api/observability/summary';
/** Followed by `/<traceId>`. */
export const observabilityTracesPath = '/api/observability/traces';
export const browserSpanBatchMaxSpans = 50;
export const browserSpanBatchMaxBytes = 64 * 1024;

export const traceIdSchema = z.string().regex(/^(?!0{32})[0-9a-f]{32}$/);
export const spanIdSchema = z.string().regex(/^(?!0{16})[0-9a-f]{16}$/);
/** W3C header value `00-<traceId>-<spanId>-<flags>`: the trace and span id of the span that carries it. */
export const traceparentSchema = z.string().regex(/^00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}$/);

/** What a browser may send. */
const milliseconds = z.number().nonnegative().max(3_600_000);
/** What is read back: a stored span may outlast any limit (a long job, or a sleeping laptop). */
const storedMilliseconds = z.number().finite().nonnegative();
export const browserVitalsSchema = z.strictObject({
    ttfbMs: milliseconds.optional(), fcpMs: milliseconds.optional(), lcpMs: milliseconds.optional(),
    inpMs: milliseconds.optional(), longTaskMs: milliseconds.optional(), cls: z.number().nonnegative().max(100).optional(),
});
export const spanOutcomeSchema = z.enum(['ok', 'error', 'aborted', 'timeout', 'refused', 'limited', 'cancelled']);

/** A typed reply disambiguates statuses such as 409 (conflict or cancellation). */
export function apiFailureOutcome({ code, status }: { code?: string; status?: number }): 'refused' | 'limited' | 'cancelled' | 'error' {
    if (code === 'cancelled' || status === 499) return 'cancelled';
    if (code === 'limit_exceeded' || status === 413 || status === 429) return 'limited';
    if (code && ['forbidden', 'unauthenticated', 'invalid_input', 'conflict', 'expired'].includes(code)) return 'refused';
    return status !== undefined && status >= 400 && status < 500 ? 'refused' : 'error';
}

const browserSpan = {
    startedAt: epochSchema, durationMs: milliseconds, outcome: spanOutcomeSchema,
    /** This span's own trace and span id. An api call sends the same value as its request header. */
    traceparent: traceparentSchema,
    /** The page.open span an api call belongs to, in the same trace. */
    parentSpanId: spanIdSchema.optional(),
};
export const browserSpanSchema = z.discriminatedUnion('name', [
    z.strictObject({ ...browserSpan, name: z.literal('page.open'),
        /** Page id, letters and hyphens only, so no record id can be a label. */
        label: z.string().regex(/^[a-z][a-z-]{0,63}$/), vitals: browserVitalsSchema.optional() }),
    z.strictObject({ ...browserSpan, name: z.literal('studio.operation'),
        label: z.string().regex(/^api\.(?:addons\.)?[a-z][a-zA-Z0-9]{0,63}$/) }),
    z.strictObject({ ...browserSpan, name: z.literal('studio.dropped'), label: z.enum(['capture.capacity', 'capture.dropped']),
        count: z.number().int().positive() }),
    z.strictObject({ ...browserSpan, name: z.literal('api.call'),
        /** `METHOD /api/path` without query. The server stores the matching route template, or `unmatched`. */
        label: z.string().regex(/^(GET|POST|PUT|PATCH|DELETE) \/[A-Za-z0-9._~%:/-]{0,200}$/) }),
]);
export const browserSpanBatchSchema = z.strictObject({ spans: z.array(browserSpanSchema).min(1).max(browserSpanBatchMaxSpans) });
/** `accepted` is 0 when local tracing is off. */
export const browserSpanReceiptSchema = z.strictObject({ accepted: z.number().int().nonnegative().max(browserSpanBatchMaxSpans) });

export const observabilityWindowSchema = z.enum(['1h', '24h', '7d', '30d', 'all']);
export const observabilityAppVersionSchema = z.string().min(1).max(64);
export const observabilitySummaryQuerySchema = z.strictObject({
    window: observabilityWindowSchema, appVersion: observabilityAppVersionSchema.optional(),
    since: epochSchema.optional(), until: epochSchema.optional(),
});
export type ObservabilitySummaryQuery = z.infer<typeof observabilitySummaryQuerySchema>;
const count = z.number().int().nonnegative();
export const observabilityGroupSchema = z.strictObject({
    /** `page.open`, `api.call`, `http`, `server.tool.call`, `server.plugin.call`, `db.query`, `outbound.call`, `server.boot`, `server.boot.phase`, `job.run`, `agent.run`. */
    name: z.string().max(128),
    /** Page, route template, job kind, host or operation. Empty when the name says it all. */
    label: z.string().max(256),
    count, failures: count,
    p50Ms: storedMilliseconds, p90Ms: storedMilliseconds, p95Ms: storedMilliseconds, p99Ms: storedMilliseconds,
    slowest: z.array(z.strictObject({ traceId: traceIdSchema, startedAt: epochSchema, durationMs: storedMilliseconds, failed: z.boolean() })).max(5),
});
/** Whether timing is really being kept. No file path, address or header of any outside service. */
export const observabilityStatusSchema = z.strictObject({
    /** Start of the newest stored span; null when nothing is stored or the store cannot be read. */
    lastRecordAt: epochSchema.nullable(),
    records: count,
    /** Size of the local store on disk; null when there is none to measure. */
    fileBytes: count.nullable(),
    /** True after a failed write to the local store, until a newer record is stored. */
    saveFailed: z.boolean(),
    /** True when timing is also sent to an outside service. */
    exporting: z.boolean(),
});
export const observabilitySummarySchema = z.strictObject({
    window: observabilityWindowSchema, from: epochSchema, to: epochSchema,
    /** False when local tracing is off; `groups` is then empty. */
    recording: z.boolean(),
    /** True when the window held more spans than one summary reads; the newest ones are counted. */
    truncated: z.boolean(),
    groups: z.array(observabilityGroupSchema).max(500),
    status: observabilityStatusSchema,
});
export const traceSpanSchema = z.strictObject({
    spanId: spanIdSchema, parentSpanId: spanIdSchema.nullable(), name: z.string().max(128), label: z.string().max(256),
    startedAt: epochSchema,
    /** Null while the span is still running. */
    durationMs: storedMilliseconds.nullable(), outcome: z.string().max(64).nullable(), failed: z.boolean(),
    attributes: z.record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean()])),
});
export const traceDetailSchema = z.strictObject({
    traceId: traceIdSchema, truncated: z.boolean(), spans: z.array(traceSpanSchema).max(500),
});

export type BrowserVitals = z.infer<typeof browserVitalsSchema>;
export type BrowserSpan = z.infer<typeof browserSpanSchema>;
export type BrowserSpanBatch = z.infer<typeof browserSpanBatchSchema>;
export type BrowserSpanReceipt = z.infer<typeof browserSpanReceiptSchema>;
export type ObservabilityWindow = z.infer<typeof observabilityWindowSchema>;
export type ObservabilityGroup = z.infer<typeof observabilityGroupSchema>;
export type ObservabilityStatus = z.infer<typeof observabilityStatusSchema>;
export type ObservabilitySummary = z.infer<typeof observabilitySummarySchema>;
export type TraceSpan = z.infer<typeof traceSpanSchema>;
export type TraceDetail = z.infer<typeof traceDetailSchema>;

export * from './export-settings.js';
