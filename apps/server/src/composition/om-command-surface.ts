import { CommandRefusal, createCommandSurface, errorResult, META_TOOLS, type CommandSurfaceHost, type ToolCatalogBinding } from '@jini-ai/mcp';
import type { ToolMetadata } from '@jini-ai/core';
import { createSearchEnricher } from '@jini-ai/core/tool-catalog-memory';
import { buildToolCatalogQuery, createMemoryCatalogStoreFactory, mergeKeywordMaps, type ToolDescriptor } from '@jini-ai/registry/tool-catalog-builder';
import { EMPTY_COMMAND_INPUT_SCHEMA } from '@jini-ai/core/tool-command-validation';
import type { DelegatedOperationReceipt } from '@jini-ai/protocol';
import { agentPluginUsageItemSchema, appErrorSchema, boundedJsonSchema, toolDisplayNameSchema, toolFailureDetails, type CallContext, type Outcome } from '@open-marketing/contracts';
import type { AddonGuideDefinition } from '../om-tools/addons.js';
import type { RefusedToolRecord, UnknownToolRecord } from '../om-tools/tool-refusals.js';
import { withPluginSearch, type PluginSearchMetadata } from './plugin-catalog-search.js';
import { omInputExamples } from '../om-tools/input-examples.js';
import type { OmToolDefinition, OmTools } from '../om-tool-types.js';
import { createResultPages } from './om-result-pages.js';

type Caller = { callContext: CallContext; operationId: string; dispatched?: boolean };
type Request = Parameters<OmTools['model']['call']>[0];
export type SurfaceCommand = Parameters<CommandSurfaceHost<Caller>['dispatch']>[0]['command'];
type Dependencies = Pick<OmTools, 'dispatch'> & {
    catalog(required: { context: CallContext; name?: string; signal?: AbortSignal }): Promise<Outcome<readonly OmToolDefinition[]>>;
    pages?: ReturnType<typeof createResultPages>;
    unknownTool?: UnknownToolRecord;
    refusedTool?: RefusedToolRecord;
};

export function bindOmCommandSurface(required: CommandSurfaceHost<Caller>) {
    return createCommandSurface<Caller>({
        commands: required.commands,
        catalog: required.catalog ?? rankedCommandCatalog({ commands: required.commands }),
        dispatch: required.dispatch,
    });
}

// The interface render command has no tool-local search annotations.
const commandSearch = createSearchEnricher({
    marker: ' [[OM search]] ',
    keywords: { assistant_render_ui: 'make chart from spreadsheet data plot rows table visualization' },
    questions: {},
});

function catalogDescriptor(command: SurfaceCommand & PluginSearchMetadata): ToolDescriptor & PluginSearchMetadata {
    if (!('input' in command)) return command;
    return { id: command.id, description: command.description, inputSchema: command.input, readOnly: command.readOnly,
        metadata: command.metadata as ToolMetadata | undefined, pluginId: command.pluginId,
        pluginDiscovery: command.pluginDiscovery, pluginCapability: command.pluginCapability };
}

function rankedCommandCatalog({ commands }: Pick<CommandSurfaceHost<Caller>, 'commands'>): ToolCatalogBinding | undefined {
    // OM binds immutable caller snapshots. Jini owns revision recovery for other command sources.
    if (!Array.isArray(commands) || !commands.some((command: SurfaceCommand) => 'input' in command)) return undefined;
    const snapshot: readonly SurfaceCommand[] = commands;
    const query = buildToolCatalogQuery({
        source: { list: () => withPluginSearch({ descriptors: snapshot.map(catalogDescriptor) }) },
        storeFactory: createMemoryCatalogStoreFactory({}),
        enricher: commandSearch,
        classifier: { classify: () => 'command' },
        // The in-memory store has no timestamped state.
        clock: { nowMs: () => 0 },
    });
    return { describe: query.describe, search: (request, options) => {
        if (!/[\p{L}\p{N}]/u.test(request.query)) return [];
        const hits = query.search(request, { limit: snapshot.length });
        preferNamedRemoteTool({ hits, query: request.query });
        preferWorkspaceCommands({ hits, query: request.query });
        preferExactCommand({ hits, query: request.query });
        return hits.slice(0, options?.limit ?? hits.length);
    } };
}

