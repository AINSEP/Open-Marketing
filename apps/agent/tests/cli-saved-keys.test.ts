/** A key saved on the secure card reaches the OpenCode process. Offline: fake pipes, fake server, made-up key. */
import { OPENCODE_PROVIDER_KEYS } from '@jini-ai/agent-runtime/provider-env';
import { describe, expect, it, vi } from 'vitest';
import { savedCliKeysPath, savedCliKeysQuerySchema } from '@open-marketing/contracts';
import { createSavedKeySource } from '../src/om-client/index.js';
import { cliFixture } from './support/cli.js';

const envName = 'GOOGLE_GENERATIVE_AI_API_KEY';
// Joined at run time so no scanner reads the source as a real key.
const fake = ['made', 'up', 'provider', 'key', 'never', 'live'].join('-');

/** Answers like the server's saved-key route: only OpenCode has a saved key. */
function server(required: { values: Record<string, string>; status?: number }) {
 const requests: { url: string; method?: string; authorization?: string; body: { agentId: string; names: string[] } }[] = [];
 const fetch = (async (url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body)) as { agentId: string; names: string[] };
  requests.push({ url, method: init.method, authorization: (init.headers as Record<string, string>).authorization, body });
  const values = body.agentId === 'opencode' ? required.values : {};
  if (required.status) return new Response(JSON.stringify({ ok: false, error: { code: 'unavailable', message: 'Saved CLI key unavailable', retryable: true } }), { status: required.status });
  return new Response(JSON.stringify({ ok: true, value: { values } }));
 }) as typeof globalThis.fetch;
 return { requests, source: createSavedKeySource({ serverOrigin: 'http://127.0.0.1:31000', token: 'helper-token', fetch }) };
}

async function launch(required: { savedKeys: ReturnType<typeof server>['source']; shell?: Record<string, string> }) {
 const f = await cliFixture({ adapter: 'structural', runtimeId: 'opencode', savedKeys: required.savedKeys, loginEnvironment: async () => ({ PATH: '/offline', ...required.shell }) });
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
 it('asks for every name of the real OpenCode table in one request the server accepts, and offers every provider', async () => {
  const { requests, source } = server({ values: { AWS_REGION: 'fixture-region' } });
  const { f, detect } = await launch({ savedKeys: source });
  try {
   const inventory = await f.cli.inventory({ providerEnv: {} });
   if (!inventory.ok) throw new Error(inventory.error.message);
   const offered = inventory.value.runtimes[0]!.savableKeys!;
   const table = f.native.getAgentDef({ id: 'opencode' })!.providerKeys!;
   expect(offered).toHaveLength(table.length);
   expect(offered.length).toBeGreaterThan(300);
   expect(offered.find(entry => entry.providerId === 'amazon-bedrock')?.fields?.map(field => field.envName)).toContain('AWS_REGION');
   const asked = requests.filter(item => item.body.agentId === 'opencode');
   expect(asked).toHaveLength(1);
   expect(asked[0]!.method).toBe('POST');
   expect(asked[0]!.body.names.length).toBeGreaterThan(300);
   expect(savedCliKeysQuerySchema.safeParse(asked[0]!.body).success).toBe(true);
   // A saved setting that is not key-shaped reaches the CLI too.
   expect(detect).toHaveBeenCalledWith({ agentIds: ['opencode'] }, expect.objectContaining({ configuredEnvByAgent: expect.objectContaining({ opencode: { AWS_REGION: 'fixture-region' } }) }));
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.launchEnvs[0]?.['AWS_REGION']).toBe('fixture-region');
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

it('withholds an inherited key when a saved replacement cannot be read', async () => {
 const { source } = server({ values: {}, status: 503 });
 const f = await cliFixture({ adapter: 'structural', runtimeId: 'opencode', savedKeys: source,
  loginEnvironment: async () => ({ MISTRAL_API_KEY: fake, OTHER_API_KEY: 'selected' }) });
 const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]);
 f.native.detectAgents = detect;
 try {
  await f.cli.inventory({ providerEnv: { opencode: ['MISTRAL_API_KEY', 'OTHER_API_KEY'] } });
  expect(detect).toHaveBeenCalledWith({ agentIds: ['opencode'] }, expect.objectContaining({
   configuredEnvByAgent: expect.objectContaining({ opencode: { OTHER_API_KEY: 'selected' } }) }));
 } finally { await f.close(); }
});

it('reads a full saved-key reply beyond the ordinary callback limit', async () => {
 const names = [...new Set(OPENCODE_PROVIDER_KEYS.map(key => key.envName))].slice(0, 128);
 const values = Object.fromEntries(names.map(name => [name, 'x'.repeat(1024)]));
 const { source } = server({ values });
 const found = await source({ agentId: 'opencode', names }, { signal: new AbortController().signal });
 expect(Object.keys(found)).toHaveLength(128);
});

it('rereads saved keys after discovery and never substitutes an unselected shell key', async () => {
 const values: Record<string, string> = { [envName]: fake };
 const { source, requests } = server({ values });
 const { f, detect } = await launch({ savedKeys: source, shell: { [envName]: fake + '-shell' } });
 try {
  await f.cli.inventory({ providerEnv: {} });
  expect(JSON.stringify(detect.mock.calls).includes(JSON.stringify(fake))).toBe(true);
  const before = requests.length;
  delete values[envName];
  await f.runtime.startRun(f.request); await f.entered;
  expect(requests.length).toBeGreaterThan(before);
  expect(f.launchEnvs[0]?.[envName] === undefined).toBe(true);
 } finally { await f.close(); }
});
