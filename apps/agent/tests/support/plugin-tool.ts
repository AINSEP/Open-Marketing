import { META_TOOLS } from '@jini-ai/mcp';
import type { ToolDescriptor } from '@open-marketing/contracts';
import { createOmModelClient } from '../../src/om-client/index.js';

export const toolPlugin = { id: 'fixture-plugin', name: 'Fixture Plugin' };
export const pluginToolCall = { name: META_TOOLS.executeReadonly, input: { toolId: 'fixture_plugin_lookup', input: {} } };
export const pluginToolDescriptor: ToolDescriptor = { name: pluginToolCall.name, description: 'Execute an OM read', effects: ['read'], inputSchema: { type: 'object' } };

export function pluginToolClient() {
 return createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
  deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
  async fetch(_url, options) {
   const rpc = JSON.parse(String(options?.body)) as { id: string; params: { name: string; arguments: unknown } };
   const { name, arguments: input } = rpc.params;
   if (name !== pluginToolCall.name || JSON.stringify(input) !== JSON.stringify(pluginToolCall.input)) throw new Error('Unexpected tool call');
   return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {
    content: [{ type: 'text', text: JSON.stringify({ status: 'completed', output: { count: 3 } }) }],
    _meta: { 'io.github.ainsep.openmarketing/toolPlugin': toolPlugin },
   } });
  },
 });
}
