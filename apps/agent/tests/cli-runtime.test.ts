import { META_TOOLS } from '@jini-ai/mcp';
/** Written for Cloud only. Synthetic process pipes are not real CLI/message acceptance. */
import fileOperations from 'node:fs/promises';
import * as attachmentFiles from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageResolvedImages } from '../src/runtime/cli-attachments.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createNativeAgentRuntime, stageCliImages } from '@jini-ai/agent-runtime';
import { cliFailureSchema, chatImageMaxBytes } from '@open-marketing/contracts';
import { cliFixture, cliRequest, locked } from './support/cli.js';
import { safeCliArgv, frozenCliArgv, frozenCliMismatch } from '../src/runtime/cli.js';
import { handleControl } from '../src/inbound/control.js';
import { pluginToolCall, pluginToolClient, pluginToolDescriptor, toolPlugin } from './support/plugin-tool.js';

function expectStoppedProcessTree(required: { stopped: readonly number[][] }): void {
 const groups = required.stopped.map(pids => pids.toSorted((left, right) => left - right));
 expect(groups).toContainEqual([123456, 123457]);
}

for (const adapter of ['structural', 'jini'] as const) describe('CLI run contract / ' + adapter, () => {
 it('accepts canonical lifecycle start/chunk envelopes without cancelling the CLI', async () => {
  const f = await cliFixture({ adapter });
  try {
   const screen = { page: 'media-library', activeTab: 'library', selection: { kind: 'lightbox', id: 'asset-1' } } as const;
   await f.runtime.startRun({ ...f.request, screen }); await f.entered;
   await vi.waitFor(() => {
    const prompt = f.prompts.join('');
    expect(prompt).toContain('user: ' + f.request.prompt + '\n\nStudio screen context');
    expect(prompt).toContain(JSON.stringify(screen));
   });
   await f.emitNative({ event: 'stderr', data: { chunk: 'Private native diagnostic, never an OM failure by itself.' } });
   await f.emitNative({ event: 'stdout', data: { chunk: 'Native protocol bytes' } });
   expect(f.stopped).toEqual([]);
   expect(f.publications.map(event => event.kind)).toEqual(['started', 'agent_plugins']);
   await f.emitText({ text: 'Canonical reply' }); await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   // A final "y" could begin a ya29. Google token, so it is held until the reply ends.
   expect(f.publications.map(event => event.kind)).toEqual(['started', 'agent_plugins', 'delta', 'delta', 'ended']);
   expect(f.publications.flatMap(event => event.kind === 'delta' ? [event.payload] : []))
    .toEqual([{ text: 'Canonical repl' }, { text: 'y' }]);
   expect(JSON.stringify(f.publications)).not.toContain('Private native diagnostic');
  } finally { await f.close(); }
 });
 it('uses Jini discovery freshness during sends and forces refresh only on an explicit rescan', async () => {
  const f = await cliFixture({ adapter }); const detect = vi.spyOn(f.native, 'detectAgents');
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(detect).toHaveBeenCalledWith({ agentIds: ['codex'] }, { force: undefined, preferredAgentIds: ['codex'] });
   await f.emitText({ text: 'Cached discovery reply' }); await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   await f.cli.inventory({ refresh: true });
   expect(detect).toHaveBeenLastCalledWith({ agentIds: ['codex'] }, { force: true, preferredAgentIds: ['codex'] });
  } finally { detect.mockRestore(); await f.close(); }
 });
 it('keeps a paragraph break across a native step without a visible tool', async () => {
  const f = await cliFixture({ adapter });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitText({ text: 'Checking read-only.' });
   await vi.waitFor(() => expect(f.publications.filter(event => event.kind === 'delta')).toHaveLength(1));
   await f.emitNative({ event: 'agent', data: { type: 'status', label: 'thinking' } });
   await f.emitText({ text: 'Your LinkedIn report is ready.' });
   await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   expect(f.publications.filter(event => event.kind === 'delta').map(event => event.payload))
    .toEqual([{ text: 'Checking read-only.' }, { text: '\n\nYour LinkedIn report is ready.' }]);
  } finally { await f.close(); }
 });
 it('separates progress before a native tool from the answer without breaking ordinary chunks', async () => {
  const f = await cliFixture({ adapter, runtimeId: 'claude' });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitText({ text: 'Checking read-' });
   await f.emitText({ text: 'only.' });
   await vi.waitFor(() => expect(f.publications.filter(event => event.kind === 'delta')).toHaveLength(2));
   await f.nativeReceipt();
   await f.emitText({ text: 'Your LinkedIn report is ready.' });
   await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   expect(f.publications.flatMap(event => event.kind === 'delta' && event.payload && typeof event.payload === 'object' && 'text' in event.payload ? [event.payload.text] : []).join(''))
    .toBe('Checking read-only.\n\nYour LinkedIn report is ready.');
  } finally { await f.close(); }
 });
 // Claude counts cached input apart from input; Codex counts it inside. One meaning is recorded: all input.
for (const [runtimeId, inputTokens] of [['claude', 112], ['codex', 3]] as const) it(runtimeId + ' reports input tokens that include cached input', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitText({ text: 'Done.' });
  await f.emitNative({ event: 'agent', data: { type: 'usage', usage: { input_tokens: 3, output_tokens: 2,
   cache_read_input_tokens: 100, cache_creation_input_tokens: 9 } } });
  await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
  expect(f.publications.at(-1)?.payload).toMatchObject({ usage: { inputTokens, cacheReadTokens: 100, cacheWriteTokens: 9 } });
 } finally { await f.close(); }
});
for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' streams ordered OM text, ignores native receipts and ends once', async () => {
  const f = await cliFixture({ adapter, runtimeId });
  try {
   expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true, value: { status: 'pending' } }); await f.entered;
   await f.emitText({ text: 'Offline first ' }); await f.nativeReceipt(); await f.emitText({ text: 'offline second' }); await f.finish();
   await vi.waitFor(async () => expect((await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).ok).toBe(true));
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   expect(f.publications.map(event => event.kind)).toEqual(['started', 'agent_plugins', 'delta', 'delta', 'ended']);
   expect(f.publications.map(event => event.sequence)).toEqual([1, 2, 3, 4, 5]);
   expect(JSON.stringify(f.publications)).not.toContain('approved and spent');
   expect(JSON.stringify(f.publications)).not.toContain('must-not-inherit');
   expect(f.prepared()).toBe(1);
  } finally { await f.close(); }
 });
 it('redacts a bridge token split across two CLI text pieces', async () => {
  const f = await cliFixture({ adapter, runtimeId: 'claude' });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitText({ text: 'Key: offline-end' }); await f.emitText({ text: 'point-only done.' }); await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   expect(f.publications.flatMap(event => event.kind === 'delta' ? [(event.payload as { text: string }).text] : []).join('')).toBe('Key: [redacted] done.');
  } finally { await f.close(); }
 });
 it('releases held text ahead of a tool step', async () => {
  const f = await cliFixture({ adapter, runtimeId: 'claude' });
  const reply = () => f.publications.flatMap(event => event.kind === 'delta' ? [(event.payload as { text: string }).text] : []).join('');
  try {
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitText({ text: 'Press offline-end' });
   // The real adapter reads text from a pipe, so wait for it before the tool step.
   await vi.waitFor(() => expect(reply()).toBe('Press '));
   await f.nativeReceipt();
   await vi.waitFor(() => expect(reply()).toBe('Press offline-end'));
   await f.emitText({ text: 'next' }); await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   expect(reply()).toBe('Press offline-end\n\nnext');
  } finally { await f.close(); }
 });
 it('bridge preparation failure has zero inference spawns and a closed notice', async () => {
  const f = await cliFixture({ adapter, bridgeFails: true });
  try {
   await f.runtime.startRun(f.request);
   await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { code: 'unavailable', category: 'bridge_failed' } }] }));
   expect(f.factories()).toBe(1); expect(f.launches).toEqual([]);
  } finally { await f.close(); }
 });
 it('publishes the Jini error detail and cancels the failed native attempt exactly once', async () => {
  const f = await cliFixture({ adapter });
  const cancel = vi.spyOn(f.lifecycle, 'cancel');
  try {
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitNative({ event: 'error', data: { message: 'Free usage limit reached for ' + f.request.runBearer } });
   await f.ended;
   expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { code: 'unavailable', category: 'RATE_LIMITED',
    detail: 'error (RATE_LIMITED): Free usage limit reached for [REDACTED:exact_secret]' } });
   expect(cancel).toHaveBeenCalledTimes(1);
  } finally { cancel.mockRestore(); await f.close(); }
 });
 it('stop revokes the run while Jini cancels the parent and descendant, with no late success', async () => {
  const f = await cliFixture({ adapter });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(await f.runtime.cancelRun({ protocolVersion: 1, runId: 'run', reason: 'owner' })).toMatchObject({ ok: true, value: { status: 'cancelled' } });
   await vi.waitFor(() => expectStoppedProcessTree({ stopped: f.stopped }));
   expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'cancelled' }] });
  } finally { await f.close(); }
 });
 it('unsupported effort rejects before bridge preparation or inference', async () => {
  const f = await cliFixture({ adapter });
  try {
   Object.assign(f.context.settings, { effort: 'invented-effort' });
   await f.runtime.startRun(f.request);
   await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { category: 'unsupported_model' } }] }));
   expect(f.prepared()).toBe(0); expect(f.factories()).toBe(1); expect(f.launches).toEqual([]);
  } finally { await f.close(); }
 });
 it('stop while launch discovery is pending prevents bridge and inference admission', async () => {
  const f = await cliFixture({ adapter }); const discovery = Promise.withResolvers<typeof f.detection[]>();
  f.native.detectAgents = () => discovery.promise;
  try {
   await f.runtime.startRun(f.request);
   expect(await f.runtime.cancelRun({ protocolVersion: 1, runId: 'run', reason: 'owner' })).toMatchObject({ ok: true });
   discovery.resolve([f.detection]);
   expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'cancelled' }] });
  } finally { discovery.resolve([f.detection]); await f.close(); }
  expect(f.prepared()).toBe(0); expect(f.launches).toEqual([]);
 });
 it('a deadline during discovery is a timeout rather than a login/bridge/cancellation failure', async () => {
  const f = await cliFixture({ adapter }); const discovery = Promise.withResolvers<typeof f.detection[]>();
  f.native.detectAgents = () => discovery.promise;
  try {
   await f.runtime.startRun(f.request); f.deadlineController.abort(); discovery.resolve([f.detection]);
   await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { category: 'timeout' } }] }));
   expect(f.prepared()).toBe(0); expect(f.launches).toEqual([]);
  } finally { discovery.resolve([f.detection]); await f.close(); }
 });
});

it.each([{ locale: 'es', instruction: '\n\nReply in español unless the operator explicitly asks for another reply language. Use español for any approval explanation.' }, { locale: 'en', instruction: '\n\nReply in English unless the operator explicitly asks for another reply language. Use English for any approval explanation.' }, { locale: undefined, instruction: '' }] as const)(
 'adds the reply language to the CLI prompt prefix for $locale', async ({ locale, instruction }) => {
  const f = await cliFixture({ adapter: 'structural' });
  if (locale) Object.assign(f.context, { locale });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.prompts).toEqual(['Use OM tools.' + instruction + '\n\nuser: ' + f.request.prompt]);
   await f.emitText({ text: 'offline result' }); await f.finish(); await f.ended;
  } finally { await f.close(); }
 });

it('authenticates inventory before touching its query and admits only a bounded refresh boolean', async () => {
 const f = await cliFixture({ adapter: 'structural' }); const inventory = vi.fn(async () => ({ ok: true as const, value: { runtimes: [], launches: [] } }));
 const credential = { kind: 'service-control' as const, bearer: 'offline-control' };
 const request = { method: 'GET' as const, path: '/internal/v1/cli-runtimes', get query(): never { throw new Error('Must authenticate first'); } };
 try {
  expect(await handleControl({ request, credential, runtime: { ...f.runtime, inventory }, auth: { verify: () => ({ ok: false, error: { code: 'unauthenticated', message: 'Required', retryable: false } }) } })).toMatchObject({ status: 401 });
  const authenticated = { request: { method: 'GET' as const, path: request.path, query: { refresh: 'true' } }, credential, runtime: { ...f.runtime, inventory }, auth: { verify: () => ({ ok: true as const, value: undefined }) } };
  expect(await handleControl(authenticated)).toMatchObject({ status: 200 }); expect(inventory).toHaveBeenCalledWith({ refresh: true });
  expect(await handleControl({ ...authenticated, request: { ...authenticated.request, query: { refresh: 'yes' } } })).toMatchObject({ status: 400 });
  expect(inventory).toHaveBeenCalledTimes(1);
 } finally { await f.close(); }
});

