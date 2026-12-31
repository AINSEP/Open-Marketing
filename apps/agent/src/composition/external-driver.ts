import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NativeAgentRuntime } from '@jini-ai/agent-runtime';
import { META_TOOLS } from '@jini-ai/mcp';
import { boundedJsonSchema, toolFailureDetails } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ExternalDriverTurn as Turn } from '../runtime/model.js';
type Driver = NonNullable<NativeAgentRuntime['externalDriver']>;
type Tool = Turn['tools'][number];

const callSchema = z.strictObject({
 runId: z.string(), toolUseId: z.uuid(), toolId: z.string().min(1).max(128),
 input: z.record(z.string(), boundedJsonSchema),
});
const maxBodyBytes = 1_048_576;

async function readCall({ request }: { request: IncomingMessage }) {
 let size = 0;
 const chunks: Buffer[] = [];
 for await (const chunk of request) {
  size += chunk.length;
  if (size > maxBodyBytes) throw new Error('Delegated call is too large');
  chunks.push(chunk as Buffer);
 }
 return callSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

function describe({ tool }: { tool: Tool }) {
 return { id: tool.name, description: tool.description, inputSchema: tool.inputSchema };
}

/** Use the same authenticated catalog and result paging as a regular model turn. */
async function discover({ turn, name, input }: {
 turn: Turn; name: string; input: Record<string, unknown>;
}) {
 turn.signal.throwIfAborted();
 const result = await turn.executeTool({ call: { id: randomUUID(), name, input } });
 const value = typeof result.content === 'string' ? JSON.parse(result.content) as unknown : result.content;
 return { status: discoveryStatus({ isError: result.isError, value }), value };
}

function discoveryStatus({ isError, value }: { isError?: boolean; value: unknown }) {
 if (!isError) return 200;
 // Only the scoped catalog miss is a 404. Invalid discovery arguments still get a 400.
 const error = z.object({ message: z.literal(toolFailureDetails.tool_not_found) });
 return error.safeParse(value).success ? 404 : 400;
}

async function catalogRoute({ url, turn }: { url: URL; turn: Turn }) {
 if (url.pathname === '/api/tools/search') {
  const query = url.searchParams.get('q') ?? '';
  const limit = url.searchParams.get('limit');
  return discover({ turn, name: META_TOOLS.search, input: limit === null ? { query } : { query, limit: Number(limit) } });
 }
 const match = /^\/api\/tools\/([^/]+)$/.exec(url.pathname);
 // Startup needs the gateway schemas from tools/list. The catalog describes their targets.
 if (match) {
  const id = decodeURIComponent(match[1]);
  const tool = turn.tools.find(item => item.name === id);
  return tool ? { status: 200, value: describe({ tool }) } : discover({ turn, name: META_TOOLS.describe, input: { id } });
 }
 return { status: 404, value: { error: 'Unknown tool route' } };
}

async function route({ request, turn }: { request: IncomingMessage; turn: Turn }) {
 const url = new URL(request.url ?? '/', 'http://127.0.0.1');
 if (request.method === 'GET') return catalogRoute({ url, turn });
 if (request.method === 'POST' && url.pathname === '/api/delegated-tool-calls') {
  const call = await readCall({ request });
  if (call.runId !== turn.runId) return { status: 403, value: { error: 'Wrong run' } };
  turn.signal.throwIfAborted();
  const value = await turn.executeTool({ call: { id: call.toolUseId, name: call.toolId, input: call.input } });
  return { status: 200, value };
 }
 return { status: 404, value: { error: 'Unknown tool route' } };
}

async function respond({ request, response, turn, credential }: {
 request: IncomingMessage; response: ServerResponse; turn: Turn; credential: string;
}) {
 try {
  const supplied = Buffer.from(request.headers.authorization ?? '');
  const expected = Buffer.from('Bearer ' + credential);
  const authorized = supplied.length === expected.length && timingSafeEqual(supplied, expected) && !request.headers.origin;
  const result = authorized
   ? await route({ request, turn }) : { status: 403, value: { error: 'Forbidden' } };
  response.writeHead(result.status, { 'content-type': 'application/json' }).end(JSON.stringify(result.value));
 } catch { /* The HTTP error is sufficient for the caller and callback data may contain secrets. */
  if (!response.destroyed) response.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"Delegated callback failed"}');
 }
}

/** Bind Jini's delegated callback to the existing OM tool execution and cancellation owner. */
export function createExternalDriverTurn({ driver }: { driver: Driver }): (turn: Turn) => Promise<void> {
 return async turn => {
  turn.signal.throwIfAborted();
  const credential = randomBytes(32).toString('hex');
  const server = createServer({ requestTimeout: 15_000 }, (request, response) => {
   const disconnected = new AbortController();
   response.once('close', () => disconnected.abort());
   const signal = AbortSignal.any([turn.signal, disconnected.signal]);
   const callback = { ...turn, signal, executeTool: (input: Parameters<Turn['executeTool']>[0]) =>
    turn.executeTool({ ...input, signal }) };
   void respond({ request, response, turn: callback, credential });
  });
  try {
   server.listen(0, '127.0.0.1');
   await once(server, 'listening');
   const { port } = server.address() as AddressInfo;
   const { runId } = turn;
   const outcome = await driver.run({
    runId, signal: turn.signal, system: turn.system, prompt: turn.prompt,
    bridge: {
     daemonUrl: 'http://127.0.0.1:' + port,
     credential: ({ runId: requested }) => {
      if (requested !== runId) throw new Error('Wrong callback run');
      return credential;
     },
     startupToolIds: ({ runId: requested }) => requested === runId ? turn.tools.map(tool => tool.name) : [],
    },
    onText: async text => { turn.signal.throwIfAborted(); turn.onText({ text }); },
   });
   if (outcome !== 'completed') throw new Error('External driver did not complete');
  } finally {
   server.close();
   server.closeAllConnections();
  }
 };
}
