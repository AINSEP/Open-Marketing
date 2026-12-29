import { capabilityCatalog, type CallContext, type CallOptions, type Outcome, type TimeWindow, type ResultsProvider } from '@open-marketing/contracts';
import type { AccountBinding, AccountBindingListPort } from '@open-marketing/workspaces';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { scopedReadContext } from '../om-tools/service-definition.js';
import { toolOutputMaxBytes } from '../om-tool-schema.js';
import type { OmToolDefinition } from '../om-tool-types.js';

type Kind = ResultsProvider['kind'];
type Read = { context: CallContext; window: TimeWindow; signal?: AbortSignal };
type Invocation = { context: CallContext; pluginId: string; capabilityId: Kind;
    connection: { connectionId: string; accountId: string }; input: { window: TimeWindow; limit: number } };
type Plugins = Pick<ReturnType<typeof bindAgentPluginBackends>, 'definitions'> & {
    invokeCapability(required: Invocation, options: CallOptions): Promise<Outcome<unknown>>;
};
type Label = { pluginId: string; kind: Kind; name: string };
type Target = Label & Invocation['connection'];

const maxProviders = 8;

function summaryLabel({ tool }: { tool: OmToolDefinition }): Label[] {
    const { sourcePackage, typedCapability, policy, unavailableReason } = tool;
    if (!sourcePackage || policy !== 'read' || unavailableReason) return [];
    if (typedCapability !== 'traffic.summary.v1' && typedCapability !== 'sales.summary.v1') return [];
    return [{ pluginId: sourcePackage.id, name: sourcePackage.name, kind: typedCapability }];
}

function groupLabels({ tools }: { tools: readonly OmToolDefinition[] }) {
    const grouped = new Map<string, Label[]>();
    for (const label of tools.flatMap(tool => summaryLabel({ tool }))) {
        const entries = grouped.get(label.pluginId);
        if (entries) entries.push(label);
        else grouped.set(label.pluginId, [label]);
    }
    return grouped;
}

function targetsFor({ binding, labels }: { binding: AccountBinding; labels: ReadonlyMap<string, Label[]> }): Target[] {
    const supported = binding.pluginId ? labels.get(binding.pluginId) ?? [] : [];
    return supported.map(label => ({ ...label, connectionId: binding.connectionId, accountId: binding.externalAccountId }));
}

async function readTarget({ plugins, target, context, window, signal }: Read & { plugins: Plugins; target: Target }): Promise<ResultsProvider> {
    const { kind, pluginId, name, ...connection } = target;
    const result = await plugins.invokeCapability({ context, pluginId, capabilityId: kind, connection, input: { window, limit: 10 } }, { signal });
    const value = result.ok ? result.value : null;
    const source = { name, ...connection };
    if (kind === 'traffic.summary.v1') {
        const summary = capabilityCatalog[kind].output.safeParse(value).data ?? null;
        return { ...source, kind, summary };
    }
    const summary = capabilityCatalog[kind].output.safeParse(value).data ?? null;
    return { ...source, kind, summary };
}

function fitSummaries({ summaries }: { summaries: readonly ResultsProvider[] }): ResultsProvider[] {
    const items: ResultsProvider[] = [];
    for (const summary of summaries) {
        // Reserve half the tool response budget for first-party results and the envelope.
        if (Buffer.byteLength(JSON.stringify([...items, summary])) > toolOutputMaxBytes / 2) break;
        items.push(summary);
    }
    return items;
}

export function bindResultsProviders({ plugins, accounts }: { plugins?: Plugins; accounts: AccountBindingListPort }) {
    return async ({ context, window, signal }: Read) => {
        if (!plugins) return { items: [], limited: false };
        const definitions = await plugins.definitions({ context });
        if (!definitions.ok) return { items: [], limited: true };
        const labels = groupLabels({ tools: definitions.value });
        if (labels.size === 0) return { items: [], limited: false };
        const page = await accounts.listAccountBindings({ context: scopedReadContext({ context }), query: { limit: 100 } }, { signal });
        if (!page.ok || signal?.aborted) return { items: [], limited: true };
        const targets = page.value.items.flatMap(binding => targetsFor({ binding, labels }));
        const summaries = await Promise.all(targets.slice(0, maxProviders).map(target => readTarget({ plugins, target, context, window, signal })));
        const items = fitSummaries({ summaries });
        return { items, limited: page.value.cursor !== null || items.length < targets.length };
    };
}
