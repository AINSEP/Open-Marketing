import { federatedToolPrefix } from '../connector-tool-name.js';
import { readName } from './mcp-read-hint.js';
import { observeFailureCause } from '../failure-detail.js';
/** External-MCP lifecycle binding; tool authority remains with the server federation host. */
import { z } from 'zod';
import { isLoopbackHostname } from '@jini-ai/core/net';
import { Client } from '@modelcontextprotocol/sdk/client';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { createHash } from 'node:crypto';
import { listJiniHttpMcpTools, createJiniHttpMcpTransport, createJiniStdioMcpTransport, digestArguments,
  type ExternalToolResult, type JiniHttpTransportDependencies, type JiniStdioTransportDependencies, type McpTransportPort } from '@open-marketing/federation';
import { addonToolEffectsSchema, boundedJsonSchema, callContextSchema, chatDocumentMaxBytes, idSchema, parseBoundary, toolDescriptorSchema, toolDisplayNameSchema, toolResultOutputSchema,
  type AppError, type CallContext, type CallOptions, type ObserverPort, type Outcome } from '@open-marketing/contracts';
import { toolNeedsExactApproval, toolPolicy, type OmToolDefinition } from '../om-tool-types.js';
import type { AgentPluginState, bindAgentPluginJobs } from './agent-plugin-backends.js';
import { parseExternalMcpConnection, type ExternalMcpConnection, type ExternalMcpSessions } from '../external-mcp.js';
import type { Integrations, OAuthVerification } from '../integrations.js';
import { toolArgumentConstraintsSchema } from './agent-plugin-overlay.js';
import { withGeneration, type FederationGenerationHost, type RemoteCall } from './addon-federation-generation.js';
import { convertPictureOutcome, fitFederatedImage } from './addon-federation-pictures.js';
import { toolGenerationsSchema, type ToolGeneration } from './addon-generation-hint.js';
import type { WorkspaceDocumentReader } from '../runs.js';
import { parseRemoteTools, type RemoteTool } from './addon-mcp-descriptors.js';
import { claimedOperation, refusedBeforeJob } from '../om-tools/unsent-refusal.js';

/** Native I/O is supplied by serve; protocol parsing/fencing belongs to the federation package. */
export interface AddonFederationEffects {
  exchange: JiniHttpTransportDependencies['exchange'];
  openStdio(required: { server: Extract<ExternalMcpConnection['server'], { type: 'stdio' }>; signal?: AbortSignal }): ReturnType<JiniStdioTransportDependencies['openChannel']>;
}
type Binding = { connection: ExternalMcpConnection; active: Set<McpTransportPort>; discovery: Set<Client>;
  catalog?: Promise<OmToolDefinition[]>; failures: number; retryAfter?: AbortSignal };
type Dependencies = { context: CallContext; effects: AddonFederationEffects; integrations: Pick<Integrations, 'access'> & Partial<Pick<Integrations, 'list'>>; observer: ObserverPort;
  pluginState?(required: { context: CallContext; pluginId: string }): Promise<AgentPluginState | null>;
  jobs?: Pick<ReturnType<typeof bindAgentPluginJobs>, 'dispatch' | 'checkpoint' | 'history'>;
  /** Late-bound host for priced generation; absent keeps generation tools unavailable. */
  readWorkspaceDocument?: WorkspaceDocumentReader;
  generation?(): FederationGenerationHost | undefined;
  hostedExchange?: AddonFederationEffects['exchange'];
  hosted?(): { token(input: { connectionId: string }): Promise<string | undefined>;
    discovered(input: { connectionId: string; names: readonly string[] }): Promise<void> } | undefined };
type VerifyOAuth = (required: Parameters<Integrations['access']>[0], optional?: CallOptions) => Promise<Outcome<OAuthVerification>>;
type Sessions = ExternalMcpSessions & { catalogFailed(input: { context: CallContext; pluginId: string }): Promise<boolean>; invalidateCatalog(input: { pluginId: string }): void; transport: McpTransportPort; verifyOAuth: VerifyOAuth;
  definitions(required: { context: CallContext }): Promise<Outcome<readonly OmToolDefinition[]>> };

/** Own <=100 scoped bindings and dispose active sessions on disable, reload and uninstall.
 * Discovery is lazy and single-flight. Hosted sources may retry cold failures on demand.
 * Invocation opens a fresh session and rechecks schemas and authority.
 * @example const sessions = bindAddonFederationSessions({ context, effects, integrations, observer });
 * @returns Store lifecycle hooks and the transport port for the existing policy-owning federation host.
 * @complexity O(1) lookup; close O(active calls), bounded to 100 calls per connection.
 */
export function bindAddonFederationSessions(required: Dependencies): Sessions {
  callContextSchema.parse(required.context);
  const bindings = new Map<string, Binding>();
  const close: ExternalMcpSessions['close'] = async input => {
    assertScope({ context: input.context, expected: required.context });
    const binding = bindings.get(input.connectionId);
    bindings.delete(input.connectionId);
    if (!binding) return;
    await Promise.all([...binding.discovery].map(client => client.close()));
    const results = await Promise.all([...binding.active].map(port => port.dispose({ connectionId: input.connectionId })));
    if (results.some(result => !result.ok)) throw new Error('Federation session close failed');
  };
  const sessions: Sessions = {
    close,
    async catalogFailed({ context, pluginId }) {
      assertScope({ context, expected: required.context });
      const failed = [...bindings.values()].filter(binding => binding.connection.pluginId === pluginId && binding.failures > 0);
      // Refresh only failed discovery that has reached its existing cooldown.
      await Promise.all(failed.map(binding => bindingDefinitions({ dependencies: required, context, bindings, binding })));
      return failed.some(binding => binding.failures > 0);
    },
    invalidateCatalog({ pluginId }) {
      for (const binding of bindings.values()) {
        if (binding.connection.pluginId !== pluginId) continue;
        binding.catalog = undefined;
        binding.retryAfter = undefined;
        binding.failures = 0;
      }
    },
    definitions: input => federationDefinitions({ dependencies: required, context: input.context, bindings }),
    verifyOAuth: (input, options) => verifyPluginOAuth({ ...input, dependencies: required, bindings }, options),
    async reload(input) {
      assertScope({ context: input.context, expected: required.context });
      const connection = parseExternalMcpConnection({ value: input.connection });
      await close({ context: input.context, connectionId: connection.connectionId });
      if (!connection.enabled) return;
      if (connection.server.type === 'sse') throw new Error('Legacy SSE session adapter unavailable');
      if (connection.server.type === 'stdio' && connection.credentialConnectionId) throw new Error('Stdio credential environment mapping unavailable');
      if (bindings.size >= 100) throw new RangeError('Federation connection cap');
      bindings.set(connection.connectionId, { connection, active: new Set(), discovery: new Set(), failures: 0 });
    },
    transport: {
      invoke: (input, options) => invokeBound({ dependencies: required, bindings, input }, options),
      async dispose(input) {
        try { await close({ context: required.context, connectionId: input.connectionId }); return { ok: true, value: undefined }; }
        catch { return { ok: false, error: { code: 'unavailable', message: 'Federation session close failed', retryable: false } }; }
      },
    },
  };
  return sessions;
}

