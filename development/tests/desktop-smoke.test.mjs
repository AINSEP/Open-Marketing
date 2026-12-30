import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
 healthyBody, healthUrl, nativeEffects, parseSmokeOptions, retryUntil, smokeInstaller, windowTitleFromTargets,
} from '../scripts/desktop-smoke.mjs';

vi.mock(import('node:child_process'), { spy: true });

describe('smoke options', () => {
 it('defaults the health port, window title and deadline', () => {
  expect(parseSmokeOptions({ args: ['--installer', 'Open-Marketing-mac-arm64.dmg'] })).toEqual({
   installer: resolve('Open-Marketing-mac-arm64.dmg'), kind: 'darwin', port: 43120, title: 'Open Marketing', timeoutMs: 120000,
  });
 });

 it('accepts explicit port, title and deadline overrides', () => {
  expect(parseSmokeOptions({ args: ['--installer', 'app.dmg', '--port', '4400', '--title', 'Custom', '--timeout', '5000'] })).toMatchObject({ port: 4400, title: 'Custom', timeoutMs: 5000 });
 });

 it.each(['0', '70000', 'not-a-number'])('rejects port %s', port => {
  expect(() => parseSmokeOptions({ args: ['--installer', 'app.dmg', '--port', port] })).toThrow('--port');
 });

 it('requires an installer path of a known kind', () => {
  expect(() => parseSmokeOptions({ args: [] })).toThrow('Usage');
  expect(() => parseSmokeOptions({ args: ['--installer', 'app.zip'] })).toThrow('.dmg or .exe');
 });

 it('recognizes the Windows installer', () => {
  expect(parseSmokeOptions({ args: ['--installer', 'Open-Marketing-windows-x64.exe'] })).toMatchObject({ kind: 'win32' });
 });
});

it('derives the fixed loopback health URL', () => {
 expect(healthUrl({ port: 43120 })).toBe('http://127.0.0.1:43120/health');
});

it.each([
 { name: 'ready envelope', status: 200, body: { ok: true, value: { ready: true } }, expected: true },
 { name: 'server error', status: 503, body: { ok: true, value: { ready: true } }, expected: false },
 { name: 'not ready', status: 200, body: { ok: true, value: { ready: false } }, expected: false },
 { name: 'missing body', status: 200, body: undefined, expected: false },
])('health check: $name -> $expected', ({ status, body, expected }) => {
 expect(healthyBody({ status, body })).toBe(expected);
});

describe('window title', () => {
 const targets = [
  { type: 'page', title: 'DevTools', url: 'devtools://devtools' },
  { type: 'page', title: 'Open Marketing', url: 'http://127.0.0.1:43120/' },
  { type: 'service_worker', title: 'Open Marketing', url: 'http://127.0.0.1:43120/sw.js' },
 ];

 it('matches the Studio page by title and origin', () => {
  expect(windowTitleFromTargets({ targets, title: 'Open Marketing', origin: 'http://127.0.0.1:43120' })).toBe('Open Marketing');
 });

 it('matches the page-specific title Studio sets after mounting', () => {
  const loaded = [{ type: 'page', title: 'Overview · Open Marketing', url: 'http://127.0.0.1:43120/' }];
  expect(windowTitleFromTargets({ targets: loaded, title: 'Open Marketing', origin: 'http://127.0.0.1:43120' })).toBe('Overview · Open Marketing');
 });

 it('keeps the sign-in page and other origins outside the Studio match', () => {
  const unrelated = [
   { type: 'page', title: 'Sign in to Open Marketing', url: 'http://127.0.0.1:4312/' },
   { type: 'page', title: 'Overview · Open Marketing', url: 'http://127.0.0.1:43120/' },
  ];
  expect(windowTitleFromTargets({ targets: unrelated, title: 'Open Marketing', origin: 'http://127.0.0.1:4312' })).toBeUndefined();
 });

 it('ignores pages from another origin', () => {
  expect(windowTitleFromTargets({ targets, title: 'Open Marketing', origin: 'http://127.0.0.1:9999' })).toBeUndefined();
 });

 it('ignores malformed debugger output', () => {
  expect(windowTitleFromTargets({ targets: undefined, title: 'Open Marketing' })).toBeUndefined();
 });
});

