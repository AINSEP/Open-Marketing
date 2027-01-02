/** The real embedded engine, its native server process included, behind Open Marketing's own turn runner. */
import * as files from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { META_TOOLS, startMcpHttpToolServer } from '@jini-ai/mcp';
import type { AssistantContext, RunEvent, StartRunRequest, ToolCall } from '@open-marketing/contracts';
import { vi } from 'vitest';
import type { ModelToolReply, RunDocument } from '../../src/ports.js';
import { prepareCliBridge } from '../../src/runtime/cli-bridge.js';
import { createBuiltInEngine } from '../../src/runtime/engine.js';
import { createModelRuntime, type ModelClient } from '../../src/runtime/model.js';
import { startModelService, type ScriptedReply, type WireProtocol } from './model-service.js';

export const runToken = 'run-fixture-'.padEnd(64, 'x');
export const appTool = 'open-marketing_' + META_TOOLS.execute;
type Overrides = { documents?: RunDocument[]; screen?: StartRunRequest['screen']; context?: Partial<AssistantContext>; prompt?: string; replyLength?: StartRunRequest['replyLength']; token?: string };

/** @param required.owner What the person answers on an approval card. */
export async function engineFixture(required: { protocol: WireProtocol; script: ScriptedReply[]; owner?: 'approve' | 'decline';
 tool?(call: ToolCall): ModelToolReply | Promise<ModelToolReply>; loadHarness?: Parameters<typeof createBuiltInEngine>[0]['loadHarness'] }) {
 const root = await files.realpath(await files.mkdtemp(join(tmpdir(), 'om-engine-')));
 const home = join(root, 'home');
 await files.mkdir(home);
 const service = await startModelService({ protocol: required.protocol, token: runToken, script: required.script });
 const cards: { action: string; title: string; text: string }[] = []; const calls: ToolCall[] = []; const published: RunEvent[] = [];
 const deadline = new AbortController();
 const settings = { mode: 'model' as const, provider: 'fixture-service', model: service.model, connectionId: 'connection' };
 let documents: RunDocument[] | undefined;
 let context: AssistantContext = { settings, protocol: required.protocol, messages: [] };
 const client: ModelClient = { brokerBaseUrl: service.brokerBaseUrl, system: 'You are the Open Marketing assistant.',
  tools: [{ name: META_TOOLS.execute, description: 'Run an Open Marketing tool', effects: ['write'], inputSchema: { type: 'object', properties: { toolId: { type: 'string' }, input: { type: 'object' } } } }],
  deadline: () => ({ signal: deadline.signal, dispose() {} }), load: async () => ({ ok: true, value: { ...context, ...(documents ? { documents } : {}) } }),
  async publish({ event }) { published.push(event); return { ok: true, value: undefined }; },
  async executeTool({ call }): Promise<ModelToolReply> {
   const input = call.input as { toolId: string; input: { action: string; title: string } };
   if (input.toolId !== 'om_agent_action_approval') { calls.push(call); return required.tool?.(call) ?? { ok: true, value: { status: 'completed', output: { state: 'paused' } } }; }
   cards.push({ action: input.input.action, title: input.input.title, text: JSON.stringify(input.input) });
   if (required.owner === 'approve') return { ok: true, value: { status: 'completed', output: { status: 'approved' } } };
   return { ok: true, value: { status: 'pending', operationId: call.operationId! } };
  },
  operation: async ({ operationId }) => ({ ok: true, value: { operationId, status: 'cancelled' } }), wait: async () => {},
 };
 const sessionDirectory = join(root, 'engine-sessions');
 const environment = async () => ({ PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, '.config') });
 const engine = createBuiltInEngine({ loadHarness: required.loadHarness ?? (() => import('@jini-ai/agent-harness/opencode')), fs: files, fetch, environment,
  prepareBridge: input => prepareCliBridge({ ...input, startHttp: startMcpHttpToolServer, fetch }), workspaceRoot: join(root, 'cli-workspaces'), sessionDirectory });
 let id = 0;
 const runtime = createModelRuntime({ clock: { now: () => 1000 }, ids: { next: () => 'id-' + ++id }, client, engine });
 async function start({ context: changes, prompt = 'Find my campaign', replyLength, screen, documents: files, token = runToken }: Overrides = {}) {
  context = { ...context, messages: [], ...changes };
  documents = files;
  const runId = 'run-' + ++id; const scope = { ownerId: 'owner', workspaceId: 'workspace' };
  const started = await runtime.startRun({ protocolVersion: 1, agentInstanceId: 'agent', conversationId: 'chat', runId, runBearer: token, prompt, ...(replyLength ? { replyLength } : {}), ...(screen ? { screen } : {}),
   context: { scope, principal: { kind: 'agent', agentInstanceId: 'agent', runId }, runId, correlationId: 'correlation', traceId: 'trace' },
   grant: { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', conversationId: 'chat', runId, scope, capabilities: ['context', 'events', 'model'], expiresAt: 10000, authenticationEpoch: 1000, revoked: false } });
  if (!started.ok) throw new Error(started.error.message);
  return runId;
 }
 async function events({ runId }: { runId: string }) {
  const result = await runtime.events({ runId, after: 0, limit: 1000 });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
 }
 /** Run one turn to its end. */
 async function ask(input: Overrides = {}) {
  const runId = await start(input);
  const all = await vi.waitFor(async () => {
   const seen = await events({ runId });
   if (!['ended', 'error', 'cancelled'].includes(seen.at(-1)?.kind ?? '')) throw new Error('Still running: ' + JSON.stringify(seen.at(-1)));
   return seen;
  }, { timeout: 40_000, interval: 50 });
  return { end: all.at(-1)!, events: all, text: all.flatMap(({ kind, payload }) => kind === 'delta' ? [(payload as { text: string }).text] : []).join('') };
 }
 const workspace = async () => join(root, 'cli-workspaces', (await files.readdir(join(root, 'cli-workspaces')))[0]);
 return { service, runtime, engine, root, home, sessionDirectory, cards, calls, published, start, ask, events, workspace, settings,
  async close() { deadline.abort(); await runtime.dispose({}); await service.close(); await files.rm(root, { recursive: true, force: true }); } };
}