/** A known full command ID is unambiguous, including IDs supplied by installed packages. */
function preferExactCommand({ hits, query }: { hits: { id: string }[]; query: string }): void {
    const name = query.trim().toLowerCase();
    const index = hits.findIndex(({ id }) => id.toLowerCase() === name);
    if (index > 0) hits.unshift(...hits.splice(index, 1));
}

/** A connected tool searched by its own name comes first. Relevance alone can rank a local command
 * with richer search words above it, and the caller then runs the wrong command. */
function preferNamedRemoteTool({ hits, query }: { hits: { id: string }[]; query: string }) {
    const name = query.trim().toLowerCase();
    if (!name.includes('_')) return;
    const named = hits.filter(({ id }) => /^(vendor|mcp)_/.test(id) && id.toLowerCase().endsWith('_' + name));
    hits.splice(0, hits.length, ...named, ...hits.filter(hit => !named.includes(hit)));
}

/** Keep Jini relevance order except where the same action and object have an OM command. */
function preferWorkspaceCommands({ hits, query }: { hits: { id: string }[]; query: string }) {
    const action = ({ id }: { id: string }) => id.replace(/_v[0-9]+$/, '').split('_').slice(-2).sort().join('_');
    const workspace = new Map(hits.flatMap((hit, index) => hit.id.startsWith('om_') ? [[action(hit), index] as const] : []));
    for (const [index, hit] of hits.entries()) {
        if (!/^(vendor|mcp)_/.test(hit.id) || query.trim().toLowerCase() === hit.id.toLowerCase()) continue;
        const key = action(hit);
        const firstParty = workspace.get(key);
        if (firstParty !== undefined && firstParty > index) {
            [hits[index], hits[firstParty]] = [hits[firstParty], hit];
            workspace.delete(key);
        }
    }
}

export function createOmCommandBinding(required: Dependencies): OmTools['model'] {
    const pages = required.pages ?? createResultPages({});
    const bind = ({ commands }: { commands: readonly SurfaceCommand[] }) => bindOmCommandSurface({
        commands,
        dispatch: (call, context) => call.toolId === pages.command.id
            ? pages.read({ owner: pages.owner(context.callContext), input: call.input })
            : dispatchCommand({ ...required, context, call }),
    });
    const empty = bind({ commands: [] });
    const catalogs = new Map([['[]', empty]]);
    return { tools: empty.tools, async call({ callContext, operationId, ...request }: Request) {
        const found = await required.catalog({ context: callContext, name: catalogToolName({ request }), signal: request.signal });
        if (!found.ok) return catalogRefusal({ required, request, context: callContext, error: found.error, tools: empty.tools });
        const owner = pages.owner(callContext);
        const commands = [...found.value.map(toOmCommand), ...(pages.has({ owner }) ? [pages.command] : [])];
        const key = JSON.stringify(commands);
        const entry = catalogs.get(key) ?? bind({ commands });
        catalogs.delete(key);
        catalogs.set(key, entry);
        const oldest = catalogs.keys().next().value;
        if (catalogs.size > 8 && oldest !== undefined) catalogs.delete(oldest);
        const caller: Caller = { callContext, operationId };
        const response = await entry.call(request, { context: caller });
        const reply = caller.dispatched ? response : publicCatalogMiss({ request, reply: missingDescribeId({ request, reply: response }) });
        if (reply.isError && !caller.dispatched) recordSurfaceRefusal({ required, request, reply, context: callContext, commands, tools: entry.tools });
        const definitions = found.value;
        const attributed = withToolPlugin({ request, callContext, definitions, reply });
        const projected = pages.project({ owner, name: request.name, reply: attributed });
        return withToolDisplayName({ request, definitions, reply: projected });
    } };
}

/** Exact commands use the named lookup. Search and unrecognized input shapes leave discovery to Jini. */
function catalogToolName({ request }: { request: Omit<Request, 'callContext' | 'operationId'> }): string | undefined {
    const { name, input } = request;
    if (name === META_TOOLS.execute || name === META_TOOLS.executeReadonly) return requestedTool({ request });
    if (name !== META_TOOLS.describe || !input || typeof input !== 'object') return;
    // Select a catalog before the surface normalizes aliases. It still validates the original arguments.
    const args = input as Record<string, unknown>;
    const id = args.id ?? args.toolId ?? args.tool_id ?? args.name;
    return typeof id === 'string' ? id : undefined;
}