describe('retryUntil', () => {
 it('returns the first successful probe', async () => {
  let attempts = 0;
  const result = await retryUntil({ attempt: async () => { attempts += 1; if (attempts < 3) throw new Error('pending'); return 'ready'; }, timeoutMs: 5000, now: () => 0, sleep: async () => {} });
  expect(result).toBe('ready');
  expect(attempts).toBe(3);
 });

 it('reports the last failure when the deadline passes', async () => {
  let time = 0;
  const attempt = async () => { throw new Error('offline'); };
  await expect(retryUntil({ attempt, timeoutMs: 2000, now: () => time, sleep: async () => { time += 1000; } })).rejects.toThrow('Not ready within 2000ms: offline');
 });
});

function fakeEffects({ health = async () => ({ ready: true }), title = async ({ title: expected }) => expected, now = () => 0, sleep = async () => {}, executable = '/install/Open Marketing.app/Contents/MacOS/Open Marketing' } = {}) {
 const calls = [];
 const effects = {
  tempDir: ({ prefix }) => { calls.push(['temp', prefix]); return `/tmp/${prefix}${calls.length}`; },
  freePort: async () => 9222,
  install: ({ installer, installDir }) => { calls.push(['install', installer, installDir]); return { app: installDir, executable, resources: `${installDir}/resources` }; },
  checkImports: () => {}, checkPage: async () => {}, assertHealthy: () => {}, assertIsolated: () => {}, killLeftovers: () => {},
  processes: () => ({ server: 11, agent: 12, all: [11, 12] }),
  launch: ({ executable: launched, home, debugPort }) => { calls.push(['launch', launched, home, debugPort]); return { pid: 4321 }; },
  stopApp: async ({ app }) => calls.push(['stop', app.pid]),
  remove: ({ path }) => { calls.push(['remove', path]); },
  fetchHealth: health, fetchTitle: title, now, sleep,
 };
 return { calls, effects };
}

const options = { installer: '/release/Open-Marketing-mac-arm64.dmg', kind: 'darwin', port: 43120, title: 'Open Marketing', timeoutMs: 5000 };

it('installs, launches and verifies before cleaning up', async () => {
 let healthAttempts = 0;
 const { calls, effects } = fakeEffects({ health: async () => { if (healthAttempts++ === 0) throw new Error('booting'); return { ready: true }; } });
 const result = await smokeInstaller({ options, effects });
 expect(result.title).toBe('Open Marketing');
 expect(calls.map(([name]) => name)).toEqual(['temp', 'temp', 'install', 'launch', 'stop', 'remove', 'remove']);
 expect(calls).toContainEqual(['install', options.installer, expect.stringContaining('om-smoke-install-')]);
 expect(calls).toContainEqual(['launch', expect.stringContaining('Contents/MacOS/Open Marketing'), expect.stringContaining('om-smoke-home-'), 9222]);
});

it('launches the Windows executable the installer reports', async () => {
 const { calls, effects } = fakeEffects({ executable: 'C:\\install\\Open Marketing.exe' });
 await smokeInstaller({ options: { ...options, installer: 'Open-Marketing-windows-x64.exe', kind: 'win32' }, effects });
 expect(calls).toContainEqual(['launch', 'C:\\install\\Open Marketing.exe', expect.any(String), 9222]);
});

