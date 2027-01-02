/** Every server span OM adds: requests, slow queries, boot phases, jobs and the browser's own spans.
 * Labels are fixed templates and ids. Nothing here awaits on a request's behalf; the store batches writes. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import { apiFailureOutcome, type BrowserSpan } from '@open-marketing/contracts';
import { withEnqueueTraceparent } from '@open-marketing/jobs';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { errorClass, failureOf, keepError, namedError, keepFailure, keepThrown, raiseThrown, type Settled } from './errors.js';
import { routeLabel } from './route-label.js';
import { jobSignals, paintSignal, startupSignal, type JobOutcome } from './signals.js';
import type { SpanOverrides } from './span-overrides.js';

/** Any failed query or a successful query at least this slow gets its own span; faster ones are only counted on their request. */
export const slowQueryMs = 50;
const slowQueriesPerRequest = 20;
const traceparentPattern = /^00-((?!0{32})[0-9a-f]{32})-((?!0{16})[0-9a-f]{16})-[0-9a-f]{2}$/;

export function parseTraceparent({ value }: { value?: string }): { traceId: string; spanId: string } | undefined {
    const match = value === undefined ? null : traceparentPattern.exec(value);
    return match ? { traceId: match[1]!, spanId: match[2]! } : undefined;
}

export interface BootPhase {
    readonly name: string; readonly startedAt: number; readonly endedAt: number;
    /** Sizes of what the step worked through, to tell a slow step from a large one. */
    readonly counts?: Readonly<Record<string, number>>;
    /** Set on a step whose work threw. */
    readonly failed?: boolean;
}
/** Times one part of a boot phase. Names are fixed text and bundled add-on ids, never owner data. */
export type TimeBootStep = <T>(required: { name: string; run: () => Promise<T> },
    optional?: { counts?: (input: { result: T }) => Record<string, number> }) => Promise<T>;
/** The local store folds a flood of identical quick spans into one row and keeps only its own grouping
 * attributes. The label is written under `http.route` too, so that row still says what it timed. */
export function spanLabel({ label }: { label: string }): { 'om.label': string; 'http.route': string } {
    return { 'om.label': label, 'http.route': label };
}
type Stats = { dbCount: number; dbMs: number; slow: number };
/** How long a claimed job had been due, and which try this is, counting from one. */
export type JobClaim = { waitMs: number; attempt: number; traceparent?: string; jobId?: string };
type Sinks = {
    /** Every sink. */
    tracker: Tracker; port: ObservabilityPort;
    /** The local store alone, for spans that carry their own ids and times. */
    local?: { port: ObservabilityPort; overrides: SpanOverrides; signals?: ObservabilitySignalSink };
};

function httpAttributes({ request, label }: { request: HttpRequest; label: string }) {
    const parent = parseTraceparent({ value: request.headers?.traceparent });
    return { parent, options: {
        attributes: { ...spanLabel({ label }), 'http.method': request.method, ...(parent ? { 'om.parent_span_id': parent.spanId } : {}) },
        ...(parent ? { traceparent: request.headers?.traceparent } : {}),
    } };
}

/** The span that is active now, as a `traceparent`, for work that is queued now and runs later. */
function activeParent({ port }: { port: ObservabilityPort }) {
    return (): string | undefined => {
        const ids = port.activeTraceIds?.();
        return ids && `00-${ids.traceId}-${ids.spanId}-01`;
    };
}

/** A queued job runs under the request that asked for it, when that request left its trace parent. */
function jobTrace({ kind, claim }: { kind: string; claim?: JobClaim }) {
    const parent = parseTraceparent({ value: claim?.traceparent });
    return { parent, options: {
        attributes: { ...spanLabel({ label: kind }), ...claimAttributes({ claim }), ...(parent ? { 'om.parent_span_id': parent.spanId } : {}) },
        ...(parent ? { traceparent: claim?.traceparent } : {}),
    } };
}

