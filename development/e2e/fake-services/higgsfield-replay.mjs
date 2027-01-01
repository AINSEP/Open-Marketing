// Demo/e2e only: record one real Higgsfield image generation, then replay it without the account.
// server.mjs installs these only from DEMO_HIGGSFIELD_RECORD / DEMO_HIGGSFIELD_REPLAY in the fixture lane;
// product code never reads them. Replay keeps the same OM path: priced card, approval, job polling, Media import.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostedMcp, installHiggsfieldOAuthFixture } from './higgsfield.mjs';

const imageToken = '{{replay-image}}';
const replayHost = 'https://higgsfield-replay.fixture.example.test/';
const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** Read one JSON-RPC reply from a JSON or SSE body. */
export function rpcReply({ text }) {
  try { return JSON.parse(text); } catch { /* SSE below */ }
  const frames = String(text).split('\n').filter(line => line.startsWith('data:')).map(line => { try { return JSON.parse(line.slice(5)); } catch { /* Ignore malformed stream frames while replaying valid events. */ return null; } });
  return frames.find(frame => frame && (frame.result || frame.error)) ?? null;
}

const promptOf = ({ args }) => String(args?.params?.prompt ?? '').trim();
const keyOf = ({ prompt }) => createHash('sha256').update(prompt).digest('hex').slice(0, 16);
const https = ({ value }) => typeof value === 'string' && value.startsWith('https:') ? value : undefined;
/** The finished file: a resource link, or the live API's generation.results.rawUrl once the job completed. */
const linkOf = ({ result }) => https({ value: result?.content?.find(({ type }) => type === 'resource_link')?.uri })
  ?? (result?.structuredContent?.generation?.status === 'completed' ? https({ value: result.structuredContent.generation.results?.rawUrl }) : undefined);
/** Price calls: the live sibling estimate tool, or the older in-tool get_cost flag. */
const isQuote = ({ name, args }) => name === 'estimate_image_cost' || (name === 'generate_image' && Boolean(args?.params?.get_cost));
/** Drop signatures from every other URL (thumbnails, previews) before a reply is saved. */
const unsign = ({ text }) => text.replace(/(https:\/\/[^"?\s]+)\?[^"\s]*/g, '$1');
const save = ({ dir, name, value }) => writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });

/** Wrap the real hosted MCP send: keep the catalog, quote, submit, every job_status reply and the image bytes.
 * Saves no headers or tokens; the signed image URL is replaced with a placeholder. */
export function recordHiggsfield({ io, dir, note = () => {}, fetchImage = ({ url }) => fetch(url) }) {
  const real = io.addonFederation.exchange.send;
  const state = { quotes: new Map(), jobs: new Map() };
  mkdirSync(dir, { recursive: true });
  io.addonFederation.exchange.send = async ({ ...request }, { ...options } = {}) => {
    const reply = await real(request, options);
    try { await capture({ dir, state, frame: JSON.parse(String(options?.body ?? '{}')), reply: rpcReply({ text: reply.text }), fetchImage, note }); }
    catch (error) { note({ line: 'replay-record failed: ' + String(error?.message ?? error).slice(0, 200) }); }
    return reply;
  };
}

async function capture({ dir, state, frame, reply, fetchImage, note }) {
  if (!reply?.result) return;
  if (frame.method === 'tools/list') return save({ dir, name: 'tools.json', value: reply.result });
  if (frame.method !== 'tools/call') return;
  const { name, arguments: args } = frame.params;
  if (name === 'models_explore') return save({ dir, name: 'models_explore.json', value: reply.result });
  if (isQuote({ name, args })) return state.quotes.set(promptOf({ args }), reply.result);
  if (name === 'generate_image') return startRecording({ dir, state, args, result: reply.result, note });
  const job = name === 'job_status' ? state.jobs.get(String(args?.jobId)) : undefined;
  if (job) await recordStatus({ job, result: reply.result, fetchImage, note });
}

function startRecording({ dir, state, args, result, note }) {
  const prompt = promptOf({ args });
  const jobId = result?.structuredContent?.results?.[0]?.id;
  if (!prompt || !jobId) return;
  const folder = join(dir, keyOf({ prompt }));
  mkdirSync(folder, { recursive: true });
  save({ dir: folder, name: 'request.json', value: { tool: 'generate_image', arguments: args, recordedAt: new Date().toISOString() } });
  save({ dir: folder, name: 'quote.json', value: state.quotes.get(prompt) ?? null });
  save({ dir: folder, name: 'submit.json', value: result });
  state.jobs.set(String(jobId), { folder, statuses: [] });
  note({ line: 'replay-record started ' + folder });
}

async function recordStatus({ job, result, fetchImage, note }) {
  const uri = linkOf({ result });
  if (!uri) return job.statuses.push(result);
  const response = await fetchImage({ url: uri });
  const contentType = String(response.headers.get('content-type') ?? '').split(';')[0].trim();
  if (!response.ok || !extensions[contentType]) throw new Error('image download failed: ' + response.status + ' ' + contentType);
  const bytes = Buffer.from(await response.arrayBuffer());
  const file = 'image.' + extensions[contentType];
  writeFileSync(join(job.folder, file), bytes, { mode: 0o600 });
  job.statuses.push(JSON.parse(unsign({ text: JSON.stringify(result).replaceAll(JSON.stringify(uri).slice(1, -1), imageToken) })));
  save({ dir: job.folder, name: 'statuses.json', value: job.statuses });
  save({ dir: job.folder, name: 'image.json', value: { file, contentType, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    source: new URL(uri).origin + new URL(uri).pathname } });
  note({ line: 'replay-record saved ' + join(job.folder, file) });
}