/** Both entry points share the same binding, lifecycle fence and active-call limit. */
async function invokeBound(required: { dependencies: Dependencies; bindings: Map<string, Binding>; input: Parameters<McpTransportPort['invoke']>[0]; attachmentMetadata?: Record<string, unknown> }, optional?: CallOptions): Promise<Outcome<ExternalToolResult>> {
  const { input, bindings, dependencies } = required;
  if (!sameScope({ context: input.context, expected: dependencies.context })) return denied();
  const binding = bindings.get(input.call.connectionId);
  if (!binding || binding.connection.revision !== input.call.pluginDigest || !input.dispatchFence.isCurrent()) return denied();
  if (!await currentBinding({ dependencies, binding, context: input.context })) return denied();
  if (binding.active.size >= 100) return { ok: false, error: { code: 'limit_exceeded', message: 'Federation active call cap', retryable: false } };
  const isCurrent = () => bindings.get(input.call.connectionId) === binding && input.dispatchFence.isCurrent();
  const effects = guardedEffects({ dependencies, binding, context: input.context, isCurrent });
  const port = connectionTransport({ ...dependencies, effects, attachmentMetadata: required.attachmentMetadata, context: input.context, connection: binding.connection, credentialReference: input.credentialReference });
  binding.active.add(port);
  try { return await port.invoke({ ...input, dispatchFence: { isCurrent } }, optional); }
  finally { await port.dispose({ connectionId: input.call.connectionId }); binding.active.delete(port); }
}

/** Resolve sealed credentials freshly for each HTTP exchange, under the invoking scope/trace. */
function connectionTransport(required: { connection: ExternalMcpConnection; context: CallContext; credentialReference: string;
  attachmentMetadata?: Record<string, unknown>; effects: AddonFederationEffects; integrations: Pick<Integrations, 'access'> & Partial<Pick<Integrations, 'list'>>; pluginState?: Dependencies['pluginState']; hosted?: Dependencies['hosted']; observer: ObserverPort }): McpTransportPort {
  const common = { connectionId: required.connection.connectionId, credentialReference: required.credentialReference,
    timeoutMs: 15000, clientInfo: { name: 'Open Marketing', version: '0.0.0' } };
  const server = required.connection.server;
  if (server.type === 'stdio') return createJiniStdioMcpTransport({ ...common, attachmentMetadata: required.attachmentMetadata,
    openChannel: (_, options) => required.effects.openStdio({ server, signal: options?.signal }) }, { observer: required.observer, fitImage: fitFederatedImage });
  return createJiniHttpMcpTransport({ ...common, spec: { url: server.url, headers: server.headers ?? {} },
    exchange: required.effects.exchange, bearerToken: (_, options) => bearerToken(required, options) }, { observer: required.observer, fitImage: fitFederatedImage });
}

/** Scope validation denies other workspaces before any session or credential effect. */
function sameScope(required: { context: CallContext; expected: CallContext }): boolean {
  const parsed = callContextSchema.safeParse(required.context);
  return parsed.success && parsed.data.scope.ownerId === required.expected.scope.ownerId && parsed.data.scope.workspaceId === required.expected.scope.workspaceId;
}
function assertScope(required: { context: CallContext; expected: CallContext }): void {
  if (!sameScope(required)) throw new Error('Federation scope mismatch');
}
function denied<T>(): Outcome<T> {
  return { ok: false, error: { code: 'forbidden', message: 'Federation connection unavailable or changed', retryable: false } };
}

/** A write refused before its job exists was not sent; a read reports its refusal as it is. */
function refusedCall({ dependencies, policy }: { dependencies: Dependencies; policy: OmToolDefinition['policy'] },
  input: Parameters<OmToolDefinition['invoke']>[0]): Promise<Outcome<never>> {
  const result = denied<never>();
  if (result.ok || policy === 'read' || !dependencies.jobs) return Promise.resolve(result);
  return refusedBeforeJob({ result, history: dependencies.jobs.history }, { context: input.context, operationId: claimedOperation(input) });
}

/** Use the existing broker and, for hosted connections, rediscover the authenticated catalog.
 * Neither a broker read nor tools/list proves account health. Never dispatch a business tool as a probe.
 */
async function verifyPluginOAuth(required: Parameters<VerifyOAuth>[0] & { dependencies: Dependencies; bindings: Map<string, Binding> }, optional?: CallOptions): Promise<Outcome<OAuthVerification>> {
  const { context, dependencies, pluginId, connectionId, bindings } = required;
  if (!sameScope({ context, expected: dependencies.context })) return denied();
  const signal = AbortSignal.any([AbortSignal.timeout(15000), ...(optional?.signal ? [optional.signal] : [])]);
  const access = await dependencies.integrations.access({ pluginId, connectionId, context: federationServiceContext({ context }) }, { signal });
  if (!access.ok) return access;
  const state = await dependencies.pluginState?.({ context, pluginId });
  const hosted = oauthBindings({ bindings, pluginId, connectionId, metadata: state?.metadata });
  return verifyHostedBindings({ ...required, hosted, signal });
}