// The native request row always uses the status number. Keep the application's verdict beside it.
function responseOutcome({ response, label, port, local }: { port: ObservabilityPort; response: HttpResponse; label: string; local?: Sinks['local'] }) {
    if (response.status < 400) return 'responded';
    try {
        const { code } = failureOf({ reply: response.body });
        const outcome = apiFailureOutcome({ status: response.status, code });
        if (response.status < 500) keepError({ port, operation: 'http.refusal', error: namedError({ name: 'RefusalError' },
            { message: response.rule ?? code ?? 'http_' + response.status }) }, { label, attributes: { 'http.status_code': response.status } });
        if (local) record({ port: local.port, name: 'http.outcome', attributes: { ...spanLabel({ label }), 'http.status_code': response.status },
            failed: outcome === 'error' }, { outcome });
        return outcome;
    } catch { /* Preserve even a response with throwing getters. */ return 'error'; }
}

/** A failed result whose code says more: somebody stopped the run, or it reached its own cap. */
const jobOutcomes: Readonly<Record<string, JobOutcome>> = { cancelled: 'cancelled', limit_exceeded: 'limited' };

function jobOutcome<T>({ settled, failed }: { settled: Settled<T>; failed: (required: { result: T }) => boolean }): JobOutcome {
    if (settled.threw) return 'failed';
    if (!failed({ result: settled.value })) return 'succeeded';
    return jobOutcomes[failureOf({ reply: settled.value }).code ?? ''] ?? 'failed';
}

/** What the spans call a job's end; the other two outcomes keep their name. */
const spanOutcomes: Readonly<Record<JobOutcome, string>> = { succeeded: 'ok', failed: 'error', cancelled: 'cancelled', limited: 'limited' };

type FailedStream = { port: ObservabilityPort; local?: Sinks['local']; label: string; status: number; signal?: AbortSignal };

/** The request's span has ended by the time its bytes are read, so a later fault is kept beside it, in its
 * trace. A reader that left is not a fault. */
function watchedStream({ response, ...required }: FailedStream & { response: HttpResponse }): HttpResponse {
    const { stream } = response;
    if (!stream) return response;
    const inTrace = AsyncLocalStorage.snapshot();
    async function* chunks(): AsyncGenerator<Uint8Array> {
        try { yield* stream!.chunks; }
        catch (error) {
            if (!required.signal?.aborted) inTrace(() => failedStream({ ...required, error }));
            throw error;
        }
    }
    return { ...response, stream: { ...stream, chunks: chunks(), cancel: input => stream.cancel(input) } };
}

function failedStream({ port, local, label, status, error }: FailedStream & { error: unknown }): void {
    const attributes = { 'http.status_code': status };
    void keepError({ port, operation: 'http.request', error }, { label, attributes });
    if (local) record({ port: local.port, name: 'http.outcome', attributes: { ...spanLabel({ label }), ...attributes }, failed: true });
}

