import { installedProvider } from './model-provider.fixture.js';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { handleModelRequest } from '../src/inbound/model.js';

/** Bodies captured from OpenCode 1.19.6 on 2027-01-01 through the agent harness: one title request and two steps of a turn.
 * Long texts are kept as their length, and two tools stand for the whole list. */
type Protocol = 'anthropic' | 'openai' | 'google';
type Body = Record<string, unknown>;
type Captured = { path: string; title: Body; step: Body; followUp: Body };
const captured = JSON.parse(readFileSync(new URL('./engine-requests.fixture.json', import.meta.url), 'utf8'),
 (_key, value: unknown) => typeof value === 'string' ? value.replace(/^<(\d+) characters>$/, (_match, count: string) => 'x'.repeat(Number(count))) : value) as Record<Protocol, Captured>;
const token = 'fixture-run-token'.padEnd(64, 'x');
const frames = { anthropic: 'event: message_stop\ndata: {"type":"message_stop"}\n\n', openai: 'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
 google: 'data: {"candidates":[{"finishReason":"STOP"}]}\n\n' };
const models = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-5.2', google: 'gemini-3-pro-preview' };

/** The real broker with a recording upstream. */
async function send({ protocol, body, effort, model = models[protocol], refusedKey, requireReconnect }: { protocol: Protocol; body: Body; effort?: string; model?: string; refusedKey?: boolean; requireReconnect?(): Promise<{ ok: true; value: undefined }> }) {
 const sent: { headers: Readonly<Record<string, string>>; body: Body }[] = [];
 const traced: unknown[] = [];
 const source = installedProvider({ provider: protocol });
 const declaration = { ...source, models: [{ ...source.models[0], id: model }] };
 const response = await handleModelRequest({ clock: { now: () => 1000 }, observer: { observe() {} }, trace(input) { traced.push(input); return undefined; },
  request: { method: 'POST', path: captured[protocol].path, headers: { authorization: 'Bearer ' + token, 'x-api-key': token, 'x-goog-api-key': token, 'anthropic-beta': 'caller-chosen' }, body },
  grants: { verify: async ({ authorization }) => authorization === 'Bearer ' + token
   ? { ok: true, value: { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', runId: 'run', conversationId: 'chat', scope: { ownerId: 'owner', workspaceId: 'workspace' },
    capabilities: ['model', 'tools'], expiresAt: 10000, revoked: false, authenticationEpoch: 1000 } }
   : { ok: false, error: { code: 'forbidden', message: 'Denied', retryable: false } } },
  credentials: { resolveProviderKey: async () => ({ ok: true, value: { apiKey: 'saved-key', requireReconnect, declaration, settings: { mode: 'model', provider: protocol, model, effort, connectionId: 'c' } } }) },
  upstream: { deadline: () => ({ signal: new AbortController().signal, dispose() {} }), async send(input) {
   sent.push({ headers: input.headers, body: JSON.parse(input.body) as Body });
   if (refusedKey) return Response.json({ error: { message: 'Key rejected' } }, { status: 401 });
   return new Response(frames[protocol], { headers: { 'content-type': 'text/event-stream' } });
  } },
 });
 if (response.stream) for await (const _chunk of response.stream.chunks) { /* Drain to the end, as the engine does. */ }
 return { status: response.status, body: response.body, sent, traced };
}

const protocols = ['anthropic', 'openai', 'google'] as const;
const requests = protocols.flatMap(protocol => (['title', 'step', 'followUp'] as const).map(kind => ({ protocol, kind })));
it.each(requests)('passes the $protocol $kind request of the built-in engine to the service', async ({ protocol, kind }) => {
 const body = captured[protocol][kind];
 const result = await send({ protocol, body });
 expect(result, JSON.stringify(result.body)).toMatchObject({ status: 200 });
 const [{ body: upstream }] = result.sent;
 const content = protocol === 'google' ? ['contents', 'systemInstruction'] : ['messages', 'model'];
 for (const key of content) expect(upstream[key]).toEqual(body[key]);
 expect(upstream.system).toEqual(body.system);
 // A title is no step of the turn, so the run keeps its failure apart.
 expect(result.traced).toEqual([{ runId: 'run', title: kind === 'title' }]);
});

