import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import { META_TOOLS, installOwnedJsonAgent, startMcpHttpToolServer } from '@jini-ai/mcp';
import { expect, it, vi } from 'vitest';
import { prepareCliBridge } from '../src/runtime/cli-bridge.js';
import { serveCliStdio } from '../src/runtime/cli-stdio.js';
import { createCliStdioRegistration } from '../src/runtime/cli-stdio-registration.js';
import { cliFixture } from './support/cli.js';

const fakeExecutable = fileURLToPath(new URL('./support/fake-agy.mjs', import.meta.url));
const connector = fileURLToPath(new URL('../src/composition/cli-stdio-entry.ts', import.meta.url));
const registryParts = ['.gemini', 'config', 'mcp_config.json'];
const personal = { command: 'unrelated-personal-tool', args: ['keep'] };
type Setup = NonNullable<Parameters<typeof cliFixture>[0]['stdio']>;

function fakeStdio(required: { permissionNames: string[]; work: Promise<void>[]; noReply?: boolean }): Setup {
 return async ({ home, ports }) => {
  await mkdir(join(home, ...registryParts.slice(0, -1)), { recursive: true });
  await writeFile(join(home, ...registryParts), JSON.stringify({ mcpServers: { personal } }));
  const options = { home, platform: process.platform, command: process.execPath, entry: connector, electron: false,
   install: installOwnedJsonAgent, files: { fileLock: ports.fileLock, writer: ports.writer } };
  const other = createCliStdioRegistration({ ...options, profileRoot: join(home, 'profile B') });
  await other.prepare({ agentId: 'antigravity', allowed: true });
  const registration = createCliStdioRegistration({ ...options, profileRoot: join(home, 'profile A') });
  return { registration, async preparePermission({ serverName }) { required.permissionNames.push(serverName); },
   prepareBridge: input => prepareCliBridge({ ...input, startHttp: startMcpHttpToolServer, fetch }),
   spawn({ command, args }, settings) {
    const child = spawn(command, [fakeExecutable, ...(required.noReply ? ['--fixture-no-reply'] : []), ...args], { ...settings, stdio: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'] });
    const stdin = child.stdio[3]; const stdout = child.stdio[4];
    if (!(stdin instanceof Readable) || !(stdout instanceof Writable)) throw new Error('Missing fake MCP stdio');
    const env = settings?.env ?? {};
    const work = serveCliStdio({ profile: other.profile, env, stdin, stdout, fetch: async () => { throw new Error('Wrong profile opened the run listener'); } })
     .then(() => serveCliStdio({ profile: registration.profile, env, stdin, stdout, fetch }));
    required.work.push(work);
    void work.catch(() => /* The test retains work for assertions and this handler only stops the child. */ child.kill());
    return child;
   },
  };
 };
}

function configureFullAccess({ fixture: f }: { fixture: Awaited<ReturnType<typeof cliFixture>> }): void {
 Object.assign(f.context.cliLaunch, { permissionMode: 'bypass', nativeToolAccess: true, cliParity: true, settingSources: undefined,
  nativeCapabilities: Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])) });
 f.client.loadTools = async () => ({ ok: true, value: Object.values(META_TOOLS).map(name => ({
  name, description: name, effects: [name === META_TOOLS.execute ? 'write' : 'read'], inputSchema: { type: 'object' },
 })) });
}