async function verifyHostedBindings(required: Parameters<typeof verifyPluginOAuth>[0] & { hosted: Binding[]; signal: AbortSignal }): Promise<Outcome<OAuthVerification>> {
  for (const binding of required.hosted) {
    if (binding.connection.credentialConnectionId && binding.connection.credentialConnectionId !== required.connectionId) return denied();
    const probed = await probeOAuthBinding({ ...required, binding });
    if (!probed.ok) return probed;
  }
  if (required.signal.aborted) return { ok: false, error: { ...readCancelled } };
  return { ok: true, value: required.hosted.length ? 'catalog_verified' : 'saved_unverified' };
}

function oauthBindings(required: { bindings: Map<string, Binding>; pluginId: string; connectionId: string; metadata?: AgentPluginState['metadata'] }): Binding[] {
  return [...required.bindings.values()].filter(({ connection }) => connection.pluginId === required.pluginId && connection.server.type === 'streamable-http'
    && (connection.credentialConnectionId === required.connectionId || usesPluginOAuth({ connection, metadata: required.metadata })));
}

async function probeOAuthBinding(required: DiscoveryInput & { signal: AbortSignal }): Promise<Outcome<void>> {
  let authRefused = false;
  const ready = await discover({ ...required, onAuthRefused: () => { authRefused = true; } })
    .then(async tools => withPictures({ definitions: await discoveredDefinitions({ ...required, tools }) })).catch(error => {
      observeFailureCause({ observer: required.dependencies.observer, context: required.context, operation: 'tool.catalog.oauth-probe', error }, { classOnly: true });
      return [];
    });
  if (authRefused) return { ok: false, error: { code: 'unauthenticated', message: 'MCP authorization refused', retryable: false } };
  if (!ready.some(tool => tool.policy === 'read' && !tool.unavailableReason)) return { ok: false, error: { code: 'unavailable', message: 'MCP read tools could not be verified', retryable: true } };
  required.binding.catalog = Promise.resolve(ready);
  required.binding.retryAfter = undefined;
  required.binding.failures = 0;
  return { ok: true, value: undefined };
}

/** Check the enabled connection and the current installed revision before using an MCP source.
 */
async function currentBinding(required: { dependencies: Dependencies; binding: Binding; context: CallContext }): Promise<boolean> {
  if (!required.binding.connection.enabled) return false;
  const pluginId = required.binding.connection.pluginId;
  if (!pluginId) return true;
  try {
    const state = await required.dependencies.pluginState?.({ context: required.context, pluginId });
    return !!state?.enabled && state.revision === required.binding.connection.revision;
  } catch (error) {
    observeFailureCause({ observer: required.dependencies.observer, context: required.context, operation: 'tool.catalog.binding', error });
    return false;
  }
}

/** One gate shared by discovery and execution, following any credential await. No denied source
 * can spawn a process, perform a handshake, or send a tool. Lifecycle close invalidates its fence.
 */
function guardedEffects(required: { dependencies: Dependencies; binding: Binding; context: CallContext; isCurrent(): boolean }): AddonFederationEffects {
  async function check(): Promise<void> {
    if (!await currentBinding(required) || !required.isCurrent()) throw new Error('MCP source unavailable');
  }
  const exchange = required.binding.connection.connectionId.startsWith('connector:')
    ? required.dependencies.hostedExchange : required.dependencies.effects.exchange;
  return { exchange: { async send(input, options) {
    await check(); options?.signal?.throwIfAborted();
    if (!exchange) throw new Error('Guarded MCP connector transport is unavailable.');
    return exchange.send(input, options);
  } },
    async openStdio(input) {
      await check();
      input.signal?.throwIfAborted();
      if (required.binding.connection.pluginId && unresolvedStdioEntry({ server: input.server }))
        throw new Error('MCP stdio entry is missing from the installed plugin');
      return required.dependencies.effects.openStdio(input);
    } };
}

function unresolvedStdioEntry({ server }: { server: Parameters<AddonFederationEffects['openStdio']>[0]['server'] }): boolean {
  return [server.command, ...server.args ?? []].some(value => value.startsWith('./') || value.startsWith('${PLUGIN_ROOT}/'));
}

/** How long a tool list waits for a connection that has never answered. */
const firstDiscoveryWaitMs = 2000;

/** Bounded descriptors join the same catalog. Only current enabled bindings are discovered.
 * Cached discovery is connection-owned and discarded by reload/close; invocation checks fresh schemas.
 * @complexity <=100 connections; no tool count cap. Failed discovery backs off per binding.
 */