it('gives the macOS app copy the installer timeout', () => {
 const root = mkdtempSync(join(tmpdir(), 'om-smoke-copy-'));
 const buffer = Buffer.alloc(0);
 const command = vi.mocked(spawnSync).mockReturnValue({ pid: 0, status: 0, signal: null, output: [], stdout: buffer, stderr: buffer });
 try {
  nativeEffects({ platform: 'darwin' }).install({ installer: 'Open-Marketing-mac-x64.dmg', installDir: join(root, 'copy'), tempDir: () => join(root, 'mount') });
  expect(command).toHaveBeenCalledWith('ditto', [join(root, 'mount', 'Open Marketing.app'), join(root, 'copy', 'Open Marketing.app')],
   expect.objectContaining({ timeout: 600_000 }));
 } finally {
  command.mockRestore();
  rmSync(root, { recursive: true, force: true });
 }
});

it('always stops the app and removes the install when readiness never arrives', async () => {
 let time = 0;
 const { calls, effects } = fakeEffects({ health: async () => { throw new Error('offline'); }, now: () => time, sleep: async () => { time += 1000; } });
 await expect(smokeInstaller({ options: { ...options, timeoutMs: 2000 }, effects })).rejects.toThrow('Not ready within 2000ms: offline');
 expect(calls).toContainEqual(['stop', 4321]);
 expect(calls.filter(([name]) => name === 'remove')).toHaveLength(2);
});

it('terminates the Windows child directly when taskkill fails', async () => {
 const app = Object.assign(new EventEmitter(), { pid: 4321, exitCode: null, signalCode: null, kill: vi.fn() });
 const run = vi.fn(() => ({ status: 1, stderr: 'Access is denied' }));
 vi.useFakeTimers();
 app.kill.mockImplementation(() => { Object.assign(app, { exitCode: 1 }); return true; });
 const effects = nativeEffects({ platform: 'win32', run });
 try {
  const stopped = effects.stopApp({ app });
  await vi.runAllTimersAsync();
  await stopped;
  expect(run).toHaveBeenCalledWith(expect.any(String), ['/pid', '4321', '/T', '/F'], expect.any(Object));
  expect(app.kill).toHaveBeenCalledOnce();
 } finally { vi.useRealTimers(); }
});

it('configures Windows directory removal to retry transient EPERM', () => {
 const removeDirectory = vi.fn();
 const path = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\om-smoke-install';
 nativeEffects({ platform: 'win32', removeDirectory }).remove({ path });
 expect(removeDirectory).toHaveBeenCalledWith(path, {
  recursive: true, force: true, maxRetries: expect.any(Number), retryDelay: expect.any(Number),
 });
 expect(removeDirectory.mock.calls[0][1].maxRetries).toBeGreaterThan(0);
});

it.skipIf(process.platform === 'win32')('removes read-only package folders without touching what links point at', async () => {
 const root = mkdtempSync(join(tmpdir(), 'om-smoke-readonly-'));
 const home = join(root, 'home');
 const outside = join(root, 'outside');
 const installed = join(home, 'addons', 'package');
 mkdirSync(installed, { recursive: true });
 mkdirSync(outside);
 writeFileSync(join(installed, 'plugin.json'), '{}');
 symlinkSync(outside, join(installed, 'link'));
 chmodSync(outside, 0o500);
 chmodSync(installed, 0o500);
 try {
  await nativeEffects({ platform: 'linux' }).remove({ path: home });
  expect(existsSync(home)).toBe(false);
  expect(statSync(outside).mode & 0o777).toBe(0o500);
 } finally {
  if (existsSync(installed)) chmodSync(installed, 0o700);
  chmodSync(outside, 0o700);
  rmSync(root, { recursive: true, force: true });
 }
});

it('waits for each asynchronous removal before finishing cleanup', async () => {
 const { calls, effects } = fakeEffects();
 effects.remove = async ({ path }) => {
  calls.push(['remove', path]);
  await Promise.resolve();
  calls.push(['removed', path]);
 };
 await smokeInstaller({ options, effects });
 expect(calls.map(([name]) => name).slice(-4)).toEqual(['remove', 'removed', 'remove', 'removed']);
});

