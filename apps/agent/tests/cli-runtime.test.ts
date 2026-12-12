/** Written for Cloud only. Synthetic process pipes are not real CLI/message acceptance. */
import * as attachmentFiles from 'node:fs/promises';
import { join } from 'node:path';
import { stageCliImages } from '../src/runtime/cli-attachments.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createNativeAgentRuntime } from '@jini-ai/agent-runtime';
import { cliFixture, cliRequest, locked } from './support/cli.js';
import { safeCliArgv, frozenCliArgv, frozenCliMismatch } from '../src/runtime/cli.js';
import { handleControl } from '../src/inbound/control.js';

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
   expect(f.publications.map(event => event.kind)).toEqual(['started', 'agent_plugins', 'delta', 'ended']);
   expect(JSON.stringify(f.publications)).not.toContain('Private native diagnostic');
  } finally { await f.close(); }
 });
 it('uses Jini discovery freshness during sends and forces refresh only on an explicit rescan', async () => {
  const f = await cliFixture({ adapter }); const detect = vi.spyOn(f.native, 'detectAgents');
  try {
   await f.runtime.startRun(f.request); await f.entered;
   expect(detect).toHaveBeenCalledWith({}, { force: undefined });
   await f.emitText({ text: 'Cached discovery reply' }); await f.finish();
   await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
   await f.cli.inventory({ refresh: true });
   expect(detect).toHaveBeenLastCalledWith({}, { force: true });
  } finally { detect.mockRestore(); await f.close(); }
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
 it('bridge preparation failure has zero executor/inference spawns and a closed notice', async () => {
  const f = await cliFixture({ adapter, bridgeFails: true });
  try {
   await f.runtime.startRun(f.request);
   await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { code: 'unavailable', category: 'bridge_failed' } }] }));
   expect(f.factories()).toBe(0); expect(f.launches).toEqual([]);
  } finally { await f.close(); }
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
   expect(f.prepared()).toBe(0); expect(f.factories()).toBe(0); expect(f.launches).toEqual([]);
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

it('launches the signed-in browser alongside the strict OM bridge with only observational Chrome tools allowed', async () => {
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
   'mcp__jini', 'mcp__claude-in-chrome__tabs_context_mcp', 'mcp__claude-in-chrome__read_page',
   'mcp__claude-in-chrome__get_page_text', 'mcp__claude-in-chrome__find',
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

it.each(['missing', 'not-installed', 'full-access', 'no-bridge'] as const)('rejects %s before inference and never switches runtime', async reason => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  if (reason === 'missing') f.detection.authStatus = 'missing';
  if (reason === 'not-installed') f.detection.available = false;
  if (reason === 'full-access') f.detection.fullCliAccessOnly = true;
  if (reason === 'no-bridge') f.detection.mcpHttp = false;
  await f.runtime.startRun(f.request);
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error' }] }));
  expect(f.launches).toEqual([]); expect(f.prepared()).toBe(0);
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
it('oversized unterminated native output is bounded and cannot produce a success event', async () => {
 const f = await cliFixture({ adapter: 'jini' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  f.child.stdout.write('x'.repeat(2097153));
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { category: 'cli_failed' } }] }));
  expect(f.child.stdout.destroyed).toBe(true); expectStoppedProcessTree({ stopped: f.stopped });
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
  expect(f.factories()).toBe(0);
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
  await vi.waitFor(() => expect(detect).toHaveBeenCalledWith({}, { force: true }));
  expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: expect.arrayContaining([expect.objectContaining({ discoveryPending: true })]) } });
  forced.resolve([f.detection]);
  await vi.waitFor(async () => expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [expect.objectContaining({ discoveryPending: false, installed: true })] } }));
 } finally { first.resolve([]); forced.resolve([f.detection]); await f.close(); }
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
  await f.runtime.startRun(f.request); await f.entered; await f.nativeReceipt(); await f.finish();
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { category: 'cli_failed' } }] }));
 } finally { await f.close(); }
});

