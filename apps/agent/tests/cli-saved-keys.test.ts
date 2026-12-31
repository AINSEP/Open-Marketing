/** A key saved on the secure card reaches the OpenCode process. Offline: fake pipes, fake server, made-up key. */
import { describe, expect, it, vi } from 'vitest';
import { savedCliKeysPath } from '@open-marketing/contracts';
import { createSavedKeySource } from '../src/om-client/index.js';
import { cliFixture } from './support/cli.js';

const envName = 'GOOGLE_GENERATIVE_AI_API_KEY';
// Joined at run time so no scanner reads the source as a real key.
const fake = ['made', 'up', 'provider', 'key', 'never', 'live'].join('-');

/** Answers like the server's saved-key route: only OpenCode has a saved key. */
function server(required: { values: Record<string, string>; status?: number }) {
 const requests: { url: string; authorization?: string }[] = [];
 const fetch = (async (url: string, init: RequestInit) => {
  requests.push({ url, authorization: (init.headers as Record<string, string>).authorization });
  const values = new URL(url).searchParams.get('agentId') === 'opencode' ? required.values : {};
  if (required.status) return new Response(JSON.stringify({ ok: false, error: { code: 'unavailable', message: 'Saved CLI key unavailable', retryable: true } }), { status: required.status });
  return new Response(JSON.stringify({ ok: true, value: { values } }));
 }) as typeof globalThis.fetch;
 return { requests, source: createSavedKeySource({ serverOrigin: 'http://127.0.0.1:31000', token: 'helper-token', fetch }) };
}

async function launch(required: { savedKeys: ReturnType<typeof server>['source'] }) {
 const f = await cliFixture({ adapter: 'structural', runtimeId: 'opencode', savedKeys: required.savedKeys, loginEnvironment: async () => ({ PATH: '/offline' }) });
 const capabilities = Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])) as typeof f.context.cliLaunch.nativeCapabilities;
 Object.assign(f.context.cliLaunch, { permissionMode: 'bypass', nativeToolAccess: true, cliParity: true, settingSources: undefined,
  nativeCapabilities: capabilities });
 const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]);
 f.native.detectAgents = detect;
 return { f, detect };
}

describe('saved CLI provider keys', () => {
 it('puts the saved key in the OpenCode probe and process environment, and nowhere else', async () => {
  const { requests, source } = server({ values: { [envName]: fake } });
  const observed: unknown[] = [];
  const { f, detect } = await launch({ savedKeys: source });
  try {
   const inventory = await f.cli.inventory({ providerEnv: {} });
   expect(detect).toHaveBeenCalledWith({ agentIds: ['opencode'] }, expect.objectContaining({ configuredEnvByAgent: expect.objectContaining({ opencode: { [envName]: fake } }) }));
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.launchEnvs[0]?.[envName]).toBe(fake);
   await f.emitText({ text: 'refused key ' + fake }); await f.finish({ code: 1 }); await f.ended;
   observed.push(inventory, f.publications, (await f.cli.inventory({})));
   expect(JSON.stringify(observed)).not.toContain(fake);
   expect(requests[0].url).toContain(savedCliKeysPath);
   expect(requests.every(item => item.authorization === 'Bearer helper-token' && !item.url.includes(fake))).toBe(true);
  } finally { await f.close(); }
 });
 it('a failed read starts the run without the key', async () => {
  const { source } = server({ values: {}, status: 503 });
  const { f } = await launch({ savedKeys: source });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.launchEnvs[0]?.[envName]).toBeUndefined();
  } finally { await f.close(); }
 });
});
