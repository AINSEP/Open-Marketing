import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
 appProcesses, assertHealthy, assertIsolated, assertPage, checkImports, failureReport, findProblems, inspectPage,
 killLeftovers, launchArguments, launchEnvironment, readLogs, redact,
} from '../scripts/desktop-launch-checks.mjs';

const roots = [];
function temporaryHome({ files = {} } = {}) {
 const home = mkdtempSync(join(tmpdir(), 'om-launch-checks-'));
 roots.push(home);
 for (const [path, text] of Object.entries(files)) {
  mkdirSync(join(home, path, '..'), { recursive: true });
  writeFileSync(join(home, path), text);
 }
 return home;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const running = { exitCode: null, signalCode: null };

describe('what is printed', () => {
 it.each([
  'http://127.0.0.1:43120/?signin=s3cretvalue', 'http://127.0.0.1:43120/#token=s3cretvalue', 'Authorization: Bearer s3cretvalue',
  '{"password":"s3cretvalue"}', `session ${'s3cretvalue'.repeat(5)}`,
 ])('redacts %s', text => {
  expect(redact({ text })).not.toContain('s3cretvalue');
 });

 it('keeps the missing package and its path readable', () => {
  const line = "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@jini-ai/http-kit' imported from /tmp/om-smoke-install-a1/resources/om/apps/server/dist/composition/serve.js";
  expect(redact({ text: line })).toBe(line);
 });

 it('redacts app output and logs in the failure report', () => {
  const home = temporaryHome({ files: { 'Library/Logs/Open Marketing/app.log': 'token=s3cretvalue boot failure [unavailable]' } });
  const report = failureReport({ app: { exitCode: 1, signalCode: null }, home, output: 'opened /?signin=s3cretvalue' });
  expect(report).toContain('exitCode=1');
  expect(report).toContain('boot failure');
  expect(report).not.toContain('s3cretvalue');
 });
});

it('gives the app a throwaway home on every platform and none of the job secrets', () => {
 const env = { PATH: '/bin', HOME: '/Users/runner', CSC_LINK: 'x', CSC_KEY_PASSWORD: 'x', APPLE_API_KEY: 'x', APPLE_API_ISSUER: 'x', GITHUB_TOKEN: 'x', ACTIONS_RUNTIME_TOKEN: 'x', OPENAI_API_KEY: 'x', ELECTRON_RUN_AS_NODE: '1' };
 const launched = launchEnvironment({ env, home: '/tmp/home' });
 expect(launched).toMatchObject({ PATH: '/bin', HOME: '/tmp/home', CFFIXED_USER_HOME: '/tmp/home', OM_DESKTOP_DISABLE_UPDATER: '1' });
 expect(Object.values(launched)).not.toContain('x');
 expect(launched.ELECTRON_RUN_AS_NODE).toBeUndefined();
});

it('adds only the switches each platform needs', () => {
 const base = { home: '/tmp/home', debugPort: 9222 };
 expect(launchArguments({ ...base, platform: 'darwin' })).toContain('--use-mock-keychain');
 expect(launchArguments({ ...base, platform: 'linux' })).toContain('--no-sandbox');
 expect(launchArguments({ ...base, platform: 'win32' })).toHaveLength(2);
});

describe('importing the shipped entry points', () => {
 it('imports the server and the agent with the packaged Node', () => {
  const run = vi.fn(() => ({ status: 0 }));
  checkImports({ resources: '/app/Resources', home: '/tmp/home', platform: 'darwin' }, { run });
  expect(run.mock.calls.map(([node, args]) => [node, args.at(-1)])).toEqual([
   [join('/app/Resources', 'node/bin/node'), expect.stringMatching(/apps\/server\/dist\/composition\/serve\.js$/)],
   [join('/app/Resources', 'node/bin/node'), expect.stringMatching(/apps\/agent\/dist\/composition\/serve\.js$/)],
  ]);
  expect(run.mock.calls[0][2].timeout).toBeGreaterThan(0);
 });

 it('reports what Node said, for every entry that fails', () => {
  const run = () => ({ status: 1, stderr: "Cannot find package 'zod'" });
  expect(() => checkImports({ resources: '/r', home: '/h', platform: 'win32' }, { run }))
   .toThrow(/apps\/server[^]*Cannot find package 'zod'[^]*apps\/agent[^]*Cannot find package 'zod'/);
 });

 // A real import, so the command line itself is covered: the second entry names a package that is not there.
 it('names a missing dependency with a real Node', () => {
  const resources = temporaryHome({ files: {
   'om/apps/server/dist/composition/serve.js': 'export {};', 'om/apps/server/dist/package.json': '{"type":"module"}',
   'om/apps/agent/dist/composition/serve.js': "import 'om-not-shipped';", 'om/apps/agent/dist/package.json': '{"type":"module"}',
  } });
  mkdirSync(join(resources, 'node/bin'), { recursive: true });
  symlinkSync(process.execPath, join(resources, 'node/bin/node'));
  expect(() => checkImports({ resources, home: resources, platform: 'linux' })).toThrow("Cannot find package 'om-not-shipped'");
 });
});

describe('logs', () => {
 it('reads only logs folders, never the browser storage files that end in .log', () => {
  const home = temporaryHome({ files: { 'user-data/logs/app.log': 'a', 'Library/Logs/Open Marketing/server.log': 'b', 'user-data/Local Storage/leveldb/000003.log': 'token' } });
  expect(readLogs({ home }).map(({ text }) => text).sort()).toEqual(['a', 'b']);
  expect(readLogs({ home: join(home, 'absent') })).toEqual([]);
 });

 it.each([
  'ERROR boot failure [unavailable]: Local OM server exited', 'ERROR render-process-gone reason=crashed exitCode=5',
  'ERROR OM server exited code=1 signal=none; stderr tail:', 'Error: Cannot find module \'sharp\'', 'code: ERR_DLOPEN_FAILED',
 ])('treats %s as a failure', line => {
  expect(findProblems({ logs: [{ path: '/x/logs/app.log', text: `fine\n${line}` }], output: '' })).toEqual([line]);
 });

 it('finds a missing module in the server log and the app output, but keeps crash wording to the app log', () => {
  const logs = [{ path: '/x/logs/server.log', text: 'Cannot find package a\nOM server exited' }];
  expect(findProblems({ logs, output: 'Cannot find package b' })).toEqual(['Cannot find package a', 'Cannot find package b']);
 });

 it('accepts a clean renderer exit and ordinary lines', () => {
  const logs = [{ path: '/x/logs/app.log', text: 'starting\nrender-process-gone reason=clean-exit exitCode=0\nquit asked: a stop signal' }];
  expect(findProblems({ logs, output: 'DevTools listening' })).toEqual([]);
 });

 it('fails at once on a logged problem or an app that quit', () => {
  const home = temporaryHome({ files: { 'user-data/logs/app.log': 'boot failure [conflict]: port' } });
  expect(() => assertHealthy({ app: running, home, output: '' })).toThrow(expect.objectContaining({ fatal: true }));
  expect(() => assertHealthy({ app: { exitCode: 0, signalCode: null }, home: temporaryHome(), output: '' })).toThrow('quit by itself');
  expect(() => assertHealthy({ app: running, home: temporaryHome(), output: '' })).not.toThrow();
 });

 it('requires the data folder and app log inside the temporary home', () => {
  const check = ({ files }) => () => assertIsolated({ home: temporaryHome({ files }) }, { platform: 'darwin' });
  expect(check({ files: {} })).toThrow('No data folder under the temporary HOME');
  expect(check({ files: { '.open-marketing/om.sqlite': '' } })).toThrow('No app.log');
  expect(check({ files: { '.open-marketing/om.sqlite': '', 'user-data/logs/app.log': '' } })).not.toThrow();
 });

 it("looks for the data folder in the account's home on Windows, and for the log in the temporary home", () => {
  const home = temporaryHome({ files: { 'user-data/logs/app.log': '' } });
  const check = ({ accountHome }) => () => assertIsolated({ home }, { platform: 'win32', accountHome: () => accountHome });
  expect(check({ accountHome: temporaryHome() })).toThrow("No data folder under the account's home");
  expect(check({ accountHome: temporaryHome({ files: { '.open-marketing/om.sqlite': '' } }) })).not.toThrow();
 });
});

const listing = [
 ' 10 /tmp/om-smoke-install-a1/Open Marketing.app/Contents/MacOS/Open Marketing --remote-debugging-port=1',
 ' 11 /private/tmp/om-smoke-install-a1/Open Marketing.app/Contents/Resources/node/bin/node /private/tmp/om-smoke-install-a1/Open Marketing.app/Contents/Resources/om/apps/server/dist/composition/serve.js',
 ' 12 /tmp/om-smoke-install-a1/Open Marketing.app/Contents/Resources/node/bin/node /tmp/om-smoke-install-a1/Open Marketing.app/Contents/Resources/om/apps/agent/dist/composition/serve.js',
 ' 13 node /elsewhere/om/apps/agent/dist/composition/serve.js',
].join('\n');

it('picks out the server and agent of this install only', () => {
 expect(appProcesses({ listing, marker: 'om-smoke-install-a1' })).toEqual({ server: 11, agent: 12, all: [10, 11, 12] });
});

it('kills every leftover of this install and ignores ones already gone', () => {
 const kill = vi.fn(() => { throw new Error('ESRCH'); });
 killLeftovers({ marker: 'om-smoke-install-a1' }, { list: ({ marker }) => appProcesses({ listing, marker }), kill });
 expect(kill.mock.calls).toEqual([[10, 'SIGKILL'], [11, 'SIGKILL'], [12, 'SIGKILL']]);
});

/** A debugger socket that answers each request with the given protocol messages. */
function fakeSocket({ replies }) {
 return class {
  events = new EventTarget();
  constructor() { queueMicrotask(() => this.events.dispatchEvent(new Event('open'))); }
  /** @type {EventTarget['addEventListener']} */
  addEventListener = (type, listener) => this.events.addEventListener(type, listener);
  /** @type {WebSocket['send']} */
  send = text => {
   if (JSON.parse(String(text)).id !== 2) return;
   for (const reply of replies) this.events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(reply) }));
  };
  close() {}
 };
}

