import { CommandRefusal, createCommandSurface, errorResult, META_TOOLS, type CommandSurfaceHost, type ToolCatalogBinding } from '@jini-ai/mcp';
import { createSearchEnricher } from '@jini-ai/core/tool-catalog-memory';
import { buildToolCatalogQuery, createMemoryCatalogStoreFactory } from '@jini-ai/registry/tool-catalog-builder';
import { EMPTY_COMMAND_INPUT_SCHEMA } from '@jini-ai/core/tool-command-validation';
import type { DelegatedOperationReceipt } from '@jini-ai/protocol';
import { boundedJsonSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import { omInputExamples } from '../om-tools/input-examples.js';
import type { OmToolDefinition, OmTools } from '../om-tool-types.js';
import { createResultPages } from './om-result-pages.js';

type Caller = { callContext: CallContext; operationId: string; visible: ReadonlySet<string> };
type Request = Parameters<OmTools['model']['call']>[0];
type Admission = NonNullable<CommandSurfaceHost<Caller>['admit']>;
export type SurfaceCommand = Parameters<Admission>[0]['command'];
type Dependencies = Pick<OmTools, 'dispatch'> & {
    catalog(required: { context: CallContext; signal?: AbortSignal }): Promise<Outcome<readonly OmToolDefinition[]>>;
    admitted(required: { context: CallContext; signal?: AbortSignal }): Outcome<void>;
    pages?: ReturnType<typeof createResultPages>;
};

export function bindOmCommandSurface(required: CommandSurfaceHost<Caller>) {
    return createCommandSurface<Caller>({
        commands: required.commands,
        catalog: required.catalog ?? rankedCommandCatalog({ commands: required.commands }),
        admit: required.admit,
        dispatch: required.dispatch,
    });
}

// Search-only vocabulary for OM workflows. Jini keeps it out of the authored descriptions.
const commandSearch = createSearchEnricher({
    marker: ' [[OM search]] ',
    keywords: {
        om_leads_list: 'show saved leads lead inbox enquiries',
        om_measure_results: 'how campaigns are doing campaign performance results metrics',
        om_campaign_propose_launch: 'launch a campaign proposal flight dates expected spend',
        om_reports_export_csv: 'export a report as CSV download comma-separated data',
        assistant_render_ui: 'make a chart from spreadsheet rows visualize data',
        om_browser_commit: 'post to instagram post to social media publish to a website',
    },
    questions: {},
});

function rankedCommandCatalog({ commands }: Pick<CommandSurfaceHost<Caller>, 'commands'>): ToolCatalogBinding | undefined {
    // OM binds immutable caller snapshots. Jini owns revision recovery for other command sources.
    if (!Array.isArray(commands) || !commands.some((command: SurfaceCommand) => 'input' in command)) return undefined;
    const snapshot: readonly SurfaceCommand[] = commands;
    const query = buildToolCatalogQuery({
        source: { list: () => snapshot.map(command => 'input' in command
            ? { id: command.id, description: command.description, inputSchema: command.input, readOnly: command.readOnly }
            : command) },
        storeFactory: createMemoryCatalogStoreFactory({}),
        enricher: commandSearch,
        classifier: { classify: () => 'command' },
        // The in-memory store has no timestamped state.
        clock: { nowMs: () => 0 },
    });
    return { describe: query.describe, search: (request, options) =>
        /[\p{L}\p{N}]/u.test(request.query) ? query.search(request, options) : [] };
}

export function createOmCommandBinding(required: Dependencies): OmTools['model'] {
    const admit: Admission = ({ toolId, context, signal }) =>
        context.visible.has(toolId) && required.admitted({ context: context.callContext, signal }).ok;
    const pages = required.pages ?? createResultPages({});
    const bind = (input: { commands: readonly SurfaceCommand[] }) => ({
        surface: bindOmCommandSurface({
            commands: input.commands,
            admit,
            dispatch: (call, context) => call.toolId === pages.command.id
                ? pages.read({ owner: pages.owner(context.callContext), input: call.input })
                : dispatchCommand({ ...required, context, call }),
        }),
        visible: new Set(input.commands.map(command => command.id)),
    });
    const empty = bind({ commands: [] });
    const catalogs = new Map([['[]', empty]]);
    return { tools: empty.surface.tools, async call({ callContext, operationId, ...request }: Request) {
        const found = await required.catalog({ context: callContext, signal: request.signal });
        if (!found.ok) {
            const { code, message } = found.error;
            return { ...errorResult({ message }), structuredContent: { code, message } };
        }
        const owner = pages.owner(callContext);
        const commands = [...found.value.map(toOmCommand), ...(pages.has({ owner }) ? [pages.command] : [])];
        const key = JSON.stringify(commands);
        const entry = catalogs.get(key) ?? bind({ commands });
        catalogs.delete(key);
        catalogs.set(key, entry);
        const oldest = catalogs.keys().next().value;
        if (catalogs.size > 8 && oldest !== undefined) catalogs.delete(oldest);
        const reply = await entry.surface.call(request, { context: { callContext, operationId, visible: entry.visible } });
        return pages.project({ owner, name: request.name, reply: preserveUnavailableCode({ request, definitions: found.value, reply }) });
    } };
}

/** Jini refuses unavailable commands before dispatch. Preserve the OM code only if Jini
 * returned that command's authored reason, not an admission or validation error. */
function preserveUnavailableCode({ request, definitions, reply }: {
    request: Omit<Request, 'callContext' | 'operationId'>;
    definitions: readonly OmToolDefinition[];
    reply: Awaited<ReturnType<OmTools['model']['call']>>;
}) {
    if (request.name !== META_TOOLS.execute && request.name !== META_TOOLS.executeReadonly) return reply;
    if (!reply.isError || reply.structuredContent !== undefined) return reply;
    const input = request.input;
    if (!input || typeof input !== 'object' || !('toolId' in input)) return reply;
    const reason = definitions.find(({ name }) => name === input.toolId)?.unavailableReason;
    const [block] = reply.content;
    if (!reason || block?.type !== 'text' || block.text !== reason) return reply;
    return { ...reply, structuredContent: { code: 'not_implemented', message: reason } };
}

/** Unavailable owner/integration bindings keep their authored diagnostic. Available commands use
 * Jini structural inputs and Jini's schema/example validation, not OM argument synthesis. */
export function toOmCommand(definition: OmToolDefinition): SurfaceCommand {
    const { name: id, revision, description, inputSchema, modelInputSchema, inputExample, unavailableReason, bindOperationId } = definition;
    const input = modelInput({ inputSchema: modelInputSchema ?? inputSchema, bindOperationId });
    const readOnly = definition.policy === 'read';
    if (unavailableReason) return { id, description, inputSchema: input, readOnly, unavailableReason };
    const example = inputExample ?? (Object.hasOwn(omInputExamples, id) ? omInputExamples[id] : undefined);
    return { id, description, input, readOnly, example, bindOperationId, revision,
        usageNotes: example || modelInputSchema ? 'Illustrative only. Replace sample identifiers, values and dates with verified workspace data.' : undefined };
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
    const result = await required.dispatch({ context: context.callContext, signal: call.signal, requireReadOnly: call.requireReadOnly,
        call: { name: call.toolId, input: checked.data, operationId: context.operationId },
        onReceipt(value) { receipt = value; } });
    if (!result.ok) throw new CommandRefusal({ code: result.error.code, message: result.error.message });
    if (!receipt) return result.value;
    return { content: [{ type: 'text' as const, text: JSON.stringify(result.value) }], structuredContent: receipt };
}