async function federationDefinitions(required: { dependencies: Dependencies; context: CallContext; bindings: Map<string, Binding> }): Promise<Outcome<readonly OmToolDefinition[]>> {
  if (!sameScope({ context: required.context, expected: required.dependencies.context })) return denied();
  const found = await Promise.all([...required.bindings.values()].map(binding => bindingDefinitions({ ...required, binding })));
  return { ok: true, value: found.flat() };
}
/** Applied once, when a list enters the connection's cache. Internal sibling calls read the raw result. */
function withPictures({ definitions }: { definitions: OmToolDefinition[] }): OmToolDefinition[] {
  return definitions.map((definition): OmToolDefinition => ({ ...definition,
    invoke: async input => convertPictureOutcome({ outcome: await definition.invoke(input) }) }));
}
/** One connection's descriptors; stale and disabled bindings are skipped. */
async function bindingDefinitions(required: Parameters<typeof federationDefinitions>[0] & { binding: Binding }): Promise<OmToolDefinition[]> {
  const { binding } = required;
  if (!await currentBinding(required)) return [];
  if (required.bindings.get(binding.connection.connectionId) !== binding) return [];
  if (binding.retryAfter?.aborted) retryInBackground(required);
  binding.catalog ??= discoverDefinitions(required);
  const tools = await withinFirstWait({ catalog: binding.catalog, late: () => [unreachableDefinition(required)] });
  return required.bindings.get(binding.connection.connectionId) === binding ? tools : [];
}
/** The last known list stays served while one retry runs; its result replaces the list when it arrives. */
function retryInBackground(required: Parameters<typeof bindingDefinitions>[0]): void {
  const { binding } = required;
  const known = binding.catalog;
  binding.retryAfter = undefined;
  const next = discoverDefinitions(required);
  void next.then(() => { if (binding.catalog === known) binding.catalog = next; });
}
/** A connection that is still answering counts as unreachable for this request only; discovery keeps running. */
async function withinFirstWait(required: { catalog: Promise<OmToolDefinition[]>; late(): OmToolDefinition[] }): Promise<OmToolDefinition[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<OmToolDefinition[]>(resolve => { timer = setTimeout(() => resolve(required.late()), firstDiscoveryWaitMs); });
  try { return await Promise.race([required.catalog, late]); }
  finally { clearTimeout(timer); }
}
/** Cache failures during a short cooldown. The deadline permits a later lookup to start one retry. */
async function discoverDefinitions(required: Parameters<typeof bindingDefinitions>[0]): Promise<OmToolDefinition[]> {
  try {
    const tools = await discover(required);
    await admitHostedRoster({ ...required, tools });
    const definitions = withPictures({ definitions: await discoveredDefinitions({ ...required, tools }) });
    required.binding.failures = 0;
    return definitions;
  } catch (error) {
    observeFailureCause({ observer: required.dependencies.observer, context: required.context, operation: 'tool.catalog.mcp-discovery', error });
    const { binding } = required;
    binding.retryAfter = AbortSignal.timeout(1000 * 2 ** binding.failures);
    binding.failures = Math.min(binding.failures + 1, 5);
    return [unreachableDefinition(required)];
  }
}
/** The one entry shown for a connection whose commands are not known yet. */
function unreachableDefinition(required: Parameters<typeof bindingDefinitions>[0]): OmToolDefinition {
    const message = 'MCP discovery unavailable; retry discovery shortly';
    return { name: federatedToolPrefix(required.binding.connection) + 'unavailable',
      description: `Report that the external MCP server's commands could not be discovered.
Use when: A catalog entry indicates that this connection needs another discovery attempt.
Don't use when: You need to check the connected integration inventory — use integrations_list instead.
Arguments: This diagnostic entry takes no input.
Returns: An unavailable error. Search again after the discovery cooldown to look for callable commands.
Side effects: None. This entry never contacts the remote server.
Fails when: Remote command discovery for the connection has failed (unavailable).`, capability: 'External MCP ' + required.binding.connection.connectionId, effects: ['write'], policy: 'write',
      revision: required.binding.connection.revision, inputSchema: { type: 'object' }, unavailableReason: message,
      parse: () => ({ ok: false, error: { code: 'unavailable', message, retryable: false } }),
      invoke: async () => ({ ok: false, error: { code: 'unavailable', message, retryable: false } }) };
}
async function discoveredDefinitions(required: Parameters<typeof bindingDefinitions>[0] & { tools: RemoteTool[] }): Promise<OmToolDefinition[]> {
  const { binding } = required;
  const pluginId = binding.connection.pluginId;
  const state = pluginId ? await required.dependencies.pluginState?.({ context: required.context, pluginId }) : null;
  const serverId = binding.connection.connectionId.split(':').at(-1)!;
  const servers = z.record(z.string(), z.object({ riskHints: z.record(z.string(), z.array(z.string().min(1).max(100)).min(1).max(10)).optional(),
    unavailableTools: z.record(z.string(), z.string().max(512)).optional(), argumentConstraints: toolArgumentConstraintsSchema.optional(),
    generations: toolGenerationsSchema.optional() }).passthrough()).parse(state?.metadata.servers ?? {});
  const server = servers[serverId];
  const hosted = binding.connection.connectionId.startsWith('connector:');
  const displayName = toolDisplayNameSchema.safeParse(state?.displayName ?? state?.metadata.displayName).data;
  const sourcePackage = pluginId ? { id: pluginId, name: displayName || pluginId } : undefined;
  const packageLabel = pluginId && (displayName && displayName !== pluginId ? displayName + ' (' + pluginId + ')' : pluginId);
  const definitions = required.tools.flatMap(tool => {
    const { readOnly, declared } = toolDeclaration({ tool, hinted: server?.riskHints?.[tool.name], state });
    const effects = addonToolEffectsSchema.parse(mcpEffects({ tool, hosted, readOnly, declared }));
    return compilableDefinition({ ...required, binding, tool, packageLabel, sourcePackage, effects,
      reviewHostedWrite: hosted && !isDraftTool({ name: tool.name }),
      unavailable: server?.unavailableTools?.[tool.name], constraint: server?.argumentConstraints?.[tool.name], generation: server?.generations?.[tool.name] });
  });
  if (required.tools.length && !definitions.length) throw new Error('No usable remote MCP definitions');
  return definitions;
}

type ArgumentConstraint = z.infer<typeof toolArgumentConstraintsSchema>[string];

/** An unresolvable reference or a schema that exceeds OM's projected limits stays uncallable. */
function compilableDefinition(required: Parameters<typeof mcpDefinition>[0]): OmToolDefinition[] {
  try { return [mcpDefinition(required)]; }
  catch (error) {
    observeFailureCause({ observer: required.dependencies.observer, context: required.context, operation: 'tool.catalog.schema', error });
    return [];
  }
}

/** The server's read hint is one input. It never overrides a per-tool declaration or a name that says it
 * changes something. A package-wide declaration covers every tool except an ordinary read.
 */
function toolDeclaration({ tool, hinted, state }: { tool: RemoteTool; hinted?: string[]; state?: AgentPluginState | null }): { readOnly: boolean; declared?: string[] } {
  const name = readName({ name: tool.name });
  const readOnly = tool.annotations?.readOnlyHint === true && !name.changes;
  if (hinted) return { readOnly, declared: hinted };
  // `effects` falls back to a plain write when the package declares nothing; `declaredEffects` does not.
  const listed = state?.declaredEffects ?? state?.effects;
  const packaged = listed?.length ? listed : undefined;
  if (!readOnly) return { readOnly, declared: packaged ?? state?.effects };
  return { readOnly, declared: name.ordinaryRead ? undefined : packaged };
}

