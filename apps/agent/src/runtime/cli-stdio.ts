import { createMcpToolServer } from '@jini-ai/mcp';
import { connectMcpHttpSession, createFetchMcpHttpExchange, defaultFederationMessages, type McpSessionPort } from '@jini-ai/mcp/federation';
import { readFetchResponseText } from '@jini-ai/platform/fetch-with-timeout';
import { boundedJsonSchema, toolDescriptorSchema } from '@open-marketing/contracts';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import { cliBridgeInstructions, cliBridgeUrl } from './cli-bridge.js';
import { readCliStdioEnvironment } from './cli-stdio-registration.js';

const maxFrameBytes = 4 * 1024 * 1024;
const identity = { name: 'open-marketing', version: '1.0.0' };

const relayedTool = toolDescriptorSchema.pick({ name: true, description: true }).extend({
 inputSchema: boundedJsonSchema.pipe(z.object({ type: z.literal('object') }).catchall(z.json())),
 annotations: z.object({ readOnlyHint: z.boolean().optional() }).optional(),
});
const relayedResult = z.object({ content: z.array(z.json()).max(128), isError: z.boolean().optional() });

async function relayedTools({ session }: { session: McpSessionPort }): Promise<Parameters<typeof createMcpToolServer>[0]['tools']> {
 const tools = relayedTool.array().min(1).max(100).parse(await session.listTools());
 return tools.map(tool => ({ ...tool, async handler({ args, ctx }) {
  const input = boundedJsonSchema.pipe(z.record(z.string(), z.json())).parse(args);
  return relayedResult.parse(await session.callTool({ name: tool.name, arguments: input }, { signal: ctx.signal }));
 } }));
}

/** Serve one native MCP client using Jini on both sides. Foreign profile entries exit inertly.
 * The same authenticated run listener owns tool execution, approvals, cancellation and teardown.
 */
export async function serveCliStdio(required: { profile: string; env: NodeJS.ProcessEnv; fetch: typeof fetch; stdin: Readable; stdout: Writable }): Promise<void> {
 const env = readCliStdioEnvironment(required);
 if (!env) return;
 const url = cliBridgeUrl({ value: env.url }).href;
 const exchange = createFetchMcpHttpExchange({ fetch: required.fetch }, { readResponseText: readFetchResponseText, maxResponseBytes: maxFrameBytes, strictUtf8: true });
 const session = await connectMcpHttpSession({ exchange, spec: { url, headers: {} }, bearerToken: () => env.token,
  requestTimeoutMs: 300_000, messages: defaultFederationMessages, clientInfo: identity });
 try {
  const tools = await relayedTools({ session });
  await createMcpToolServer({ ...identity, tools, resolveBaseUrl: () => url }, { stdin: required.stdin, stdout: required.stdout,
   maxFrameBytes, instructions: cliBridgeInstructions }).run({});
 } finally { await session.close({}); }
}
