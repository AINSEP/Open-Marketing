/** "Use API" turns on the coding agent that ships with the app. Jini's harness owns the agent and its server process;
 * this binds Open Marketing's tools, cards, workspace, chat history and run token to it.
 * The harness is driven directly, not through createAgentHarnessByokTurn. That helper can take the same tools, MCP servers,
 * approval policy and environment through its createAgent function. But it returns nothing, reports the result and any error
 * as events, and closes the agent after one run, while a turn here reads the result and may ask the same running engine again. */
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentHarnessEvent, AgentHarnessOptions } from '@jini-ai/agent-harness';
import type { ModelEngine, ModelEngineTurn } from '../ports.js';
import { createCliApprovals, type CliApprovalRun } from './cli-approvals.js';
import { prepareCliWorkspace, type AttachmentFiles } from './cli-attachments.js';
import type { CliBridge, prepareCliBridge } from './cli-bridge.js';
import { nativeErrorText, serviceFailure } from './cli-failure.js';
import { startModelGate, type ModelGate } from './engine-gate.js';
import { deleteEngineChat, openEngineChat, type SessionFiles } from './engine-sessions.js';
import { toolStepLimitReason } from './reply-limit.js';

interface Dependencies {
 /** Called on the first turn, so starting the app never loads the engine. */
 loadHarness(): Promise<Pick<typeof import('@jini-ai/agent-harness/opencode'), 'createAgentHarness'>>;
 prepareBridge(required: Pick<Parameters<typeof prepareCliBridge>[0], 'tools' | 'signal' | 'executeTool'>): Promise<CliBridge>;
 /** What the engine and its shell commands may see; never the agent process's own environment. */
 environment(): Promise<NodeJS.ProcessEnv>;
 fs: AttachmentFiles & SessionFiles; fetch: typeof fetch;
 /** Where local CLIs work too: one folder per chat. */
 workspaceRoot: string; sessionDirectory: string;
}
type Turn = { deps: Dependencies; turn: ModelEngineTurn; approvals: Approvals; signal: AbortSignal; cwd: string; gate: ModelGate; bridge?: CliBridge };
type Failure = { error: Error; refused?: boolean };
type Approvals = ReturnType<typeof createCliApprovals>;

/** The version part of each protocol's address below the broker's provider address. */
const versionPaths = { anthropic: '/v1', openai: '', google: '/v1beta' };
type Provider = keyof typeof versionPaths;
const appServer = 'open-marketing';
/** The same number of steps the direct model path allows in one turn. */
const maxSteps = 100;
/** The harness's own cards are off because every call outside the app goes to the app's approval gate instead. */
const gateDecides = { deletion: false, spending: false, outbound: false, access: false, toolChanges: false, browserActions: false };
/** The prompt replaces one that introduces a command-line coding tool and keeps answers to a few lines.
 * The plugin sends every agent's shell commands and file edits through the harness, which asks before a delete. */
const engineSettings = JSON.stringify({ plugin: [fileURLToPath(new URL('./engine-permissions' + extname(import.meta.url), import.meta.url))],
 agent: { build: { prompt: 'Follow the assistant instructions below. Use your tools to do the work.' } } });

/** Construction performs no I/O. @example createBuiltInEngine({ loadHarness, prepareBridge, environment, fs, fetch, workspaceRoot, sessionDirectory }) */
export function createBuiltInEngine(deps: Dependencies): ModelEngine {
 const active = new Map<string, CliApprovalRun>();
 const approvals = createCliApprovals({ runFor: ({ runId }) => active.get(runId) });
 /** The last turn of each chat. A stopped one is still storing its session when the person writes again. */
 const turns = new Map<string, { signal: AbortSignal; ended: Promise<void> }>();
 return {
  async run(turn) {
   const { runId, context } = turn.run;
   const ended = new AbortController();
   const signal = AbortSignal.any([turn.signal, ended.signal]);
   const chat = chatKey({ principalId: context.scope.ownerId, chatId: turn.run.conversationId });
   const previous = turns.get(chat);
   const { promise, resolve } = Promise.withResolvers<void>();
   const current = { signal, ended: promise };
   turns.set(chat, current);
   active.set(runId, { principalId: context.scope.ownerId, signal, executeTool: turn.executeTool });
   try {
    if (previous?.signal.aborted) await previous.ended;
    return await runTurn({ deps, turn, approvals, signal, stop: () => ended.abort() });
   } finally {
    ended.abort(); active.delete(runId); resolve();
    if (turns.get(chat) === current) turns.delete(chat);
   }
  },
  closeChat: input => deleteEngineChat({ fs: deps.fs, directory: deps.sessionDirectory, chatId: chatKey(input) }),
 };
}

function chatKey({ principalId, chatId }: { principalId: string; chatId: string }): string { return JSON.stringify([principalId, chatId]); }

async function runTurn(required: Pick<Turn, 'deps' | 'turn' | 'approvals' | 'signal'> & { stop(): void }): Promise<{ stopReason: string }> {
 const { deps, turn, signal } = required;
 const provider = (Object.keys(versionPaths) as Provider[]).find(name => name === turn.protocol);
 if (!provider) throw new Error('The built-in assistant cannot use the ' + turn.protocol + ' protocol.');
 const cwd = await prepareCliWorkspace({ fs: deps.fs, root: deps.workspaceRoot, run: turn.run });
 let failure: Failure | undefined;
 const failed = (cause: Failure) => { failure ??= cause; required.stop(); };
 const gate = await startModelGate({ target: turn.brokerUrl + versionPaths[provider], fetch: deps.fetch, signal,
  // An overloaded service, a limit or a wrong key passes. Anything else may be about what the session holds.
  failed: ({ error }) => failed({ error, refused: !serviceFailure({ text: error.message }) }) });
 // A refused tool answers with its reason. One that throws has no answer, such as an unknown outcome, and must not be tried again.
 const executeTool: ModelEngineTurn['executeTool'] = input => turn.executeTool(input).catch((error: Error) => { failed({ error }); throw error; });
 try {
  const bridge = turn.tools.length ? await deps.prepareBridge({ tools: turn.tools, signal, executeTool }) : undefined;
  try { return await askEngine({ ...required, cwd, gate, bridge }, { provider, failure: () => failure }); }
  finally { await bridge?.close({}); }
 } finally { await gate.close(); }
}