it('published Jini definitions prove Codex read-only and every explicit OFF; not yet exercised by a real CLI', () => {
 const native = createNativeAgentRuntime({ env: {} }); const def = native.getAgentDef({ id: 'codex' })!;
 const argv = def.buildArgs({ prompt: 'offline', imagePaths: [] }, { options: { ...locked, settings: undefined, model: 'declared-model', reasoning: 'high' }, runtimeContext: { cwd: '/tmp/om' } });
 expect(argv.slice(0, 5)).toEqual(['exec', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"']);
 for (const setting of ['features.shell_tool=false', 'features.unified_exec=false', 'features.code_mode=false', 'features.apply_patch_freeform=false',
  'features.multi_agent=false', 'features.collab=false', 'features.plugins=false', 'features.apps=false', 'features.skill_mcp_dependency_install=false',
  'approval_policy="never"', 'web_search="disabled"', 'features.worktrees=false', 'features.remote_control=false', 'skills.include_instructions=false', 'skills.bundled.enabled=false']) expect(argv).toContain(setting);
 // Jini 0.7.17: an undetected Codex version gets only the current skills keys; codex-cli 0.175+ rejects features.skills.
 expect(argv).not.toContain('features.skills=false');
 expect(argv).not.toContain('danger-full-access'); expect(argv).not.toContain('workspace-write'); expect(def.promptViaStdin).toBe(true);
});

it.each([
 { cliVersion: 'codex-cli 0.174.0', legacySkills: true },
 { cliVersion: 'codex-cli 0.177.3', legacySkills: false },
])('uses the detected $cliVersion when building the restricted Codex launch', async ({ cliVersion, legacySkills }) => {
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'codex' });
 const resolveLaunch = f.native.resolveAgentLaunch;
 f.native.resolveAgentLaunch = () => ({ ...resolveLaunch(), cliVersion });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  const { argv } = f.launches[0];
  expect(argv.includes('features.skills=false')).toBe(legacySkills);
  expect(argv).toContain('skills.include_instructions=false');
  expect(argv).toContain('skills.bundled.enabled=false');
 } finally { await f.close(); }
});

it('published Jini Claude policy omits bypass, denies native tools and retains strict MCP; not yet exercised', () => {
 const native = createNativeAgentRuntime({ env: {} }); native.state.capabilities.set('claude', { partialMessages: true, effort: true });
 const def = native.getAgentDef({ id: 'claude' })!;
 const argv = def.buildArgs({ prompt: 'offline', imagePaths: [] }, { options: { ...locked, model: 'declared-model', reasoning: 'high', allowedTools: ['mcp__jini__search_tools', 'mcp__jini__describe_tool', 'mcp__jini__execute_delegated_tool', 'mcp__jini__execute_readonly_delegated_tool'], settings: '{"autoMemoryEnabled":false}' }, runtimeContext: { mcpJsonPath: '/tmp/om-mcp.json' } });
 expect(argv.slice(0, 6)).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
 for (const flag of ['--include-partial-messages', '--effort', '--strict-mcp-config', '--mcp-config', '--setting-sources', '--disable-slash-commands', '--disallowedTools']) expect(argv).toContain(flag);
 for (const tool of ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'BashOutput', 'KillShell', 'Task', 'Agent', 'WebFetch', 'WebSearch', 'CronCreate', 'RemoteTrigger']) expect(argv).toContain(tool);
 expect(argv).toContain('--allowedTools'); expect(argv).toContain('mcp__jini__execute_delegated_tool');
 expect(argv).not.toContain('--permission-mode'); expect(argv).not.toContain('bypassPermissions'); expect(argv).not.toContain('--dangerously-skip-permissions');
 expect(argv[argv.indexOf('--setting-sources') + 1]).toBe('');
});

for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' actual Jini spawn seam receives the frozen policy with no OM or vendor control credentials', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  expect(f.launches).toHaveLength(1); const launched = f.launches[0];
  expect(launched.env.HOME).toBe(f.home); expect(launched.env.USER).toBe('offline-user');
  expect(launched.env).not.toHaveProperty('OM_AGENT_CONTROL_TOKEN'); expect(launched.env).not.toHaveProperty('ANTHROPIC_API_KEY');
  expect(launched.env).not.toHaveProperty('OM_AGENT_GRANT_KEY'); expect(launched.env).not.toHaveProperty('OM_OWNER_TOKEN');
  expect(launched.argv).toContain(f.context.settings.model); expect(launched.argv).not.toContain(f.request.prompt);
  if (runtimeId === 'claude') {
   expect(launched.env.CLAUDE_CONFIG_DIR).toBeUndefined();
   expect(launched.argv).toContain('--strict-mcp-config');
   expect(launched.argv).toContain('--no-chrome');
   expect(launched.argv).not.toContain('mcp__claude-in-chrome__navigate');
  } else {
   expect(launched.argv).toContain('sandbox_mode="read-only"');
   expect(launched.env.CODEX_HOME).toEqual(expect.any(String));
   expect(launched.env.CODEX_HOME).not.toBe(join(f.home, '.codex'));
  }
  await f.emitText({ text: 'offline result' }); await f.finish();
  await vi.waitFor(async () => expect((await f.cli.inventory({}))).toMatchObject({ ok: true, value: { launches: [{ runtimeId }] } }));
 } finally { await f.close(); }
});

it.each(['codex', 'claude'])('launches %s in a scoped OM workspace cwd and keeps personal MCP servers with native tools enabled', async runtimeId => {
 // Full access needs a CLI that can ask before it deletes, so the fake speaks the live protocol.
 const f = await cliFixture({ adapter: 'jini', runtimeId, live: true });
 Object.assign(f.context.cliLaunch, { nativeToolAccess: true, permissionMode: 'bypass', cliParity: true, settingSources: undefined,
  nativeCapabilities: Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])) });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  expect.soft(f.launches[0].cwd?.startsWith(join(f.root, '.om-session-'))).toBe(true);
  if (runtimeId === 'claude') expect(f.launches[0].argv).not.toContain('--strict-mcp-config');
  await f.ended;
  expect(f.publications.at(-1)?.kind).toBe('ended');
 } finally { await f.close(); }
});

// Jini 0.7.68 also refuses a full-access run with no approval port when personal MCP is off but the shell or
// file writes are on, so this run starts only because OM passes its ports.
it.each([true, false])('starts a full-access Claude run with personal MCP servers off (kept chat process: %s)', async alwaysOn => {
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'claude', live: true });
 Object.assign(f.context.cliLaunch, { nativeToolAccess: true, permissionMode: 'bypass', cliParity: true, settingSources: undefined,
  nativeCapabilities: { ...Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])), userMcp: false } });
 Object.assign(f.context.settings, { chatBehavior: { alwaysOn } });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.ended;
  expect(f.publications.at(-1)?.kind).toBe('ended');
 } finally { await f.close(); }
});

it('gives a full-access run Chrome when the owner keeps the browser setting on', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'claude', live: true });
 Object.assign(f.context.cliLaunch, { nativeBrowserExtension: true, nativeToolAccess: true, permissionMode: 'bypass', cliParity: true, settingSources: undefined,
  nativeCapabilities: Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])) });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  expect(f.launches[0].argv).toEqual(expect.arrayContaining(['--chrome', 'mcp__claude-in-chrome', 'mcp__claude-in-chrome__*']));
  await f.ended;
  expect(f.prompts.join('')).toContain('filling or submitting ordinary forms');
  expect(f.prompts.join('')).toContain('Before the final click to post, send, publish or spend');
  expect(f.publications.at(-1)?.kind).toBe('ended');
 } finally { await f.close(); }
});

it('tells the runtime to import its native image before trying paid generation', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'codex' });
 Object.assign(f.context.cliLaunch, { nativeImageGeneration: true });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await vi.waitFor(() => expect(f.prompts.join('')).toContain('If image generation is available in your native tool list, try it first'));
  expect(f.prompts.join('')).toContain('media_import_file');
  await f.emitText({ text: 'Finished' }); await f.finish(); await f.ended;
 } finally { await f.close(); }
});

it('launches the signed-in browser alongside the strict OM bridge with every Claude in Chrome tool allowed', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'claude' });
 Object.assign(f.context.cliLaunch, { nativeBrowserExtension: true });
 f.client.loadTools = async () => ({ ok: true, value: [...f.client.tools,
  { name: 'execute_delegated_tool', description: 'Execute OM tool', effects: ['write'], inputSchema: { type: 'object' } },
  { name: 'execute_readonly_delegated_tool', description: 'Execute read-only tools', effects: ['write'], inputSchema: { type: 'object' } },
 ] });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  const { argv } = f.launches[0];
  expect(argv).toEqual(expect.arrayContaining(['--chrome', '--strict-mcp-config', '--mcp-config']));
  const start = argv.indexOf('--allowedTools') + 1;
  expect(start).toBeGreaterThan(0);
  expect(argv.slice(start, argv.indexOf('--setting-sources'))).toEqual([
   'mcp__jini', 'mcp__claude-in-chrome', 'mcp__claude-in-chrome__*',
  ]);
  const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]);
  expect(settings.hooks).toBeUndefined();
  expect(settings.permissions).toMatchObject({ defaultMode: 'dontAsk' });
  await f.emitText({ text: 'offline result' }); await f.finish();
 } finally { await f.close(); }
});

it('safe argv drops configuration-bearing values and obvious credentials before retention', () => {
 const argv = safeCliArgv({ argv: ['exec', '-c', 'sandbox_mode="read-only"', '--settings', '{"private":"must-not-log"}', '--mcp-config', '/private/config', '-c', 'token=must-not-log'] });
 expect(argv).toContain('sandbox_mode="read-only"'); expect(JSON.stringify(argv)).not.toContain('must-not-log'); expect(argv).not.toContain('/private/config');
});

it.each(['missing', 'not-installed', 'no-bridge'] as const)('rejects %s before inference and never switches runtime', async reason => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  if (reason === 'missing') f.detection.authStatus = 'missing';
  if (reason === 'not-installed') f.detection.available = false;
  if (reason === 'no-bridge') f.detection.mcpHttp = false;
  await f.runtime.startRun(f.request);
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error' }] }));
  expect(f.launches).toEqual([]); expect(f.prepared()).toBe(0);
 } finally { await f.close(); }
});
it('lets a runtime with a full-access notice start when it can enforce the selected permissions', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  f.detection.fullCliAccessOnly = true;
  await f.runtime.startRun(f.request);
  await f.entered;
  expect(f.launches).toHaveLength(1);
 } finally { await f.close(); }
});
it('a run deadline cancels the actual Jini process adapter and reports timeout without native error text', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered; f.deadlineController.abort();
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { category: 'timeout' } }] }));
  expectStoppedProcessTree({ stopped: f.stopped });
 } finally { await f.close(); }
});
it('reports the end of stderr with the exit code and redacts a run token split across writes', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  f.child.stderr.write('earlier output\n' + ' '.repeat(3000));
  f.child.stderr.write('Free usage limit reached for ' + f.request.runBearer!.slice(0, 16));
  f.child.stderr.write(f.request.runBearer!.slice(16));
  await f.finish({ code: 7 }); await f.ended;
  expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { code: 'unavailable', category: 'RATE_LIMITED',
   detail: 'Exit code 7. Free usage limit reached for [REDACTED:exact_secret]' } });
 } finally { await f.close(); }
});

