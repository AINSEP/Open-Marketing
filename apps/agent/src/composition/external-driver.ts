import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NativeAgentRuntime } from '@jini-ai/agent-runtime';
import { boundedJsonSchema } from '@open-marketing/contracts';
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

async function route({ request, turn }: { request: IncomingMessage; turn: Turn }) {
 const url = new URL(request.url ?? '/', 'http://127.0.0.1');
 if (request.method === 'POST' && url.pathname === '/api/delegated-tool-calls') {
  const call = await readCall({ request });
  if (call.runId !== turn.runId) return { status: 403, value: { error: 'Wrong run' } };
  turn.signal.throwIfAborted();
  const value = await turn.executeTool({ call: { id: call.toolUseId, name: call.toolId, input: call.input } });
  return { status: 200, value };
 }
 if (request.method === 'GET' && url.pathname === '/api/tools/search') {
  const query = (url.searchParams.get('q') ?? '').toLowerCase();
  const value = turn.tools.filter(tool => (tool.name + ' ' + tool.description).toLowerCase().includes(query))
   .map(tool => describe({ tool }));
  return { status: 200, value };
 }
 const id = /^\/api\/tools\/([^/]+)$/.exec(url.pathname)?.[1];
 const tool = request.method === 'GET' && id && turn.tools.find(item => item.name === decodeURIComponent(id));
 return tool ? { status: 200, value: describe({ tool }) } : { status: 404, value: { error: 'Unknown tool route' } };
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
 } catch {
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