it('runs full-access fake agy through the registered stdio bridge and returns only its real final text', async () => {
 const permissionNames: string[] = []; const work: Promise<void>[] = [];
 const gate = Promise.withResolvers<void>();
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'antigravity', stdio: fakeStdio({ permissionNames, work }), messages: [
  { id: 'old', role: 'assistant', text: 'Discard this old context ' + 'é'.repeat(16_000) },
  { id: 'recent', role: 'assistant', text: 'Remember this recent reply' },
 ] });
 configureFullAccess({ fixture: f });
 const execute = f.client.executeTool;
 f.client.executeTool = vi.fn(async input => { await gate.promise; return execute(input); });
 try {
  expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
  await f.entered;
  await vi.waitFor(() => expect(f.client.executeTool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'search_tools', input: { query: 'ads' } }) })), { timeout: 5000 });
  expect(f.publications[0].kind).toBe('started');
  expect(f.publications.some(event => event.kind === 'delta')).toBe(false);
  const [{ argv, env }] = f.launches;
  expect(argv).toContain('--model');
  expect(argv).toContain(f.context.settings.model);
  expect(argv.at(-1)).toContain('Remember this recent reply');
  expect(argv.at(-1)).toContain(f.request.prompt);
  expect(argv.at(-1)).not.toContain('Discard this old context');
  const profile = env.OM_CLI_MCP_PROFILE!;
  expect(permissionNames).toEqual([profile]);
  const registry = await readFile(join(f.home, ...registryParts), 'utf8');
  expect(Object.keys(JSON.parse(registry).mcpServers)).toHaveLength(3);
  expect(JSON.parse(registry).mcpServers.personal).toEqual(personal);
  expect(registry).not.toContain(env.OM_CLI_MCP_TOKEN);
  const inventory = await f.cli.inventory({});
  expect(inventory).toMatchObject({ ok: true, value: { runtimes: [{ transport: 'env-passthrough', httpBridge: false }],
   launches: [expect.objectContaining({ argv: expect.arrayContaining(['[native prompt]']) })] } });
  expect(JSON.stringify(inventory)).not.toContain('Remember this recent reply');
  gate.resolve();
  await f.ended;
  await Promise.all(work);
  expect(f.publications.filter(event => event.kind === 'delta')).toEqual([
   expect.objectContaining({ payload: { text: 'Reply from fake ag' } }),
   // A final "y" could begin a ya29. Google token, so it is released when the reply ends.
   expect.objectContaining({ payload: { text: 'y' } }),
  ]);
  expect(f.publications.at(-1)).toMatchObject({ kind: 'ended', payload: {} });
  expect(f.publications.at(-1)?.payload).not.toHaveProperty('cliSession');
 } finally { gate.resolve(); await f.close(); }
}, 15_000);

it('reports a failed turn when fake Gemini completes eight tool calls without replying', async () => {
 const work: Promise<void>[] = [];
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'antigravity',
  stdio: fakeStdio({ permissionNames: [], work, noReply: true }) });
 configureFullAccess({ fixture: f });
 try {
  expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
  await f.entered;
  await f.ended;
  await Promise.all(work);
  expect(f.publications.filter(event => event.kind === 'tool_result')).toHaveLength(8);
  expect(f.publications.some(event => event.kind === 'delta')).toBe(false);
  expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { code: 'unavailable', category: 'cli_failed' } });
  expect(f.launches).toHaveLength(1);
 } finally { await f.close(); }
}, 15_000);

it('refuses env-passthrough before spawn when the executor requires HTTP for live chats', async () => {
 const permissionNames: string[] = [];
 const prepareHttp = vi.fn(async () => { throw new Error('env-passthrough has no native HTTP transport'); });
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'antigravity',
  stdio: fakeStdio({ permissionNames, work: [] }),
  executorOptions: { mcpJsonInjection: {
   command: '', daemonUrl: 'http://127.0.0.1', httpPolicy: 'required', prepareHttp,
  } },
 });
 configureFullAccess({ fixture: f });
 try {
  expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
  await f.ended;
  expect(f.publications.at(-1)).toMatchObject({ kind: 'error' });
  await expect(f.entered).rejects.toHaveProperty('cause.message', expect.stringContaining('requires an HTTP tool connection'));
  expect(f.launches).toHaveLength(0);
  expect(permissionNames).toEqual([]);
  expect(prepareHttp).not.toHaveBeenCalled();
 } finally { await f.close(); }
});
