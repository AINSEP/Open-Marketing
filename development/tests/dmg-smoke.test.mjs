import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
 healthyBody, healthUrl, parseSmokeOptions, retryUntil, smokeDmg, windowTitleFromTargets,
} from '../scripts/dmg-smoke.mjs';

describe('smoke options', () => {
 it('defaults the health port, window title and deadline', () => {
  expect(parseSmokeOptions({ args: ['--dmg', 'Open-Marketing-arm64.dmg'] })).toEqual({
   dmg: resolve('Open-Marketing-arm64.dmg'), port: 43120, title: 'Open Marketing', timeoutMs: 120000,
  });
 });

 it('accepts explicit port, title and deadline overrides', () => {
  expect(parseSmokeOptions({ args: ['--dmg', 'app.dmg', '--port', '4400', '--title', 'Custom', '--timeout', '5000'] })).toMatchObject({ port: 4400, title: 'Custom', timeoutMs: 5000 });
 });

 it.each(['0', '70000', 'not-a-number'])('rejects port %s', port => {
  expect(() => parseSmokeOptions({ args: ['--dmg', 'app.dmg', '--port', port] })).toThrow('--port');
 });

 it('requires a DMG path', () => {
  expect(() => parseSmokeOptions({ args: [] })).toThrow('Usage');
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

function fakeEffects({ health = async () => ({ ready: true }), title = async ({ title: expected }) => expected, now = () => 0, sleep = async () => {} } = {}) {
 const calls = [];
 const effects = {
  tempDir: ({ prefix }) => { calls.push(['temp', prefix]); return `/tmp/${prefix}${calls.length}`; },
  freePort: async () => 9222,
  attach: ({ dmg, mountPoint }) => calls.push(['attach', dmg, mountPoint]),
  copy: ({ from, to }) => calls.push(['copy', from, to]),
  clearQuarantine: ({ path }) => calls.push(['quarantine', path]),
  launch: ({ executable, home, debugPort }) => { calls.push(['launch', executable, home, debugPort]); return { pid: 4321 }; },
  stopApp: async ({ app }) => calls.push(['stop', app.pid]),
  detach: ({ mountPoint }) => calls.push(['detach', mountPoint]),
  remove: ({ path }) => calls.push(['remove', path]),
  fetchHealth: health, fetchTitle: title, now, sleep,
 };
 return { calls, effects };
}

const options = { dmg: '/release/Open-Marketing-arm64.dmg', port: 43120, title: 'Open Marketing', timeoutMs: 5000 };

it('mounts, installs, launches and verifies before cleaning up', async () => {
 let healthAttempts = 0;
 const { calls, effects } = fakeEffects({ health: async () => { if (healthAttempts++ === 0) throw new Error('booting'); return { ready: true }; } });
 const result = await smokeDmg({ options, effects });
 expect(result.title).toBe('Open Marketing');
 expect(result.app).toContain('Open Marketing.app');
 expect(calls.map(([name]) => name)).toEqual(['temp', 'temp', 'temp', 'attach', 'copy', 'quarantine', 'launch', 'stop', 'detach', 'remove', 'remove', 'remove']);
 expect(calls).toContainEqual(['attach', options.dmg, expect.stringContaining('om-dmg-mount-')]);
 expect(calls).toContainEqual(['launch', expect.stringContaining('Contents/MacOS/Open Marketing'), expect.stringContaining('om-dmg-home-'), 9222]);
});

it('always stops the app and detaches when readiness never arrives', async () => {
 let time = 0;
 const { calls, effects } = fakeEffects({ health: async () => { throw new Error('offline'); }, now: () => time, sleep: async () => { time += 1000; } });
 await expect(smokeDmg({ options: { ...options, timeoutMs: 2000 }, effects })).rejects.toThrow('Not ready within 2000ms: offline');
 expect(calls).toContainEqual(['stop', 4321]);
 expect(calls).toContainEqual(['detach', expect.stringContaining('om-dmg-mount-')]);
});
