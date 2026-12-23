/** Outbound HTTP is wired before the trace store opens, so the port arrives later. */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import { trackFetch, trackHttpClient } from '@jini-ai/diagnostics/observability';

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
        /** The same for Jini's guarded client, which takes a request object. */
        wrapClient({ client }: { client: HttpClientPort }): HttpClientPort {
            return { send: (required, optional) => (port ? trackHttpClient({ client, observability: port }) : client).send(required, optional) };
        },
    };
}
export type OutboundTiming = ReturnType<typeof createOutboundTiming>;