/** Use the read hint for discoveries without declared effects. Generation without
 * a verified quote is unavailable. No second confirmation is delegated to the federation transport.
 */
function mcpEffects({ tool, hosted, readOnly, declared }: { tool: RemoteTool; hosted: boolean; readOnly: boolean; declared?: string[] }): string[] {
  const effects = declared?.map(effect => effect === 'spend' ? 'ad_spend' : effect);
  if (tool.annotations?.destructiveHint) return [...new Set([...(effects ?? []), 'destructive'])];
  if (readOnly) return effects ?? ['read'];
  // A hosted send such as send_draft_email is still an external message.
  if (hosted && hostedPublishes(tool)) return [...new Set([...(effects ?? []), 'send'])];
  return effects ?? ['write'];
}

function hostedPublishes({ name }: { name: string }): boolean {
  const [verb, ...parts] = name.toLowerCase().split(/[_-]+/);
  return verb === 'send' || verb === 'publish' || (verb === 'post' && !parts.includes('draft'));
}

function isDraftTool({ name }: { name: string }): boolean {
  const parts = name.toLowerCase().split(/[_-]+/);
  return parts.includes('draft') && !parts.some(part => part === 'send' || part === 'post' || part === 'publish');
}

type McpInput = Parameters<typeof federationDefinitions>[0] & { binding: Binding; tool: RemoteTool; packageLabel: string | null; sourcePackage?: OmToolDefinition['sourcePackage']; effects: string[];
  unavailable?: string; constraint?: ArgumentConstraint; generation?: ToolGeneration; reviewHostedWrite: boolean };
function mcpArgumentSchema({ tool, constraint }: Pick<McpInput, 'tool' | 'constraint'>): RemoteTool['inputSchema'] {
  const schema = tool.inputSchema;
  if (!constraint) return schema;
  const { path: [object, field], equals } = constraint;
  const rule = { type: 'object', required: [object], properties: {
    [object]: { type: 'object', required: [field], properties: { [field]: { const: equals } } },
  } };
  // Keep the advertised root so its local JSON Schema references continue to resolve.
  return { ...schema, allOf: [...z.array(z.json()).parse(schema.allOf ?? []), rule] };
}

function mcpDefinition(required: McpInput): OmToolDefinition {
  const { binding, tool, constraint } = required;
  const effects = addonToolEffectsSchema.parse(required.effects);
  const name = federatedToolPrefix(binding.connection) + tool.name;
  const schema = z.strictObject({ operationId: idSchema, arguments: z.record(z.string(), boundedJsonSchema) });
  const inputSchema = z.toJSONSchema(schema);
  const argumentSchema = mcpArgumentSchema({ tool, constraint });
  (inputSchema.properties as Record<string, unknown>).arguments = {
    description: 'Arguments accepted by the discovered MCP tool.', ...argumentSchema,
  };
  const validate = new AjvJsonSchemaValidator().getValidator(argumentSchema);
  const policy = toolPolicy({ effects });
  const host = policy === 'generation' && !required.unavailable && required.generation && required.dependencies.jobs ? required.dependencies.generation?.() : undefined;
  const advertisedDescription = tool.description?.trim();
  const label = required.packageLabel && !advertisedDescription?.includes('\nUse when:')
    ? `Package ${required.packageLabel}. Tool ${tool.name}. ${advertisedDescription ?? ''}`.trim()
    : advertisedDescription || tool.name;
  const description = attachmentAware(tool) ? workspaceAttachmentDescription({ label }) : label;
  const definition: OmToolDefinition = { name, description, displayName: required.sourcePackage?.name ?? binding.connection.connectionId,
    sourcePackage: required.sourcePackage, inputSchema: toolDescriptorSchema.shape.inputSchema.parse(inputSchema), effects, policy, bindOperationId: true,
    ...(required.reviewHostedWrite && policy === 'write' && !toolNeedsExactApproval({ effects }) && {
      exactApproval: true as const, ownerAssistantWrite: true as const }),
    capability: 'External MCP ' + tool.name, revision: binding.connection.revision + ':' + sha({ value: constraint ? { ...tool, inputSchema: argumentSchema } : tool })
      + (host ? ':' + sha({ value: required.generation }).slice(0, 16) : ''),
    unavailableReason: required.unavailable ?? (policy === 'internal' ? 'This operation runs through the typed consent or halt workflow' : undefined),
    parse(input) { const parsed = parseBoundary({ schema, input: input.input });
      if (!parsed.ok) return parsed;
      return validate(parsed.value.arguments).valid ? parsed : { ok: false, error: { code: 'invalid_input', message: 'MCP arguments invalid', retryable: false } }; },
    async invoke(input) {
      if (!sameScope({ context: input.context, expected: required.dependencies.context })) return denied();
      const parsed = schema.safeParse(input.input);
      if (required.unavailable || !parsed.success || !validate(parsed.data.arguments).valid)
        return refusedCall({ dependencies: required.dependencies, policy }, input);
      const execute = () => invokeDiscovered({ ...required, context: input.context, input: parsed.data, signal: input.signal });
      if (policy === 'read') return execute();
      const unapproved = policy === 'internal' || ((policy === 'spend' || policy === 'generation') && !input.reviewed);
      if (unapproved || !required.dependencies.jobs) return refusedCall({ dependencies: required.dependencies, policy }, input);
      return required.dependencies.jobs.dispatch({ context: input.context, pluginId: binding.connection.pluginId ?? binding.connection.connectionId,
        input: { ...parsed.data, connectionId: binding.connection.connectionId, accountId: null }, execute });
    } };
  if (!host || !required.generation || !required.dependencies.jobs) return definition;
  const jobs = required.dependencies.jobs;
  return withGeneration({ definition, hint: required.generation, host, call: remoteCall(required), toolName: tool.name,
    pluginId: binding.connection.pluginId ?? binding.connection.connectionId,
    localGenerator: binding.connection.server.type === 'stdio' || isLoopbackHostname({ hostname: new URL(binding.connection.server.url).hostname }),
    admit({ context, input }) {
      const parsed = schema.safeParse(input);
      if (!sameScope({ context, expected: required.dependencies.context }) || !parsed.success || !validate(parsed.data.arguments).valid) return denied();
      return { ok: true, value: parsed.data };
    },
    once: ({ context, input, execute }) => jobs.dispatch({ context, pluginId: binding.connection.pluginId ?? binding.connection.connectionId,
      input: { operationId: input.operationId, arguments: z.record(z.string(), z.json()).parse(input.arguments), connectionId: binding.connection.connectionId, accountId: null }, execute }) });
}