it('masks known values before keeping bounded failure diagnostics', async () => {
 const reference = 'fixture-one ' + 'note '.repeat(410) + 'fixture-two';
 const f = await cliFixture({ adapter: 'jini', providerEnvSource: () => ({ TEST_PROVIDER_API_KEY: reference }) });
 const recorded: unknown[] = [];
 Object.assign(f.context.cliLaunch, { providerEnv: ['TEST_PROVIDER_API_KEY'] });
 try {
  expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true }); await f.entered;
  const stream = await f.lifecycle.stream({ runId: f.request.runId, onEvent(event) {
   if (event.kind === 'stderr') recorded.push(event.payload);
  } });
  expect(stream.kind).toBe('ok');
  f.child.stderr.write('Report: ' + reference.slice(0, 1000));
  f.child.stderr.write(reference.slice(1000) + ' Final diagnostic.');
  await f.finish({ code: 7 }); await f.ended;
  if (stream.kind === 'ok') stream.unsubscribe();
  const { detail } = cliFailureSchema.parse(f.publications.at(-1)?.payload);
  expect(detail).toContain('[REDACTED:exact_secret] Final diagnostic.');
  expect(JSON.stringify(recorded)).toContain('[REDACTED:exact_secret] Final diagnostic.');
  expect(JSON.stringify([recorded, detail])).not.toMatch(/fixture-(one|two)/u);
 } finally { await f.close(); }
});

it('keeps the end of long stderr and reports the signal that stopped the CLI', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  f.child.stderr.write('earlier output '.repeat(180) + 'Free usage limit reached');
  f.child.stdout.end(); f.child.stderr.end();
  f.child.signalCode = 'SIGTERM';
  f.child.emit('exit', null, 'SIGTERM');
  f.child.emit('close', null, 'SIGTERM');
  await f.ended;
  const event = f.publications.at(-1);
  expect(event).toMatchObject({ kind: 'error', payload: { code: 'unavailable', category: 'RATE_LIMITED' } });
  const { detail } = cliFailureSchema.parse(event?.payload);
  expect(detail).toMatch(/^Signal SIGTERM\. .*Free usage limit reached$/u);
  expect(detail).toHaveLength(500);
 } finally { await f.close(); }
});

it('reports a launch that only lacks tool consent as an unmet tool limit, not a CLI failure', async () => {
 const f = await cliFixture({ adapter: 'jini', launchPlan: { verdict: 'ASK', keys: ['enabled'] } });
 try {
  await f.runtime.startRun(f.request);
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' },
   { kind: 'error', payload: { category: 'unsupported_policy' } }] }));
  expect(f.launches).toEqual([]);
 } finally { await f.close(); }
});

it.each(['ENOENT', 'EACCES'])('reports a child %s error with its redacted message', async code => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  f.child.emit('error', Object.assign(new Error('Cannot start CLI for ' + f.request.runBearer), { code }));
  await f.ended;
  expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { code: 'unavailable', category: 'cli_failed',
   detail: code + ': Cannot start CLI for [REDACTED:exact_secret]' } });
 } finally { await f.close(); }
});

it('finishes an answer whose normal-sized output lines add up to more than 2 MB', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  for (let index = 0; index < 25; index++) f.child.stdout.write(JSON.stringify({ type: 'item.completed', item: {
   id: 'read-' + index, type: 'command_execution', command: 'cat orders.csv', aggregated_output: 'x'.repeat(100_000), exit_code: 0, status: 'completed' } }) + '\n');
  f.child.stderr.write('progress '.repeat(1000));
  await f.emitText({ text: 'All rows read.' });
  await f.finish(); await f.ended;
  expect(f.publications.at(-1)).toMatchObject({ kind: 'ended' });
  expect(f.publications.find(event => event.kind === 'delta')?.payload).toMatchObject({ text: expect.stringContaining('All rows read.') });
  expect(f.stopped).toEqual([]);
 } finally { await f.close(); }
});

it('cuts an overlong CLI answer at the reply limit and says so', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitNative({ event: 'agent', data: { type: 'text_delta', delta: 'x'.repeat(65_537) } });
  await f.ended;
  expect(f.publications.at(-1)).toMatchObject({ kind: 'ended' });
  const reply = f.publications.filter(event => event.kind === 'delta').map(event => (event.payload as { text: string }).text).join('');
  expect(reply).toContain('reached the 65,536-character limit');
 } finally { await f.close(); }
});

it('stops one unterminated line that is too long to read and names that limit', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  f.child.stderr.write('A misleading startup warning');
  f.child.stdout.write('x'.repeat(8_388_609));
  await f.ended;
  expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { category: 'cli_failed',
   detail: expect.stringMatching(/^(?:Exit code 1\. )?error \(cli_failed\): Agent output is too large to read: one line exceeds 8,388,608 characters\./u) } });
  expect(f.publications.some(event => event.kind === 'ended')).toBe(false);
  await vi.waitFor(() => expectStoppedProcessTree({ stopped: f.stopped }));
 } finally { await f.close(); }
});

it('cold discovery returns pending facts immediately and a failed rescan cannot reuse stale executable evidence', async () => {
 const f = await cliFixture({ adapter: 'structural' }); const detection = Promise.withResolvers<typeof f.detection[]>();
 f.native.detectAgents = () => detection.promise;
 try {
  const first = await f.cli.inventory({});
  expect(first).toMatchObject({ ok: true, value: { runtimes: expect.arrayContaining([expect.objectContaining({ runtimeId: 'codex', discoveryPending: true, authStatus: 'unknown' })]) } });
  detection.resolve([f.detection]);
  await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [expect.objectContaining({ runtimeId: 'codex', discoveryPending: false })] } }));
  f.native.detectAgents = async () => { throw new Error('private discovery failure'); };
  await f.runtime.startRun(f.request);
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error' }] }));
  expect(f.factories()).toBe(1);
  const rescan = Promise.withResolvers<typeof f.detection[]>();
  f.native.detectAgents = () => rescan.promise;
  expect(await f.cli.inventory({ refresh: true })).toMatchObject({ ok: true, value: { runtimes: [expect.objectContaining({ discoveryPending: true })] } });
  rescan.resolve([f.detection]);
  await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [expect.objectContaining({ discoveryPending: false })] } }));
 } finally { detection.resolve([f.detection]); await f.close(); }
});
it('honors Rescan requested during a passive cold discovery', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 const first = Promise.withResolvers<typeof f.detection[]>();
 const forced = Promise.withResolvers<typeof f.detection[]>();
 const detect = vi.fn<typeof f.native.detectAgents>().mockReturnValueOnce(first.promise).mockReturnValue(forced.promise);
 f.native.detectAgents = detect;
 try {
  await f.cli.inventory({});
  await f.cli.inventory({ refresh: true });
  first.resolve([]);
  await vi.waitFor(() => expect(detect).toHaveBeenCalledWith({ agentIds: ['codex'] }, { force: true }));
  expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: expect.arrayContaining([expect.objectContaining({ discoveryPending: true })]) } });
  forced.resolve([f.detection]);
  await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [expect.objectContaining({ discoveryPending: false, installed: true })] } }));
 } finally { first.resolve([]); forced.resolve([f.detection]); await f.close(); }
});

it('honors a runtime preference without requiring provider names', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]);
 f.native.detectAgents = detect;
 try {
  await f.cli.inventory({ preferredRuntimeId: 'codex' });
  expect(detect).toHaveBeenCalledWith({ agentIds: ['codex'] }, { force: undefined, preferredAgentIds: ['codex'] });
 } finally { await f.close(); }
});

it('dispatches the selected probe first without reordering the inventory', async () => {
 const f = await cliFixture({ adapter: 'structural', agentIds: ['codex', 'claude'] });
 const probed: (readonly string[] | undefined)[] = [];
 f.native.detectAgents = (async (query?: { agentIds?: readonly string[] }) => {
  probed.push(query?.agentIds);
  return [{ ...f.detection, id: query?.agentIds?.[0] ?? 'codex' }];
 }) as typeof f.native.detectAgents;
 try {
  await f.cli.inventory({ providerEnv: {}, preferredRuntimeId: 'claude' });
  expect(probed).toEqual([['claude'], ['codex']]);
  await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true,
   value: { runtimes: [{ runtimeId: 'codex', discoveryPending: false }, { runtimeId: 'claude', discoveryPending: false }] } }));
 } finally { await f.close(); }
});

it('cold start: the selected CLI is ready and runs while a slower CLI is still probing', async () => {
 const f = await cliFixture({ adapter: 'structural', agentIds: ['codex', 'claude'] });
 const slow = Promise.withResolvers<void>();
 const claude = { ...f.native.getAgentDef({ id: 'claude' })!, models: [], modelsSource: 'fallback' as const, available: true, authStatus: 'ok' as const };
 const row = async ({ id }: { id: string }) => { if (id !== 'claude') return f.detection; await slow.promise; return claude; };
 // Like Jini: one call settles only when every probe it selected settles; no ids selects every CLI.
 f.native.detectAgents = (async (query?: { agentIds?: readonly string[] }) => Promise.all((query?.agentIds ?? ['codex', 'claude']).map(id => row({ id })))) as typeof f.native.detectAgents;
 const pending = async () => {
  const { runtimes } = ((await f.cli.inventory({})) as { value: { runtimes: { runtimeId: string; discoveryPending: boolean }[] } }).value;
  const of = ({ id }: { id: string }) => runtimes.find(item => item.runtimeId === id)?.discoveryPending;
  return { codex: of({ id: 'codex' }), claude: of({ id: 'claude' }) };
 };
 try {
  expect(await pending()).toEqual({ codex: true, claude: true });
  await vi.waitFor(async () => expect(await pending()).toEqual({ codex: false, claude: true }));
  await f.runtime.startRun(f.request); await f.entered;
  expect(f.factories()).toBe(1);
  slow.resolve();
  await vi.waitFor(async () => expect(await pending()).toEqual({ codex: false, claude: false }));
 } finally { slow.resolve(); await f.close(); }
});

it('takes a CLI picked while a scan is running to the front of the probe queue, once', async () => {
 const f = await cliFixture({ adapter: 'structural', agentIds: ['codex', 'claude'] });
 const gate = Promise.withResolvers<void>();
 const calls: { id?: string; preferred?: readonly string[] }[] = [];
 f.native.detectAgents = (async (query?: { agentIds?: readonly string[] }, options?: { preferredAgentIds?: readonly string[] }) => {
  calls.push({ id: query?.agentIds?.[0], preferred: options?.preferredAgentIds });
  await gate.promise;
  return [{ ...f.detection, id: query?.agentIds?.[0] ?? 'codex' }];
 }) as typeof f.native.detectAgents;
 try {
  await f.cli.inventory({ providerEnv: {} });
  expect(calls.map(call => call.id)).toEqual(['codex', 'claude']);
  await f.cli.inventory({ providerEnv: {}, preferredRuntimeId: 'claude' });
  await f.cli.inventory({ providerEnv: {}, preferredRuntimeId: 'claude' });
  expect(calls.slice(2)).toEqual([{ id: 'claude', preferred: ['claude'] }]);
 } finally { gate.resolve(); await f.close(); }
});

it('retains the registry Default effort alongside a model’s advertised reasoning levels', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 f.detection.reasoningOptions = [{ id: 'default', label: 'Default' }, { id: 'high', label: 'High' }];
 f.detection.models = [{ id: f.context.settings.model, label: 'Concrete model', reasoning: [{ id: 'high', label: 'High' }] }];
 try {
  await f.cli.inventory({});
  await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [
   { models: [{ reasoning: [{ id: 'default', label: 'Default' }, { id: 'high', label: 'High' }] }] },
  ] } }));
 } finally { await f.close(); }
});

it('the Antigravity declaration enables chat and retains Jini’s exact full-access notice', () => {
 const native = createNativeAgentRuntime({ env: {} });
 const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/google/plugin.json', import.meta.url), 'utf8'));
 const declaration = manifest.extensions['io.github.ainsep.openmarketing'].cliRuntimes.find((item: { runtimeId: string }) => item.runtimeId === 'antigravity');
 expect(declaration.notice).toBe(native.getAgentDef({ id: 'antigravity' })!.fullCliAccessNote);
 expect(declaration.fullAccessOnly).toBe(true); expect(declaration.execution).toBe('enabled');
 expect(declaration).not.toHaveProperty('reason');
});