/** Serve a recording through the fake Higgsfield OAuth + hosted MCP, and its image through the media import fixture.
 * Match: the same prompt, or the only recording in the folder (the agent may reword a fixed demo prompt). */
export function replayHiggsfield({ io, dir, fault, note = () => {} }) {
  const recordings = readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && existsSync(join(dir, entry.name, 'statuses.json'))).map(entry => entry.name);
  if (!recordings.length) throw fault({ message: 'Higgsfield replay folder has no complete recording: ' + dir });
  const tools = JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8'));
  const models = existsSync(join(dir, 'models_explore.json')) ? JSON.parse(readFileSync(join(dir, 'models_explore.json'), 'utf8')) : null;
  const load = ({ folder }) => {
    const read = ({ name }) => JSON.parse(readFileSync(join(dir, folder, name), 'utf8'));
    const image = read({ name: 'image.json' });
    return { folder, quote: read({ name: 'quote.json' }), submit: read({ name: 'submit.json' }), statuses: read({ name: 'statuses.json' }), image,
      url: replayHost + folder + '/' + image.file, bytes: readFileSync(join(dir, folder, image.file)) };
  };
  const pick = ({ args }) => {
    const exact = keyOf({ prompt: promptOf({ args }) });
    const folder = recordings.includes(exact) ? exact : recordings.length === 1 ? recordings[0] : undefined;
    if (!folder) throw fault({ message: 'No Higgsfield replay matches this prompt' });
    note({ line: 'replay ' + (folder === exact ? 'matched prompt ' : 'used the only recording ') + folder });
    return load({ folder });
  };
  const state = { active: undefined, polls: 0 };
  installHiggsfieldOAuthFixture({ io, fault });
  io.addonFederation.exchange.send = hostedMcp({ fault, respond: ({ frame }) => replayReply({ frame, tools, models, pick, state, fault }) });
  io.mediaHttpPorts = replayImageHttp({ fault, images: new Map(recordings.map(folder => { const item = load({ folder }); return [item.url, item]; })) });
}

/** Fake only DNS and the pinned connection for recorded images; the real importer still sniffs, decodes and stores them.
 * Replay mode refuses every other media URL. */
function replayImageHttp({ fault, images }) {
  const { hostname } = new URL(replayHost);
  const ip = '93.184.216.34';
  return {
    dns: { async resolve({ hostname: actual }) {
      if (actual !== hostname) throw fault({ message: 'Higgsfield replay refused media host ' + actual });
      return [ip];
    } },
    transport: { async requestPinned({ request, peer }) {
      const image = images.get(request.url);
      if (!image || request.method !== 'GET' || peer.ip !== ip || peer.port !== 443 || peer.authority !== hostname || peer.tlsServerName !== hostname)
        throw fault({ message: 'Higgsfield replay refused an unexpected image request' });
      return { status: 200, headers: { 'content-type': image.image.contentType }, bodyText: '', bodyBytes: image.bytes };
    } },
  };
}

function replayReply({ frame, tools, models, pick, state, fault }) {
  if (frame.method === 'initialize') return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'higgsfield-replay', version: '1' } };
  if (frame.method === 'tools/list') return tools;
  if (frame.method !== 'tools/call') throw fault({ message: 'Unexpected Higgsfield replay method' });
  const { name, arguments: args } = frame.params;
  if (isQuote({ name, args })) return pick({ args }).quote ?? { content: [{ type: 'text', text: 'No recorded price' }], isError: true };
  if (name === 'generate_image') return submitReplay({ recording: pick({ args }), state });
  if (name === 'job_status' && state.active) return pollReplay({ state });
  if (name === 'models_explore') return models ?? { content: [{ type: 'text', text: 'Replay: the recorded image model is available.' }] };
  throw fault({ message: 'Higgsfield replay has no recording for ' + name });
}

function submitReplay({ recording, state }) {
  state.active = recording;
  state.polls = 0;
  return recording.submit;
}

function pollReplay({ state }) {
  const { statuses, url } = state.active;
  const reply = statuses[Math.min(state.polls, statuses.length - 1)];
  state.polls += 1;
  return JSON.parse(JSON.stringify(reply).replaceAll(imageToken, url));
}

/** Replay-mode sign-in: the fake Higgsfield OAuth issues a code, and the real OM callback stores the fixture token.
 * Use from a demo clip's seed in place of opening the real Higgsfield page. */
export async function replaySignIn({ api, page, origin }) {
  const base = '/api/addons/v1/integrations/oauth';
  const startup = await api({ path: base + '/start', body: { pluginId: 'higgsfield-media' } });
  const { authorizationUrl, transactionId } = startup.output;
  const callback = new URL(base + '/callback', origin);
  callback.search = new URLSearchParams({ state: new URL(authorizationUrl).searchParams.get('state'), code: 'replay-code' }).toString();
  const tab = await page.context().newPage();
  try { await tab.goto(callback.href); } finally { await tab.close(); }
  const status = await api({ path: base + '/status?transactionId=' + encodeURIComponent(transactionId) });
  if (status.status !== 'complete') throw new Error('Higgsfield replay sign-in did not complete: ' + status.status);
}
