/** Outbound HTTP is wired before the trace store opens, so the port arrives later. */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { trackFetch } from '@jini-ai/diagnostics/observability';

export function createOutboundTiming() {
    let port: ObservabilityPort | undefined;
    return {
        bind(required: { port: ObservabilityPort }): void { port = required.port; },
        /** The span running now, for log lines. */
        activeIds: (): { traceId: string; spanId: string } | undefined => port?.activeTraceIds?.(),
        /** Passes straight through until a port is bound. */
        wrap({ fetch: send }: { fetch: typeof fetch }): typeof fetch {
            return (input, init) => port ? trackFetch({ fetch: send, observability: port })(input, init) : send(input, init);
        },
    };
}
export type OutboundTiming = ReturnType<typeof createOutboundTiming>;
