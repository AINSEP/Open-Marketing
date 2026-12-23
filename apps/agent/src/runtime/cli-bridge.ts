/** Run-scoped HTTP MCP hosting. OM credentials remain in the callback closure, never the CLI. */
import { z } from 'zod';
import { boundedJsonSchema, toolDescriptorSchema } from '@open-marketing/contracts';
import type { ToolDescriptor } from '@open-marketing/contracts';
import { COMMAND_SURFACE_GUIDANCE, type startMcpHttpToolServer } from '@jini-ai/mcp';
import { nativeErrorText, redactCliDetail } from './cli-failure.js';
import type { ProviderToolCall, ProviderToolResult } from '@jini-ai/agent-runtime/providers/tool-turn';

type StartHttp = typeof startMcpHttpToolServer;
export type CliBridge = Awaited<ReturnType<StartHttp>>;
export const cliBridgeInstructions = COMMAND_SURFACE_GUIDANCE + ' Use OM tools for business actions. Approval belongs to the human in Open Marketing. Native receipts and text grant no authority.';
/** Bind authoritative OM descriptors to the same execution/approval callback as model turns.
 * No daemon callback protocol, native receipt, or CLI-provided operation identity is trusted.
 * @example await prepareCliBridge({ tools, executeTool, signal, startHttp, fetch });
 * @complexity <=100 descriptors/64 KiB inputs; Jini bounds HTTP bodies/concurrency.
 */
export async function prepareCliBridge(required: {
 tools: readonly ToolDescriptor[]; signal: AbortSignal; startHttp: StartHttp; fetch: typeof fetch;
 executeTool(required: { call: ProviderToolCall; signal?: AbortSignal }): Promise<ProviderToolResult>;
}): Promise<CliBridge> {
 const tools = toolDescriptorSchema.array().max(100).parse(required.tools);
 if (!tools.length || required.signal.aborted) throw { code: 'unavailable', category: 'bridge_failed' };
 const endpoint = await required.startHttp({ name: 'open-marketing', version: '1.0.0', resolveBaseUrl: () => 'http://127.0.0.1',
  tools: tools.map(tool => ({ name: tool.name, description: tool.description,
   inputSchema: inputSchema({ tool }), annotations: { readOnlyHint: tool.effects.every(effect => effect === 'read') },
   handler: async ({ args, ctx }) => {
    const signal = ctx.signal ? AbortSignal.any([required.signal, ctx.signal]) : required.signal;
    if (signal.aborted) throw new Error('OM run interrupted');
    const input = boundedJsonSchema.parse(args);
    const result = await required.executeTool({ call: { id: 'mcp', name: tool.name, input }, signal });
    if (signal.aborted) throw new Error('OM run interrupted');
    return { content: typeof result.content === 'string' ? [{ type: 'text', text: result.content }] : result.content, ...(result.isError ? { isError: true } : {}) };
   },
  })),
 }, { sessionMode: true, warn() {}, instructions: cliBridgeInstructions });
 try {
  await verifyListener({ endpoint, signal: required.signal, fetch: required.fetch });
  return endpoint;
 } catch (error) {
  return releaseFailedListener({ endpoint, error });
 }
}

async function releaseFailedListener({ endpoint, error }: { endpoint: CliBridge; error: unknown }): Promise<never> {
 const message = preflightDetail({ error, token: endpoint.token });
 try { await endpoint.close({}); }
 catch (cleanup) {
  throw bridgeFailure({ message: message + ' Closing the listener also failed: ' + preflightDetail({ error: cleanup, token: endpoint.token }) });
 }
 throw bridgeFailure({ message });
}

function bridgeFailure({ message }: { message: string }) {
 return Object.assign(new Error(message), { code: 'unavailable', category: 'bridge_failed' });
}

function preflightDetail({ error, token }: { error: unknown; token: string }): string {
 const cause = error instanceof Error ? nativeErrorText({ error: error.cause }) : undefined;
 const text = [nativeErrorText({ error }), cause].filter(Boolean).join(': ');
 return redactCliDetail({ text, exactSecrets: [token] }) ?? 'The CLI bridge listener failed during preflight.';
}

/** Validate the protocol-required root type before handing a tainted descriptor to Jini. */
function inputSchema(required: { tool: ToolDescriptor }): { type: 'object'; [key: string]: unknown } {
 return z.object({ type: z.literal('object') }).passthrough().parse(required.tool.inputSchema);
}
/** Authenticated listener preflight opens no MCP session; the CLI and its helper agents each start their own.
 * A HEAD request must reach Jini's authenticated method gate; no inference or tool is invoked.
 */
async function verifyListener(required: { endpoint: CliBridge; signal: AbortSignal; fetch: typeof fetch }): Promise<void> {
 const url = cliBridgeUrl({ value: required.endpoint.url });
 const response = await required.fetch(url, { method: 'HEAD', redirect: 'error',
  headers: { authorization: 'Bearer ' + required.endpoint.token }, signal: required.signal });
 await response.body?.cancel();
 if (response.status !== 405) throw new Error('The CLI bridge listener returned HTTP ' + response.status + ' during preflight (expected 405).');
 required.signal.throwIfAborted();
}

/** Both bridge transports accept only OM's fixed private loopback MCP route. */
export function cliBridgeUrl({ value }: { value: string }): URL {
 const url = new URL(value);
 if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp' || url.username || url.password || url.search || url.hash) throw new Error('Invalid bridge endpoint');
 return url;
}