it('the actual Jini adapter rejects mismatched effort at the spawn boundary with zero inference spawns', async () => {
 const f = await cliFixture({ adapter: 'jini', model: 'gpt-5.5' });
 try {
  Object.assign(f.context.settings, { effort: 'high' });
  Object.assign(f.context.cliLaunch, { effortArgv: ['-c', 'model_reasoning_effort="low"'] });
  await f.runtime.startRun(f.request);
  await vi.waitFor(async () => expect(await f.runtime.events({ runId: 'run', after: 0, limit: 100 })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error', payload: { category: 'unsupported_model' } }] }));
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

for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' receives scoped images and removes them after the run', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 const images = [{ mimeType: 'image/png' as const, data: Buffer.from('offline image bytes').toString('base64') }];
 Object.assign(f.context, { images });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  const cwd = f.launches[0].cwd!;
  const [directory] = (await attachmentFiles.readdir(cwd)).filter(name => name.startsWith('.om-chat-'));
  const path = join(cwd, directory, '0.png');
  expect(directory).toMatch(/^\.om-chat-[a-f0-9]{64}-/);
  expect(await attachmentFiles.readFile(path, 'utf8')).toBe('offline image bytes');
  expect((await attachmentFiles.stat(path)).mode & 0o777).toBe(0o400);
  if (runtimeId === 'codex') expect(f.launches[0].argv).toContain(path);
  await f.emitText({ text: 'Saw supplied image' }); await f.finish();
  await vi.waitFor(async () => expect(attachmentFiles.stat(join(cwd, directory))).rejects.toMatchObject({ code: 'ENOENT' }));
  expect(f.publications.at(-1)?.kind).toBe('ended');
 } finally { await f.close(); }
});
for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' receives a scoped document path and removes its private copy on Stop', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 const marker = 'private document body';
 const documents = [{ name: 'Résumé.csv', bytes: new TextEncoder().encode(marker) }];
 Object.assign(f.context, { documents, attachments: [{ path: 'archive-ref', name: 'package.zip', kind: 'file', size: 70000 }] });
 const stdin: string[] = [];
 f.child.stdin.on('data', (chunk: Buffer) => { stdin.push(chunk.toString()); });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  const cwd = f.launches[0].cwd!;
  const [directory] = (await attachmentFiles.readdir(cwd)).filter(name => name.startsWith('.om-chat-'));
  const entries = await attachmentFiles.readdir(join(cwd, directory));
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
 const run = cliRequest({ runId: '../../outside' });
 const images = Array(2).fill({ mimeType: 'image/png', data: 'AAAA' });
 const writeFile = vi.fn(attachmentFiles.writeFile).mockImplementationOnce(attachmentFiles.writeFile).mockRejectedValueOnce(new Error('disk unavailable'));
 try {
  await expect(stageCliImages({ fs: { ...attachmentFiles, writeFile }, root: f.root, run, images })).rejects.toThrow('disk unavailable');
  expect(await attachmentFiles.readdir(f.root)).toEqual([]);
 } finally { await f.close(); }
});

it('removes staged images when bridge setup fails before any CLI launch', async () => {
 const f = await cliFixture({ adapter: 'jini', bridgeFails: true });
 Object.assign(f.context, { images: [{ mimeType: 'image/png', data: 'AAAA' }] });
 try {
  await f.runtime.startRun(f.request); await f.ended;
  const [workspace] = await attachmentFiles.readdir(f.root);
  expect(workspace).toMatch(/^\.om-session-/);
  expect(await attachmentFiles.readdir(join(f.root, workspace))).toEqual([]);
  expect(f.launches).toEqual([]);
  expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { category: 'bridge_failed' } });
 } finally { await f.close(); }
});

for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' contains late completion after runtime disposal and run eviction', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 try { await f.runtime.startRun(f.request); await f.entered; }
 finally { await f.close(); }
 await vi.waitFor(async () => expect(await f.lifecycle.get({ runId: f.request.runId })).toBeUndefined());
 const before = [...f.publications];
 const finish = vi.spyOn(f.lifecycle, 'finish');
 try {
  await f.finish();
  await vi.waitFor(() => expect(finish).toHaveBeenCalled());
  await expect(finish.mock.results[0].value).rejects.toThrow('unknown run');
  expect(f.publications).toEqual(before);
 } finally { finish.mockRestore(); }
});
for (const runtimeId of ['codex', 'claude']) it(runtimeId + ' contains an unknown-run completion failure without late success', async () => {
 const f = await cliFixture({ adapter: 'jini', runtimeId });
 const finish = vi.spyOn(f.lifecycle, 'finish').mockRejectedValueOnce(new Error('RunLifecycle: unknown run "run"'));
 try {
  await f.runtime.startRun(f.request); await f.entered; await f.emitText({ text: 'Before eviction' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { category: 'cli_failed' } }));
  expect(f.publications.some(event => event.kind === 'ended')).toBe(false);
 } finally { finish.mockRestore(); await f.close(); }
});

for (const costUsd of [0.125, -1, 'bad', undefined]) it('projects bounded native usage: ' + String(costUsd), async () => {
 const f = await cliFixture({ adapter: 'structural' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitNative({ event: 'agent', data: { type: 'usage', usage: { input_tokens: 12, output_tokens: 3 }, costUsd } } as Parameters<typeof f.emitNative>[0]);
  await f.emitText({ text: 'Done' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('ended'));
  expect(f.publications.at(-1)?.payload).toEqual({ usage: { inputTokens: 12, outputTokens: 3, ...(costUsd === 0.125 ? { costUsdMicros: '125000' } : {}) } });
 } finally { await f.close(); }
});

it('keeps a reported native cost when a later usage snapshot contains only tokens', async () => {
 const f = await cliFixture({ adapter: 'structural' });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitNative({ event: 'agent', data: { type: 'usage', costUsd: 0.125 } });
  await f.emitNative({ event: 'agent', data: { type: 'usage', usage: { input_tokens: 12, output_tokens: 3 } } });
  await f.emitText({ text: 'Done' }); await f.finish();
  await vi.waitFor(() => expect(f.publications.at(-1)).toMatchObject({ kind: 'ended', payload: { usage: {
   inputTokens: 12, outputTokens: 3, costUsdMicros: '125000',
  } } }));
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
  await vi.waitFor(() => expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { category: 'cli_failed' } }), { timeout: 600 });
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
