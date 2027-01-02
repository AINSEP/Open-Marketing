import { META_TOOLS } from '@jini-ai/mcp';
import assert from 'node:assert/strict';
import { analyticsSurface } from './hard/analytics-evidence.mjs';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
import { dig, query, usage } from './evidence.mjs';
import { until } from './environment.mjs';

export const setting = z.object({ provider: z.string().regex(/^[a-z0-9-]+$/), model: z.string().min(1),
  protocol: z.enum(['openai', 'anthropic', 'google']), endpoint: z.url(), effort: z.string().optional(),
  pricing: z.object({ inputUsdPerMTok: z.string(), outputUsdPerMTok: z.string(), cachedInputUsdPerMTok: z.string().optional(),
    cacheWriteUsdPerMTok: z.object({ '5m': z.string().optional(), '1h': z.string().optional() }).optional() }).optional() });

function upstreamUrl({ model }) {
  const prefixes = { openai: '/v1/chat/completions', anthropic: '/v1/messages',
    google: '/v1beta/models/' + encodeURIComponent(model.model) + ':streamGenerateContent?alt=sse' };
  return model.endpoint + prefixes[model.protocol];
}

/** The embedded engine offers the app's tools under its server name. Scripts use the app's own names. */
const appTool = ({ name }) => name?.replace(/^open-marketing_/, '');

function partShape({ part }) {
  if (part.functionCall) return ['call', appTool(part.functionCall)];
  if (part.functionResponse) return ['result', appTool(part.functionResponse)];
  if (part.type === 'tool_use') return ['call', appTool(part)];
  return [part.type ?? 'text'];
}

function projectMessages({ body }) {
  return (body.messages ?? body.contents).map(({ role, tool_calls: calls, parts, content }) => ({
    role,
    tools: (calls ?? []).map(({ function: called }) => appTool(called)),
    parts: (parts ?? (Array.isArray(content) ? content : [])).map(({ ...part }) => partShape({ part })),
  }));
}

function requestDigest({ body }) {
  return createHash('sha256').update(JSON.stringify(projectMessages({ body }))).digest('hex');
}

function decodeResult({ value }) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { /* The fixture also accepts plain text responses. */ return value; }
}

function resultName({ name: offered, input }) {
  const name = appTool({ name: offered });
  return name === META_TOOLS.execute || name === META_TOOLS.executeReadonly ? input?.toolId : name;
}

function openAiResults({ messages }) {
  const calls = new Map(messages.flatMap(({ tool_calls: list }) => list ?? []).map(({ id, function: called }) => [id, called]));
  return messages.filter(({ role }) => role === 'tool').map(({ tool_call_id: callId, content }) => {
    const call = calls.get(callId);
    return { name: resultName({ name: call?.name, input: decodeResult({ value: call?.arguments }) }),
      value: decodeResult({ value: content }) };
  });
}

function anthropicResults({ messages }) {
  const blocks = messages.flatMap(({ content }) => Array.isArray(content) ? content : []);
  const calls = new Map(blocks.filter(({ type }) => type === 'tool_use').map(({ ...block }) => [block.id, block]));
  return blocks.filter(({ type }) => type === 'tool_result').map(({ tool_use_id: callId, content: raw }) => {
    const call = calls.get(callId);
    const content = Array.isArray(raw) ? raw.find(({ type }) => type === 'text')?.text : raw;
    return { name: resultName({ name: call?.name, input: call?.input }), value: decodeResult({ value: content }) };
  });
}

/** A new engine session starts with the earlier chat, in one block ahead of the message. */
const earlierChat = /^<conversation_history>\n[\s\S]*?\n<\/conversation_history>\n\n/;