it('rejects argv carrying a different effort from the frozen selection', () => {
 const native = createNativeAgentRuntime({ env: {} }); const def = native.getAgentDef({ id: 'codex' })!;
 const settings = { mode: 'cli' as const, provider: 'openai', runtimeId: 'codex', model: 'gpt-5.5', effort: 'minimal', connectionId: null };
 const declaration = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/openai/plugin.json', import.meta.url), 'utf8')).extensions['io.github.ainsep.openmarketing'].cliRuntimes[0];
 const argv = def.buildArgs({ prompt: 'offline', imagePaths: [] }, { options: { ...locked, settings: undefined, model: settings.model, reasoning: 'low' } });
 expect(argv).toContain('model_reasoning_effort="low"');
 expect(frozenCliArgv({ argv, settings, launch: { ...locked, runtimeId: 'codex', pluginId: 'openai', pluginRevision: 'revision', modelArgv: declaration.modelArgv, effortArgv: declaration.effortArgv } })).toBe(false);
 expect(frozenCliMismatch({ argv, settings, launch: { ...locked, runtimeId: 'codex', pluginId: 'openai', pluginRevision: 'revision', modelArgv: declaration.modelArgv, effortArgv: declaration.effortArgv } })).toBe('effort');
});

it('accepts the published OpenCode model argv and rejects a different model', () => {
 const native = createNativeAgentRuntime({ env: {} }); const def = native.getAgentDef({ id: 'opencode' })!;
 const settings = { mode: 'cli' as const, provider: 'openai', runtimeId: 'opencode', model: 'subq/subq-savant-1.4', effort: 'default', connectionId: null };
 const declaration = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/openai/plugin.json', import.meta.url), 'utf8')).extensions['io.github.ainsep.openmarketing'].cliRuntimes.find((item: { runtimeId: string }) => item.runtimeId === 'opencode');
 const launch = { ...locked, runtimeId: 'opencode', pluginId: 'openai', pluginRevision: 'revision', modelArgv: declaration.modelArgv, effortArgv: declaration.effortArgv };
 const argv = def.buildArgs({ prompt: 'offline', imagePaths: [] }, { options: { ...locked, settings: undefined, model: settings.model, reasoning: settings.effort } });
 expect(frozenCliArgv({ argv, settings, launch })).toBe(true);
 const other = def.buildArgs({ prompt: 'offline', imagePaths: [] }, { options: { ...locked, settings: undefined, model: 'anthropic/claude-sonnet-5', reasoning: settings.effort } });
 expect(frozenCliArgv({ argv: other, settings, launch })).toBe(false);
 expect(frozenCliMismatch({ argv: other, settings, launch })).toBe('model');
 expect(frozenCliMismatch({ argv, settings, launch })).toBeUndefined();
});

it('a native success receipt without OM results or assistant text cannot establish a successful OM turn', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered; f.child.stderr.write('A misleading startup warning'); await f.nativeReceipt(); await f.finish();
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' },
   { kind: 'error', payload: { category: 'cli_failed', detail: expect.stringMatching(/^The CLI finished without writing an answer\./u) } }] }));
 } finally { await f.close(); }
});

it('publishes a reply notice when a native run ends at its tool-step limit without answer text', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.lifecycle.finish({ runId: f.request.runId, status: 'succeeded', code: 1, signal: null, resumable: false }, { reason: 'max_tool_turns' });
  await f.ended;
  expect(f.publications.filter(event => event.kind === 'delta').map(event => event.payload))
   .toEqual([{ text: 'The assistant reached its tool-step limit. Ask it to continue.' }]);
  expect(f.publications.at(-1)?.kind).toBe('ended');
 } finally { await f.close(); }
});

it('the actual Jini adapter rejects mismatched effort at the spawn boundary with zero inference spawns', async () => {
 const f = await cliFixture({ adapter: 'jini', model: 'gpt-5.5' });
 try {
  Object.assign(f.context.settings, { effort: 'high' });
  Object.assign(f.context.cliLaunch, { effortArgv: ['-c', 'model_reasoning_effort="low"'] });
  await f.runtime.startRun(f.request);
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' },
   { kind: 'error', payload: { category: 'unsupported_model', detail: 'The CLI command does not carry the effort you chose.' } }] }));
  expect(f.launches).toEqual([]);
 } finally { await f.close(); }
});
it('a chosen effort the plugin cannot pass to the CLI is refused as a plugin fault before bridge preparation', async () => {
 const f = await cliFixture({ adapter: 'jini', model: 'gpt-5.5' });
 try {
  Object.assign(f.context.settings, { effort: 'high' });
  delete (f.context.cliLaunch as { effortArgv?: string[] }).effortArgv;
  await f.runtime.startRun(f.request);
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { category: 'unsupported_policy' } }] }));
  expect(f.prepared()).toBe(0); expect(f.launches).toEqual([]);
 } finally { await f.close(); }
});
it('malformed native output alone cannot create a completed response or an OM result', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered; f.child.stdout.write('not-json\n'); await f.finish();
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { category: 'cli_failed' } }] }));
 } finally { await f.close(); }
});

const png = { mimeType: 'image/png' as const, data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' receives scoped images and removes them after the run', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 const images = [png];
 Object.assign(f.context, { images });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  const cwd = f.launches[0].cwd!;
  const [directory] = (await attachmentFiles.readdir(cwd)).filter(name => name.startsWith('cli-images-'));
  const path = join(cwd, directory, '0.png');
  expect((await attachmentFiles.stat(join(cwd, directory))).mode & 0o777).toBe(0o700);
  expect(await attachmentFiles.readFile(path, 'base64')).toBe(png.data);
  expect((await attachmentFiles.stat(path)).mode & 0o777).toBe(0o400);
  if (runtimeId === 'codex') expect(f.launches[0].argv).toContain(path);
  await f.emitText({ text: 'Saw supplied image' }); await f.finish();
  await vi.waitFor(async () => expect(attachmentFiles.stat(join(cwd, directory))).rejects.toMatchObject({ code: 'ENOENT' }));
  expect(f.publications.at(-1)?.kind).toBe('ended');
 } finally { await f.close(); }
});
it('stages images when its private folder is reached through a link', async () => {
 const holder = await attachmentFiles.mkdtemp(join(tmpdir(), 'om-cli-link-'));
 await attachmentFiles.mkdir(join(holder, 'real'), { mode: 0o700 });
 await attachmentFiles.symlink(join(holder, 'real'), join(holder, 'link'));
 const f = await cliFixture({ adapter: 'jini', cwd: join(holder, 'link') });
 Object.assign(f.context, { images: [png] });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  const cwd = f.launches[0].cwd!;
  expect(cwd.startsWith(await attachmentFiles.realpath(join(holder, 'real')))).toBe(true);
  await f.emitText({ text: 'Saw supplied image' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
 } finally { await f.close(); await attachmentFiles.rm(holder, { recursive: true, force: true }); }
});
for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' receives a scoped document path and removes its private copy on Stop', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 const marker = 'private document body';
 const documents = [{ name: 'Résumé.csv', bytes: new TextEncoder().encode(marker) }];
 if (runtimeId === 'codex') Object.assign(f.context, { images: [png] });
 Object.assign(f.context, { documents, attachments: [{ path: 'archive-ref', name: 'package.zip', kind: 'file', size: 70000 }] });
 const stdin: string[] = [];
 f.child.stdin.on('data', (chunk: Buffer) => { stdin.push(chunk.toString()); });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  const cwd = f.launches[0].cwd!;
  const [directory] = (await attachmentFiles.readdir(cwd)).filter(name => name.startsWith('cli-images-'));
  const entries = await attachmentFiles.readdir(join(cwd, directory));
  expect(entries.includes('0.png')).toBe(runtimeId === 'codex');
  const documentDirectory = entries.find(name => name.startsWith('document-1-'));
  if (!documentDirectory) throw new Error('Expected a private directory for the first document');
  const relative = documentDirectory + '/R_sum_.csv';
  const path = join(cwd, directory, relative);
  expect(await attachmentFiles.readFile(path, 'utf8')).toBe(marker);
  expect((await attachmentFiles.stat(path)).mode & 0o777).toBe(0o400);
  await vi.waitFor(() => {
   const prompt = runtimeId === 'claude'
    ? (JSON.parse(stdin.join('').split('\n', 1)[0]) as { message: { content: { text: string }[] } }).message.content[0].text
    : stdin.join('') + ' ' + f.launches[0].argv.join(' ');
   expect(prompt).toContain('1. ' + path);
   expect(prompt).toContain('{"id":"archive-ref","name":"package.zip"}');
  });
  expect(entries.join(' ')).not.toContain('package.zip');
  expect(JSON.stringify(f.publications)).not.toContain(marker);
  expect(await f.runtime.cancelRun({ protocolVersion: 1, runId: f.request.runId, reason: 'owner' })).toMatchObject({ ok: true });
  await vi.waitFor(async () => expect(attachmentFiles.stat(join(cwd, directory))).rejects.toMatchObject({ code: 'ENOENT' }));
 } finally { await f.close(); }
});
it('cleans a partially written image batch and never uses caller paths as filenames', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 const original = fileOperations.writeFile;
 const write = vi.spyOn(fileOperations, 'writeFile').mockImplementationOnce(original).mockRejectedValueOnce(new Error('disk unavailable'));
 // Jini stages only into a folder that is private to its owner and not reached through a link.
 const root = await attachmentFiles.realpath(await attachmentFiles.mkdtemp(join(f.root, 'private-')));
 try {
  const images = [png, png].map(image => ({ ...image, name: '../../outside' }));
  await expect(stageResolvedImages({ stage: stageCliImages, root, images, signal: new AbortController().signal })).rejects.toThrow('disk unavailable');
  expect(write.mock.calls.map(([path]) => String(path).slice(-5))).toEqual(['0.png', '1.png']);
  expect(await attachmentFiles.readdir(root)).toEqual([]);
 } finally { write.mockRestore(); await f.close(); }
});

it('rejects an oversized image before writing any file', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 // Jini stages only into a folder that is private to its owner and not reached through a link.
 const root = await attachmentFiles.realpath(await attachmentFiles.mkdtemp(join(f.root, 'private-')));
 try {
  const images = [png, { ...png, data: Buffer.alloc(chatImageMaxBytes + 1).toString('base64') }];
  await expect(stageResolvedImages({ stage: stageCliImages, root, images, signal: new AbortController().signal })).rejects.toThrow(/byte limit/);
  expect(await attachmentFiles.readdir(root)).toEqual([]);
 } finally { await f.close(); }
});

it('removes staged images when bridge setup fails before any CLI launch', async () => {
 const f = await cliFixture({ adapter: 'jini', bridgeFails: true });
 Object.assign(f.context, { images: [png] });
 try {
  await f.runtime.startRun(f.request); await f.ended;
  const [workspace] = await attachmentFiles.readdir(f.root);
  expect(workspace).toMatch(/^\.om-session-/);
  expect(await attachmentFiles.readdir(join(f.root, workspace))).toEqual([]);
  expect(f.launches).toEqual([]);
  expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { category: 'bridge_failed', detail: 'private bridge failure' } });
 } finally { await f.close(); }
});

for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' contains late completion after runtime disposal and run eviction', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId, deferCloseOnStop: true });
 try { await f.runtime.startRun(f.request); await f.entered; }
 finally { await f.close(); }
 await vi.waitFor(async () => expect(await f.lifecycle.get({ runId: f.request.runId })).toBeUndefined());
 const before = [...f.publications];
 const finish = vi.spyOn(f.lifecycle, 'finish');
 try {
  // A child exits once. Its pipes can close after the run has already been evicted.
  expect(f.child.exitCode).toBe(1);
  f.child.emit('close', f.child.exitCode, null);
  await vi.waitFor(() => expect(finish).toHaveBeenCalledTimes(1));
  await expect(finish.mock.results[0].value).rejects.toThrow('unknown run');
  expect(f.publications).toEqual(before);
 } finally { finish.mockRestore(); }
});
for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' contains an unknown-run completion failure without late success', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 const finish = vi.spyOn(f.lifecycle, 'finish').mockRejectedValueOnce(new Error('RunLifecycle: unknown run "run"'));
 try {
  await f.runtime.startRun(f.request); await f.entered; await f.emitText({ text: 'Before eviction' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)).toMatchObject({ kind: 'error',
   payload: { category: 'cli_failed', detail: expect.stringContaining('unknown run') } }));
  expect(f.publications.some(event => event.kind === 'ended')).toBe(false);
 } finally { finish.mockRestore(); await f.close(); }
});