it('keeps the output limit chats had before, in the field each model accepts', async () => {
 const anthropic = await send({ protocol: 'anthropic', body: captured.anthropic.step });
 expect(anthropic.sent[0].body.max_tokens).toBe(16384);
 const google = await send({ protocol: 'google', body: captured.google.step });
 expect(google.sent[0].body.generationConfig).toMatchObject({ maxOutputTokens: 16384, topK: 64, topP: 0.95 });
 // GPT-5 and o-series models refuse max_tokens; other OpenAI-compatible models know only that.
 const gpt5 = await send({ protocol: 'openai', body: captured.openai.step });
 expect(gpt5.sent[0].body).toMatchObject({ max_completion_tokens: 16384 }); expect(gpt5.sent[0].body).not.toHaveProperty('max_tokens');
 const other = await send({ protocol: 'openai', model: 'custom-chat', body: { ...captured.openai.step, model: 'custom-chat' } });
 expect(other.sent[0].body).toMatchObject({ max_tokens: 16384 }); expect(other.sent[0].body).not.toHaveProperty('max_completion_tokens');
});

it("sends the effort the person chose instead of the engine's own default", async () => {
 const body = captured.openai.step;
 expect(body.reasoning_effort).toBe('medium');
 expect((await send({ protocol: 'openai', body, effort: 'high' })).sent[0].body.reasoning_effort).toBe('high');
 expect((await send({ protocol: 'openai', body })).sent[0].body).not.toHaveProperty('reasoning_effort');
 expect((await send({ protocol: 'anthropic', body: captured.anthropic.step, effort: 'high' })).sent[0].body)
  .toMatchObject({ output_config: { effort: 'high' }, thinking: { type: 'adaptive' } });
});

it('turns on only the beta that a changed chat needs, never one the caller names', async () => {
 const bound = await send({ protocol: 'anthropic', body: captured.anthropic.step });
 expect(bound.sent[0].headers['anthropic-beta']).toBe('thinking-binding-controls-2026-08-01');
 const plain = await send({ protocol: 'anthropic', body: { ...captured.anthropic.step, thinking: undefined } });
 expect(plain.sent[0].headers).not.toHaveProperty('anthropic-beta');
});

it('still refuses what neither chat path sends, and keeps every size bounded', async () => {
 const { anthropic, openai, google } = { anthropic: captured.anthropic.step, openai: captured.openai.step, google: captured.google.step };
 const tool = (anthropic.tools as Body[])[0];
 const refused: [Protocol, Body][] = [
  ['anthropic', { ...anthropic, max_tokens: 32001 }], ['anthropic', { ...anthropic, metadata: {} }], ['anthropic', { ...anthropic, mcp_servers: [] }],
  ['anthropic', { ...anthropic, system: [{ type: 'image' }] }], ['anthropic', { ...anthropic, system: [{ type: 'text', text: 'x'.repeat(131073) }] }],
  ['anthropic', { ...anthropic, tools: Array(513).fill(tool) }], ['anthropic', { ...anthropic, tools: [{ ...tool, description: 'x'.repeat(32769) }] }],
  ['anthropic', { ...anthropic, tools: [{ type: 'web_search_20250305', name: 'web_search' }] }], ['anthropic', { ...anthropic, tools: [{ ...tool, cache_control: { type: 'forever' } }] }],
  ['anthropic', { ...anthropic, thinking: { type: 'adaptive', budget_tokens: 9 } }], ['anthropic', { ...anthropic, temperature: 9 }],
  ['openai', { ...openai, stream_options: undefined }], ['openai', { ...openai, max_completion_tokens: 5 }], ['openai', { ...openai, tool_choice: { type: 'function' } }], ['openai', { ...openai, store: true }],
  ['google', { ...google, cachedContent: 'x' }], ['google', { ...google, toolConfig: { functionCallingConfig: { mode: 'ANY' } } }], ['google', { ...google, tools: [{ googleSearch: {} }] }],
 ];
 for (const [protocol, body] of refused) expect(await send({ protocol, body })).toMatchObject({ status: 400, sent: [] });
});

it.each(protocols)('lets the step, not the title beside it, say that the %s key was rejected', async protocol => {
 const requireReconnect = vi.fn(async () => ({ ok: true as const, value: undefined }));
 // Marked by the title, the key would be refused to the step before the service could answer it.
 expect((await send({ protocol, body: captured[protocol].title, refusedKey: true, requireReconnect })).status).toBe(401);
 expect(requireReconnect).not.toHaveBeenCalled();
 expect((await send({ protocol, body: captured[protocol].step, refusedKey: true, requireReconnect })).status).toBe(401);
 expect(requireReconnect).toHaveBeenCalledOnce();
});