it('keeps the original readiness error and attempts both removals after Windows cleanup fails', async () => {
 let time = 0;
 const { calls, effects } = fakeEffects({ health: async () => { throw new Error('offline'); }, now: () => time, sleep: async () => { time += 1000; } });
 const remove = effects.remove;
 effects.remove = ({ path }) => {
  remove({ path });
  if (path.includes('om-smoke-install-')) throw Object.assign(new Error('install directory still open'), { code: 'EPERM' });
 };
 const report = vi.spyOn(console, 'error').mockImplementation(() => {});
 try {
  await expect(smokeInstaller({ options: { ...options, kind: 'win32', timeoutMs: 2000 }, effects })).rejects.toThrow('Not ready within 2000ms: offline');
  expect(calls.filter(([name]) => name === 'remove')).toHaveLength(2);
  expect(report).toHaveBeenCalledWith(expect.stringContaining('install directory still open'));
 } finally { report.mockRestore(); }
});

it('recognizes an unpacked Linux build', () => {
 expect(parseSmokeOptions({ args: ['--installer', 'apps/desktop/release/linux-unpacked'] })).toMatchObject({ kind: 'linux' });
});

it('stops waiting at once on an error that waiting cannot fix', async () => {
 let attempts = 0;
 const attempt = async () => { attempts += 1; throw Object.assign(new Error('the app quit'), { fatal: true }); };
 await expect(retryUntil({ attempt, timeoutMs: 5000, now: () => 0, sleep: async () => {} })).rejects.toThrow('the app quit');
 expect(attempts).toBe(1);
});

async function failingSmoke({ overrides }) {
 let time = 0;
 const { calls, effects } = fakeEffects({ now: () => time, sleep: async () => { time += 1000; } });
 Object.assign(effects, overrides);
 const error = await smokeInstaller({ options: { ...options, timeoutMs: 2000 }, effects }).then(() => undefined, error => error);
 return { calls, error };
}

it('does not launch an app whose server or agent cannot be imported', async () => {
 const { calls, error } = await failingSmoke({ overrides: { checkImports: () => { throw new Error("Cannot find package 'x'"); } } });
 expect(error.message).toContain("Cannot find package 'x'");
 expect(calls.map(([name]) => name)).not.toContain('launch');
 expect(calls.filter(([name]) => name === 'remove')).toHaveLength(2);
});

it('fails when the agent process never appears, even though health and the window are fine', async () => {
 const { calls, error } = await failingSmoke({ overrides: { processes: () => ({ server: 11, agent: undefined, all: [11] }) } });
 expect(error.message).toContain('No running agent process');
 expect(calls).toContainEqual(['stop', 4321]);
});

it('fails when a process is replaced shortly after start-up', async () => {
 let reads = 0;
 const { error } = await failingSmoke({ overrides: { processes: () => ({ server: 11, agent: reads++ ? 13 : 12, all: [] }) } });
 expect(error.message).toBe('The agent process exited shortly after start-up');
});

it('fails when the Studio page never mounts', async () => {
 const { error } = await failingSmoke({ overrides: { checkPage: async () => { throw new Error('The Studio page has not mounted'); } } });
 expect(error.message).toContain('has not mounted');
});

it('passes on a platform that cannot list processes', async () => {
 const { effects } = fakeEffects();
 effects.processes = () => undefined;
 await expect(smokeInstaller({ options, effects })).resolves.toMatchObject({ title: 'Open Marketing' });
});

it('still kills leftover processes and removes folders when stopping the app fails', async () => {
 const { calls, effects } = fakeEffects();
 effects.stopApp = async () => { throw new Error('will not stop'); };
 effects.killLeftovers = () => { calls.push(['leftovers']); };
 await expect(smokeInstaller({ options, effects })).rejects.toThrow('will not stop');
 expect(calls.map(([name]) => name).slice(-3)).toEqual(['leftovers', 'remove', 'remove']);
});