/** The tool a request names. A gateway call names it in `toolId`. */
function requestedTool({ request }: { request: Omit<Request, 'callContext' | 'operationId'> }): string | undefined {
    if (request.name !== META_TOOLS.execute && request.name !== META_TOOLS.executeReadonly) return request.name;
    const input = request.input;
    const asked = input && typeof input === 'object' && 'toolId' in input ? input.toolId : undefined;
    return typeof asked === 'string' ? asked : undefined;
}

/** Jini's text names the argument, but the agent passes the model only a structured public reason.
 * Providers do not receive the schema's "one of these ids" rule, so the reason must state it. */
function missingDescribeId({ request, reply }: {
    request: Omit<Request, 'callContext' | 'operationId'>; reply: Awaited<ReturnType<OmTools['model']['call']>>;
}) {
    if (request.name !== META_TOOLS.describe || !reply.isError || catalogToolName({ request })) return reply;
    return { ...reply, structuredContent: { code: 'invalid_input', message: 'id: provide exactly one of id, toolId, tool_id, name' } };
}

/** Jini returns a plain-text scoped catalog miss. Give it a public code without exposing the target. */
function publicCatalogMiss({ request, reply }: {
    request: Omit<Request, 'callContext' | 'operationId'>; reply: Awaited<ReturnType<OmTools['model']['call']>>;
}) {
    const [first] = reply.content;
    if (!reply.isError || !catalogToolName({ request }) || first?.type !== 'text'
        || first.text !== 'Command not found. Use search_tools to find a registered command.') return reply;
    const message = toolFailureDetails.tool_not_found;
    return { ...errorResult({ message }), structuredContent: { code: 'unavailable', message } };
}

/** No tool can be asked for without a catalog. The request is still kept as a refused tool call. */
function catalogRefusal({ required, request, context, error: { code, message }, tools }: {
    required: Dependencies; request: Omit<Request, 'callContext' | 'operationId'>; context: CallContext;
    error: Extract<Outcome<unknown>, { ok: false }>['error']; tools: readonly { name: string }[];
}) {
    const name = requestedTool({ request });
    if (name && !tools.some(tool => tool.name === name)) required.refusedTool?.({ context, name, code });
    return { ...errorResult({ message }), structuredContent: { code, message } };
}

/** The surface refuses some requests before any dispatch, so only this place sees them. Search and
 * describe are not tool calls. */
function recordSurfaceRefusal({ required, request, reply, context, commands, tools }: {
    required: Dependencies; request: Omit<Request, 'callContext' | 'operationId'>;
    reply: Awaited<ReturnType<OmTools['model']['call']>>; context: CallContext;
    commands: readonly SurfaceCommand[]; tools: readonly { name: string }[];
}): void {
    const name = requestedTool({ request });
    if (name === undefined) return;
    if (commands.some(({ id }) => id === name)) {
        const content = reply.structuredContent as { code?: unknown } | undefined;
        const code = appErrorSchema.shape.code.safeParse(content?.code).data ?? 'invalid_input';
        required.refusedTool?.({ context, name, code });
    } else if (name !== request.name || !tools.some(tool => tool.name === name)) required.unknownTool?.({ context, name });
}

/** The describe response carries a presentation label alongside the Jini catalog reply. */
function withToolDisplayName({ request, definitions, reply }: {
    request: Omit<Request, 'callContext' | 'operationId'>; definitions: readonly OmToolDefinition[];
    reply: Awaited<ReturnType<OmTools['model']['call']>>;
}) {
    if (request.name !== META_TOOLS.describe || reply.isError) return reply;
    const input = request.input;
    if (!input || typeof input !== 'object' || !('id' in input)) return reply;
    const definition = definitions.find(({ name }) => name === input.id);
    const label = toolDisplayNameSchema.safeParse(definition?.displayName ?? definition?.sourcePackage?.name);
    return label.success ? { ...reply, _meta: { ...reply._meta, 'io.github.ainsep.openmarketing/toolDisplayName': label.data } } : reply;
}

/** Attribute admitted commands using the caller's catalog. Guidance sources keep their own
 * delivery checks in the agent, and metadata stays alongside the operation receipt.
 */
