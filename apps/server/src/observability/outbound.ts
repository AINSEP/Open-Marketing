/** Outbound HTTP is wired before the trace store opens, so the port arrives later. */
import { isNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import { trackFetch, trackHttpClient } from '@jini-ai/observability';
import { reportErrorOnce } from '@jini-ai/observability/node';

/** The span keeps status and class; report the transport exception through the port's redaction path. */
function withOutboundErrors({ port }: { port: ObservabilityPort }): ObservabilityPort {
    if (isNoopObservabilityPort(port)) return port;
    return { ...port, trackOutboundCall(input) {
        const tracker = port.trackOutboundCall(input);
        return { ...tracker, end(result) {
            try {
                if (result.error !== undefined) tracker.run(() => reportErrorOnce({ observability: port, operation: 'outbound.call', error: result.error }));
            } finally { tracker.end(result); }
        } };
    } };
}

/** A server may answer 405 to a request to close an MCP session; the protocol allows it, so it is not a failure. */
function acceptingRefusal({ port }: { port: ObservabilityPort }): ObservabilityPort {
    if (isNoopObservabilityPort(port)) return port;
    return { ...port, trackOutboundCall(input) {
        const tracker = port.trackOutboundCall(input);
        return { ...tracker, end(result) { tracker.end(result.statusCode === 405 ? {} : result); } };
    } };
}

type Sent = { method?: string | undefined; headers?: ConstructorParameters<typeof Headers>[0] | undefined };

function portFor({ port, sent }: { port: ObservabilityPort; sent: Sent }): ObservabilityPort {
    const closesSession = sent.method?.toUpperCase() === 'DELETE' && new Headers(sent.headers).has('mcp-session-id');
    return closesSession ? acceptingRefusal({ port }) : port;
}

export function createOutboundTiming() {
    let port: ObservabilityPort | undefined;
    return {
        bind(required: { port: ObservabilityPort }): void { port = withOutboundErrors(required); },
        /** The span running now, for log lines. */
        activeIds: (): { traceId: string; spanId: string } | undefined => port?.activeTraceIds?.(),
        /** Passes straight through until a port is bound. */
        wrap({ fetch: send }: { fetch: typeof fetch }): typeof fetch {
            return (input, init) => port ? trackFetch({ fetch: send, observability: portFor({ port, sent: init ?? {} }) })(input, init) : send(input, init);
        },
        /** The same for Jini's guarded client, which takes a request object. */
        wrapClient({ client }: { client: HttpClientPort }): HttpClientPort {
            return { send: (required, optional) => (port ? trackHttpClient({ client, observability: portFor({ port, sent: required.request }) }) : client).send(required, optional) };
        },
    };
}
export type OutboundTiming = ReturnType<typeof createOutboundTiming>;
