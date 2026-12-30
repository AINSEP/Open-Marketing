/** Two of Jini's reads, answered in the words a person needs. */
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import type { TraceDetail } from '@open-marketing/contracts';

/** A stored step is named for what kind of work it is (`server.tool.call`); which tool it was is its label,
 * which the steps read leaves out. */
export function namedSteps({ read, trace }: { read: NonNullable<ObservabilityReader['readTraceSpans']>;
    trace(required: { traceId: string }): TraceDetail }): NonNullable<ObservabilityReader['readTraceSpans']> {
    return async query => {
        const page = await read(query);
        const labels = new Map(trace({ traceId: query.traceId }).spans.filter(span => span.label).map(span => [span.spanId, span.label]));
        return { ...page, spans: page.spans.map(span => {
            const label = labels.get(span.spanId);
            return label && span.kind === 'operation' ? { ...span, name: `${span.name}: ${label}` } : span;
        }) };
    };
}