it('passes on the native token counts and nothing about money', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitNative({ event: 'agent', data: { type: 'usage', usage: { input_tokens: 12, output_tokens: 3 }, costUsd: 0.125 } } as Parameters<typeof f.emitNative>[0]);
  await f.emitText({ text: 'Done' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
  expect(f.publications.at(-1)?.payload).toEqual({ usage: { inputTokens: 12, outputTokens: 3 }, cliRun: { stages: expect.any(Array),
   nativeEvent: expect.objectContaining({ kind: 'end', eventId: expect.stringMatching(/:\d+$/) }) } });
 } finally { await f.close(); }
});

it('passes on the CLI model and every token count the CLI reports', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitNative({ event: 'agent', data: { type: 'status', label: 'initializing', model: 'fixture-concrete' } });
  // CLIs send counts the published event type does not list yet.
  const usage = { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 4, cache_creation_input_tokens: 0, thought_tokens: 2 };
  await f.emitNative({ event: 'agent', data: { type: 'usage', usage } });
  await f.emitText({ text: 'Done' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
  expect(f.publications.at(-1)?.payload).toEqual({ usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 4,
   cacheWriteTokens: 0, reasoningTokens: 2 }, cliRun: { model: 'fixture-concrete', stages: expect.any(Array),
   nativeEvent: expect.objectContaining({ kind: 'end', eventId: expect.stringMatching(/:\d+$/) }) } });
 } finally { await f.close(); }
});

it('reports when a CLI first thought, called a tool and answered, to explain the wait', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitNative({ event: 'agent', data: { type: 'status', label: 'thinking' } });
  await f.emitNative({ event: 'agent', data: { type: 'tool_use', id: 'call', name: 'fixture', input: {} } });
  await f.emitText({ text: 'Done' }); await f.emitText({ text: ' again' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
  const { stages } = (f.publications.at(-1)?.payload as { cliRun: { stages: { name: string; at: number }[] } }).cliRun;
  const names = stages.map(stage => stage.name);
  expect(names).toEqual(expect.arrayContaining(['cli.launch', 'stream.first-event', 'stream.first-thinking', 'stream.first-tool', 'stream.first-text']));
  expect(new Set(names).size).toBe(names.length);
  expect(stages.map(stage => stage.at)).toEqual(stages.map(stage => stage.at).sort((a, b) => a - b));
 } finally { await f.close(); }
});

it('keeps the reported token counts when a later usage report has none', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitNative({ event: 'agent', data: { type: 'usage', usage: { input_tokens: 12, output_tokens: 3 } } });
  await f.emitNative({ event: 'agent', data: { type: 'usage', costUsd: 0.125 } });
  await f.emitText({ text: 'Done' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
  expect(f.publications.at(-1)?.payload).toEqual({ usage: { inputTokens: 12, outputTokens: 3 }, cliRun: { stages: expect.any(Array),
   nativeEvent: expect.objectContaining({ kind: 'end', eventId: expect.stringMatching(/:\d+$/) }) } });
 } finally { await f.close(); }
});

it('names the plugins a CLI used from its own home, and not Open Marketing\'s bridge', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  const calls = ['mcp__jini__search_tools', `mcp__om-${'a'.repeat(24)}__describe_tool`, 'mcp__ainsep__browser_snapshot', 'mcp__ainsep__browser_click',
   'mcp__plugin_notes_store__read', 'Bash'];
  for (const [index, name] of calls.entries()) await f.emitNative({ event: 'agent', data: { type: 'tool_use', id: `call-${index}`, name, input: {} } });
  await f.emitText({ text: 'Done' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
  const used = f.publications.filter(event => event.kind === 'agent_plugins').at(-1)?.payload as { plugins: unknown };
  expect(used.plugins).toEqual([{ id: 'ainsep', name: 'ainsep' }, { id: 'notes', name: 'notes' }]);
 } finally { await f.close(); }
});

it('publishes tool plugin usage from a native CLI bridge call without reading guidance', async () => {
 type Prepare = NonNullable<Parameters<typeof cliFixture>[0]['prepareBridge']>;
 const bridgeOpened = Promise.withResolvers<Parameters<Prepare>[0]['executeTool']>();
 const f = await cliFixture({ adapter: 'jini', async prepareBridge({ executeTool }) {
  bridgeOpened.resolve(executeTool);
  return { url: 'http://127.0.0.1:39999/mcp', token: 'fixture-bridge-token', async close() {} };
 } });
 f.client.loadTools = async () => ({ ok: true, value: [pluginToolDescriptor] });
 f.client.executeTool = pluginToolClient().executeTool;
 try {
  await f.runtime.startRun(f.request);
  await f.entered;
  const execute = await bridgeOpened.promise;
  expect(await execute({ call: { id: 'cli-call', ...pluginToolCall } })).toEqual({ content: '{"count":3}' });
  await f.emitText({ text: 'Done' });
  await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
  expect(f.publications.filter(event => event.kind === 'agent_plugins').map(event => event.payload))
   .toMatchObject([{ plugins: [] }, { plugins: [toolPlugin] }]);
 } finally { await f.close(); }
});

it('interrupts a native child that exits without closing its pipes after four bridge results', async () => {
 const lost = new AbortController();
 const trace = vi.fn();
 type Prepare = NonNullable<Parameters<typeof cliFixture>[0]['prepareBridge']>;
 const bridgeOpened = Promise.withResolvers<Parameters<Prepare>[0]['executeTool']>();
 const f = await cliFixture({ adapter: 'jini', observer: { observe: trace },
  exitDeadline: () => ({ signal: lost.signal, dispose() {} }),
  async prepareBridge({ executeTool }) {
   bridgeOpened.resolve(executeTool);
   return { url: 'http://127.0.0.1:39999/mcp', token: 'fixture-bridge-token', async close() {} };
  },
 });
 try {
  await f.runtime.startRun(f.request);
  await f.entered;
  const execute = await bridgeOpened.promise;
  for (let i = 0; i < 4; i++) await execute({ call: { id: 'tool-' + i, name: 'search_tools', input: {} } });
  f.child.emit('exit', 1, null);
  expect(f.publications.at(-1)?.kind).toBe('tool_result');
  lost.abort();
  await vi.waitFor(() => expect(f.publications.at(-1)).toMatchObject({ kind: 'error',
   payload: { category: 'cli_failed', detail: expect.stringContaining('its output stayed open') } }), { timeout: 600 });
  const stages = trace.mock.calls.map(([event]) => event.outcome);
  expect(stages.filter(stage => stage === 'tool_completed')).toHaveLength(4);
  expect(stages).toContain('bridge_ready');
  expect(stages).toContain('child_spawned');
  expect(stages).toContain('child_exited');
  expect(stages).toContain('lifecycle_interrupted');
  expect(f.launches).toHaveLength(1);
  expect(f.publications.filter(event => event.kind === 'tool_result')).toHaveLength(4);
 } finally { await f.close(); }
});

