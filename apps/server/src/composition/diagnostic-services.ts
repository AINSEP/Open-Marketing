/** Error tracking and AI tracing services the owner connected. Each is loaded only once its key is
 * saved, so nothing is sent before that. Errors leave as their kind; AI work leaves without any text. */
import { createFanOutAiTraceSink, noopAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { combineObservabilityPorts, observabilityProviderContract } from '@jini-ai/observability';
import { createAsyncLocalSpanScope } from '@jini-ai/observability/node';
import type { CallContext } from '@open-marketing/contracts';
import { serverFailureSecrets } from '../failure-detail.js';
import { createDestinations, type AnalyticsConnection } from '../product-usage/destinations.js';
import { findProviderConnections, loadProvider, type LoadModule, type ProviderKind, type ProviderSources } from './connected-providers.js';
import { outboundSafePort } from './otel-trace.js';

const errorTracking = { contract: 'observability', methods: ['trackOperation', 'trackOutboundCall', 'reportError'] };
const aiTracing = { contract: 'ai_trace', methods: ['record'] };

type Input = {
    context: CallContext; loadModule?: LoadModule; env: Readonly<Record<string, string | undefined>>; ownerToken: string; sessionTokens: readonly string[];
    /** Read at each refresh, because add-ons and connections are bound after this host. */
    sources(): ProviderSources | undefined;
};

/** A fixed port over whatever is connected now. @example current = services.port; */
function switchablePort() {
    let current: ObservabilityPort = createNoopObservabilityPort({});
    const port: ObservabilityPort = {
        metric: (input, options) => current.metric(input, options),
        trackRequest: (input, options) => current.trackRequest(input, options),
        trackDbQuery: input => current.trackDbQuery(input),
        trackOutboundCall: input => current.trackOutboundCall(input),
        trackAgentRun: (input, options) => current.trackAgentRun(input, options),
        trackOperation: input => current.trackOperation(input),
        reportError: report => current.reportError(report),
    };
    return { port, bind({ ports }: { ports: readonly ObservabilityPort[] }) {
        current = ports.length ? combineObservabilityPorts({ ports: [...ports] }) : createNoopObservabilityPort({});
    } };
}

/** Text never reaches these sinks: they state no capture, so the fan-outs hand them metadata only.
 * Raw payload notices are not forwarded at all. */
function switchableSink() {
    let current: AiTraceSink = noopAiTraceSink;
    const sink: AiTraceSink = {
        record: event => current.record(event),
        flush: async () => { await current.flush?.(); },
    };
    return { sink, bind({ ports }: { ports: readonly AiTraceSink[] }) {
        current = ports.length ? createFanOutAiTraceSink({ sinks: [...ports] }) : noopAiTraceSink;
    } };
}

export function bindDiagnosticServices(required: Input) {
    const logger = createConsoleLogger({ prefix: '[connected services]' });
    const warn = () => logger.warn({ message: 'A diagnostic service is unavailable' });
    const errors = switchablePort();
    const traces = switchableSink();
    let connected = 0;
    function destinations<Port>({ provides, kind, bind, load }: { provides: string; kind: ProviderKind;
        bind(input: { ports: readonly Port[] }): void; load(input: { loadModule: LoadModule; connection: AnalyticsConnection; kind: ProviderKind }): ReturnType<typeof loadProvider<Port>> }) {
        return createDestinations<Port>({
            async find() {
                const sources = required.sources();
                return sources && required.loadModule ? findProviderConnections({ context: required.context, sources, provides }) : [];
            },
            load: connection => load({ loadModule: required.loadModule!, connection, kind }),
            bind,
        }, { onFailure: warn });
    }
    const errorServices = destinations<ObservabilityPort>({ provides: 'observability', kind: errorTracking,
        bind: ({ ports }) => { connected = ports.length; errors.bind({ ports }); },
        async load(input) {
            // Database spans can record an exception without going through reportError.
            const loaded = await loadProvider<ObservabilityPort>({ ...input, warn }, { factoryOptions: {
                context: observabilityProviderContract.context, scope: createAsyncLocalSpanScope({}), exportEnabled: true, includeExceptionText: false },
            hostSettings: { serviceName: 'open-marketing' } });
            const secrets = [...serverFailureSecrets(required), ...loaded.privateValues];
            return { ...loaded, port: outboundSafePort({ port: loaded.port, exactSecrets: secrets }) };
        } });
    const traceServices = destinations<AiTraceSink>({ provides: 'ai-tracing', kind: aiTracing, bind: traces.bind,
        load: input => loadProvider<AiTraceSink>({ ...input, warn }) });
    return {
        port: errors.port,
        aiSink: traces.sink,
        exporting: () => connected > 0,
        async refresh(): Promise<void> {
            await Promise.all([errorServices.refresh(), traceServices.refresh()]);
        },
        async dispose(): Promise<void> {
            await Promise.all([errorServices.dispose(), traceServices.dispose()]);
        },
    };
}
export type DiagnosticServices = ReturnType<typeof bindDiagnosticServices>;