/** The owner's latest message. OpenAI's format sends a tool's picture as an extra user message, which is not one. */
function activePrompt({ messages }) {
  return messages.filter(({ role }) => role === 'user')
    .map(({ content }) => ({ text: Array.isArray(content) ? content[0]?.text : content }))
    .findLast(({ text }) => !/^(?:Image output from tool `|Attached media from tool result:)/.test(text ?? ''))?.text?.replace(earlierChat, '');
}

function toolResults({ body }) {
  if (body.contents) return body.contents.flatMap(({ parts }) => parts ?? [])
    .filter(({ functionResponse }) => functionResponse).map(({ functionResponse: result }) =>
      ({ name: appTool(result), value: decodeResult({ value: result.response?.content }) }));
  const messages = body.messages ?? [];
  return messages.some(({ role }) => role === 'tool') ? openAiResults({ messages }) : anthropicResults({ messages });
}

function resolveReference({ reference, config, body }) {
  if (reference === 'analytics.components') return analyticsSurface({ values: config.values,
    snapshots: toolResults({ body }).filter(({ name }) => name === 'om_browser_look').map(({ value }) => value).filter(Boolean) });
  if (reference.startsWith('number.result.')) return numericResult({ reference, config, body });
  const lookup = { ...config.values, fixture: config.fixtureOrigin };
  if (Object.hasOwn(lookup, reference)) return lookup[reference];
  const [kind, ...path] = reference.split('.');
  if (Object.hasOwn(lookup, kind)) {
    const value = dig({ value: lookup[kind], keys: path });
    assert(value !== undefined, 'Missing model fixture reference ' + reference);
    return value;
  }
  const [target, ...keys] = path;
  if (kind === 'search') return searchHit({ body, id: path.join('.') });
  assert.equal(kind, 'result', 'Unknown model reference');
  const result = toolResults({ body }).findLast(({ name }) => name === target)?.value;
  const value = keys[0] === 'activeTabId' && target === 'om_browser_tabs'
    ? result?.tabs?.find(({ active }) => active)?.tabId : dig({ value: result, keys });
  assert(value !== undefined, 'Missing tool result reference ' + reference);
  return value;
}

function searchHit({ body, id }) {
  const hits = toolResults({ body }).findLast(({ name }) => name === META_TOOLS.search)?.value;
  assert(Array.isArray(hits) && hits.some(hit => hit.id === id), 'Missing searched tool ' + id);
  return id;
}

function numericResult({ reference, config, body }) {
  const value = resolveReference({ reference: reference.slice('number.'.length), config, body });
  assert(typeof value === 'string' && /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)), 'Expected a safe integer metric');
  return Number(value);
}

export function substitute({ value, lookup }) {
  if (Array.isArray(value)) return value.map(entry => substitute({ value: entry, lookup }));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, substitute({ value: entry, lookup })]));
  if (typeof value !== 'string') return value;
  const exact = /^\{\{([^{}]+)\}\}$/.exec(value);
  if (exact) return lookup({ key: exact[1] });
  return value.replace(/\{\{([^{}]+)\}\}/g, (_, key) => String(lookup({ key })));
}

function scriptedFrames({ turn, body, index, config }) {
  const lookup = ({ key }) => resolveReference({ reference: key, config, body });
  const exchanges = toolResults({ body });
  if (turn.after) assert(exchanges.some(({ name, value }) => name === turn.after && value !== undefined), 'Expected prior tool result ' + turn.after);
  for (const value of turn.resultIncludes ?? []) {
    const witness = substitute({ value, lookup });
    assert(exchanges.some(({ value: result }) => JSON.stringify(result)?.includes(witness)), 'Prior tool did not return ' + witness);
  }
  /** @type {Array<{ name: string, input: unknown }>} */
  const calls = turn.calls ?? [];
  const advertised = body.tools?.map(({ function: declared }) => declared.name) ?? [];
  const offered = new Map((body.tools ?? []).map(({ function: { name } }) => [appTool({ name }), name]));
  const toolCalls = calls.map(({ name, input }, position) => ({
    index: position, id: 'e2e_' + index + '_' + position, type: 'function',
    function: { name: offered.get(substitute({ value: name, lookup })) ?? name, arguments: JSON.stringify(substitute({ value: input, lookup })) },
  }));
  assert(toolCalls.every(({ function: called }) => advertised.includes(called.name)), 'Scripted tool absent from provider request');
  const frame = ({ delta, finish = null }) => JSON.stringify({ id: 'e2e-' + index, model: body.model,
    object: 'chat.completion.chunk', created: 1, choices: [{ index: 0, delta, finish_reason: finish }] });
  /** @type {string[]} */
  const texts = turn.text ?? [];
  const content = texts.map(text => frame({ delta: { content: substitute({ value: text, lookup }) } }));
  const usage = turn.unpriced ? [] : [JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })];
  return [frame({ delta: { role: 'assistant' } }), ...content, ...(toolCalls.length ? [frame({ delta: { tool_calls: toolCalls } })] : []),
    frame({ delta: {}, finish: toolCalls.length ? 'tool_calls' : 'stop' }), ...usage, '[DONE]']
    .map((data, position) => ({ data: 'data: ' + data + '\n\n', hold: position === 2 && turn.hold === true, fail: position === 2 && turn.failAfterHold === true }));
}

function streamFrames({ frames, signal, release }) {
  const encoder = new TextEncoder();
  const queue = frames.values();
  return new Response(new ReadableStream({
    async pull(controller) {
      const { done, value } = queue.next();
      if (done) { controller.close(); return; }
      if (value.hold) await release({ signal });
      if (value.fail) { controller.error(new Error('fixture-upstream-private-detail')); return; }
      signal.throwIfAborted();
      controller.enqueue(encoder.encode(value.data));
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

function secretValues({ headers, key }) {
  return [key, ...Object.entries(headers).filter(([name]) => /authorization|api-key/i.test(name))
    .map(([, value]) => value.replace(/^Bearer /, ''))].filter(value => value && value.length >= 8);
}

function sanitizeCapture({ text, secrets, fixtureOrigin, body }) {
  let clean = text.replaceAll(fixtureOrigin, '{{fixture}}');
  for (const secret of secrets) clean = clean.replaceAll(secret, '[redacted]');
  return replaceToolIdentifiers({ text: clean, body });
}

function toolIdentifiers({ value, path = [] }) {
  if (typeof value === 'string' && /^[\w.-]{8,256}$/.test(value) && /(?:Id|ref)$/i.test(path.at(-1) ?? ''))
    return [{ value, path }];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, entry]) => toolIdentifiers({ value: entry, path: [...path, key] }));
}

function replaceToolIdentifiers({ text, body }) {
  let stream = text;
  for (const [index, { value }] of toolResults({ body }).entries()) {
    for (const item of toolIdentifiers({ value })) stream = stream.replaceAll(item.value, '{{tool:' + index + ':' + item.path.join('.') + '}}');
  }
  return stream;
}

/** @param {{ text: string, body: object, fixtureOrigin: string }} required */
function replayFrame({ text, body, fixtureOrigin }) {
  const results = toolResults({ body });
  return text.replaceAll('{{fixture}}', fixtureOrigin).replace(/\{\{tool:(\d+):([^{}]+)\}\}/g, (_, index, path) => {
    const value = dig({ value: results[index]?.value, keys: path.split('.') });
    assert(typeof value === 'string', 'Replay tool result reference did not resolve');
    return value;
  });
}

// Provider argument fragments can split a URL or an identifier between SSE frames.
/** @param {{ stream: string }} required */
function normalizeArgumentDeltas({ stream }) {
  const calls = new Map();
  const frames = stream.split(/\r?\n\r?\n/).map(frame => {
    const payload = frame.startsWith('data: ') && decodeResult({ value: frame.slice(6) });
    const deltas = payload?.choices?.[0]?.delta?.tool_calls;
    for (const delta of deltas ?? []) collectArguments({ calls, delta });
    return deltas ? payload : frame;
  });
  return frames.map(frame => typeof frame === 'string' ? frame : 'data: ' + JSON.stringify(frame)).join('\n\n');
}

function collectArguments({ calls, delta }) {
  if (!delta.function || typeof delta.function.arguments !== 'string') return;
  const first = calls.get(delta.index);
  if (!first) { calls.set(delta.index, delta.function); return; }
  first.arguments += delta.function.arguments;
  delete delta.function.arguments;
}

function recordResponse({ response, input, body, config, files, digest }) {
  if (!response.ok || !response.body) return response;
  const decoder = new TextDecoder();
  const secrets = secretValues({ headers: input.headers, key: config.key });
  let capture = '';
  /** @type {Transformer<Uint8Array, Uint8Array>} */
  const recorder = {
    transform(chunk, controller) {
      capture += decoder.decode(chunk, { stream: true });
      if (capture.length > 2_097_152) throw new Error('Model capture exceeds stream limit');
      controller.enqueue(chunk);
    },
    flush() {
      const raw = capture + decoder.decode();
      const text = config.model.protocol === 'openai' ? normalizeArgumentDeltas({ stream: raw }) : raw;
      const data = sanitizeCapture({ text, secrets, fixtureOrigin: config.fixtureOrigin, body });
      appendFileSync(files.capture, JSON.stringify({ digest, stream: data }) + '\n', { mode: 0o600 });
    },
  };
  const stream = response.body.pipeThrough(new TransformStream(recorder));
  return new Response(stream, { status: response.status, headers: response.headers });
}

// The chat picker no longer offers the retired "default" level and rewrites a saved one to its first level when the dock opens,
// which landed inside a turn's state check; seed an advertised level instead.
/** The picker preselects "medium" and no longer offers "default"; any other seed is rewritten to it inside a turn. */
function seedEffort({ efforts = [] }) {
  const ids = efforts.map(({ id }) => id);
  return ids.includes('medium') ? 'medium' : ids.find(id => id !== 'default') ?? ids[0];
}

export function selectModel({ plugins, env, live, replayModel }) {
  const selection = replayModel ?? (live ? { provider: env.OM_E2E_MODEL_PROVIDER, model: env.OM_E2E_MODEL } : undefined);
  const plugin = plugins.find(({ id, provider }) => selection ? id === selection.provider : provider?.protocol === 'openai');
  const declared = plugin?.provider?.models;
  const models = declared?.length ? declared : [{ id: selection?.model ?? 'fixture-chat' }];
  const model = selection ? models.find(({ id }) => id === selection.model) : models[0];
  assert(plugin?.provider && model?.id, 'Select an installed model plugin and model using the E2E configuration');
  const { protocol, endpoint } = plugin.provider;
  const url = new URL(endpoint);
  assert(url.protocol === 'https:' && url.origin === endpoint, 'Model plugin endpoint must be a bare HTTPS origin');
  assert(!live || hasRates({ pricing: model.pricing }),
    'Live model must have input and output pricing in its installed declaration');
  return { provider: plugin.id, model: model.id, protocol, endpoint, effort: replayModel?.effort ?? seedEffort({ efforts: model.efforts }),
    ...(model.pricing ? { pricing: model.pricing } : {}) };
}

function hasRates({ pricing }) {
  return [pricing?.inputUsdPerMTok, pricing?.outputUsdPerMTok].every(rate =>
    typeof rate === 'string' && /^\d+(?:\.\d+)?$/.test(rate) && Number.isFinite(Number(rate)));
}

/** The request asking is the one still without a receipt. Another that has just ended writes its own within moments. */
async function budgetAllows({ files, config }) {
  if (!hasRates({ pricing: config.model.pricing })) return false;
  const spend = await until({ label: 'the receipt of the last model request', timeout: 2_000, check() {
    const read = usage({ db: files.db, pricing: config.model.pricing });
    return read.unpriced <= 1 && read;
  } }).catch(() => /* No cause is lost, because without a receipt the spending is unknown and the request is refused. */ undefined);
  return spend !== undefined && spend.micros + config.priorMicros < config.maxMicros;
}

/** The engine names a new chat in a request of its own, without tools. Each protocol carries the instructions elsewhere. */
function isTitle({ body }) {
  return !body.tools?.length && JSON.stringify([body.system, body.systemInstruction, body.messages?.[0]]).includes('title generator');
}

const titleText = 'Fixture title';
const titleFrames = {
  openai: [{ choices: [{ index: 0, delta: { role: 'assistant', content: titleText }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }],
  anthropic: [{ type: 'message_start', message: { id: 'title', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 100, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: titleText } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } }, { type: 'message_stop' }],
  google: [{ candidates: [{ content: { role: 'model', parts: [{ text: titleText }] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } }],
};

/** A title is no step of a turn, so no run sends, records or replays it. In a live run it would also wait for the
 * step beside it and be cut off at the end of a short turn, leaving a request without a receipt. */
function titleReply({ protocol }) {
  let stream = '';
  for (const frame of titleFrames[protocol]) stream += 'data: ' + JSON.stringify(frame) + '\n\n';
  if (protocol === 'openai') stream += 'data: [DONE]\n\n';
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

export function modelUpstream({ config, files, fault, release }) {
  // A restarted fixture server continues the script after the turns it already answered.
  let index = existsSync(files.capture) ? readFileSync(files.capture, 'utf8').split('\n').filter(Boolean).length : 0;
  let liveRunning = false;
  const endpoint = upstreamUrl({ model: config.model });
  async function live({ input, body, digest }) {
    const refused = () => fault({ message: 'Recorded usage reached the ceiling or a prior request is unpriced', budget: true, kind: 'budget' });
    if (liveRunning) throw refused();
    liveRunning = true;
    try {
      if (!await budgetAllows({ files, config })) throw refused();
      const response = await fetch(input.url, { method: 'POST', headers: input.headers, body: input.body,
        signal: input.signal, redirect: 'error' });
      return recordResponse({ response, input, body, config, files, digest });
    } finally { liveRunning = false; }
  }
  /** Turns chosen by the owner's prompt and how far that run has got, so one failed run cannot shift the next. */
  function chosen({ body, signal }) {
    const messages = body.messages ?? [];
    const prompt = activePrompt({ messages }) ?? '';
    // The app sends the typed words as one paragraph among its own notes, such as the workspace time after them.
    const paragraphs = prompt.split('\n\n');
    const key = Object.keys(config.byPrompt).find(text => paragraphs.includes(text) || prompt.endsWith(text));
    const at = messages.findLastIndex(({ role, content }) => role === 'user' && JSON.stringify(content).includes(key ?? prompt));
    const step = messages.slice(at + 1).filter(({ role }) => role === 'assistant').length;
    const turn = config.byPrompt[key]?.[step] ?? { text: ['Done.'] };
    assert(!turn.error, 'Scripted failure');
    index += 1;
    return streamFrames({ frames: scriptedFrames({ turn, body, index, config }), signal, release });
  }
  async function scripted({ body, digest, signal }) {
    if (config.byPrompt) return chosen({ body, signal });
    const turn = config.turns[index];
    const replay = config.replay?.[index];
    assert(config.replay ? replay : turn, 'Unexpected model request');
    index += 1;
    appendFileSync(files.capture, JSON.stringify({ digest, turn: index }) + '\n', { mode: 0o600 });
    if (replay) {
      assert.equal(digest, replay.digest, 'Replay request shape differs');
      return streamFrames({ frames: [{ data: replayFrame({ text: replay.stream, body, fixtureOrigin: config.fixtureOrigin }) }], signal });
    }
    if (turn.waitFor) await until({ label: 'fixture worker evidence', check: () => {
      signal.throwIfAborted();
      return query({ db: files.db, sql: turn.waitFor }).length;
    } });
    const values = JSON.parse(readFileSync(join(dirname(files.config), 'e2e-values.json'), 'utf8'));
    const prompt = activePrompt({ messages: body.messages });
    const message = typeof prompt === 'string' ? prompt.replace(/^Use these enabled add-ons when relevant: [^\n]+\. This selection grants no authority\.\n\n/, '') : '';
    assert(message.startsWith(values.prompt), 'Model request omitted the active Studio prompt');
    if (turn.promptIncludes) assert(message.includes(turn.promptIncludes), 'Model request omitted the expected page context');
    return streamFrames({ frames: scriptedFrames({ turn, body, index, config: { ...config, values } }), signal, release });
  }
  return {
    deadline({ timeoutMs }) { return { signal: AbortSignal.timeout(timeoutMs), dispose() {} }; },
    /** @param {{ url: string, body: string, headers: Record<string, string>, signal: AbortSignal }} input */
    async send(input) {
      if (input.url !== endpoint) throw fault({ message: 'Model endpoint guard refused the request' });
      if (config.liveCli) throw fault({ message: 'Live CLI unexpectedly reached the scripted model broker' });
      const body = z.object({ messages: z.array(z.json()).optional(), contents: z.array(z.json()).optional() })
        .passthrough().parse(JSON.parse(input.body));
      if (isTitle({ body })) return titleReply(config.model);
      const digest = requestDigest({ body });
      if (config.live) return live({ input, body, digest });
      try { return await scripted({ body, digest, signal: input.signal }); }
      catch { throw fault({ message: 'Scripted model request, turn or result reference did not match', kind: 'script' }); }
    },
  };
}

export async function awaitRelease({ file, signal, exists }) {
  const until = performance.now() + 45_000;
  while (performance.now() < until) {
    if (exists(file)) return;
    await pause(50, undefined, { signal });
  }
  throw new Error('Fixture stream was never released');
}
