/** The rows behind the Jobs, Start-up and Pages tabs. The shared tabs read these from their own tables,
 * which only the store's signal sink writes; spans do not fill them. Names are fixed labels, never owner data. */
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import type { BrowserSpan } from '@open-marketing/contracts';
import { failureOf } from './errors.js';

type Signal = Parameters<ObservabilitySignalSink['record']>[0];
/** This server runs as one background process. */
const role = 'daemon';

function emit({ sink, signal }: { sink?: ObservabilitySignalSink | undefined; signal: Signal }): void {
    try { sink?.record(signal); }
    catch { /* A failing sink must not fail the work it records. */ }
}

/** How one try of a job ended. `limited` is a run stopped at its own cap. */
export type JobOutcome = 'succeeded' | 'failed' | 'cancelled' | 'limited';
/** The jobs table has no state for a run stopped at its cap; its error code says so. */
const jobStates = { succeeded: 'succeeded', failed: 'failed', cancelled: 'canceled', limited: 'failed' } as const satisfies Record<JobOutcome, string>;

export type JobRun = { kind: string; jobId?: string | undefined; waitMs?: number | undefined; attempt?: number | undefined };

/** One row per try: written as running, then replaced by how it ended. A scheduled routine has no
 * claim, so each of its runs is its own job. */
export function jobSignals({ sink, run }: { sink?: ObservabilitySignalSink | undefined; run: JobRun }) {
    const jobId = run.jobId ?? randomUUID();
    const startedAt = Date.now();
    const shared = { kind: 'job_run' as const, jobId, name: run.kind, queue: null, attempt: run.attempt ?? 1,
        maxAttempts: null, enqueuedAt: startedAt - (run.waitMs ?? 0), startedAt };
    let trace: { traceId?: string } = {};
    return {
        started(optional: { traceId?: string | undefined } = {}): void {
            trace = optional.traceId ? { traceId: optional.traceId } : {};
            emit({ sink, signal: { ...shared, ...trace, at: startedAt, state: 'running', endedAt: null, errorCode: null } });
        },
        ended({ outcome }: { outcome: JobOutcome }, optional: { result?: unknown } = {}): void {
            const endedAt = Date.now();
            emit({ sink, signal: { ...shared, ...trace, at: endedAt, endedAt, state: jobStates[outcome],
                errorCode: outcome === 'succeeded' ? null : failureOf({ reply: optional.result }).code ?? null } });
        },
    };
}

const desktopTiming = z.strictObject({ startedAt: z.int().nonnegative(), endedAt: z.int().nonnegative() });

/** The local desktop measures process start through server spawn. Jini links both processes'
 * steps to the server launch, which already holds the app version and machine details. */
export function desktopStartup({ sink, timing, now }: { sink: ObservabilitySignalSink; timing?: string; now: number }): void {
    if (!timing || timing.length > 128) return;
    let value: unknown;
    try { value = JSON.parse(timing); } catch { /* A malformed desktop timestamp cannot describe a startup step. */ return; }
    const times = desktopTiming.safeParse(value).data;
    if (!times || times.endedAt > now) return;
    const durationMs = times.endedAt - times.startedAt;
    if (durationMs < 0 || durationMs > 3_600_000) return;
    emit({ sink, signal: { kind: 'startup_step', step: 'desktop', name: 'Desktop initialization', role: 'main',
        startedAt: times.startedAt, durationMs, outcome: 'ready', errorCode: null } });
}

export type StartupStep = { name: string; startedAt: number; endedAt: number; failed?: boolean | undefined };

export function startupSignal({ sink, step }: { sink?: ObservabilitySignalSink | undefined; step: StartupStep }): void {
    emit({ sink, signal: { kind: 'startup_step', step: step.name.startsWith('add-on') ? 'add-on' : 'server',
        name: step.name, role, startedAt: step.startedAt, durationMs: Math.max(0, step.endedAt - step.startedAt),
        outcome: step.failed ? 'failed' : 'ready', errorCode: null } });
}

/** A page that opened. Only a page's first load measures paints; an in-app open leaves them unknown. */
export function paintSignal({ sink, span }: { sink?: ObservabilitySignalSink | undefined; span: BrowserSpan }): void {
    if (span.name !== 'page.open' || span.outcome !== 'ok') return;
    const { ttfbMs, fcpMs, lcpMs, inpMs, cls } = span.vitals ?? {};
    emit({ sink, signal: { kind: 'page_paint', at: span.startedAt + Math.round(span.durationMs), page: span.label,
        firstContentMs: fcpMs ?? null, largestContentMs: lcpMs ?? null,
        navigation: fcpMs === undefined && ttfbMs === undefined ? 'in_app' : 'first_load',
        ...definedValues({ values: { firstByteMs: ttfbMs, interactionDelayMs: inpMs, layoutShift: cls } }) } });
}

function definedValues({ values }: { values: Record<string, number | undefined> }): Record<string, number> {
    return Object.fromEntries(Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [[key, value]]));
}