function withToolPlugin({ request, callContext, definitions, reply }: {
    request: Omit<Request, 'callContext' | 'operationId'>; callContext: CallContext;
    definitions: readonly OmToolDefinition[]; reply: Awaited<ReturnType<OmTools['model']['call']>>;
}) {
    if (callContext.principal.kind !== 'agent' || reply.isError) return reply;
    if (request.name !== META_TOOLS.execute && request.name !== META_TOOLS.executeReadonly) return reply;
    const input = request.input;
    if (!input || typeof input !== 'object' || !('toolId' in input)) return reply;
    const definition = definitions.find(({ name }) => name === input.toolId);
    if (!definition || 'addonId' in definition) return reply;
    const plugin = agentPluginUsageItemSchema.safeParse(definition.sourcePackage);
    return plugin.success ? { ...reply, _meta: { ...reply._meta, 'io.github.ainsep.openmarketing/toolPlugin': plugin.data } } : reply;
}

/** Unavailable owner/integration bindings keep their authored diagnostic. Available commands use
 * Jini structural inputs and Jini's schema/example validation, not OM argument synthesis. */
export function toOmCommand(definition: OmToolDefinition): SurfaceCommand {
    const { name: id, revision, description, inputSchema, modelInputSchema, inputExample, unavailableReason, bindOperationId } = definition;
    const input = modelInput({ inputSchema: modelInputSchema ?? inputSchema, bindOperationId });
    const readOnly = definition.policy === 'read';
    const discovery = { metadata: commandMetadata(definition), pluginId: definition.sourcePackage?.id,
        pluginDiscovery: (definition as AddonGuideDefinition).pluginDiscovery, pluginCapability: definition.typedCapability };
    if (unavailableReason) return { id, description, inputSchema: input, readOnly, unavailableReason, ...discovery };
    const example = inputExample ?? (Object.hasOwn(omInputExamples, id) ? omInputExamples[id] : undefined);
    return { id, description, input, readOnly, example, bindOperationId, revision, ...discovery,
        usageNotes: example || modelInputSchema ? 'Illustrative only. Replace sample identifiers, values and dates with verified workspace data.' : undefined };
}

function commandMetadata({ name, sourcePackage, search, description }: OmToolDefinition): ToolMetadata {
    // Installed commands can share provider descriptions. The full ID is their stable example.
    const summary = description.split('\n', 1)[0]?.trim().slice(0, 256);
    const fallback = sourcePackage ? name : summary || name;
    const queries = search?.queries.length ? search.queries : [fallback];
    const sourceWords = sourcePackage && `${sourcePackage.id} ${sourcePackage.name}`;
    const keywords = mergeKeywordMaps({ maps: [
        { [name]: search?.keywords.join(' ') },
        { [name]: sourceWords },
    ] })[name];
    return { search: { keywords, queries } };
}

function modelInput({ inputSchema, bindOperationId }: Pick<OmToolDefinition, 'inputSchema' | 'bindOperationId'>) {
    if (!inputSchema) return EMPTY_COMMAND_INPUT_SCHEMA;
    if (!bindOperationId) return inputSchema;
    const properties = inputSchema.properties as Record<string, unknown>;
    const { operationId: _host, ...visible } = properties;
    const required = (inputSchema.required as string[] | undefined)?.filter(name => name !== 'operationId');
    return { ...inputSchema, properties: visible, required };
}

async function dispatchCommand(required: Pick<Dependencies, 'dispatch'> & {
    context: Caller; call: Parameters<CommandSurfaceHost<Caller>['dispatch']>[0];
}) {
    const { call, context } = required;
    let receipt: DelegatedOperationReceipt | undefined;
    const input = 'bindOperationId' in call.command && call.command.bindOperationId
        ? { ...call.input, operationId: context.operationId } : call.input;
    const checked = boundedJsonSchema.safeParse(input);
    if (!checked.success) throw new CommandRefusal({ code: 'invalid_input', message: 'The command input exceeds Open Marketing’s limits.' });
    context.dispatched = true;
    const result = await required.dispatch({ context: context.callContext, signal: call.signal, requireReadOnly: call.requireReadOnly,
        call: { name: call.toolId, input: checked.data, operationId: context.operationId },
        onReceipt(value) { receipt = value; } });
    if (!result.ok) {
        const { code, reason, message } = result.error;
        const detail = reason && reason !== 'frontend_attachment_stale' ? toolFailureDetails[reason] : message;
        throw new CommandRefusal({ code, message: detail });
    }
    if (!receipt) return result.value;
    return { content: [{ type: 'text' as const, text: JSON.stringify(result.value) }], structuredContent: receipt };
}