export function createTiming(required: Sinks) {
    const requests = new AsyncLocalStorage<Stats>();
    /** Captured before any request, so a browser span never becomes a child of the POST that carried it. */
    const outside = AsyncLocalStorage.snapshot();

    function request(input: { request: HttpRequest; run: () => Promise<HttpResponse> }): Promise<HttpResponse> {
        // Reading or sending timings is not itself timed.
        if (input.request.path.startsWith('/api/observability/')) return input.run();
        const label = routeLabel(input.request);
        const { parent, options } = httpAttributes({ request: input.request, label });
        const stats: Stats = { dbCount: 0, dbMs: 0, slow: 0 };
        const traced = () => required.tracker.trace({ name: 'http ' + label, run: span => requests.run(stats, async (): Promise<Settled<HttpResponse>> => {
            const active = required.port.activeTraceIds?.();
            if (active) input.request.onTrace?.(active);
            const settled = await keepThrown({ port: required.port, operation: 'http.request', run: input.run }, { label });
            if (settled.threw) {
                span.setOutcome({ outcome: 'error', failed: true });
                return settled;
            }
            const response = settled.value;
            const outcome = responseOutcome({ response, label, port: required.port, local: required.local });
            if (outcome === 'error') keepFailure({ port: required.port, operation: 'http.request', errorName: 'HttpError', result: response.body },
                { label, attributes: { 'http.status_code': response.status } });
            span.setOutcome({ outcome, failed: outcome === 'error', attributes: {
                'http.status_code': response.status, 'om.db.count': stats.dbCount, 'om.db.ms': Math.round(stats.dbMs) } });
            return { threw: false, value: watchedStream({ response, port: required.port, local: required.local, label,
                status: response.status, signal: input.request.signal }) };
        }) }, options);
        const read = activeParent({ port: required.port });
        // The reader is set outside the span and asked inside it, so it answers with the request's span.
        const work = async () => raiseThrown({ settled: await withEnqueueTraceparent({ read, work: traced }) });
        return required.local ? required.local.overrides.with({ work }, { traceId: parent?.traceId }) : work();
    }

    /** `operation` and `table` come from the statement's keywords, never its text or values. */
    function query(input: { durationMs: number; failed: boolean; describe: () => { operation: string; table?: string } }): void {
        const stats = requests.getStore();
        if (stats) { stats.dbCount += 1; stats.dbMs += input.durationMs; }
        if (!input.failed && (input.durationMs < slowQueryMs || (stats && ++stats.slow > slowQueriesPerRequest))) return;
        const { operation, table } = input.describe();
        const label = table ? operation + ' ' + table : operation;
        record({ port: required.port, name: 'db.query', attributes: { ...spanLabel({ label }), 'om.duration_ms': Math.round(input.durationMs),
            'db.operation': operation, ...(table ? { 'db.table': table } : {}) }, failed: input.failed },
        { overrides: required.local?.overrides, times: endingNow(input) });
    }

    function browser(input: { spans: readonly BrowserSpan[] }): number {
        const local = required.local;
        if (!local) return 0;
        for (const span of input.spans) {
            const ids = parseTraceparent({ value: span.traceparent })!;
            const label = span.name === 'api.call' ? routeLabel(splitRoute({ route: span.label })) : span.label;
            const attributes = { ...spanLabel({ label }), ...(span.parentSpanId ? { 'om.parent_span_id': span.parentSpanId } : {}),
                ...(span.name === 'studio.dropped' ? { 'om.dropped': span.count } : {}),
                ...(span.name === 'page.open' ? vitalAttributes(span.vitals) : {}) };
            outside(() => record({ port: local.port, name: span.name, attributes, failed: span.outcome === 'error' || span.outcome === 'timeout' },
                { overrides: local.overrides, times: [span.startedAt, span.startedAt + Math.round(span.durationMs)], ...ids, outcome: span.outcome }));
            paintSignal({ sink: local.signals, span });
        }
        return input.spans.length;
    }

    /** Recorded once, after the store has opened: `server.boot` with one child per phase and per step
     * inside a phase. The phases alone set where the start begins and ends. Local only. */
    function boot(input: { phases: readonly BootPhase[]; steps?: readonly BootPhase[] }): void {
        const local = required.local;
        const first = input.phases[0];
        const last = input.phases.at(-1);
        if (!local || !first || !last) return;
        for (const step of [...input.phases, ...input.steps ?? []]) startupSignal({ sink: local.signals, step });
        try {
            const root = local.overrides.with({ work: () => local.port.trackOperation({ name: 'server.boot', attributes: {} }) }, { times: [first.startedAt] });
            const children = [...input.phases, ...input.steps ?? []];
            root.run(() => children.forEach(phase => record({ port: local.port, name: 'server.boot.phase', attributes: { ...phase.counts, ...spanLabel({ label: phase.name }) }, failed: phase.failed === true },
                { overrides: local.overrides, times: [phase.startedAt, phase.endedAt] })));
            const failed = children.some(child => child.failed);
            local.overrides.with({ work: () => root.end({ outcome: failed ? 'error' : 'ok', failed }) }, { times: [last.endedAt] });
        } catch { /* A failing sink must not fail startup. */ }
    }

    /** One `job.run` span per handled job; `failed` reads the handler's own result, whose `error` is saved. */
    async function job<T>(input: { kind: string; run: () => Promise<T>; failed: (required: { result: T }) => boolean },
        optional: { claim?: JobClaim } = {}): Promise<T> {
        const { parent, options } = jobTrace({ kind: input.kind, claim: optional.claim });
        const row = jobSignals({ sink: required.local?.signals, run: { kind: input.kind, ...optional.claim } });
        const traced = () => required.tracker.trace({ name: 'job.run', run: async (span): Promise<Settled<T>> => {
            row.started({ traceId: required.port.activeTraceIds?.()?.traceId });
            const settled = await keepThrown({ port: required.port, operation: 'job.run', run: input.run }, { label: input.kind });
            const outcome = jobOutcome({ settled, failed: input.failed });
            const failed = outcome === 'failed' || outcome === 'limited';
            if (!settled.threw && failed) keepFailure({ port: required.port, operation: 'job.run', errorName: 'JobError', result: settled.value },
                { label: input.kind });
            span.setOutcome({ outcome: spanOutcomes[outcome], failed });
            row.ended({ outcome }, { result: settled.threw ? { error: { code: errorClass(settled) } } : settled.value });
            return settled;
        } }, options);
        const work = () => withEnqueueTraceparent({ read: activeParent({ port: required.port }), work: traced });
        const settled = await (required.local ? required.local.overrides.with({ work }, { traceId: parent?.traceId }) : work());
        return raiseThrown({ settled });
    }

    return { request, query, browser, boot, job };
}
export type Timing = ReturnType<typeof createTiming>;