async function askEngine(required: Turn, { provider, failure }: { provider: Provider; failure(): Failure | undefined }): Promise<{ stopReason: string }> {
 const { deps, turn, signal, gate } = required;
 const { runId, conversationId, context: { scope } } = turn.run;
 const chatId = chatKey({ principalId: scope.ownerId, chatId: conversationId });
 const { createAgentHarness } = await loadEngine(required);
 const chat = await openEngineChat({ fs: deps.fs, directory: deps.sessionDirectory, chatId, context: turn.context, note: turn.historyNote,
  turnBytes: Buffer.byteLength(turn.prompt) + turn.images.reduce((total, { data }) => total + data.length, 0) });
 const agent = createAgentHarness({ ...await harnessOptions(required), provider });
 const events = engineEvents({ turn, exactSecrets: secrets(required) });
 try {
  const ask = () => agent.run({ prompt: chat.withUnsent(turn), systemPrompt: turn.system, history: chat.history, chatId, runId, signal,
   attachments: imageAttachments({ turn }), limits: { maxSteps }, onEvent: events.receive });
  let result = await ask();
  // JINI gap: every engine server takes the same port, so a turn's first message can go out on a connection left from the
  // last server and be lost. Nothing has reached the model then, and the running engine takes the message a second time.
  if (events.lostConnection() && !gate.used()) {
   await chat.restore();
   events.forget();
   result = await ask();
  }
  // Kept however the turn ended, so the next message does not repeat steps already done.
  await chat.save({ text: turn.run.savedText ?? turn.run.prompt, prompt: turn.prompt, reply: events.reply(), exactSecrets: secrets(required) },
   { asked: gate.used() || result.reason === 'done', refused: failure()?.refused });
  const failed = failure();
  if (failed) throw failed.error;
  if (result.limit) return { stopReason: toolStepLimitReason };
  if (result.reason !== 'done') throw new Error(events.error());
  return { stopReason: gate.outputLimitReached() ? 'output_limit' : 'stop' };
 } finally { await agent.dispose?.(); }
}

function loadEngine({ deps }: Pick<Turn, 'deps'>) {
 return deps.loadHarness().catch((error: unknown) => { throw new Error(notStarted({ cause: nativeErrorText({ error }) })); });
}

function notStarted({ cause }: { cause?: string }): string {
 return 'The built-in assistant could not start' + (cause ? ': ' + cause : '.');
}

/** The harness needs the run token only. The model broker swaps it for the saved key, which never comes here. */
async function harnessOptions({ deps, turn, approvals, cwd, gate, bridge }: Turn): Promise<Omit<AgentHarnessOptions, 'provider'>> {
 const appTools = new Set(turn.tools.map(({ name }) => name));
 return { apiKey: turn.run.runBearer!, model: turn.model, baseUrl: gate.baseUrl, cwd, sessionDirectory: deps.sessionDirectory,
  // Every picture the person attached was already accepted for this model.
  imageInput: true, principalId: turn.run.context.scope.ownerId,
  env: { ...await deps.environment(), OPENCODE_CONFIG_CONTENT: engineSettings },
  ...(bridge ? { mcpServers: { [appServer]: { url: bridge.url, headers: { authorization: 'Bearer ' + bridge.token } } } } : {}),
  approvalCards: gateDecides, deleteApproval: approvals.nativeDeleteApproval, personalToolApproval: approvals.personalToolApproval,
  // The app's own tools already show its card. Anything else asks the gate local CLIs use, which decides if a card is due.
  approvalPolicy: ({ server, name }) => server === appServer && appTools.has(name) ? undefined : 'send' };
}

function secrets({ turn, bridge }: Pick<Turn, 'turn' | 'bridge'>): string[] {
 return [turn.run.runBearer, bridge?.token].filter((secret): secret is string => Boolean(secret));
}

function imageAttachments({ turn }: { turn: ModelEngineTurn }) {
 return turn.images.map(({ mimeType, data }, index) => ({ name: 'image-' + (index + 1) + '.' + mimeType.split('/')[1], mediaType: mimeType, data }));
}

/** The app's own tool calls are shown by the tool runner. Here the engine's tools only separate paragraphs, as with local CLIs. */
function engineEvents({ turn, exactSecrets }: { turn: ModelEngineTurn; exactSecrets: readonly string[] }) {
 let started = false;
 let message = '';
 let reply = '';
 return {
  receive({ payload }: AgentHarnessEvent): void {
   if (payload.type === 'status') started = true;
   if (payload.type === 'error') message ||= String(payload.message);
   if (payload.type === 'tool_use' || payload.type === 'tool_result') turn.onTextBoundary();
   if (payload.type !== 'text_delta') return;
   reply += String(payload.delta);
   turn.onText({ text: String(payload.delta), exactSecrets });
  },
  reply: () => reply,
  lostConnection: () => message === 'fetch failed',
  forget() { message = ''; },
  error: () => started ? message || 'The built-in assistant stopped without an answer.' : notStarted({ cause: message }),
 };
}
