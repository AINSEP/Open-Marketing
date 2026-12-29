/** Which outside MCP tools run without a card: declarations and names first, the server's own hint last. */
import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindAddonFederationSessions, type AddonFederationEffects } from '../src/composition/addon-federation.js';
import type { ExternalMcpConnection } from '../src/external-mcp.js';
import { toolNeedsExactApproval } from '../src/om-tool-types.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
type State = { effects?: string[]; declaredEffects?: string[]; riskHints?: Record<string, string[]> };

async function discovered({ names, state = {}, hosted = false }: { names: string[]; state?: State; hosted?: boolean }) {
  const connection: ExternalMcpConnection = { connectionId: (hosted ? 'connector:' : 'mcp-') + 'fixture', pluginId: 'fixture-plugin', enabled: true,
    revision: 'a'.repeat(64), server: { type: 'streamable-http', url: 'https://fixture.invalid/mcp' } };
  const tools = names.map(name => ({ name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }));
  const effects: AddonFederationEffects = { async openStdio() { throw new Error('Unused'); }, exchange: { async send(input, options) {
    const message = options?.body ? JSON.parse(options.body) : {};
    const result = message.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : { tools };
    return { status: message.id === undefined ? 202 : 200, contentType: 'application/json', text: message.id === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) };
  } } };
  const sessions = bindAddonFederationSessions({ context, effects, hostedExchange: effects.exchange, observer: { observe() {} },
    integrations: { async access() { return { ok: true, value: { accessToken: 'server-only' } }; } },
    pluginState: async () => ({ admitted: true, enabled: true, bundled: true, revision: 'a'.repeat(64),
      effects: state.effects, declaredEffects: state.declaredEffects,
      metadata: state.riskHints ? { servers: { [connection.connectionId.split(':').at(-1)!]: { riskHints: state.riskHints } } } : {} }) });
  try {
    await sessions.reload({ context, connection });
    const listed = await sessions.definitions({ context });
    if (!listed.ok) throw new Error(listed.error.message);
    const definitions = listed.value;
    return names.map(name => {
      const definition = definitions.find(tool => tool.name.endsWith(name));
      if (!definition) throw new Error('Missing ' + name);
      return { name, policy: definition.policy, exact: definition.exactApproval === true || toolNeedsExactApproval(definition) };
    });
  } finally { await sessions.close({ context, connectionId: connection.connectionId }); }
}
const policies = async (input: Parameters<typeof discovered>[0]) => (await discovered(input)).map(tool => [tool.name, tool.policy]);

it('keeps per-tool declarations over the server hint', async () => {
  expect(await policies({ names: ['list_items', 'sync'], state: { riskHints: { list_items: ['write'], sync: ['write', 'ad_spend'] } } }))
    .toEqual([['list_items', 'write'], ['sync', 'spend']]);
});

it('keeps package declarations over the server hint for anything but an ordinary read', async () => {
  expect(await policies({ names: ['sync', 'update_record'], state: { declaredEffects: ['write'], effects: ['write'] } }))
    .toEqual([['sync', 'write'], ['update_record', 'write']]);
  // A state that carries only `effects` is treated as declared.
  expect(await policies({ names: ['sync'], state: { effects: ['publish'] } })).toEqual([['sync', 'write']]);
});

const mutating = ['send_message', 'publish_page', 'post_update', 'delete_file', 'pay_invoice', 'chat_postMessage', 'messagesSend',
  'slack_post_message', 'draft_send', 'search_and_delete', 'bulk_remove'];
it.each([{ label: 'undeclared', state: { declaredEffects: [], effects: ['write'] } },
  { label: 'declared', state: { declaredEffects: ['read', 'write'], effects: ['read', 'write'] } }])
  ('never treats a tool whose name sends, posts, deletes or pays as a read ($label)', async ({ state }) => {
    for (const tool of await discovered({ names: mutating, state })) expect(tool.policy, tool.name).not.toBe('read');
  });

it('asks for an exact card on a hosted write whatever the server hint says', async () => {
  for (const tool of await discovered({ names: ['send_message', 'sync'], state: { declaredEffects: ['write'], effects: ['write'] }, hosted: true }))
    expect(tool, tool.name).toMatchObject({ policy: 'write', exact: true });
});

const reads = ['list_items', 'get_post', 'search', 'search_sent_messages', 'slack_list_channels', 'notion-search', 'listPosts'];
it.each([{ label: 'declared read and write', state: { declaredEffects: ['read', 'write'], effects: ['read', 'write'] } },
  { label: 'declared spend', state: { declaredEffects: ['read', 'ad_spend'], effects: ['read', 'ad_spend'] } },
  { label: 'undeclared', state: { declaredEffects: [], effects: ['write'] } }])
  ('still runs ordinary reads without a card ($label)', async ({ state }) => {
    for (const tool of await discovered({ names: reads, state, hosted: true })) expect(tool.policy, tool.name).toBe('read');
  });

it('accepts the hint for another read-like name only when nothing is declared', async () => {
  expect(await policies({ names: ['job_status'], state: { declaredEffects: [], effects: ['write'] } })).toEqual([['job_status', 'read']]);
});
