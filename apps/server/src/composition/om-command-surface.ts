import { CommandRefusal, createCommandSurface, type CommandSurfaceHost } from '@jini-ai/mcp';
import { EMPTY_COMMAND_INPUT_SCHEMA } from '@jini-ai/core/tool-command-validation';
import type { DelegatedOperationReceipt } from '@jini-ai/protocol';
import { boundedJsonSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import { omInputExamples } from '../om-tools/input-examples.js';
import { bundledInputExamples } from '../om-tools/bundled-input-examples.js';
import type { OmToolDefinition, OmTools } from '../om-tool-types.js';

type Caller = { callContext: CallContext; operationId: string; visible: ReadonlyMap<string, string> };
type Request = Parameters<OmTools['model']['call']>[0];
type Admission = NonNullable<CommandSurfaceHost<Caller>['admit']>;
export type SurfaceCommand = Parameters<Admission>[0]['command'];
type Dependencies = Pick<OmTools, 'dispatch'> & {
    catalog(required: { context: CallContext; signal?: AbortSignal }): Promise<Outcome<readonly OmToolDefinition[]>>;
    admitted(required: { context: CallContext; signal?: AbortSignal }): Outcome<void>;
};

export function bindOmCommandSurface(required: CommandSurfaceHost<Caller>) {
    return createCommandSurface<Caller>({
        commands: required.commands,
        admit: required.admit,
        dispatch: required.dispatch,
    });
}

export function createOmCommandBinding(required: Dependencies): OmTools['model'] {
    let revision = 0;
    let snapshot: readonly SurfaceCommand[] = [];
    let signature = '';
    const admit: Admission = ({ toolId, command, context, signal }) =>
        context.visible.get(toolId) === JSON.stringify(command)
        && required.admitted({ context: context.callContext, signal }).ok;
    const surface = bindOmCommandSurface({
        commands: { revision: () => revision, list: () => snapshot },
        admit,
        dispatch: (call, context) => dispatchCommand({ ...required, context, call }),
    });
    return { tools: surface.tools, async call({ callContext, operationId, ...request }: Request) {
        const found = await required.catalog({ context: callContext, signal: request.signal });
        const commands = found.ok ? found.value.map(toOmCommand) : [];
        const visible = new Map(commands.map(command => [command.id, JSON.stringify(command)]));
        const next = JSON.stringify([...visible.values()]);
        if (signature !== next) {
            snapshot = commands;
            signature = next;
            revision++;
        }
        return surface.call(request, { context: { callContext, operationId, visible } });
    } };
}

/** Unavailable owner/integration bindings keep their authored diagnostic. Available commands use
 * Jini structural inputs and Jini's schema/example validation, not OM argument synthesis. */
export function toOmCommand(definition: OmToolDefinition): SurfaceCommand {
    const { name: id, revision, description, inputSchema, inputExample, sourcePackage, unavailableReason, bindOperationId } = definition;
    const input = modelInput({ inputSchema, bindOperationId });
    const readOnly = definition.policy === 'read';
    const keywords = sourcePackage ? [sourcePackage.id, sourcePackage.name] : undefined;
    if (unavailableReason) return { id, description, inputSchema: input, readOnly, unavailableReason,
        metadata: keywords && { search: { keywords: keywords.join(' ') } } };
    const example = inputExample ?? (Object.hasOwn(omInputExamples, id) ? omInputExamples[id] : undefined)
        ?? (Object.hasOwn(bundledInputExamples, id) ? bundledInputExamples[id] : undefined);
    return { id, description, input, readOnly, example, keywords, bindOperationId, revision,
        usageNotes: example ? 'Illustrative only. Replace sample identifiers, values and dates with verified workspace data.' : undefined };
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
