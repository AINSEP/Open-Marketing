import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordHiggsfield, replayHiggsfield, rpcReply } from './fake-services/higgsfield-replay.mjs';

const mcp = 'https://mcp.higgsfield.ai/mcp';
const signed = 'https://d1.cloudfront.example/out/abc.png?Signature=secret';
const bytes = Buffer.from('fake-image-bytes');
const params = { model: 'z_image', prompt: 'Dewy Skin Tint bottle', count: 1, aspect_ratio: '1:1' };
const tools = { tools: [{ name: 'generate_image', inputSchema: { type: 'object' } }, { name: 'job_status', inputSchema: { type: 'object' } }] };
const quote = { content: [{ type: 'text', text: 'Cost 1.25' }], structuredContent: { cost: { credits: 1.25 } } };
const submit = { content: [{ type: 'text', text: 'Submitted 1 job' }], structuredContent: { results: [{ id: 'job-9', status: 'pending' }] } };
const running = { content: [{ type: 'text', text: 'in_progress' }], structuredContent: { status: 'in_progress', poll_after_seconds: 3 } };
const done = { content: [{ type: 'text', text: 'Done ' + signed }, { type: 'resource_link', name: 'Image', uri: signed, mimeType: 'image/png' }] };
const fault = ({ message }) => new Error(message);

function call({ id, name, args }) { return [{ url: mcp, method: 'POST', headers: { authorization: 'Bearer fixture-higgsfield-access' } }, { body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) }]; }
function list({ id }) { return [{ url: mcp, method: 'POST', headers: { authorization: 'Bearer fixture-higgsfield-access' } }, { body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }) }]; }

test('a recorded real generation replays through the same tool calls and serves the saved image', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hf-replay-'));
  const real = [tools, quote, submit, running, done];
  const io = { addonFederation: { exchange: { async send(_request, { body }) {
    const frame = JSON.parse(body);
    const result = real.shift();
    const text = 'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }) + '\n\n';
    return { status: 200, contentType: 'text/event-stream', text };
  } } }, oauth: {} };
  recordHiggsfield({ io, dir, fetchImage: async url => { assert.equal(url, signed); return new Response(bytes, { headers: { 'content-type': 'image/png' } }); } });
  await io.addonFederation.exchange.send(...list({ id: 1 }));
  await io.addonFederation.exchange.send(...call({ id: 2, name: 'generate_image', args: { params: { ...params, get_cost: true } } }));
  await io.addonFederation.exchange.send(...call({ id: 3, name: 'generate_image', args: { params } }));
  await io.addonFederation.exchange.send(...call({ id: 4, name: 'job_status', args: { jobId: 'job-9' } }));
  await io.addonFederation.exchange.send(...call({ id: 5, name: 'job_status', args: { jobId: 'job-9' } }));
  const [folder] = readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  assert.deepEqual(readFileSync(join(dir, folder, 'image.png')), bytes);
  assert.doesNotMatch(readFileSync(join(dir, folder, 'statuses.json'), 'utf8'), /Signature|cloudfront/);

  const replay = { addonFederation: { exchange: {} }, oauth: {} };
  replayHiggsfield({ io: replay, dir, fault });
  const send = async (...request) => rpcReply({ text: (await replay.addonFederation.exchange.send(...request)).text }).result;
  assert.deepEqual(await send(...list({ id: 1 })), tools);
  assert.deepEqual(await send(...call({ id: 2, name: 'generate_image', args: { params: { ...params, prompt: 'Reworded prompt', get_cost: true } } })), quote);
  assert.deepEqual(await send(...call({ id: 3, name: 'generate_image', args: { params } })), submit);
  assert.deepEqual(await send(...call({ id: 4, name: 'job_status', args: { jobId: 'job-9' } })), running);
  const terminal = await send(...call({ id: 5, name: 'job_status', args: { jobId: 'job-9' } }));
  const link = terminal.content.find(item => item.type === 'resource_link').uri;
  assert.match(link, /^https:\/\/higgsfield-replay\.fixture\.example\.test\/[0-9a-f]{16}\/image\.png$/);
  const host = new URL(link).hostname;
  assert.deepEqual(await replay.mediaHttpPorts.dns.resolve({ hostname: host }), ['93.184.216.34']);
  const served = await replay.mediaHttpPorts.transport.requestPinned({ request: { url: link, method: 'GET' }, peer: { ip: '93.184.216.34', port: 443, authority: host, tlsServerName: host } });
  assert.deepEqual(served.bodyBytes, bytes);
  await assert.rejects(replay.mediaHttpPorts.dns.resolve({ hostname: 'example.com' }));
});
