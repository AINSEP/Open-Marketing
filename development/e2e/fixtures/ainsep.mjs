import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const state = new URL('../../../../', import.meta.url);
const config = JSON.parse(readFileSync(new URL('e2e-config.json', state), 'utf8'));
const args = process.argv.slice(2);
if (args.join(' ') !== 'mcp --browser chrome') throw new Error('Unexpected companion invocation');
appendFileSync(new URL('e2e-ainsep.log', state), 'detected chrome companion\n');

function reply({ method, params }) {
  if (method === 'initialize') return { protocolVersion: params.protocolVersion,
    capabilities: { tools: {} }, serverInfo: { name: 'om-e2e-ainsep', version: '1' } };
  if (method === 'tools/list') return { tools: [{ name: 'browser_list_tabs', inputSchema: { type: 'object' } }] };
  if (method === 'tools/call' && params.name === 'browser_list_tabs') return {
    content: [], structuredContent: { tabs: [{ tabId: 1, url: config.fixtureOrigin + '/fixture-shared' }], paused: false },
  };
}

for await (const line of createInterface({ input: process.stdin })) {
  if (line.length > 65536) throw new Error('Oversized companion request');
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  const result = reply(message);
  const response = result ? { result } : { error: { code: -32601, message: 'Unexpected fixture method' } };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...response }) + '\n');
}
