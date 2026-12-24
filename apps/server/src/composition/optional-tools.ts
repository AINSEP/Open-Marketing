import { observeFailureCause } from '../failure-detail.js';
/** Adds the optional tool lists to the host's own: add-ons shipped with the app, installed plugins and
 * connected services. */
import type { ObserverPort } from '@open-marketing/contracts';
import type { OmToolDefinition } from '../om-tool-types.js';
import { savedResultsToolName, type createOmTools } from '../om-tools.js';
import { localFailure } from './local-auth.js';
import { traceStep, type WorkTrace } from './work-trace.js';

type ToolCatalog = { definitions: Parameters<typeof createOmTools>[0]['definitions'] };
type CatalogInput = Parameters<ToolCatalog['definitions']>[0];
type ToolSource = { operation: string; source?: ToolCatalog };
type Read = { input: CatalogInput; observer: ObserverPort; trace: WorkTrace };
type Tools = readonly OmToolDefinition[];

/** Running a host or shipped tool never waits for plugin files or outside services. Listing asks every source.
 * @example await withOptionalTools({ host, shipped, installed, refreshConnectors, input, observer, trace })
 * @complexity One read per source; sources of one group are read at the same time, in a fixed order. */
export async function withOptionalTools(required: Read & {
    host: Tools; shipped: readonly ToolSource[]; installed: readonly ToolSource[]; refreshConnectors(): Promise<unknown>;
}) {
    const { host, input, trace } = required;
    const requested = ({ tools }: { tools: Tools }) => tools.some(tool => tool.name === input.name);
    if (requested({ tools: host })) return { ok: true as const, value: host };
    const shipped = await readSources({ ...required, sources: required.shipped });
    if (requested({ tools: shipped })) return joined({ host, extra: shipped });
    await traceStep({ trace, context: input.context, label: 'tool.catalog.connectors',
        run: async () => ({ ok: true as const, value: await required.refreshConnectors() }) });
    const installed = await readSources({ ...required, sources: required.installed });
    return joined({ host, extra: [...installed, ...shipped] });
}

/** No optional source may claim the saved-results name. */
function joined({ host, extra }: { host: Tools; extra: Tools }) {
    if (extra.some(tool => tool.name === savedResultsToolName))
        return localFailure<Tools>({ code: 'conflict', message: 'Tool catalog contains the reserved saved-results name' });
    return { ok: true as const, value: [...host, ...extra] };
}

/** Keeps the working sources when another one fails. */
async function readSources(required: Read & { sources: readonly ToolSource[] }): Promise<Tools> {
    const found = await Promise.all(required.sources.map(source => readSource({ ...required, ...source })));
    return found.flat();
}

async function readSource({ operation, source, input, observer, trace }: Read & ToolSource): Promise<Tools> {
    if (!source) return [];
    const { context } = input;
    let cause: { error: unknown } | undefined;
    const found = await traceStep({ trace, context, label: operation,
        async run() {
            try { return await source.definitions(input); }
            catch (error) {
                cause = { error };
                return localFailure<Tools>({ message: 'Optional tool catalog unavailable' });
            }
        } });
    if (found.ok) return found.value;
    if (cause) {
        observeFailureCause({ observer, context, operation, ...cause }, { classOnly: true });
        return [];
    }
    observer.observe({ operation, outcome: found.error.code, correlationId: context.correlationId, traceId: context.traceId });
    return [];
}
