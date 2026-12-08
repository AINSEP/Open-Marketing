import { buildToolIndex, createToolCatalogTools, handleToolCall, toolsToList, type McpToolContext } from '@jini-ai/mcp';
import { boundedJsonSchema, idSchema, parseBoundary, toolCallSchema, type CallContext, type Outcome, type ToolDescriptor } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import { toolInputSchema } from '../om-tool-schema.js';
import type { OmTools } from '../om-tool-types.js';

const catalogOptions = {
    executeInstruction: () => 'Use execute_tool with { name: id, operationId, input } matching inputSchema. The selected tool’s server policy applies.',
};
const executeTool: ToolDescriptor = { name: 'execute_tool',
    description: 'Pass { name, operationId, input } using the discovered tool name and its exact input. Keep the outer operationId stable across retries. For federated mcp_ tools, use input { operationId, arguments } with a stable nested invocation ID. Paused deployment, spending, posting, sending and deleting may wait for an exact owner card. Completion returns the actual output.',
    effects: ['write'], inputSchema: toolInputSchema({ schema: toolCallSchema }) };

/** The first turn advertises catalog entry points, never discovered tool schemas. */
export const discoveryTools: readonly ToolDescriptor[] = [
    ...toolsToList({ tools: createToolCatalogTools({ search: () => null, describe: () => null }, catalogOptions) })
        .map(tool => ({ name: tool.name, description: tool.description ?? '', effects: ['read' as const], inputSchema: tool.inputSchema as ToolDescriptor['inputSchema'] })),
    executeTool,
];

type Request = { tools: OmTools; context: CallContext; name: string; input: Record<string, unknown>; signal?: AbortSignal };
type HitEffects = ReadonlyMap<string, ToolDescriptor['effects']>;
const searchQuery = z.string().trim().min(1).max(1024);
const catalogOutput = z.object({ value: boundedJsonSchema });
const searchHits = z.array(z.looseObject({ id: idSchema })).max(25);
const searchMiss = z.object({ structuredContent: z.strictObject({
    matched: z.literal(false), nearest: z.array(z.strictObject({ id: idSchema })).max(3), hint: z.string().min(1).max(512),
}) });
const catalogContext: McpToolContext = { baseUrl: '', async fetchImpl() { throw new Error('Catalog callbacks do not use HTTP'); } };

/** Bind Jini to the already-authorized catalog. Remember OM effects only for this request. */
function callerCatalog({ tools, context }: Request) {
    let rejected: Extract<Outcome<never>, { ok: false }> | undefined;
    const effects = new Map<string, ToolDescriptor['effects']>();
    function read<T>(result: Outcome<T>): T | null {
        if (result.ok) return result.value;
        rejected = result;
        return null;
    }
    const bound = createToolCatalogTools({
        async search({ query }, options) {
            const valid = read(parseBoundary({ schema: searchQuery, input: query }));
            if (valid === null) return null;
            const hits = read(await tools.search({ context, query: valid, limit: options?.limit ?? 10 }));
            return hits?.map(hit => {
                effects.set(hit.id, hit.effects);
                return { ...hit, description: hit.description.slice(0, 512) };
            });
        },
        async describe({ id }) {
            const name = read(parseBoundary({ schema: idSchema, input: id }));
            if (name === null) return null;
            const tool = read(await tools.describe({ context, name }));
            return tool && { ...tool, id: tool.name, readOnly: tool.effects.every(effect => effect === 'read') };
        },
    }, catalogOptions);
    return { bound, effects, failure: () => rejected };
}

/** Keep Jini's miss signal and ranked order, with OM's existing name/effect fields on matches. */
function searchValue({ value, effects }: { value: unknown; effects: HitEffects }): unknown {
    const miss = searchMiss.safeParse(value);
    if (miss.success) return miss.data.structuredContent;
    const hits = searchHits.parse(value);
    return hits.map(hit => ({ ...hit, name: hit.id, effects: effects.get(hit.id) ?? [] }));
}

/** Invoke Jini's definitions, validation and guidance without changing OM's outcome envelope. */
export async function callCatalogTool(input: Request): Promise<Outcome<unknown>> {
    if (input.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Catalog request cancelled' });
    const catalog = callerCatalog(input);
    const tool = catalog.bound.find(candidate => candidate.name === input.name);
    if (!tool) return localFailure({ code: 'not_implemented', message: 'Unknown catalog tool' });
    const tools = buildToolIndex({ tools: [{ ...tool, async handler(args) {
        const value = await tool.handler(args);
        return { value: tool.name === 'search_tools' ? searchValue({ value, effects: catalog.effects }) : value };
    } }] });
    const result = await handleToolCall({ name: input.name, tools, ctx: { ...catalogContext, signal: input.signal } }, { rawArgs: input.input });
    const denied = catalog.failure();
    if (denied) return denied;
    const content = result.content[0];
    if (result.isError || content?.type !== 'text') return localFailure({ code: 'invalid_input', message: 'Invalid catalog arguments' });
    const parsed = parseBoundary({ schema: catalogOutput, input: JSON.parse(content.text) });
    return parsed.ok ? { ok: true, value: parsed.value.value } : parsed;
}