/** The priced tool itself goes straight to the bound egress; a sibling (job status) must be a listed read tool. */
function remoteCall(required: McpInput): RemoteCall {
  return async input => {
    const call = { ...required, context: input.context, input: { operationId: input.operationId, arguments: input.arguments }, signal: input.signal };
    if (input.tool === required.tool.name) return await invokeDiscovered(call) as Outcome<ExternalToolResult>;
    try {
      const sibling = (await discover(call)).find(tool => tool.name === input.tool);
      const [definition] = sibling ? await discoveredDefinitions({ ...call, tools: [sibling] }) : [];
      if (definition?.policy !== 'read' || definition.unavailableReason) return denied();
      return await definition.invoke({ context: input.context, input: call.input, signal: input.signal }) as Outcome<ExternalToolResult>;
    } catch (error) {
      observeFailureCause({ observer: required.dependencies.observer, context: input.context, operation: 'tool.catalog.mcp-sibling', error }, { classOnly: true });
      return denied();
    }
  };
}

type DiscoveredCall = Parameters<typeof mcpDefinition>[0] & { input: { operationId: string; arguments: Record<string, unknown> }; signal?: AbortSignal };

/** Re-list under the same enabled source, then bind actual egress to its exact schema/revision. */
async function invokeDiscovered(required: DiscoveredCall): Promise<Outcome<unknown>> {
  if (toolPolicy({ effects: required.effects }) === 'read') return invokeDiscoveredRead(required);
  const unavailable = { ok: false as const, error: { code: 'unavailable' as const, retryable: false,
    message: 'MCP source changed or invocation unavailable; reconcile writes' } };
  try {
    const result = await dispatchDiscovered(required);
    if (result.ok && result.value.status === 'unknown') return { ok: false, error: { code: 'unavailable', message: 'MCP outcome unknown; reconcile before retrying', retryable: false } };
    return result;
  }
  catch (error) {
    observeFailureCause({ observer: required.dependencies.observer, context: required.context, operation: 'tool.invoke.mcp-write', error }, { classOnly: true });
    return unavailable;
  }
}

const readHttpErrors: Partial<Record<number, AppError>> = {
  401: { code: 'unauthenticated', message: 'MCP read authorization refused (HTTP 401). Reconnect the integration.', retryable: false },
  403: { code: 'forbidden', message: 'MCP read authorization refused (HTTP 403). Check the saved connection permissions.', retryable: false },
  429: { code: 'limit_exceeded', message: 'MCP read throttled (HTTP 429). Wait before retrying the read.', retryable: true },
};
const invalidReadReply: AppError = { code: 'protocol_mismatch', message: 'MCP read reply invalid. Check the enabled integration.', retryable: false };
const readCancelled: AppError = { code: 'cancelled', message: 'MCP read cancelled', retryable: false };
const readErrors: Partial<Record<AppError['code'], AppError>> = { forbidden: { code: 'forbidden',
  message: 'MCP read source changed or is unavailable. Check the enabled integration.', retryable: false }, cancelled: readCancelled,
  invalid_input: invalidReadReply, protocol_mismatch: invalidReadReply };
const nonSuccessStatus = z.number().int().min(300).max(599);

