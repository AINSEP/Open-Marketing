/** Cloud-only subprocess driver. Uses runtime and callback code without invoking an installed CLI. */
import assert from 'node:assert/strict';
import { startMcpHttpToolServer } from '@jini-ai/mcp';
import { connectMcpHttpSession, createFetchMcpHttpExchange, defaultFederationMessages } from '@jini-ai/mcp/federation';
import { createOmModelClient } from '../../src/om-client/index.js';
import { prepareCliBridge, type CliBridge } from '../../src/runtime/cli-bridge.js';
import { cliFixture } from './cli.js';

async function inspectAndCall({ bridge }: { bridge: CliBridge }) {
 const session = await connectMcpHttpSession({ spec: { url: bridge.url, headers: {} },
  exchange: createFetchMcpHttpExchange({ fetch }), clientInfo: { name: 'fixture-cli', version: '1' },
  messages: defaultFederationMessages, requestTimeoutMs: 5000, bearerToken: async () => bridge.token });
 try {
  const meta = await session.listTools();
  assert.ok(meta.some(tool => tool.name === 'search_tools'));
  assert.ok(meta.some(tool => tool.name === 'execute_tool'));
  const [remote] = await search({ session, query: 'echo' });
  assert.match(remote?.name ?? '', /^mcp_[a-f0-9]{16}_echo$/, 'The admitted remote read must appear in the CLI search');
  assert.deepEqual(remote.effects, ['read']);
  assert.match((await search({ session, query: 'other_0' }))[0]?.name ?? '', /_other_0$/, 'Long tool descriptions remain searchable');
  const miss = await session.callTool({ name: 'search_tools', arguments: { query: 'invalid_schema', limit: 5 } });
  assert.deepEqual(textOutput({ result: miss }), {
   matched: false, nearest: [], hint: 'This capability is not available here. Tell the user instead of searching again.',
  });
  const result = await session.callTool({ name: 'execute_tool', arguments: {
   name: remote.name, operationId: 'outer', input: { operationId: 'inner', arguments: { query: 'fixture' } },
  } });
  assert.deepEqual(textOutput({ result }), { operationId: 'inner', status: 'succeeded', content: [{ type: 'text', text: 'fixture-result' }] });
 } finally { await session.close({}); }
}

type Session = Awaited<ReturnType<typeof connectMcpHttpSession>>;

async function search({ session, query }: { session: Session; query: string }): Promise<{ name: string; effects: string[] }[]> {
 const result = await session.callTool({ name: 'search_tools', arguments: { query, limit: 5 } });
 return textOutput({ result }) as { name: string; effects: string[] }[];
}

function textOutput({ result }: { result: Awaited<ReturnType<Session['callTool']>> }): unknown {
 assert.ok(!result.isError);
 assert.ok(Array.isArray(result.content));
 const [content] = result.content;
 assert.ok(content?.type === 'text' && typeof content.text === 'string');
 return JSON.parse(content.text);
}

async function run({ serverOrigin }: { serverOrigin: string }) {
 const listener = Promise.withResolvers<CliBridge>();
 const f = await cliFixture({ adapter: 'structural', runtimeId: 'claude', async prepareBridge(input) {
  const bridge = await prepareCliBridge({ ...input, startHttp: startMcpHttpToolServer, fetch });
  listener.resolve(bridge);
  return bridge;
 } });
 const { loadTools, executeTool } = createOmModelClient({ serverOrigin, fetch, observer: { observe() {} },
  deadline: ({ timeoutMs }) => ({ signal: AbortSignal.timeout(timeoutMs), dispose() {} }) });
 Object.assign(f.client, { loadTools, executeTool });
 Object.assign(f.context.cliLaunch, { permissionMode: 'bypass', nativeToolAccess: true, cliParity: true, settingSources: undefined,
  nativeCapabilities: Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])) });
 try {
  assert.ok((await f.runtime.startRun(f.request)).ok);
  await f.entered;
  await inspectAndCall({ bridge: await listener.promise });
  await f.emitText({ text: 'Remote tool returned a result' });
  await f.finish();
  await f.ended;
  assert.equal(f.publications.at(-1)?.kind, 'ended');
 } finally { await f.close(); }
}

if (import.meta.main) await run({ serverOrigin: process.argv[2] });