describe('owner-selected provider keys', () => {
 const fake = 'fake-subq-key-000';
 const loginEnvironment = async () => ({ SUBQ_API_KEY: fake, OTHER_API_KEY: 'fake-other-111', OPENAI_API_KEY: 'fake-openai-222', PATH: '/offline' });
 const subq = { opencode: ['SUBQ_API_KEY'] };
 const fixture = (extra: Partial<Parameters<typeof cliFixture>[0]> = {}) => cliFixture({ adapter: 'structural', runtimeId: 'opencode', loginEnvironment, ...extra });
 const fullAccess = ({ fixture: f }: { fixture: Awaited<ReturnType<typeof cliFixture>> }) => Object.assign(f.context.cliLaunch, { permissionMode: 'bypass', nativeToolAccess: true, cliParity: true, settingSources: undefined,
  nativeCapabilities: Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])) });
 it('probes only the selected runtime with only the selected name and never forwards other login variables', async () => {
  const f = await fixture(); const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  try {
   const inventory = await f.cli.inventory({ providerEnv: subq });
   expect(detect).toHaveBeenCalledWith({ agentIds: ['opencode'] }, { force: true, configuredEnvByAgent: { opencode: { SUBQ_API_KEY: fake } } });
   expect(JSON.stringify(detect.mock.calls)).not.toMatch(/fake-other-111|fake-openai-222|codex|claude/);
   expect(JSON.stringify(inventory)).not.toContain(fake);
  } finally { await f.close(); }
 });
 it('asks Jini to check the selected agent first, and names none when nothing is selected', async () => {
  for (const [asked, sent] of [[{ preferredRuntimeId: 'opencode' }, ['opencode']], [{}, undefined]] as const) {
   const f = await fixture(); const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
   try {
    await f.cli.inventory({ providerEnv: {}, ...asked });
    const [call] = detect.mock.calls as unknown as [unknown, { preferredAgentIds?: string[] }][];
    expect(call?.[1].preferredAgentIds).toEqual(sent);
   } finally { await f.close(); }
  }
 });
 it('skips the login shell and sends no probe env when nothing is selected', async () => {
  const login = vi.fn(loginEnvironment); const f = await fixture({ loginEnvironment: login });
  const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  try {
   await f.cli.inventory({}); await f.cli.inventory({ providerEnv: {} });
   expect(login).not.toHaveBeenCalled();
   expect(detect).toHaveBeenCalledTimes(1); expect(detect).toHaveBeenCalledWith({ agentIds: ['opencode'] }, { force: undefined });
  } finally { await f.close(); }
 });
 it('forces a probe carrying the key when the selection changes and keeps the last selection when the caller sends none', async () => {
  const f = await fixture(); const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  try {
   await f.cli.inventory({ providerEnv: {} });
   await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [expect.objectContaining({ discoveryPending: false })] } }));
   await f.cli.inventory({ providerEnv: subq });
   expect(detect).toHaveBeenLastCalledWith({ agentIds: ['opencode'] }, { force: true, configuredEnvByAgent: { opencode: { SUBQ_API_KEY: fake } } });
   await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [expect.objectContaining({ discoveryPending: false })] } }));
   expect(detect).toHaveBeenCalledTimes(2);
   await f.cli.inventory({ providerEnv: {} });
   expect(detect).toHaveBeenCalledTimes(3); expect(detect).toHaveBeenLastCalledWith({ agentIds: ['opencode'] }, { force: true });
  } finally { await f.close(); }
 });
 it('a rotated key value is a new scan identity; an unchanged selection coalesces', async () => {
  let current = fake; const f = await fixture({ loginEnvironment: async () => ({ SUBQ_API_KEY: current }) });
  const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  try {
   await f.cli.inventory({ providerEnv: subq }); await f.cli.inventory({});
   await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ value: { runtimes: [expect.objectContaining({ discoveryPending: false })] } }));
   expect(detect).toHaveBeenCalledTimes(1);
   current = 'fake-subq-key-rotated'; await f.cli.inventory({});
   expect(detect).toHaveBeenCalledTimes(2); expect(detect).toHaveBeenLastCalledWith({ agentIds: ['opencode'] }, { force: true, configuredEnvByAgent: { opencode: { SUBQ_API_KEY: 'fake-subq-key-rotated' } } });
  } finally { await f.close(); }
 });
 it('a stale in-flight scan started with another selection cannot win', async () => {
  const f = await fixture(); const stale = Promise.withResolvers<typeof f.detection[]>(); const fresh = Promise.withResolvers<typeof f.detection[]>();
  const detect = vi.fn<typeof f.native.detectAgents>().mockReturnValueOnce(stale.promise).mockReturnValue(fresh.promise); f.native.detectAgents = detect;
  try {
   await f.cli.inventory({ providerEnv: {} });
   await f.cli.inventory({ providerEnv: subq });
   expect(detect).toHaveBeenCalledTimes(2);
   fresh.resolve([{ ...f.detection, available: true }]); stale.resolve([{ ...f.detection, available: false }]);
   await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ value: { runtimes: [expect.objectContaining({ discoveryPending: false, installed: true })] } }));
  } finally { stale.resolve([]); fresh.resolve([f.detection]); await f.close(); }
 });
 it('treats newline, oversize and blank values as unset and reports only the names as missing', async () => {
  const env = { SUBQ_API_KEY: 'line\nbreak', ALPHA_API_KEY: 'x'.repeat(4097), BETA_API_KEY: '   ', NUL_API_KEY: 'a\0b' };
  const f = await fixture({ loginEnvironment: async () => env }); f.detection.modelsSource = 'live';
  const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  try {
   await f.cli.inventory({ providerEnv: { opencode: ['SUBQ_API_KEY', 'ALPHA_API_KEY', 'BETA_API_KEY', 'NUL_API_KEY', 'OPENAI_API_KEY'] } });
   expect(detect).toHaveBeenCalledWith({ agentIds: ['opencode'] }, { force: true });
   await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [{ missingProviderEnv: ['SUBQ_API_KEY', 'ALPHA_API_KEY', 'BETA_API_KEY', 'NUL_API_KEY'] }] } }));
  } finally { await f.close(); }
 });
 it('reports unresolved names after an installed CLI finishes discovery with fallback models', async () => {
  const f = await fixture({ loginEnvironment: async () => ({}) });
  f.detection.authStatus = 'unknown';
  try {
   await f.cli.inventory({ providerEnv: subq });
   await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [{
    installed: true, discoveryPending: false, modelsSource: 'fallback', missingProviderEnv: ['SUBQ_API_KEY'],
   }] } }));
  } finally { await f.close(); }
 });
 it('omits missingProviderEnv on fallback rows and once the key resolves', async () => {
  const f = await fixture({ loginEnvironment: async () => ({}) });
  try {
   const missing = async (g: typeof f) => { const read = await g.cli.inventory({ providerEnv: subq }); expect(read.ok).toBe(true); return read.ok ? read.value.runtimes.filter(row => row.missingProviderEnv !== undefined) : null; };
   expect(await missing(f)).toEqual([]);
   const ok = await fixture();
   try { expect(await missing(ok)).toEqual([]); } finally { await ok.close(); }
  } finally { await f.close(); }
 });
 it('uses the injected name-gated source only for names the login shell lacks', async () => {
  const source = vi.fn(({ names }: { names: string[] }) => Object.fromEntries(names.map(name => [name, fake])));
  const f = await fixture({ loginEnvironment: async () => ({}), providerEnvSource: source });
  const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  try {
   await f.cli.inventory({ providerEnv: { opencode: ['SUBQ_API_KEY', 'openai_api_key', 'OPENAI_API_KEY'] } });
   expect(source).toHaveBeenCalledWith({ names: ['SUBQ_API_KEY'] });
   expect(detect).toHaveBeenCalledWith({ agentIds: ['opencode'] }, { force: true, configuredEnvByAgent: { opencode: { SUBQ_API_KEY: fake } } });
  } finally { await f.close(); }
  const covered = vi.fn(() => ({})); const g = await fixture({ providerEnvSource: covered });
  try { await g.cli.inventory({ providerEnv: subq }); expect(covered).not.toHaveBeenCalled(); } finally { await g.close(); }
 });
 it('a throwing login shell or source reads as unset', async () => {
  const f = await fixture({ loginEnvironment: async () => { throw new Error('private shell failure ' + fake); }, providerEnvSource: () => { throw new Error('private source failure ' + fake); } });
  f.detection.modelsSource = 'live';
  try {
   await f.cli.inventory({ providerEnv: subq });
   await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [{ missingProviderEnv: ['SUBQ_API_KEY'] }] } }));
   expect(JSON.stringify(await f.cli.inventory({}))).not.toContain(fake);
  } finally { await f.close(); }
 });
 it('launch env adds only the launch-selected names for that runtime', async () => {
  const observed: unknown[] = []; const f = await fixture({ observer: { observe: event => { observed.push(event); } } });
  fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.launchEnvs[0]).toMatchObject({ PATH: '/offline', SUBQ_API_KEY: fake });
   expect(f.launchEnvs[0]).not.toHaveProperty('OTHER_API_KEY'); expect(f.launchEnvs[0]).not.toHaveProperty('OPENAI_API_KEY');
   await f.emitText({ text: 'done' }); await f.finish(); await f.ended;
   const retained = JSON.stringify([f.publications, observed, await f.cli.inventory({})]);
   expect(retained).not.toContain(fake);
  } finally { await f.close(); }
 });
 it('launch env has no provider names without a launch selection, and the fallback source feeds full-access launches', async () => {
  const source: Parameters<typeof cliFixture>[0]['providerEnvSource'] = ({ names }) => Object.fromEntries(names.map(name => [name, fake]));
  const f = await fixture({ loginEnvironment: async () => ({ PATH: '/offline' }), providerEnvSource: source }); fullAccess({ fixture: f });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.launchEnvs[0]).not.toHaveProperty('SUBQ_API_KEY');
  } finally { await f.close(); }
  const g = await fixture({ loginEnvironment: async () => ({ PATH: '/offline' }), providerEnvSource: source }); fullAccess({ fixture: g });
  Object.assign(g.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try { await g.runtime.startRun(g.request); await g.entered; expect(g.launchEnvs[0]).toMatchObject({ SUBQ_API_KEY: fake }); expect(g.launchEnvs[0]).not.toHaveProperty('OTHER_API_KEY'); } finally { await g.close(); }
 });
 it('masks a Google token that starts at the last letter of an earlier reply piece', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  const token = ['ya29', '.', 'Fixture-token_0123456789'].join('');
  try {
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitText({ text: 'Token repl' + token.slice(0, 1) }); await f.emitText({ text: token.slice(1) + ' done.' }); await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   const reply = f.publications.flatMap(event => event.kind === 'delta' ? [(event.payload as { text: string }).text] : []).join('');
   expect(reply).not.toContain(token.slice(1));
   expect(reply).toBe('Token repl[REDACTED:google_oauth] done.');
  } finally { await f.close(); }
 });
 it('redacts a launched provider value that the CLI repeats in its reply across two pieces', async () => {
  const f = await fixture({ loginEnvironment: async () => ({ PATH: '/offline' }), providerEnvSource: ({ names }) => Object.fromEntries(names.map(name => [name, fake])) });
  fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitText({ text: 'Key: ' + fake.slice(0, 5) }); await f.emitText({ text: fake.slice(5) + ' done.' }); await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   expect(f.publications.flatMap(event => event.kind === 'delta' ? [(event.payload as { text: string }).text] : []).join('')).toBe('Key: [redacted] done.');
  } finally { await f.close(); }
 });
 it('a failed launch never carries the value into events, audits or the thrown failure', async () => {
  const observed: unknown[] = []; const f = await fixture({ bridgeFails: true, observer: { observe: event => { observed.push(event); } } });
  fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request);
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('error'));
   expect(JSON.stringify([f.publications, observed, f.launches.map(launch => launch.argv), await f.cli.inventory({})])).not.toContain(fake);
  } finally { await f.close(); }
 });
 it('a run keeps the other runtimes in the last inventory selection and replaces its own from the launch', async () => {
  const f = await fixture(); const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.cli.inventory({ providerEnv: { opencode: ['SUBQ_API_KEY'], codex: ['SUBQ_API_KEY'] } });
   await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ value: { runtimes: [expect.objectContaining({ discoveryPending: false })] } }));
   await f.runtime.startRun(f.request); await f.entered;
   expect(detect).toHaveBeenLastCalledWith({ agentIds: ['opencode'] }, { force: undefined, preferredAgentIds: ['opencode'], configuredEnvByAgent: { opencode: { SUBQ_API_KEY: fake }, codex: { SUBQ_API_KEY: fake } } });
  } finally { await f.close(); }
 });
 it('a slow key-bearing prepare that finishes after a later empty selection never reaches discovery', async () => {
  const gate = Promise.withResolvers<Record<string, string>>(); let calls = 0;
  const f = await fixture({ loginEnvironment: () => (++calls === 1 ? gate.promise : Promise.resolve({ PATH: '/offline' })) });
  const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  try {
   const slow = f.cli.inventory({ providerEnv: subq });
   await f.cli.inventory({ providerEnv: {} });
   const before = detect.mock.calls.length;
   gate.resolve({ SUBQ_API_KEY: fake, PATH: '/offline' }); await slow;
   expect(detect.mock.calls.length).toBe(before);
   expect(JSON.stringify(detect.mock.calls)).not.toContain(fake);
  } finally { gate.resolve({}); await f.close(); }
 });
 it('launch env uses the value discovery saw even if the provider source would return a different value on a second call', async () => {
  let calls = 0;
  const source = vi.fn(({ names }: { names: string[] }) => Object.fromEntries(names.map(name => [name, ++calls === 1 ? 'fake-a' : 'fake-b'])));
  const f = await cliFixture({ adapter: 'structural', runtimeId: 'codex', loginEnvironment: async () => ({ PATH: '/offline' }), providerEnvSource: source });
  Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.launchEnvs[0]).toMatchObject({ SUBQ_API_KEY: 'fake-a' });
   expect(source).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
 });
 it('a rejected scan clears its identity so the next inventory with the same selection probes again', async () => {
  const f = await fixture();
  const failed = Promise.withResolvers<typeof f.detection[]>();
  const detect = vi.fn<typeof f.native.detectAgents>().mockReturnValueOnce(failed.promise).mockResolvedValue([f.detection]);
  f.native.detectAgents = detect;
  try {
   await f.cli.inventory({ providerEnv: subq });
   failed.reject(new Error('private discovery failure'));
   await failed.promise.catch(() => { /* The fixture deliberately rejects discovery to exercise recovery. */ });
   await f.cli.inventory({});
   expect(detect).toHaveBeenCalledTimes(2);
   expect(detect).toHaveBeenLastCalledWith({ agentIds: ['opencode'] }, { force: true, configuredEnvByAgent: { opencode: { SUBQ_API_KEY: fake } } });
  } finally { failed.resolve([]); await f.close(); }
 });
 it('a superseded slow launch prepare probes once with its own values and keeps the later selection', async () => {
  const gate = Promise.withResolvers<Record<string, string>>(); let calls = 0;
  const login = vi.fn(() => (++calls === 1 ? gate.promise : Promise.resolve({ SUBQ_API_KEY: 'fake-later', PATH: '/offline' })));
  const f = await cliFixture({ adapter: 'structural', runtimeId: 'codex', loginEnvironment: login });
  // The fixture's detectAgents is declared without parameters, so type the probe arguments the runtime passes.
  const detect = vi.fn(async (_query?: object, _options?: { force?: boolean }) => [f.detection]); f.native.detectAgents = detect;
  Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request);
   await vi.waitFor(() => expect(login).toHaveBeenCalledTimes(1));
   await f.cli.inventory({ providerEnv: { codex: ['SUBQ_API_KEY'] } });
   gate.resolve({ SUBQ_API_KEY: fake, PATH: '/offline' });
   await f.entered;
   expect(detect).toHaveBeenCalledWith({ agentIds: ['codex'] }, { preferredAgentIds: ['codex'], configuredEnvByAgent: { codex: { SUBQ_API_KEY: fake } } });
   expect(detect.mock.calls.filter(([, options]) => options?.force === undefined)).toHaveLength(1);
   const probes = detect.mock.calls.length;
   await f.cli.inventory({});
   expect(detect.mock.calls.length).toBe(probes);
  } finally { gate.resolve({}); await f.close(); }
 });
 it('a launch selection becomes current, so the next inventory does not rescan', async () => {
  const f = await fixture(); const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   const calls = detect.mock.calls.length;
   await f.cli.inventory({}); await f.cli.inventory({});
   expect(detect.mock.calls.length).toBe(calls);
  } finally { await f.close(); }
 });
 it('owner-selected names are read from the login shell at launch even when the loginEnvironment capability is off, matching scan', async () => {
  // opencode is full-access-only (every capability on), so a runtime that allows a narrower launch proves the capability-off path.
  const f = await cliFixture({ adapter: 'structural', runtimeId: 'codex', loginEnvironment: async () => ({ SUBQ_API_KEY: fake, OTHER_API_KEY: 'fake-other-111', PATH: '/offline' }) });
  Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  Object.assign(f.context.cliLaunch.nativeCapabilities, { loginEnvironment: false });
  try {
   const scanned = await f.cli.inventory({ providerEnv: { codex: ['SUBQ_API_KEY'] } });
   expect(JSON.stringify(scanned)).not.toContain('missingProviderEnv');
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.launchEnvs[0]).toMatchObject({ SUBQ_API_KEY: fake });
   expect(f.launchEnvs[0]).not.toHaveProperty('OTHER_API_KEY');
  } finally { await f.close(); }
 });
 it('drops runtime ids that are not known agents from the selection', async () => {
  const f = await fixture(); const detect = vi.fn<typeof f.native.detectAgents>(async () => [f.detection]); f.native.detectAgents = detect;
  try {
   await f.cli.inventory({ providerEnv: { ghost: ['SUBQ_API_KEY'], opencode: ['SUBQ_API_KEY'] } });
   await vi.waitFor(() => expect(detect).toHaveBeenCalled());
   expect(detect).toHaveBeenLastCalledWith({ agentIds: ['opencode'] }, expect.objectContaining({ configuredEnvByAgent: { opencode: { SUBQ_API_KEY: fake } } }));
   expect(JSON.stringify(detect.mock.calls)).not.toContain('ghost');
  } finally { await f.close(); }
 });
 it('agent control parses providerEnv names and rejects malformed or denylisted ones', async () => {
  const f = await fixture(); const inventory = vi.fn(async () => ({ ok: true as const, value: { runtimes: [], launches: [] } }));
  const credential = { kind: 'service-control' as const, bearer: 'offline-control' };
  const call = ({ query }: { query: unknown }) => handleControl({ request: { method: 'GET', path: '/internal/v1/cli-runtimes', query }, credential, runtime: { ...f.runtime, inventory }, auth: { verify: () => ({ ok: true as const, value: undefined }) } });
  try {
   expect(await call({ query: { providerEnv: 'opencode:SUBQ_API_KEY,opencode:OTHER_API_KEY,opencode:SUBQ_API_KEY' } })).toMatchObject({ status: 200 });
   expect(inventory).toHaveBeenLastCalledWith({ refresh: false, providerEnv: { opencode: ['SUBQ_API_KEY', 'OTHER_API_KEY'] } });
   expect(await call({ query: { providerEnv: '' } })).toMatchObject({ status: 200 });
   expect(inventory).toHaveBeenLastCalledWith({ refresh: false, providerEnv: {} });
   const calls = inventory.mock.calls.length;
   for (const bad of ['opencode:OPENAI_API_KEY', 'opencode:NODE_OPTIONS', 'opencode:subq_api_key', 'opencode', ':SUBQ_API_KEY', 'a:B_KEY:c', 'opencode:PATH', Array.from({ length: 17 }, (_, index) => 'opencode:K' + index + '_API_KEY').join(','), Array.from({ length: 65 }, (_, index) => 'r' + index + ':SUBQ_API_KEY').join(',')])
    expect(await call({ query: { providerEnv: bad } })).toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_input' } } });
   expect(await call({ query: { providerEnv: 'x'.repeat(8193) } })).toMatchObject({ status: 400 });
   expect(inventory).toHaveBeenCalledTimes(calls);
  } finally { await f.close(); }
 });
 it('a run validates and launches against its own probe when a concurrent inventory replaces detection', async () => {
  const f = await fixture(); const own = Promise.withResolvers<typeof f.detection[]>(); const concurrent = Promise.withResolvers<typeof f.detection[]>();
  const detect = vi.fn<typeof f.native.detectAgents>().mockReturnValueOnce(own.promise).mockReturnValue(concurrent.promise);
  f.native.detectAgents = detect; fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request);
   await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(1));
   await f.cli.inventory({ providerEnv: {} });
   expect(detect).toHaveBeenCalledTimes(2);
   own.resolve([f.detection]); concurrent.resolve([{ ...f.detection, available: false }]);
   await f.entered;
   expect(f.launchEnvs).toHaveLength(1);
  } finally { own.resolve([f.detection]); concurrent.resolve([f.detection]); await f.close(); }
 });
 it('a run fails with cli_failed when its own probe rejects behind a successful concurrent inventory probe', async () => {
  const f = await fixture(); const own = Promise.withResolvers<typeof f.detection[]>(); const concurrent = Promise.withResolvers<typeof f.detection[]>();
  const detect = vi.fn<typeof f.native.detectAgents>().mockReturnValueOnce(own.promise).mockReturnValue(concurrent.promise);
  f.native.detectAgents = detect; fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request);
   await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(1));
   await f.cli.inventory({ providerEnv: {} });
   expect(detect).toHaveBeenCalledTimes(2);
   own.reject(new Error('private discovery failure')); concurrent.resolve([f.detection]);
   await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { code: 'unavailable', category: 'cli_failed' } }] }));
   expect(f.launchEnvs).toEqual([]);
  } finally { own.resolve([]); concurrent.resolve([f.detection]); await f.close(); }
 });
 it('records one login shell failure and launches with the fallback environment', async () => {
  const observe = vi.fn();
  const login = vi.fn(async () => { throw new Error(fake); });
  const f = await fixture({ observer: { observe }, loginEnvironment: login, providerEnvSource: () => ({ SUBQ_API_KEY: fake }) });
  fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(login).toHaveBeenCalledTimes(1);
   expect(f.launchEnvs[0]).toMatchObject({ SUBQ_API_KEY: fake });
   const failures = observe.mock.calls.filter(([event]) => event.outcome === 'login_environment_failed');
   expect(failures).toEqual([[expect.objectContaining({ operation: 'agent.cli.progress', runId: 'run' })]]);
   expect(JSON.stringify(failures)).not.toContain(fake);
  } finally { await f.close(); }
 });
 it('reads the login shell once per launch when the loginEnvironment capability is on', async () => {
  const login = vi.fn(loginEnvironment); const f = await fixture({ loginEnvironment: login });
  fullAccess({ fixture: f }); Object.assign(f.context.cliLaunch, { providerEnv: ['SUBQ_API_KEY'] });
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(login).toHaveBeenCalledTimes(1);
   expect(f.launchEnvs[0]).toMatchObject({ SUBQ_API_KEY: fake, PATH: '/offline' });
  } finally { await f.close(); }
 });
});