describe('the Studio page', () => {
 const mounted = { id: 2, result: { result: { value: true } } };
 const thrown = { method: 'Runtime.exceptionThrown', params: { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: boom ?token=s3cretvalue' } } } };

 it('reports a mounted page', async () => {
  await expect(inspectPage({ url: 'ws://x' }, { Socket: fakeSocket({ replies: [mounted] }) })).resolves.toEqual({ mounted: true, errors: [] });
 });

 it('collects uncaught exceptions, redacted', async () => {
  const page = await inspectPage({ url: 'ws://x' }, { Socket: fakeSocket({ replies: [thrown, mounted] }) });
  expect(page.errors).toEqual(['Error: boom ?token=[redacted]']);
  expect(() => assertPage(page)).toThrow(expect.objectContaining({ fatal: true }));
 });

 it('keeps waiting for a page that has not mounted', () => {
  expect(() => assertPage({ mounted: false, errors: [] })).toThrow('has not mounted');
  expect(() => assertPage({ mounted: true, errors: [] })).not.toThrow();
 });

 it('gives up on a silent debugger', async () => {
  await expect(inspectPage({ url: 'ws://x' }, { Socket: fakeSocket({ replies: [] }), timeoutMs: 20 })).rejects.toThrow('did not answer');
 });
});
