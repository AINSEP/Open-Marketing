/** The one route from the embedded engine to the model broker.
 * The engine repeats a failed request for about a minute, paying again and repeating text already shown.
 * Here the first failed step ends the turn with the service's own words, as the direct model path does.
 * JINI gap: a harness option to stop on the first provider error and to report the stop reason replaces this. */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';

type Gate = { target: string; path: string; fetch: typeof fetch; signal: AbortSignal; failed(required: { error: Error }): void };
type Step = { tools: boolean; cut: boolean };
export interface ModelGate { baseUrl: string;
 /** Whether the engine has asked the model anything. */
 used(): boolean; outputLimitReached(): boolean; close(): Promise<void> }

const hopHeaders: ReadonlySet<string> = new Set(['host', 'connection', 'content-length', 'accept-encoding', 'transfer-encoding']);
const refusalSchema = z.object({ error: z.object({ message: z.string(), vendorMessage: z.string().optional() }) });
/** Inside a JSON string these quotes would be escaped, so reply text cannot match. */
const outputLimit = /"(?:stop_reason|finish_reason|finishReason)"\s*:\s*"(?:max_tokens|length|MAX_TOKENS)"/u;
const markerLength = 64;
/** The engine shows text a few milliseconds after it gets it. Ending the turn sooner than that would lose the last words. */
const lastWordsMs = 500;

/** @example const gate = await startModelGate({ target, fetch, signal, failed }); */
export async function startModelGate(required: Omit<Gate, 'path'>): Promise<ModelGate> {
 const gate = { ...required, path: '/' + randomUUID() };
 let last: Step = { tools: true, cut: false };
 let used = false;
 const server = createServer((request, response) => {
  used = true;
  void relay({ gate, request, response }).then(step => { if (step?.tools) last = step; });
 });
 server.listen(0, '127.0.0.1');
 await once(server, 'listening');
 const { port } = server.address() as AddressInfo;
 return { baseUrl: 'http://127.0.0.1:' + port + gate.path, used: () => used, outputLimitReached: () => last.cut,
  async close() {
   const closed = once(server, 'close');
   server.close();
   server.closeAllConnections();
   await closed;
  } };
}

type Exchange = { gate: Gate; request: IncomingMessage; response: ServerResponse };

/** Titles and summaries carry no tools. The engine copes without them, so only a step of the turn can end it. */
async function relay({ gate, request, response }: Exchange): Promise<Step | undefined> {
 if (!request.url?.startsWith(gate.path + '/')) { response.writeHead(404).end(); return; }
 const left = new AbortController();
 response.once('close', () => left.abort());
 const signal = AbortSignal.any([gate.signal, left.signal]);
 let tools = true;
 try {
  const body = await readBody({ request });
  tools = hasTools({ body });
  return { tools, cut: await forward({ gate, request, response, body, signal }) };
 } catch (error) {
  // Report before closing: the engine must see the turn end, not a connection it would try again.
  if (response.headersSent) await wait(lastWordsMs, undefined, { signal }).catch(() => { /* Safe to ignore because the turn was stopped, which the check below sees. */ });
  if (tools && !signal.aborted) reportFailure({ gate, error });
  response.destroy();
 }
}

function reportFailure({ gate, error }: { gate: Gate; error: unknown }): void {
 gate.failed({ error: error instanceof Error ? error : new Error('The model request failed.') });
}

async function readBody({ request }: Pick<Exchange, 'request'>): Promise<Buffer> {
 const chunks: Buffer[] = [];
 for await (const chunk of request) chunks.push(chunk as Buffer);
 return Buffer.concat(chunks);
}

function hasTools({ body }: { body: Buffer }): boolean {
 return Boolean(z.object({ tools: z.array(z.unknown()).min(1) }).safeParse(JSON.parse(body.toString('utf8'))).success);
}

async function forward({ gate, request, response, body, signal }: Exchange & { body: Buffer; signal: AbortSignal }): Promise<boolean> {
 const headers = Object.entries(request.headers).flatMap(([name, value]) => typeof value === 'string' && !hopHeaders.has(name) ? [[name, value] as [string, string]] : []);
 const reply = await gate.fetch(gate.target + request.url!.slice(gate.path.length), { method: 'POST', redirect: 'error', body: new Uint8Array(body), signal, headers });
 if (!reply.ok || !reply.body) throw new Error(await refusal({ reply }));
 response.writeHead(reply.status, { 'content-type': reply.headers.get('content-type') ?? 'text/event-stream' });
 return stream({ source: reply.body, response, signal });
}

async function refusal({ reply }: { reply: Response }): Promise<string> {
 const parsed = refusalSchema.safeParse(await reply.json().catch(() => /* No cause is lost, because the message below gives the HTTP status instead. */ undefined));
 return parsed.data?.error.vendorMessage ?? parsed.data?.error.message ?? 'The model request was refused with HTTP ' + reply.status + '.';
}

/** @returns Whether the model stopped at its own output limit. */
async function stream({ source, response, signal }: { source: ReadableStream<Uint8Array>; response: ServerResponse; signal: AbortSignal }): Promise<boolean> {
 const decoder = new TextDecoder();
 let tail = '';
 let cut = false;
 // Once only the body is kept, a garbage collection can cut fetch's own link to the signal, and a cancelled request would stay open.
 for await (const chunk of source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), { signal })) {
  tail += decoder.decode(chunk, { stream: true });
  cut ||= outputLimit.test(tail);
  tail = tail.slice(-markerLength);
  if (!response.write(chunk)) await once(response, 'drain', { signal });
 }
 response.end();
 return cut;
}