it('explicitly opts out of live sessions when Always on is disabled', async () => {
 const f = await cliFixture({ adapter: 'structural', runtimeId: 'claude' });
 try {
  const run = cliRequest({ runId: 'single', conversationId: 'chat' });
  const context = { ...f.context, settings: { ...f.context.settings, chatBehavior: { alwaysOn: false } } };
  const turn = f.cli.run({ run, context, tools: f.client.tools, signal: f.deadlineController.signal,
   executeTool: async () => ({ content: 'ok' }), onText() {}, onTextBoundary() {}, onUsage() {} });
  await vi.waitFor(() => expect(f.executorRuns).toHaveLength(1));
  await f.lifecycle.emit({ runId: run.runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'reply' } } });
  await f.finish({ runId: run.runId });
  await turn;
  expect(f.executorRuns[0].liveChat).toBe(false);
 } finally { await f.close(); }
});

it('routes owner turns through the same executor with stable, conversation-scoped live chat identity', async () => {
 const f = await cliFixture({ adapter: 'structural', runtimeId: 'claude' });
 try {
  for (const [index, [runId, conversationId]] of [['first', 'chat'], ['second', 'chat'], ['third', 'other']].entries()) {
   const run = cliRequest({ runId, conversationId });
   const turn = f.cli.run({ run, context: f.context, tools: f.client.tools, signal: f.deadlineController.signal,
    executeTool: async () => ({ content: 'ok' }), onText() {}, onTextBoundary() {}, onUsage() {} });
   await vi.waitFor(() => expect(f.executorRuns).toHaveLength(index + 1));
   await f.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'reply' } } });
   await f.finish({ runId });
   await turn;
  }
  const [{ factory }] = f.executorRuns;
  expect(f.executorRuns).toEqual(['chat', 'chat', 'other'].map(chatId => ({
   factory, liveChat: { chatId, workspaceId: 'workspace', principalId: 'owner' },
  })));
 } finally { await f.close(); }
});

// Full CLI access with tools: Open Marketing's default launch.
function fullCliAccess({ f }: { f: Awaited<ReturnType<typeof cliFixture>> }) {
 Object.assign(f.context.cliLaunch, { permissionMode: 'bypass', nativeToolAccess: true, cliParity: true, settingSources: undefined,
  nativeCapabilities: Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])) });
}

/** Stands in for OpenCode loading Jini's plugin: reads where the plugin reports to, and reports ready. */
async function loadOpenCodePlugin({ env }: { env: NodeJS.ProcessEnv }) {
 const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!);
 const entry = await attachmentFiles.readFile(new URL(config.plugin.at(-1)), 'utf8');
 const { endpoint, credential } = JSON.parse(entry.match(/plugin\(context, (\{.*\})\)/)![1]);
 const post = ({ path, body }: { path: string; body?: unknown }) => fetch(endpoint + path, { method: 'POST',
  headers: { authorization: 'Bearer ' + credential }, ...(body ? { body: JSON.stringify(body) } : {}) });
 expect((await post({ path: '/ready' })).status).toBe(204);
 return { config, askDelete: async ({ command, cwd }: { command: string; cwd: string }) =>
  (await post({ path: '/delete', body: { id: 'call', operation: { kind: 'shell', command, cwd } } })).json() };
}

// An OpenCode whose live (`acp`) process exits at once, so the turn has to run once instead.
async function openCodeWithoutLiveSession(required: Partial<Parameters<typeof cliFixture>[0]> = {}) {
 const f = await cliFixture({ ...required, adapter: 'jini', runtimeId: 'opencode', onSpawn({ child, argv }) {
  if (argv[0] !== 'acp') return;
  child.exitCode = 1; child.stdout.end(); child.stderr.end(); child.emit('exit', 1, null); child.emit('close', 1, null);
 } });
 fullCliAccess({ f });
 return f;
}

function replyFromOpenCode({ f }: { f: Awaited<ReturnType<typeof cliFixture>> }) {
 const frames = [{ type: 'step_start', part: { type: 'step-start' } }, { type: 'text', part: { type: 'text', text: 'First reply' } }, { type: 'step_finish', part: { type: 'step-finish', reason: 'stop' } }];
 f.child.stdout.write(frames.map(frame => JSON.stringify({ ...frame, sessionID: 'ses_fixture' }) + '\n').join(''));
}

const oneRun = (f: Awaited<ReturnType<typeof cliFixture>>) => vi.waitFor(() => {
 const launch = f.launches.at(-1);
 expect(launch?.argv[0]).toBe('run');
 return launch!;
});

it('runs a full-access OpenCode chat once with the delete card when its live session cannot open, then resumes it', async () => {
 const first = await openCodeWithoutLiveSession();
 const next = await openCodeWithoutLiveSession({ cwd: first.root, home: first.home });
 try {
  const asked = vi.fn(first.client.executeTool);
  first.client.executeTool = asked;
  // The card goes through OM's execute tool; both turns offer the same tools, so the session still matches.
  for (const f of [first, next]) Object.assign(f.client, { tools: [...f.client.tools, { name: META_TOOLS.execute, description: 'Run an OM tool', effects: ['write'], inputSchema: { type: 'object' } }] });
  expect(await first.runtime.startRun(first.request)).toMatchObject({ ok: true });
  const launch = await oneRun(first);
  expect(first.launches[0].argv[0]).toBe('acp');
  const { askDelete } = await loadOpenCodePlugin({ env: launch.env });
  // The app's own approval port puts the delete on a card, and an unapproved card refuses it.
  expect(await askDelete({ command: 'rm fixture.txt', cwd: first.root })).toMatchObject({ approved: false });
  expect(asked).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ call: expect.objectContaining({ input: expect.objectContaining({ input: expect.objectContaining({ action: 'delete' }) }) }) }));
  replyFromOpenCode({ f: first });
  await first.finish(); await first.ended;
  expect(first.publications.at(-1)).toMatchObject({ kind: 'ended', payload: { cliSession: { sessionRef: 'ses_fixture' } } });

  Object.assign(next.context, { cliSession: (first.publications.at(-1)!.payload as { cliSession: unknown }).cliSession });
  await next.runtime.startRun(next.request);
  const resumed = await oneRun(next);
  expect(resumed.argv.join(' ')).toContain('-s ses_fixture');
 } finally { await first.close(); await next.close(); }
});

