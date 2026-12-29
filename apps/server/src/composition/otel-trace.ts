/** Optional export through the bundled OpenTelemetry provider plugin, configured only by the standard
 * OTEL_* settings. Core names no service: any OTLP endpoint works. */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { observabilityProviderContract } from '@jini-ai/observability';
import { createAsyncLocalSpanScope } from '@jini-ai/observability/node';
import { createPluginProviderHost } from '@jini-ai/plugins/host';
import { z } from 'zod';
import { serverFailureSecrets } from '../failure-detail.js';
import { hostlessCalls, maskedErrors } from '../observability/error-text.js';
import { errorClass } from '../observability/errors.js';
import { hasMethods, providerContributions } from './sqlite-trace.js';

type Env = Readonly<Record<string, string | undefined>>;
const pluginId = 'observability-opentelemetry';
const manifestSchema = z.looseObject({ id: z.literal(pluginId), version: z.string().min(1),
    integrity: z.record(z.string(), z.string().regex(/^sha256-[0-9a-f]{64}$/)),
    // The provider's own id comes from its manifest, so core states none.
    contributes: z.looseObject({ providers: z.tuple([z.looseObject({ id: z.string() })]).rest(z.unknown()) }) });
const text = z.string().trim().min(1).max(4096).optional().catch(undefined);
const otelEnv = z.object({ OTEL_EXPORTER_OTLP_ENDPOINT: text, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: text,
    OTEL_EXPORTER_OTLP_HEADERS: text, OTEL_SERVICE_NAME: text });

/** Undefined when no endpoint is set, which is the default: nothing leaves this computer. */
export function otelSettings({ env }: { env: Env }) {
    const parsed = otelEnv.parse(env);
    const endpoint = parsed.OTEL_EXPORTER_OTLP_ENDPOINT;
    const tracesEndpoint = parsed.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
    if (!endpoint && !tracesEndpoint) return undefined;
    return { ...(endpoint ? { endpoint } : {}), ...(tracesEndpoint ? { tracesEndpoint } : {}),
        ...(parsed.OTEL_EXPORTER_OTLP_HEADERS ? { headers: parsed.OTEL_EXPORTER_OTLP_HEADERS } : {}),
        serviceName: parsed.OTEL_SERVICE_NAME ?? 'open-marketing' };
}

/** What every vendor exporter gets: masked text, the error's class in place of its message, and no
 * remote host names. @example const safe = outboundSafePort({ port, exactSecrets }); */
export function outboundSafePort({ port, exactSecrets }: { port: ObservabilityPort; exactSecrets: readonly string[] }): ObservabilityPort {
    const masked = maskedErrors({ port }, { exactSecrets: [...exactSecrets] });
    return hostlessCalls({ port: { ...masked, reportError: ({ context, error }) => {
        const type = new Error();
        type.name = errorClass({ error });
        delete type.stack;
        return masked.reportError({ context, error: type });
    } } });
}

/** A broken exporter or setting is one warning; it never stops the server.
 * @example const exporter = await bindOtelTrace({ env, ownerToken, sessionTokens, loadModule }); */
export async function bindOtelTrace(required: { env: Env; ownerToken: string; sessionTokens: readonly string[];
    loadModule?: Parameters<typeof providerContributions>[0]['loadModule'] }):
    Promise<{ port: ObservabilityPort; dispose(): Promise<void> } | undefined> {
    const settings = otelSettings(required);
    if (!settings || !required.loadModule) return undefined;
    const logger = createConsoleLogger({ prefix: '[telemetry export]' });
    const warn = () => logger.warn({ message: 'Telemetry export is unavailable' });
    try {
        const { registry, manifest } = await providerContributions({ loadModule: required.loadModule, id: pluginId, schema: manifestSchema });
        const host = createPluginProviderHost({ contributions: registry, contracts: [{ contract: 'observability',
            validate: ({ provider }) => hasMethods({ port: provider, methods: ['trackOperation', 'trackOutboundCall', 'reportError'] }) ? undefined : 'expected an observability port' }] },
        { onError: warn });
        const lease = await host.initialize({ contract: 'observability', id: manifest.contributes.providers[0].id, input: settings }, { factoryOptions: {
            context: observabilityProviderContract.context, scope: createAsyncLocalSpanScope({}), exportEnabled: true } });
        if (!lease) { warn(); return undefined; }
        const port = outboundSafePort({ port: lease.port as ObservabilityPort, exactSecrets: serverFailureSecrets(required) });
        return { port, async dispose() {
            await lease.dispose({}).catch(warn);
            await host.dispose({});
        } };
    } catch { warn(); return undefined; }
}
