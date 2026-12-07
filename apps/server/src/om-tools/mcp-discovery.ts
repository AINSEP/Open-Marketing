import { buildToolIndex, handleToolCall, toolsToList, TOOL_CATALOG_TOOLS, type McpToolContext } from '@jini-ai/mcp';
import { boundedJsonSchema, idSchema, parseBoundary, toolCallSchema, type CallContext, type Outcome, type ToolDescriptor } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import { toolInputSchema } from '../om-tool-schema.js';
import type { OmTools } from '../om-tool-types.js';

const catalogTools = TOOL_CATALOG_TOOLS.map(tool => ({ ...tool,
    description: tool.description.replace('Legacy fallback: use execute_readonly_delegated_tool only when readOnly is true. ', '')
        .replaceAll('execute_delegated_tool', 'execute_tool'),
}));
const executeTool: ToolDescriptor = { name: 'execute_tool',
    description: 'Pass { name, operationId, input } using the discovered tool name and its exact input. Keep the outer operationId stable across retries. For federated mcp_ tools, use input { operationId, arguments } with a stable nested invocation ID. Paused deployment, spending, posting, sending and deleting may wait for an exact owner card. Completion returns the actual output.',
    effects: ['write'], inputSchema: toolInputSchema({ schema: toolCallSchema }) };

/** The first turn advertises catalog entry points, never discovered tool schemas. */
export const discoveryTools: readonly ToolDescriptor[] = [
    ...toolsToList({ tools: catalogTools }).map(tool => ({ name: tool.name, description: tool.description ?? '',
        effects: ['read' as const], inputSchema: tool.inputSchema as ToolDescriptor['inputSchema'] })),
    executeTool,
];

type Request = { tools: OmTools; context: CallContext; name: string; input: Record<string, unknown>; signal?: AbortSignal };
const catalogOrigin = 'http://om-catalog.invalid';
const searchSchema = z.object({ q: z.string().trim().min(1).max(1024), limit: z.coerce.number().int().min(1).max(25).default(10) });
const catalogOutput = z.object({ value: boundedJsonSchema });
const searchMiss = z.object({ structuredContent: z.strictObject({
    matched: z.literal(false), nearest: z.array(z.strictObject({ id: idSchema })).max(3), hint: z.string().min(1).max(512),
}) });

/** Jini 0.7.7 calls fixed daemon routes. Bind only those routes in memory with the verified OM
 * caller. Replace this seam when Jini supports injected catalog callbacks and gateway text. */
async function catalogReply(input: Request & { url: URL }): Promise<Outcome<unknown>> {
    const { url, tools, context } = input;
    if (input.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Catalog request cancelled' });
    if (url.origin !== catalogOrigin) return localFailure({ code: 'forbidden', message: 'Unknown catalog origin' });
    if (url.pathname === '/api/tools/search') {
        const parsed = parseBoundary({ schema: searchSchema, input: Object.fromEntries(url.searchParams) });
        if (!parsed.ok) return parsed;
        const result = await tools.search({ context, query: parsed.value.q, limit: parsed.value.limit });
        return result.ok ? { ok: true, value: { hits: result.value.map(hit => ({ ...hit, name: hit.id,
            description: hit.description.slice(0, 512) })) } } : result;
    }
    const prefix = '/api/tools/';
    if (!url.pathname.startsWith(prefix)) return localFailure({ code: 'not_implemented', message: 'Unknown catalog route' });
    const parsed = parseBoundary({ schema: idSchema, input: decodeURIComponent(url.pathname.slice(prefix.length)) });
    if (!parsed.ok) return parsed;
    const result = await tools.describe({ context, name: parsed.value });
    return result.ok ? { ok: true, value: { ...result.value, id: result.value.name, readOnly: result.value.effects.every(effect => effect === 'read') } } : result;
}

function withOmGateway({ name, value }: { name: string; value: unknown }): unknown {
    // Jini sends the same no-match guidance in MCP text and structured content. OM's
    // gateway owns its outcome envelope, so keep the validated signal without nesting MCP frames.
    if (name === 'search_tools') return searchMiss.safeParse(value).data?.structuredContent ?? value;
    if (name !== 'describe_tool' || !value || typeof value !== 'object') return value;
    return { ...value, callAs: 'gateway', call: 'Use execute_tool with { name: id, operationId, input } matching inputSchema. The selected tool’s server policy applies.' };
}

/** Invoke Jini's definitions, schema validation and result handlers. Keep OM's typed outcome wire. */
export async function callCatalogTool(input: Request): Promise<Outcome<unknown>> {
    const tool = catalogTools.find(candidate => candidate.name === input.name);
    if (!tool) return localFailure({ code: 'not_implemented', message: 'Unknown catalog tool' });
    let denied: Extract<Outcome<unknown>, { ok: false }> | undefined;
    const ctx: McpToolContext = { baseUrl: catalogOrigin, signal: input.signal, fetchImpl: async resource => {
        const result = await catalogReply({ ...input, url: new URL(String(resource)) });
        if (result.ok) return Response.json(result.value);
        denied = result;
        return Response.json({}, { status: 400 });
    } };
    const tools = buildToolIndex({ tools: [{ ...tool, handler: async args => ({ value: withOmGateway({ name: tool.name, value: await tool.handler(args) }) }) }] });
    const result = await handleToolCall({ name: input.name, tools, ctx }, { rawArgs: input.input });
    if (denied) return denied;
    const content = result.content[0];
    if (result.isError || content?.type !== 'text') return localFailure({ code: 'invalid_input', message: 'Invalid catalog arguments' });
    const parsed = parseBoundary({ schema: catalogOutput, input: JSON.parse(content.text) });
    return parsed.ok ? { ok: true, value: parsed.value.value } : parsed;
}
