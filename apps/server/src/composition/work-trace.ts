import type { OperationAttributes } from '@jini-ai/core/contracts/observability';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { spanLabel } from '../observability/timing.js';

type SpanName = 'server.tool.approval' | 'server.tool.call' | 'server.tool.step' | 'server.plugin.call';
type Work<T> = { context: CallContext; name: SpanName; run(): Promise<T> };
type Scope = {
    attributes(): OperationAttributes | undefined;
    run<T>(required: { work: () => Promise<T> }): Promise<T>;
};
export type WorkTrace = <T extends Outcome<unknown>>(required: Work<T>, optional?: { label?: string }) => Promise<T>;

/** Admitted run identity only. Tool arguments, provider payloads and error messages stay outside spans. */
export function runSpanAttributes({ correlationId, traceId, runId }: Pick<CallContext, 'correlationId' | 'traceId' | 'runId'>) {
    return { 'om.correlation_id': correlationId, 'om.trace_id': traceId, ...(runId ? { 'om.run_id': runId } : {}) };
}

/** Times one wait before a tool's own span starts, under a fixed label. Without a trace the work just runs. */
export function traceStep<T extends Outcome<unknown>>(required: { trace?: WorkTrace; context: CallContext; label: string; run(): Promise<T> }): Promise<T> {
    const { trace, context, label, run } = required;
    return trace ? trace({ context, name: 'server.tool.step', run }, { label }) : run();
}

export function createWorkTrace(required: { tracker: Tracker; scope(input: { context: CallContext }): Scope | undefined }): WorkTrace {
    return async function trace<T extends Outcome<unknown>>(input: Work<T>, optional: { label?: string } = {}): Promise<T> {
        const scope = required.scope({ context: input.context });
        const span = () => recordWork({ ...input, tracker: required.tracker }, { ...optional, scope });
        return scope ? scope.run({ work: span }) : span();
    };
}

async function recordWork<T extends Outcome<unknown>>(input: Work<T> & { tracker: Tracker }, optional: { scope?: Scope; label?: string } = {}) {
    const inherited = optional.scope?.attributes();
    const attributes = optional.label ? { ...inherited, ...spanLabel({ label: optional.label }) } : inherited;
    const result = await input.tracker.trace({ name: input.name, async run(span) {
        try {
            const value = await input.run();
            span.setOutcome({ outcome: value.ok ? 'completed' : value.error.code, failed: !value.ok });
            return { value };
        } catch (error) {
            // End the span with a fixed outcome. Let the original application boundary handle the error.
            span.setOutcome({ outcome: 'error', failed: true });
            return { error };
        }
    } }, { attributes });
    if ('error' in result) throw result.error;
    return result.value;
}