function claimAttributes({ claim }: { claim?: JobClaim }): Record<string, number> {
    if (!claim) return {};
    return { 'om.job.wait_ms': claim.waitMs, 'om.job.attempt': claim.attempt, 'om.job.retries': claim.attempt - 1 };
}

function endingNow({ durationMs }: { durationMs: number }): [number, number] {
    const end = Date.now();
    return [end - Math.round(durationMs), end];
}

function splitRoute({ route }: { route: string }): { method: string; path: string } {
    const [method = '', path = ''] = route.split(' ', 2);
    return { method, path };
}

function vitalAttributes(vitals: Readonly<Record<string, number | undefined>> = {}): Record<string, number> {
    return Object.fromEntries(Object.entries(vitals).flatMap(([key, value]) => value === undefined ? [] : [['om.vital.' + key, value]]));
}

/** One already-finished span. A failing sink never reaches the caller. */
function record(required: { port: ObservabilityPort; name: string; attributes: Record<string, string | number>; failed: boolean },
    optional: { overrides?: SpanOverrides; times?: readonly number[]; traceId?: string; spanId?: string; outcome?: string } = {}): void {
    const write = () => {
        const span = required.port.trackOperation({ name: required.name, attributes: required.attributes });
        span.end({ outcome: optional.outcome ?? (required.failed ? 'error' : 'ok'), failed: required.failed });
    };
    try {
        if (optional.overrides) optional.overrides.with({ work: write }, { traceId: optional.traceId, spanId: optional.spanId, times: optional.times });
        else write();
    } catch { /* Timing must not fail the work it measures. */ }
}

/** One step of an AI run's start, in the local store: the wait that ended when `name` was reached. */
export function runStageRecorder({ port, overrides }: { port: ObservabilityPort; overrides: SpanOverrides }) {
    return ({ name, startedAt, endedAt }: { name: string; startedAt: number; endedAt: number }): void =>
        record({ port, name: 'server.assistant.stage', attributes: spanLabel({ label: 'until ' + name }), failed: false }, { overrides, times: [startedAt, endedAt] });
}

/** Start times of each boot phase; `finish` closes the last one. `step` times work inside a phase. */
export function createBootPhases(optional: { now?: () => number } = {}) {
    const now = optional.now ?? Date.now;
    const marks: { name: string; startedAt: number }[] = [];
    const steps: BootPhase[] = [];
    const step: TimeBootStep = async (required, optional) => {
        const startedAt = now();
        let counts: Record<string, number> | undefined;
        let failed = true;
        try {
            const result = await required.run();
            failed = false;
            counts = optional?.counts?.({ result });
            return result;
        } finally {
            steps.push({ name: required.name, startedAt, endedAt: now(), ...(counts ? { counts } : {}), ...(failed ? { failed } : {}) });
        }
    };
    return {
        step,
        steps: (): BootPhase[] => [...steps],
        enter({ name }: { name: string }): string {
            marks.push({ name, startedAt: now() });
            return name;
        },
        finish(): BootPhase[] {
            const end = now();
            return marks.map((mark, index) => ({ ...mark, endedAt: marks[index + 1]?.startedAt ?? end }));
        },
    };
}
