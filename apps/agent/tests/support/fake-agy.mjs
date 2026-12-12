import { META_TOOLS } from '@jini-ai/mcp';
// The fake runs as a real child. Extra pipes stand in for the connector it would spawn.
import assert from 'node:assert/strict';
import { readFileSync, writeSync } from 'node:fs';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const noReply = process.argv.includes('--fixture-no-reply');
const profile = process.env.OM_CLI_MCP_PROFILE;
const config = JSON.parse(readFileSync(join(process.env.HOME, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
assert.equal(config.mcpServers[profile].args.at(-1), profile);
assert.equal(process.env.JINI_DAEMON_TOKEN, undefined);
assert.ok(process.argv.includes('--dangerously-skip-permissions'));
assert.ok(process.argv.includes('-p'));
assert.ok(!process.argv.includes('-c'));

// Extra spawn stdio descriptors are sockets. A blocking fs read cannot be cancelled on teardown.
const input = new Socket({ fd: 4, readable: true, writable: false });
const lines = createInterface({ input });
const replies = lines[Symbol.asyncIterator]();
function send({ ...message }) {
 writeSync(3, JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}
async function rpc({ id, method, params }) {
 send({ id, method, params });
 const reply = JSON.parse((await replies.next()).value);
 assert.equal(reply.id, id);
 return reply.result;
}

try {
 await rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fake-agy', version: '1' } } });
 send({ method: 'notifications/initialized' });
 const list = await rpc({ id: 2, method: 'tools/list', params: {} });
 assert.deepEqual(list.tools.map(({ name }) => name).sort(), Object.values(META_TOOLS).sort());
 const count = noReply ? 8 : 1;
 for (let index = 0; index < count; index += 1) {
  const result = await rpc({ id: index + 3, method: 'tools/call', params: { name: 'search_tools', arguments: { query: 'ads' } } });
  assert.equal(result.content[0].text, '{"from":"OM"}');
  if (noReply) process.stdout.write(JSON.stringify({ event: 'step_update', step_update: {
   step_type: 'tool', conversation_id: 'offline', step_index: index, state: 'DONE',
   tool_info: { name: 'search_tools', output: result.content[0].text },
  } }) + '\n');
 }
 // Emit once, at the end, like a print-mode runtime that buffers the answer.
 process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: noReply ? '' : 'Reply from fake agy' } }) + '\n');
} finally { lines.close(); input.destroy(); }
