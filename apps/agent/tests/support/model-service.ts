/** A scripted model service on loopback, in the place of the server's model broker. It speaks the three wire protocols
 * and lets in only the run token, as the broker does. The server's tests run the engine against the real broker. */
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type WireProtocol = 'anthropic' | 'openai' | 'google';
type Call = { name: string; input: Record<string, unknown> };
/** `also` is a second call in the same reply, scripted for Anthropic only. */
export type ScriptedReply = { text?: string; call?: Call; also?: Call; cut?: boolean;
 status?: number; error?: string; hold?: boolean; breakOff?: boolean };
type Frame = Record<string, unknown>;
export type ModelRequest = { url: string; headers: Record<string, string | undefined>; body: Record<string, unknown>; tools: string[]; text: string };

const usage = { in: 10, out: 5 };
let calls = 0;
const sse = ({ frames }: { frames: Frame[] }) => frames.map(data => (data.type ? 'event: ' + String(data.type) + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n').join('');

function anthropicReply({ text, call, also, cut }: ScriptedReply): string {
 const block = ({ index, start, delta }: { index: number; start: Frame; delta: Frame }) => [{ type: 'content_block_start', index, content_block: start },
  { type: 'content_block_delta', index, delta }, { type: 'content_block_stop', index }];
 const frames: Frame[] = [{ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.in, output_tokens: 1 } } }];
 if (text) frames.push(...block({ index: 0, start: { type: 'text', text: '' }, delta: { type: 'text_delta', text } }));
 const tools = [call, also].filter(item => item !== undefined);
 tools.forEach(({ name, input }, position) => frames.push(...block({ index: position + (text ? 1 : 0), start: { type: 'tool_use', id: 'toolu_' + ++calls, name, input: {} }, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })));
 const stop_reason = cut ? 'max_tokens' : call ? 'tool_use' : 'end_turn';
 return sse({ frames: [...frames, { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: usage.out } }, { type: 'message_stop' }] });
}

function openaiReply({ text, call, cut }: ScriptedReply): string {
 const chunk = ({ delta, finish = null }: { delta: Frame; finish?: string | null }) => ({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] });
 const frames: Frame[] = [];
 if (text) frames.push(chunk({ delta: { role: 'assistant', content: text } }));
 if (call) frames.push(chunk({ delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + ++calls, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }] } }));
 frames.push(chunk({ delta: {}, finish: cut ? 'length' : call ? 'tool_calls' : 'stop' }),
  { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: usage.in, completion_tokens: usage.out, total_tokens: 15 } });
 return sse({ frames }) + 'data: [DONE]\n\n';
}

function googleReply({ text, call, cut }: ScriptedReply): string {
 const parts = [...(text ? [{ text }] : []), ...(call ? [{ functionCall: { name: call.name, args: call.input } }] : [])];
 return sse({ frames: [{ candidates: [{ content: { role: 'model', parts }, finishReason: cut ? 'MAX_TOKENS' : 'STOP', index: 0 }],
  usageMetadata: { promptTokenCount: usage.in, candidatesTokenCount: usage.out, totalTokenCount: 15 } }] });
}

const wires = {
 anthropic: { header: 'x-api-key', model: 'claude-sonnet-5-5', path: '/v1/messages', reply: anthropicReply },
 openai: { header: 'authorization', model: 'gpt-5.2', path: '/chat/completions', reply: openaiReply },
 google: { header: 'x-goog-api-key', model: 'gemini-3-pro-preview', path: '/v1beta/models/gemini-3-pro-preview:streamGenerateContent?alt=sse', reply: googleReply },
};

function toolNames({ body }: { body: Record<string, unknown> }): string[] {
 const listed = (body.tools ?? []) as { name?: string; function?: { name: string }; functionDeclarations?: { name: string }[] }[];
 return listed.flatMap(tool => tool.functionDeclarations?.map(({ name }) => name) ?? [tool.function?.name ?? tool.name ?? '']);
}

/** @param required.script Answers to the steps of a turn, in order; the last one repeats. Requests without tools (titles) get a fixed answer. */
export async function startModelService({ protocol, token, script }: { protocol: WireProtocol; token: string; script: ScriptedReply[] }) {
 const wire = wires[protocol];
 const steps: ModelRequest[] = []; const titles: ModelRequest[] = [];
 let dropped = 0;
 const prefix = '/api/agent/v1/model/fixture-service';
 function answer({ reply, response }: { reply: ScriptedReply; response: ServerResponse }): void {
  if (reply.status) { response.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false,
   error: { code: 'unavailable', message: 'Model broker request unavailable', retryable: false, vendorMessage: reply.error } })); return; }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const text = wire.reply(reply);
  if (!reply.hold && !reply.breakOff) { response.end(text); return; }
  // A broken-off reply ends the moment its text is out. A held one never gets that far.
  const sent = reply.breakOff ? text.indexOf(JSON.stringify(reply.text)) : 0;
  response.write(text.slice(0, text.indexOf('\n\n', sent) + 2), () => { if (reply.breakOff) response.destroy(); });
 }
 const server = createServer((request, response) => { void (async () => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  const tools = toolNames({ body });
  const seen = { url: request.url!.slice(prefix.length), headers: request.headers as Record<string, string | undefined>, body, tools, text: JSON.stringify(body) };
  response.once('close', () => { if (!response.writableFinished) dropped++; });
  if (seen.headers[wire.header]?.replace('Bearer ', '') !== token) { answer({ reply: { status: 403, error: 'Model run authority unavailable' }, response }); return; }
  if (!tools.length) { titles.push(seen); answer({ reply: { text: 'A title' }, response }); return; }
  steps.push(seen);
  answer({ reply: script[Math.min(steps.length, script.length) - 1], response });
 })(); });
 server.listen(0, '127.0.0.1');
 await once(server, 'listening');
 return { ...wire, steps, titles, dropped: () => dropped, brokerBaseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/agent/v1/model',
  async close() { server.closeAllConnections(); server.close(); await once(server, 'close'); } };
}