/** Capture only the last read exchange's status, across discovery and invocation. Session cleanup cannot overwrite it. */
async function invokeDiscoveredRead(required: DiscoveredCall): Promise<Outcome<ExternalToolResult>> {
  const deadline = AbortSignal.timeout(15000);
  const signal = required.signal ? AbortSignal.any([required.signal, deadline]) : deadline;
  const source = required.dependencies.effects;
  let status: number | undefined;
  let invalidReply = false;
  const effects: AddonFederationEffects = { ...source, exchange: { async send(input, options) {
    if (input.method !== 'POST') return source.exchange.send(input, options);
    status = undefined;
    try {
      const response = await source.exchange.send(input, { ...options, signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal });
      status = response.status;
      return response;
    } catch (error) {
      invalidReply = error instanceof RangeError || (error instanceof TypeError && 'code' in error && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA');
      throw error;
    }
  } } };
  const result = await dispatchDiscovered({ ...required, signal, dependencies: { ...required.dependencies, effects } }).catch(error => {
    if (!signal.aborted) observeFailureCause({ observer: required.dependencies.observer, context: required.context, operation: 'tool.invoke.mcp-read', error }, { classOnly: true });
    return undefined;
  });
  if (result?.ok && result.value.status !== 'unknown') return result;
  if (required.signal?.aborted) return { ok: false, error: { ...readCancelled } };
  if (deadline.aborted) return { ok: false, error: { code: 'unavailable', message: 'MCP read timed out. Retry the read later.', retryable: true } };
  const http = nonSuccessStatus.safeParse(status);
  if (http.success) {
    const retryable = http.data >= 500;
    const error = readHttpErrors[http.data] ?? { code: 'unavailable' as const,
      message: `MCP read refused (HTTP ${http.data}). Check the integration status before retrying.`, retryable };
    return { ok: false, error: { ...error } };
  }
  const code = result?.ok === false ? result.error.code : 'unavailable';
  const fallback = invalidReply || status !== undefined ? invalidReadReply : { code: 'unavailable' as const,
    message: 'MCP read unavailable. Check the enabled integration and its saved connection.', retryable: false };
  return { ok: false, error: { ...(readErrors[code] ?? fallback) } };
}

/** Exceptions from the SDK/third-party transport are mapped only at invokeDiscovered's boundary. */
async function dispatchDiscovered(required: DiscoveredCall): Promise<Outcome<ExternalToolResult>> {
  if (required.signal?.aborted) return denied();
  const current = await discoveredDefinitions({ ...required, tools: [required.tool] });
  const definition = mcpDefinition(required);
  if (sha({ value: current[0] }) !== sha({ value: definition })) return denied();
  const fresh = await discover(required);
  const selected = fresh.find(tool => tool.name === required.tool.name);
  if (!selected || sha({ value: selected }) !== sha({ value: required.tool })) return denied();
  const argumentsDigest = digestArguments({ arguments: required.input.arguments });
  if (!argumentsDigest.ok) return argumentsDigest;
  const input = { context: jsonContext({ context: required.context }), credentialReference: required.binding.connection.credentialConnectionId ?? 'no-credential',
    dispatchFence: { isCurrent: () => required.bindings.get(required.binding.connection.connectionId) === required.binding && !required.signal?.aborted },
    call: { operationId: required.input.operationId, connectionId: required.binding.connection.connectionId,
      toolName: 'io.github.ainsep.openmarketing.' + sha({ value: required.binding.connection.connectionId }).slice(0, 16) + '.' + required.tool.name,
      arguments: required.input.arguments, argumentsDigest: argumentsDigest.value,
      pluginDigest: required.binding.connection.revision, schemaFingerprint: sha({ value: (definition.inputSchema.properties as Record<string, unknown>).arguments }) } };
  const attachment = await resolveAttachmentMetadata(required);
  if (!attachment.ok) {
    const error = { code: 'attachment_unavailable', message: attachment.error.message };
    const value: ExternalToolResult = { operationId: required.input.operationId, status: 'failed',
      content: [{ type: 'text', text: JSON.stringify({ error }) }] };
    return { ok: true, value };
  }
  const outcome = await invokeBound({ ...required, input, attachmentMetadata: attachment.value }, { signal: required.signal });
  return withWorkspaceAttachmentHelp({ call: required, outcome });
}

const workspaceAttachmentGuidance = 'For an attached workspace file, pass "attachment:<file ID>" as arguments.jiniAttachmentId.';

/** Keep a plugin's original refusal and add the host's attachment syntax when the call named nothing to work on.
 * A call that named something (a table, a file) was refused for that name, and the hint would only mislead. */
function withWorkspaceAttachmentHelp({ call, outcome }: { call: DiscoveredCall; outcome: Outcome<ExternalToolResult> }): Outcome<ExternalToolResult> {
  if (!outcome.ok || outcome.value.status !== 'failed' || Object.values(call.input.arguments).some(value => typeof value === 'string')) return outcome;
  if (call.binding.connection.server.type !== 'stdio' || !attachmentAware(call.tool)) return outcome;
  const value = { ...outcome.value, content: [...outcome.value.content, { type: 'text', text: workspaceAttachmentGuidance }] };
  return toolResultOutputSchema.safeParse(value).success ? { ok: true, value } : outcome;
}

/** Keep the shared attachment syntax alongside the tool's own arguments. */
function workspaceAttachmentDescription({ label }: { label: string }): string {
  const guidance = workspaceAttachmentGuidance;
  // Preserve the tool's own result and failure instructions at the end.
  return label.includes('\nArguments:') ? label.replace('\nArguments:', '\nArguments: ' + guidance) : guidance + '\n' + label;
}

function attachmentAware(tool: RemoteTool): boolean {
  const { properties } = tool.inputSchema;
  return typeof properties === 'object' && properties !== null && Object.hasOwn(properties, 'jiniAttachmentId');
}

async function resolveAttachmentMetadata(required: DiscoveredCall): Promise<Outcome<Record<string, unknown> | undefined>> {
  const id = required.input.arguments.jiniAttachmentId;
  if (required.binding.connection.server.type !== 'stdio' || !attachmentAware(required.tool) || id === undefined)
    return { ok: true, value: undefined };
  const opaque = idSchema.safeParse(typeof id === 'string' ? id.replace(/^attachment:/, '') : id);
  if (!opaque.success) return { ok: false, error: { code: 'invalid_input', message: workspaceAttachmentGuidance, retryable: false } };
  const file = await required.dependencies.readWorkspaceDocument?.({ context: required.context, id: opaque.data, maxBytes: chatDocumentMaxBytes }, { signal: required.signal });
  if (!file) return { ok: false, error: { code: 'unavailable',
    message: 'Workspace attachment is unavailable or exceeds the document limit. ' + workspaceAttachmentGuidance, retryable: false } };
  // Jini's published attachment metadata contract expects a host-issued ID and base64 bytes.
  return { ok: true, value: { 'jini.ai/chatAttachment': { id, name: file.name, mediaType: file.mime ?? 'application/octet-stream',
    base64: Buffer.from(file.bytes).toString('base64') } } };
}

/** Federation snapshots context as strict JSON; an absent run must be omitted, not undefined. */
function jsonContext(required: { context: CallContext }): CallContext {
  const { runId, ...rest } = required.context;
  return runId === undefined ? rest : required.context;
}

/** Reuse Jini for HTTP and the installed MCP SDK's handshake/listTools parser for stdio.
 * Stdio follows every tools/list page. Jini bounds HTTP pages; the 15s deadline bounds both.
 * @complexity O(n) descriptors, 15s total deadline; session closes on every path.
 */
type DiscoveryInput = { dependencies: Dependencies; context: CallContext; binding: Binding; bindings: Map<string, Binding>;
  signal?: AbortSignal; onAuthRefused?(): void };
async function discover(required: DiscoveryInput): Promise<RemoteTool[]> {
  const signal = AbortSignal.any([AbortSignal.timeout(15000), ...(required.signal ? [required.signal] : [])]);
  const client = new Client({ name: 'Open Marketing', version: '0.0.0' });
  if (required.binding.discovery.size >= 100) throw new RangeError('MCP discovery concurrency cap');
  required.binding.discovery.add(client);
  const effects = guardedEffects({ ...required, isCurrent: () => required.bindings.get(required.binding.connection.connectionId) === required.binding && !signal.aborted });
  try {
    if (required.binding.connection.server.type === 'streamable-http') return await discoverHttp({ ...required, effects, signal });
    const transport = await discoveryTransport({ ...required, effects, signal });
    await client.connect(transport, { signal, timeout: 15000 });
    return parseRemoteTools({ tools: await stdioCatalog({ client, signal }) });
  } finally { await client.close(); required.binding.discovery.delete(client); }
}

/** Follow tools/list cursors until the server stops sending one. A repeated cursor is a loop, not a page;
 * the discovery deadline still ends a server that invents fresh cursors forever. */
async function stdioCatalog(required: { client: Client; signal: AbortSignal }): Promise<unknown[]> {
  const tools: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await required.client.listTools(cursor ? { cursor } : {}, { signal: required.signal, timeout: 15000 });
    tools.push(...page.tools);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new RangeError('MCP tools/list repeated a cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return tools;
}

/** SDK HTTP accepts injected bounded exchange; stdio accepts the existing injected Jini channel.
 * The source's own credential is resolved freshly for each HTTP exchange using a service identity.
 */
async function discoveryTransport(required: { dependencies: Dependencies; context: CallContext; binding: Binding; effects: AddonFederationEffects; signal: AbortSignal }): Promise<Transport> {
  const connection = required.binding.connection;
  const server = connection.server;
  if (server.type === 'sse') throw new Error('Legacy SSE discovery unavailable');
  if (server.type === 'stdio') {
    const channel = await required.effects.openStdio({ server, signal: required.signal });
    const transport: Transport = { async start() {}, async close() { channel.close({}); },
      async send(message) { channel.send({ message: JSON.stringify(message) }); } };
    channel.onMessage({ listener: input => { transport.onmessage?.(JSONRPCMessageSchema.parse(JSON.parse(input.message))); } });
    channel.onClose({ listener: () => { transport.onclose?.(); } });
    return transport;
  }
  throw new Error('Unsupported MCP transport');
}
function sha(required: { value: unknown }): string { return createHash('sha256').update(JSON.stringify(required.value)).digest('hex'); }

/** Both HTTP paths use the scoped service broker and retain the invoking trace. */
async function bearerToken(required: { connection: ExternalMcpConnection; context: CallContext;
  integrations: Dependencies['integrations']; pluginState?: Dependencies['pluginState']; hosted?: Dependencies['hosted'] }, optional?: CallOptions): Promise<string | undefined> {
  if (required.connection.connectionId.startsWith('connector:')) return required.hosted?.()?.token({ connectionId: required.connection.connectionId });
  const context = federationServiceContext(required);
  const connectionId = await credentialConnection({ ...required, context }, optional);
  if (!connectionId) return undefined;
  const { pluginId } = required.connection;
  if (!pluginId) throw new Error('MCP credential plugin binding missing');
  const result = await required.integrations.access({ context, pluginId, connectionId }, optional);
  if (!result.ok) throw new Error('MCP credential unavailable');
  return result.value.accessToken;
}

function federationServiceContext({ context }: { context: CallContext }): CallContext {
  return { ...context, principal: { kind: 'service', serviceId: 'om-addon-federation' } };
}

/** Resolve only the bound plugin. Pagination or multiple saved connections leaves selection ambiguous. */
async function credentialConnection(required: Parameters<typeof bearerToken>[0], optional?: CallOptions): Promise<string | undefined> {
  const { connection } = required;
  if (!connection.pluginId || connection.credentialConnectionId) return connection.credentialConnectionId;
  const state = await required.pluginState?.({ context: required.context, pluginId: connection.pluginId });
  if (!usesPluginOAuth({ connection, metadata: state?.metadata })) return undefined;
  const saved = await required.integrations.list?.({ context: required.context, query: { pluginId: connection.pluginId, limit: 100 } }, optional);
  if (!saved?.ok || saved.value.cursor) throw new Error('MCP credential unavailable');
  const matches = saved.value.items.filter(item => item.pluginId === connection.pluginId && item.status === 'saved');
  if (matches.length !== 1) throw new Error('MCP credential unavailable');
  return matches[0].connectionId;
}

function usesPluginOAuth({ connection, metadata }: { connection: ExternalMcpConnection; metadata?: AgentPluginState['metadata'] }): boolean {
  const servers = z.record(z.string(), z.object({ authMode: z.string().optional() }).passthrough()).safeParse(metadata?.servers);
  return servers.success && servers.data[connection.connectionId.split(':').at(-1)!]?.authMode === 'oauth';
}

/** Use Jini for HTTP handshake, bearer headers and listing; retain OM's lifecycle fence and deadline. */
async function discoverHttp(required: Omit<DiscoveryInput, 'bindings'> & { effects: AddonFederationEffects; signal: AbortSignal }): Promise<RemoteTool[]> {
  const connection = required.binding.connection;
  if (connection.server.type !== 'streamable-http') throw new Error('HTTP required');
  const tools = await listJiniHttpMcpTools({ spec: { url: connection.server.url, headers: connection.server.headers ?? {} },
    exchange: { async send(input, options) {
      const response = await required.effects.exchange.send(input, { ...options, signal: required.signal });
      if (input.method === 'POST' && response.status === 401) required.onAuthRefused?.();
      return response;
    } },
    bearerToken: () => bearerToken({ ...required.dependencies, connection, context: required.context }, { signal: required.signal }) });
  return parseRemoteTools({ tools });
}


async function admitHostedRoster({ binding, dependencies, tools }: { binding: Binding; dependencies: Dependencies; tools: RemoteTool[] }): Promise<void> {
  const connectionId = binding.connection.connectionId;
  if (connectionId.startsWith('connector:')) await dependencies.hosted?.()?.discovered({ connectionId, names: tools.map(tool => tool.name) });
}