/** OpenCode's live process: loads the plugin, then answers Jini's ACP requests. Records each request. */
function liveOpenCode() {
 const requests: { method: string; params: Record<string, unknown> }[] = [];
 function onSpawn({ child, argv, env }: Parameters<NonNullable<Parameters<typeof cliFixture>[0]['onSpawn']>>[0]) {
  if (argv[0] !== 'acp') return;
  const loaded = loadOpenCodePlugin({ env });
  const send = (frame: Record<string, unknown>) => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  const answer = async ({ line }: { line: string }) => {
   const { id, method, params } = JSON.parse(line);
   await loaded;
   if (!method || id === undefined) return;
   requests.push({ method, params });
   if (method !== 'session/prompt') return send({ id, result: { protocolVersion: 1, sessionId: 'ses_fixture', agentCapabilities: { loadSession: true } } });
   send({ method: 'session/update', params: { sessionId: 'ses_fixture', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Live reply' } } } });
   send({ id, result: { stopReason: 'end_turn' } });
  };
  child.stdin.on('data', chunk => String(chunk).trim().split('\n').forEach(line => void answer({ line })));
 }
 return { requests, onSpawn };
}

it('runs a full-access OpenCode chat on its live session and resumes its session id', async () => {
 const agent = liveOpenCode();
 const first = await cliFixture({ adapter: 'jini', runtimeId: 'opencode', onSpawn: agent.onSpawn });
 const next = await cliFixture({ adapter: 'jini', runtimeId: 'opencode', onSpawn: agent.onSpawn, cwd: first.root, home: first.home });
 try {
  for (const f of [first, next]) fullCliAccess({ f });
  await first.runtime.startRun(first.request); await first.ended;
  expect(first.publications.at(-1)).toMatchObject({ kind: 'ended', payload: { cliSession: { sessionRef: 'ses_fixture' } } });
  Object.assign(next.context, { cliSession: (first.publications.at(-1)!.payload as { cliSession: unknown }).cliSession });
  await next.runtime.startRun(next.request); await next.ended;
  expect(next.publications.at(-1)?.kind).toBe('ended');
  expect([...first.launches, ...next.launches].map(launch => launch.argv[0])).toEqual(['acp', 'acp']);
  expect(agent.requests).toContainEqual({ method: 'session/load', params: expect.objectContaining({ sessionId: 'ses_fixture' }) });
 } finally { await first.close(); await next.close(); }
});

// OpenCode reads OM's tool endpoint and token from its environment at spawn, and both change every turn.
it('starts a new OpenCode live process for each turn so none keeps an earlier tool token', async () => {
 let turn = 0;
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'opencode', onSpawn: liveOpenCode().onSpawn, async prepareBridge() {
  turn++;
  return { url: 'http://127.0.0.1:' + (39000 + turn) + '/mcp', token: 'turn-' + turn, async close() {} };
 } });
 try {
  fullCliAccess({ f });
  for (const runId of ['first', 'second']) await f.cli.run({ run: cliRequest({ runId }), context: f.context, tools: f.client.tools,
   signal: f.deadlineController.signal, executeTool: async () => ({ content: 'ok' }), onText() {}, onTextBoundary() {}, onUsage() {} });
  expect(f.launches.map(launch => launch.env.OPENCODE_CONFIG_CONTENT!.match(/turn-\d/g))).toEqual([['turn-1'], ['turn-2']]);
  expect(f.stopped.map(pids => pids.toSorted())).toEqual([[123456, 123457]]);
 } finally { await f.close(); }
});

it('keeps OpenCode shell and file edits off and fails the run when the delete hook never loads', async () => {
 const f = await openCodeWithoutLiveSession();
 try {
  await f.runtime.startRun(f.request);
  const launch = await oneRun(f);
  const { permission, agent } = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT!);
  for (const rules of [permission, agent.build.permission]) expect(Object.values(rules)).toEqual(['deny', 'deny', 'deny']);
  replyFromOpenCode({ f });
  await f.finish(); await f.ended;
  expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { detail: expect.stringContaining('DELETE_APPROVAL_UNAVAILABLE') } });
  expect(f.publications.some(event => event.kind === 'ended')).toBe(false);
 } finally { await f.close(); }
});

it('opens a live single turn and holds a native delete for approval with Always on disabled', async () => {
 const decision = Promise.withResolvers<{ approved: boolean }>();
 const requestApproval = vi.fn(() => decision.promise);
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'claude', live: true, deleteFixture: 'fixture.txt',
  executorOptions: { nativeDeleteApproval: { requestApproval } } });
 try {
  await attachmentFiles.writeFile(join(f.root, 'fixture.txt'), 'keep this file');
  Object.assign(f.context.settings, { chatBehavior: { alwaysOn: false } });
  expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
  await f.entered;
  await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledExactlyOnceWith(
   expect.objectContaining({ mode: 'targets', targets: [expect.objectContaining({ requestedPath: 'fixture.txt' })] }),
   expect.objectContaining({ turnId: f.request.runId }),
  ));
  expect(f.publications.some(event => event.kind === 'delta')).toBe(false);
  decision.resolve({ approved: false });
  await f.ended;
  const wire = f.prompts.map(frame => JSON.parse(frame));
  expect(wire).toContainEqual(expect.objectContaining({ type: 'control_response', response: expect.objectContaining({
   request_id: 'fixture-delete', response: { hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' }) },
  }) }));
  expect(f.publications.at(-1)?.kind).toBe('ended');
  expect(await attachmentFiles.readFile(join(f.root, 'fixture.txt'), 'utf8')).toBe('keep this file');
 } finally { decision.resolve({ approved: false }); await f.close(); }
});

it('keeps one Claude child per conversation and rebinds the bridge for each owner turn', async () => {
 let bridge = 0;
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'claude', live: true, async prepareBridge() {
  bridge++;
  return { url: 'http://127.0.0.1:' + (39000 + bridge) + '/mcp', token: 'turn-' + bridge, async close() {} };
 } });
 try {
  for (const [runId, conversationId] of [['first', 'chat'], ['second', 'chat'], ['third', 'other']]) {
   const onText = vi.fn();
   await f.cli.run({ run: cliRequest({ runId, conversationId }), context: f.context, tools: f.client.tools,
    signal: f.deadlineController.signal, executeTool: async () => ({ content: 'ok' }), onText, onTextBoundary() {}, onUsage() {} });
   expect(onText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Live reply' }));
  }
  expect(f.launches).toHaveLength(2);
  expect(f.mcp).toEqual([1, 2, 3].map(turn => expect.objectContaining({
   url: 'http://127.0.0.1:' + (39000 + turn) + '/mcp', headers: { Authorization: 'Bearer turn-' + turn },
  })));
  await f.executors.closeLiveChats({ chatId: 'chat' });
  expect(f.stopped.map(pids => pids.toSorted())).toEqual([[123456, 123457]]);
  await f.executors.closeLiveChats({ shutdown: true });
  expect(f.stopped.map(pids => pids.toSorted())).toEqual([[123456, 123457], [123458, 123459]]);
 } finally { await f.close(); }
});

it.each([
 { answer: 'cancelled', reply: { hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' }) } },
 // An empty hook reply lets the CLI carry on with the delete.
 { answer: 'completed', reply: {} },
])('starts a default run, shows an approval card for a native delete and obeys a $answer answer', async ({ answer, reply }) => {
 const f = await cliFixture({ adapter: 'jini', runtimeId: 'claude', live: true, deleteFixture: 'fixture.txt' });
 const owner = Promise.withResolvers<void>();
 const asked: { name: string; input: unknown }[] = [];
 let operationId = '';
 Object.assign(f.client, {
  tools: [...f.client.tools, { name: META_TOOLS.execute, description: 'Run an OM tool', effects: ['write'], inputSchema: { type: 'object' } }],
  executeTool: async ({ call }: Parameters<typeof f.client.executeTool>[0]) => {
   asked.push({ name: call.name, input: call.input }); operationId = call.operationId;
   return { ok: true, value: { status: 'pending', operationId } };
  },
  readCard: async () => ({ ok: true, value: { cardId: 'card', operationId, argumentsDigest: 'a'.repeat(64), arguments: {},
   allowedChoices: ['allow', 'cancel'], expiresAt: 200000, classification: 'destructive' } }),
  wait: async () => { await owner.promise; },
  operation: async () => ({ ok: true, value: answer === 'completed'
   ? { status: 'completed', operationId, output: { status: 'approved' } } : { status: 'cancelled', operationId } }),
 });
 const confirmations = () => f.publications.filter(event => (event.payload as { type?: string }).type === 'confirmation');
 try {
  // Full CLI access with the person's own MCP servers on: Open Marketing's default.
  Object.assign(f.context.cliLaunch, { permissionMode: 'bypass', nativeToolAccess: true, cliParity: true, settingSources: undefined,
   nativeCapabilities: Object.fromEntries(Object.keys(f.context.cliLaunch.nativeCapabilities).map(key => [key, true])) });
  await attachmentFiles.writeFile(join(f.root, 'fixture.txt'), 'keep this file');
  expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
  await f.entered;
  await vi.waitFor(() => expect(confirmations()).toHaveLength(1));
  expect(asked).toEqual([{ name: META_TOOLS.execute, input: { toolId: 'om_agent_action_approval',
   input: expect.objectContaining({ action: 'delete', title: 'Delete from this computer?',
    details: [expect.objectContaining({ value: expect.stringContaining('fixture.txt') })] }) } }]);
  expect(f.prompts.join('')).not.toContain('permissionDecision');
  owner.resolve();
  await f.ended;
  expect(f.prompts.map(frame => JSON.parse(frame))).toContainEqual(expect.objectContaining({ type: 'control_response', response: expect.objectContaining({
   request_id: 'fixture-delete', response: reply,
  }) }));
  expect(f.publications.at(-1)?.kind).toBe('ended');
 } finally { owner.resolve(); await f.close(); }
});

it('refuses malformed image bytes before launching a CLI', async () => {
 const f = await cliFixture({ adapter: 'jini', bridgeFails: true });
 Object.assign(f.context, { images: [{ mimeType: 'image/png', data: 'AAAA' }] });
 try {
  await f.runtime.startRun(f.request); await f.ended;
  expect(f.prepared()).toBe(0);
  expect(f.launches).toEqual([]);
  expect(f.publications.at(-1)?.kind).toBe('error');
 } finally { await f.close(); }
});

it('records a real failed child with a masked diagnostic tail on its turn', async () => {
 const { spawn } = await import('node:child_process');
 const records: object[] = [];
 const f = await cliFixture({ adapter: 'jini', observer: { observe(event) { records.push(event); } },
  spawnProcess: () => spawn(process.execPath, ['-e', "console.error('private-message fixture-key --prompt text\\nECONNREFUSED'); process.exitCode = 17"]),
 });
 try {
  await f.runtime.startRun(f.request);
  await f.entered;
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('error'), { timeout: 5000 });
  const exit = records.find(event => 'outcome' in event && event.outcome === 'child_exited');
  expect(exit).toMatchObject({ runId: f.request.runId, traceId: f.request.context.traceId,
   process: { exitCode: 17, signal: null, durationMs: expect.any(Number), attempt: 1, stderrTail: 'ECONNREFUSED' } });
  expect(JSON.stringify(exit)).not.toMatch(/fixture-key|private-message|--prompt/);
 } finally { await f.close(); }
});

it('reports signal and late stderr once on delayed close', async () => {
 const observe = vi.fn();
 const f = await cliFixture({ adapter: 'jini', observer: { observe } });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  f.child.signalCode = 'SIGTERM';
  f.child.emit('exit', null, 'SIGTERM');
  const exits = () => observe.mock.calls.filter(([event]) => event.outcome === 'child_exited');
  expect.soft(exits()).toHaveLength(0);
  f.child.stderr.write('ECONNREFUSED');
  f.child.stdout.end(); f.child.stderr.end();
  f.child.emit('close', null, 'SIGTERM');
  await f.ended;
  expect(exits()).toHaveLength(1);
  expect(exits()[0]![0].process).toMatchObject({ signal: 'SIGTERM', stderrTail: 'ECONNREFUSED' });
 } finally { await f.close(); }
});
