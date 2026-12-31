import { expect, it } from "vitest";
import {
 cliDeclarationSchema, cliFailureSchema, cliLaunchSchema, cliHostEnvironmentSchema, assistantUsageSchema, cliSessionSchema, reportedUsageSchema, a2uiSurfacePayloadSchema, approvalPayloadSchema, assistantContextSchema, assistantRunRequestSchema,
 assistantSettingsSchema, assistantSettingsStatusSchema, cliSavedKeyNameAllowed, savableCliKeySchema, cliProviderEnvAllowed, cliProviderEnvQuery, cliProviderEnvValue, parseCliProviderEnvQuery, cliRuntimeSchema, boundedJsonSchema, conversationListSchema,
 conversationReadSchema, conversationSchema, frontendInvocationSchema, frontendResultSchema,
 modelProviderSchema, navigationActionSchema, navigationTargetSchema, operationPollSchema, runEventSchema, startRunSchema,
 studioNavigationTargetSchema, studioScreenSchema, conversationNavigationSchema, surfaceAcknowledgementSchema, toolCallSchema, toolDescriptorSchema,
 toolOperationSchema, toolRequestedPayloadSchema, toolResultPayloadSchema, toolResultSchema, toolSearchSchema,
} from "../src/index.js";
import type { StartRunRequest } from "../src/index.js";

const settings = { mode: "model", model: "claude-sonnet-5-5", connectionId: "anthropic" } as const;
const summary = { conversationId: "chat", title: "Campaign", createdAt: 1, updatedAt: 2 };
const identity = { invocationId: "inv", runId: "run", frontendSessionId: "studio" };

it("rejects CLI declarations that cannot carry the saved model or effort into argv", () => {
 const issue = (declaration: Record<string, unknown>) => cliDeclarationSchema.safeParse({ runtimeId: "runtime", execution: "enabled", modelArgv: ["--model", "{model}"], ...declaration }).error?.issues[0]?.path;
 expect(issue({ modelArgv: undefined })).toEqual(["modelArgv"]);
 expect(issue({ modelArgv: ["{model}"] })).toEqual(["modelArgv"]);
 expect(issue({ modelArgv: ["--model", "gpt"] })).toEqual(["modelArgv"]);
 expect(issue({ effortArgv: ["--effort", "high"] })).toEqual(["effortArgv"]);
 expect(issue({ effortArgv: ["{effort}"] })).toEqual(["effortArgv"]);
 expect(issue({ modelArgv: ["", "{model}"] })).toEqual(["modelArgv", 0]);
 expect(issue({ modelArgv: ["--model={model}"], effortArgv: ["-c", 'model_reasoning_effort="{effort}"'] })).toBeUndefined();
});

it("preserves old navigation and adds explicit addon paths for Studio", () => {
 expect(navigationActionSchema.parse({ kind: "navigate", actionId: "nav", target: "plugins" }).target).toBe("plugins");
 expect(navigationTargetSchema.safeParse("/addons/plugins").success).toBe(false);
 for (const target of ["/addons/plugins", "/addons/agent-plugins", "/addons/skills", "/addons/integrations", "creative"]) {
  expect(studioNavigationTargetSchema.parse(target)).toBe(target);
 }
 expect(studioNavigationTargetSchema.safeParse("https://example.test").success).toBe(false);
});

it("lets assistant navigation open every Studio page, including Browser and Marketplace", () => {
 for (const target of ["browser", "appearance", "observability", "/marketplace/creators", "/marketplace/plugins", "/addons/skills", "/connect", "/calendar", "/audience", "/vidcut", "/inbox", "/slides", "/automations", "/reports", "/settings/forms", "/settings/brand", "/settings/messaging"]) {
  expect(navigationActionSchema.parse({ kind: "navigate", actionId: "nav", target }).target).toBe(target);
 }
 expect(navigationActionSchema.safeParse({ kind: "navigate", actionId: "nav", target: "/marketplace/unknown" }).success).toBe(false);
});

it("keeps legacy starts valid and confines the optional OM bearer to control input", () => {
 const scope = { ownerId: "owner", workspaceId: "workspace" };
 const request: StartRunRequest = {
  protocolVersion: 1, context: { scope, principal: { kind: "owner", ownerId: "owner" }, correlationId: "c", traceId: "t" },
  agentInstanceId: "agent", conversationId: "chat", runId: "run", prompt: "Hello",
  grant: { grantId: "g", agentInstanceId: "agent", scope, conversationId: "chat", runId: "run", capabilities: [], expiresAt: 100,
   revoked: false, protocolVersion: 1, authenticationEpoch: 1 },
 };
 expect(startRunSchema.parse(request)).toEqual(request);
 expect(startRunSchema.parse({ ...request, runBearer: "fixture-om-bearer", frontendSessionId: "studio", deadlineAt: 100 }).runBearer).toBe("fixture-om-bearer");
 expect(startRunSchema.safeParse({ ...request, runBearer: "" }).success).toBe(false);
 const event = { protocolVersion: 1, eventId: "event", runId: "run", sequence: 1, correlationId: "c", traceId: "t", kind: "delta", payload: { type: "status", text: "Hello" } };
 expect(runEventSchema.parse(event)).toEqual(event);
 expect(runEventSchema.safeParse({ ...event, runBearer: "fixture-om-bearer" }).success).toBe(false);
});

it("rejects key fields in settings and scopes history through server-owned identities", () => {
 expect(assistantSettingsSchema.parse(settings)).toEqual(settings);
 expect(assistantSettingsSchema.parse({ ...settings, model: "claude-opus-5-5" }).model).toBe("claude-opus-5-5");
 expect(assistantSettingsStatusSchema.parse({ settings, ready: false, status: "disconnected" }).ready).toBe(false);
 expect(assistantSettingsSchema.safeParse({ ...settings, apiKey: "fixture" }).success).toBe(false);
 expect(assistantRunRequestSchema.parse({ prompt: "Hello", conversationId: "chat", frontendSessionId: "studio" }).conversationId).toBe("chat");
 expect(conversationReadSchema.safeParse({ conversationId: "chat", limit: 1, ownerId: "other" }).success).toBe(false);
 expect(conversationListSchema.parse({ items: [summary], cursor: null }).items[0]).toEqual(summary);
 expect(conversationSchema.parse({ conversation: summary, messages: [{ id: "m", role: "user", text: "Hello" }], cursor: null }).messages[0]?.text).toBe("Hello");
 expect(conversationListSchema.safeParse({ items: Array.from({ length: 101 }, () => summary), cursor: null }).success).toBe(false);
});

it("bounds model context by both message count and aggregate UTF-8 bytes", () => {
 const message = { id: "m", role: "user", text: "Hello" };
 expect(assistantContextSchema.parse({ settings, messages: Array.from({ length: 500 }, () => message) }).messages).toHaveLength(500);
 expect(assistantContextSchema.safeParse({ settings, messages: Array.from({ length: 501 }, () => message) }).success).toBe(false);
 const large = { ...message, text: "x".repeat(65536) };
 expect(assistantContextSchema.safeParse({ settings, messages: [large] }).success).toBe(true);
 expect(assistantContextSchema.safeParse({ settings, messages: Array(60).fill(large) }).success).toBe(true);
  expect(assistantContextSchema.safeParse({ settings, messages: Array(65).fill(large) }).success).toBe(false);
});

it("bounds JSON depth and bytes without throwing on a cycle", () => {
 expect(boundedJsonSchema.parse("x".repeat(65534))).toHaveLength(65534);
 expect(boundedJsonSchema.safeParse("x".repeat(65535)).success).toBe(false);
 expect(boundedJsonSchema.safeParse("é".repeat(32768)).success).toBe(false);
 let nested: unknown = null;
 for (let depth = 0; depth < 16; depth++) nested = { value: nested };
 expect(boundedJsonSchema.safeParse(nested).success).toBe(true);
 expect(boundedJsonSchema.safeParse({ value: nested }).success).toBe(false);
 const cycle: { self?: unknown } = {}; cycle.self = cycle;
 expect(boundedJsonSchema.safeParse(cycle).success).toBe(false);
 expect(boundedJsonSchema.safeParse({ value: undefined }).success).toBe(false);
});

it("distinguishes pending tools from actual results and interrupted operations", () => {
 const call = { name: "report", input: { account: "a" }, operationId: "op" };
 expect(toolCallSchema.parse(call)).toEqual(call);
 expect(toolRequestedPayloadSchema.parse({ type: "tool_requested", call }).call).toEqual(call);
 expect(toolResultPayloadSchema.parse({ type: "tool_result", operationId: "op", result: { status: "completed", output: { count: 2 } } }).result).toEqual({ status: "completed", output: { count: 2 } });
 expect(toolResultSchema.parse({ status: "pending", operationId: "op", cardId: "card" })).toEqual({ status: "pending", operationId: "op", cardId: "card" });
 expect(toolResultSchema.safeParse({ status: "pending", operationId: "op", output: { count: 2 } }).success).toBe(false);
 expect(toolResultSchema.safeParse({ status: "completed" }).success).toBe(false);
 for (const status of ["cancelled", "interrupted"]) expect(toolOperationSchema.parse({ status, operationId: "op" }).status).toBe(status);
 expect(toolOperationSchema.safeParse({ status: "unknown", operationId: "op" }).success).toBe(false);
 expect(toolDescriptorSchema.parse({ name: "report", description: "Report", inputSchema: {}, effects: ["read"] }).effects).toEqual(["read"]);
 expect(toolDescriptorSchema.safeParse({ name: "report", description: "Report", inputSchema: "invalid", effects: ["read"] }).success).toBe(false);
 expect(toolSearchSchema.safeParse({ limit: 101 }).success).toBe(false);
 expect(toolSearchSchema.parse({ cursor: "100" })).toEqual({ limit: 25, cursor: "100" });
 expect(toolSearchSchema.safeParse({ cursor: "next" }).success).toBe(false);
 expect(operationPollSchema.parse({ operationId: "op", intervalMs: 1000, deadlineAt: 100 }).intervalMs).toBe(1000);
 expect(operationPollSchema.safeParse({ operationId: "op", intervalMs: 999, deadlineAt: 100 }).success).toBe(false);
});

it("binds frontend responses and approval resolution to explicit identities", () => {
 expect(frontendInvocationSchema.parse({ ...identity, operationId: "op", name: "page.navigate", input: { target: "/addons/skills" } }).runId).toBe("run");
 expect(frontendResultSchema.parse({ ...identity, status: "completed", output: null }).status).toBe("completed");
 expect(frontendResultSchema.safeParse({ invocationId: "inv", status: "completed", output: null }).success).toBe(false);
 expect(approvalPayloadSchema.parse({ type: "confirmation_resolved", cardId: "card", operationId: "op", status: "interrupted" }).type).toBe("confirmation_resolved");
 const card = { cardId: "card", operationId: "op", argumentsDigest: "a".repeat(64), arguments: { account: "a" }, allowedChoices: ["allow", "cancel"], expiresAt: 100, classification: "spend" };
 expect(approvalPayloadSchema.parse({ type: "confirmation", card }).type).toBe("confirmation");
 expect(approvalPayloadSchema.safeParse({ type: "confirmation", card: { ...card, arguments: { text: "x".repeat(65536) } } }).success).toBe(false);
 expect(surfaceAcknowledgementSchema.parse({ ...identity, surfaceId: "s", status: "sent" }).status).toBe("sent");
 expect(surfaceAcknowledgementSchema.parse({ ...identity, surfaceId: "s", status: "rendered" }).status).toBe("rendered");
 expect(surfaceAcknowledgementSchema.safeParse({ ...identity, surfaceId: "s", status: "failed" }).success).toBe(false);
});

it("caps surface components across messages and preserves the Jini v1.0 envelope", () => {
 const components = Array.from({ length: 50 }, (_, index) => ({ id: "c" + index, component: "Text", text: "Hello" }));
 const surface = { ...identity, type: "a2ui", surfaceId: "s", version: "v1.0", messages: [
  { version: "v1.0", createSurface: { surfaceId: "s", catalogId: "om", components } },
  { version: "v1.0", updateComponents: { surfaceId: "s", components } },
 ] };
 expect(a2uiSurfacePayloadSchema.parse(surface).messages).toEqual(surface.messages);
 const extra = { version: "v1.0", updateComponents: { surfaceId: "s", components: [{ id: "extra", component: "Text" }] } };
 expect(a2uiSurfacePayloadSchema.safeParse({ ...surface, messages: [...surface.messages, extra] }).success).toBe(false);
 expect(a2uiSurfacePayloadSchema.safeParse({ ...surface, version: "v0.9" }).success).toBe(false);
 expect(a2uiSurfacePayloadSchema.safeParse({ ...surface, messages: ["x".repeat(40000), "x".repeat(40000)] }).success).toBe(false);
});

it("carries the current frontend bind token additively without putting it in events", () => {
 const scope = { ownerId: "owner", workspaceId: "workspace" };
 const request: StartRunRequest = {
  protocolVersion: 1, context: { scope, principal: { kind: "owner", ownerId: "owner" }, correlationId: "c", traceId: "t" },
  agentInstanceId: "agent", conversationId: "chat", runId: "run", prompt: "Hello",
  grant: { grantId: "g", agentInstanceId: "agent", scope, conversationId: "chat", runId: "run", capabilities: [], expiresAt: 100,
   revoked: false, protocolVersion: 1, authenticationEpoch: 1 },
 };
 expect(assistantRunRequestSchema.parse({ prompt: "Hello" })).toEqual({ prompt: "Hello" });
 expect(startRunSchema.parse(request)).toEqual(request);
 const screen = { page: 'media-library', tab: 'library', activeTab: 'library', selection: { kind: 'lightbox', id: 'asset-1' } };
 expect(assistantRunRequestSchema.parse({ prompt: 'Hello', screen }).screen).toEqual(screen);
 expect(startRunSchema.parse({ ...request, screen }).screen).toEqual(screen);
 const binding = { frontendSessionId: "studio", frontendBindToken: "fixture-current-attachment" };
 expect(assistantRunRequestSchema.parse({ prompt: "Hello", ...binding }).frontendBindToken).toBe(binding.frontendBindToken);
 expect(startRunSchema.parse({ ...request, ...binding }).frontendBindToken).toBe(binding.frontendBindToken);
 for (const frontendBindToken of ["", "x".repeat(8193)]) {
  expect(assistantRunRequestSchema.safeParse({ prompt: "Hello", frontendBindToken }).success).toBe(false);
  expect(startRunSchema.safeParse({ ...request, frontendBindToken }).success).toBe(false);
 }
 expect(runEventSchema.safeParse({ protocolVersion: 1, eventId: "e", runId: "run", sequence: 1, kind: "started", payload: {},
  correlationId: "c", traceId: "t", frontendBindToken: binding.frontendBindToken }).success).toBe(false);
});

it('accepts legacy screen identifiers and bounds each typed selection', () => {
 const legacy = { page: 'creative', tab: 'brand-profile', assetId: 'asset', brandRevision: 2 };
 expect(studioScreenSchema.parse(legacy)).toEqual(legacy);
 for (const selection of [{ kind: 'file', id: 'a' }, { kind: 'dialog', id: 'secret/file.txt' }, { kind: 'row', id: 'a'.repeat(257) }, { kind: 'row', id: '' }, { kind: 'addon', id: 'a', text: 'private' }]) {
  expect(studioScreenSchema.safeParse({ ...legacy, selection }).success).toBe(false);
 }
 expect(conversationNavigationSchema.safeParse({ kind: 'open-conversation', conversationId: 'chat', messages: [] }).success).toBe(false);
});

it('accepts additive provider/effort and flat token usage', () => {
 expect(assistantSettingsSchema.parse({ ...settings, provider: 'openai', effort: 'high' }).provider).toBe('openai');
 expect(assistantSettingsSchema.parse({ ...settings, provider: 'acme-models' }).provider).toBe('acme-models');
 for (const provider of ['', 'x'.repeat(257)]) expect(assistantSettingsSchema.safeParse({ ...settings, provider }).success).toBe(false);
 const usage = assistantUsageSchema.parse({ kind: 'usage', durationMs: 8000 });
 expect(usage).toEqual({ kind: 'usage', durationMs: 8000 });
 expect(assistantUsageSchema.safeParse({ ...usage, inputTokens: -1 }).success).toBe(false);
});

it('reads usage and session records saved by older versions and drops their money fields', () => {
 const digest = 'a'.repeat(64);
 expect(assistantUsageSchema.parse({ kind: 'usage', inputTokens: 2, costUsdMicros: '70000', totalCostUsdMicros: '80000', complete: true, costBasis: 'estimated' }))
  .toEqual({ kind: 'usage', inputTokens: 2 });
 expect(reportedUsageSchema.parse({ inputTokens: 3, outputTokens: 1, costUsdMicros: '125000' })).toEqual({ inputTokens: 3, outputTokens: 1 });
 const session = { sessionRef: 'session', sessionKey: digest, systemDigest: digest, screenDigest: digest };
 expect(cliSessionSchema.parse({ ...session, cumulativeCostUsdMicros: '200000' })).toEqual(session);
});

const providerModel = { id: "example-model", label: "Example model", efforts: [{ id: "default", label: "Default", request: {} }] };
const providerDeclaration = { protocol: "openai", endpoint: "https://example.test", label: "Example provider", models: [providerModel] };

it("strips unknown provider fields and accepts local HTTP model origins", () => {
 expect(modelProviderSchema.parse({ ...providerDeclaration, models: [{ ...providerModel, unknown: true }] })).toEqual(providerDeclaration);
 const model = { ...providerModel, efforts: [{ ...providerModel.efforts[0], unknown: true }] };
 expect(modelProviderSchema.parse({ ...providerDeclaration, models: [model] })).toEqual(providerDeclaration);
 for (const endpoint of ["http://localhost:11434", "http://192.168.1.9:11434"])
  expect(modelProviderSchema.parse({ ...providerDeclaration, endpoint }).endpoint).toBe(endpoint);
 expect(modelProviderSchema.safeParse({ ...providerDeclaration, endpoint: "http://example.test" }).success).toBe(false);
});

it("keeps omitted pricing absent and rejects a non-decimal price", () => {
 const parsed = modelProviderSchema.parse(providerDeclaration);
 expect(parsed.models[0]).not.toHaveProperty("pricing");
 const pricing = { inputUsdPerMTok: "1.75", outputUsdPerMTok: "14", source: "https://example.test/pricing", observedOn: "2026-10-28" };
 const model = { ...providerModel, pricing };
 expect(modelProviderSchema.parse({ ...providerDeclaration, models: [model] }).models[0]?.pricing).toEqual(pricing);
 expect(modelProviderSchema.safeParse({ ...providerDeclaration, models: [{ ...model, pricing: { ...pricing, inputUsdPerMTok: "free" } }] }).success).toBe(false);
});

it("accepts optional server-derived context protocol and rejects an unknown protocol", () => {
 const context = { settings, messages: [] };
 expect(assistantContextSchema.parse(context)).toEqual(context);
 for (const protocol of ["anthropic", "openai", "google", "azure"]) {
  expect(assistantContextSchema.parse({ ...context, protocol }).protocol).toBe(protocol);
 }
 expect(assistantContextSchema.safeParse({ ...context, protocol: "other" }).success).toBe(false);
});

it('CLI selections carry preferences while frozen launch policy validates both full and restricted runs', () => {
 const selection = { mode: 'cli', provider: 'installed-plugin', runtimeId: 'runtime', model: 'concrete-model', effort: 'high', connectionId: null };
 expect(assistantSettingsSchema.parse(selection)).toEqual(selection);
 expect(assistantSettingsSchema.safeParse({ ...selection, runtimeId: undefined }).success).toBe(false);
 expect(assistantSettingsSchema.safeParse({ ...selection, connectionId: 'vendor-key' }).success).toBe(false);
 expect(assistantSettingsSchema.safeParse({ ...selection, permissionMode: 'bypass' }).success).toBe(false);
 const policy = { runtimeId: 'runtime', pluginId: 'plugin', pluginRevision: 'revision', permissionMode: 'restricted', nativeToolAccess: false, cliParity: false, settingSources: [],
  nativeCapabilities: { shell: false, fileWrite: false, userMcp: false, subagents: false, userSettings: false, web: false, workflows: false, loginEnvironment: false } };
 expect(cliLaunchSchema.parse(policy)).toEqual(policy);
 expect(assistantSettingsSchema.parse({ ...selection, fullCliAccess: false }).fullCliAccess).toBe(false);
 expect(cliLaunchSchema.safeParse({ ...policy, permissionMode: 'bypass', nativeToolAccess: true, cliParity: true,
  nativeCapabilities: { ...policy.nativeCapabilities, shell: true }, settingSources: ['user'] }).success).toBe(true);
 expect(cliLaunchSchema.safeParse({ ...policy, nativeToolAccess: 'yes' }).success).toBe(false);
 expect(cliDeclarationSchema.safeParse({ runtimeId: 'runtime', execution: 'enabled', apiKey: 'forbidden' }).success).toBe(false);
 expect(cliDeclarationSchema.safeParse({ runtimeId: 'runtime', execution: 'enabled', modelArgv: ['--model', '{model}'], effortArgv: ['--effort', '{effort}'] }).success).toBe(true);
 expect(cliDeclarationSchema.parse({ runtimeId: 'runtime', execution: 'deferred', extra: 'ignored' })).toEqual({ runtimeId: 'runtime', execution: 'deferred' });
 expect(cliHostEnvironmentSchema.safeParse({ HOME: '/owner', OM_AGENT_CONTROL_TOKEN: 'forbidden' }).success).toBe(false);
 expect(cliHostEnvironmentSchema.safeParse({ HOME: 'C:\\Users\\owner', CODEX_HOME: '\\\\server\\share', XDG_CONFIG_HOME: 'D:/config' }).success).toBe(true);
 expect(cliHostEnvironmentSchema.safeParse({ HOME: 'owner' }).success).toBe(false);
 expect(cliHostEnvironmentSchema.safeParse({ HOME: 'C:owner' }).success).toBe(false);
 expect(cliFailureSchema.safeParse({ code: 'unavailable', category: 'bridge_failed', message: 'private stderr' }).success).toBe(false);
});

const subqKey = { provider: 'subq', env: 'SUBQ_API_KEY' };
const declare = ({ providerKeys }: { providerKeys: unknown }) => cliDeclarationSchema.safeParse({ runtimeId: 'opencode', execution: 'enabled', modelArgv: ['-m', '{model}'], providerKeys });
const launchPolicy = { runtimeId: 'opencode', pluginId: 'openai', pluginRevision: 'r1', permissionMode: 'restricted', nativeToolAccess: false, cliParity: false, settingSources: [],
 nativeCapabilities: { shell: false, fileWrite: false, userMcp: false, subagents: false, userSettings: false, web: false, workflows: false, loginEnvironment: false } };
it('accepts the subq provider key declaration and rejects unsafe, duplicate or oversized ones', () => {
 expect(declare({ providerKeys: [subqKey] }).success).toBe(true);
 expect(declare({ providerKeys: [{ provider: 'subq', env: 'SUBQ_TOKEN' }, { provider: 'other-1', env: 'OTHER_API_TOKEN' }] }).success).toBe(true);
 for (const env of ['OPENAI_API_KEY', 'NODE_OPTIONS', 'OPENCODE_CONFIG_CONTENT', 'HTTPS_PROXY', 'subq_api_key', 'PATH', 'GITHUB_TOKEN', 'DATABASE_URL', 'OM_ROOT_KEY', 'AWS_SECRET_KEY', 'PYTHON_API_KEY', 'FOO_ROOT_KEY', 'API_KEY_X', 'KEY'])
  expect(declare({ providerKeys: [{ provider: 'subq', env }] }).success, env).toBe(false);
 expect(declare({ providerKeys: [{ provider: 'Subq', env: 'SUBQ_API_KEY' }] }).success).toBe(false);
 expect(declare({ providerKeys: [subqKey, { provider: 'subq', env: 'OTHER_API_KEY' }] }).success).toBe(false);
 expect(declare({ providerKeys: [subqKey, { provider: 'other', env: 'SUBQ_API_KEY' }] }).success).toBe(false);
 expect(declare({ providerKeys: Array.from({ length: 16 }, (_, index) => ({ provider: 'p' + index, env: 'K' + index + '_API_KEY' })) }).success).toBe(true);
 expect(declare({ providerKeys: Array.from({ length: 17 }, (_, index) => ({ provider: 'p' + index, env: 'K' + index + '_API_KEY' })) }).success).toBe(false);
 expect(declare({ providerKeys: [{ ...subqKey, value: 'fake-subq-key-000' }] }).data?.providerKeys).toEqual([subqKey]);
});
it('accepts the names a provider card saves, including settings and names that start with a digit', () => {
 for (const name of ['SUBQ_API_KEY', '302AI_API_KEY', 'AWS_REGION', 'DATABRICKS_HOST', 'CLARIFAI_PAT', 'GOOGLE_APPLICATION_CREDENTIALS', 'OPENCODE_API_KEY'])
  expect(cliSavedKeyNameAllowed({ name }), name).toBe(true);
 for (const name of ['PATH', 'NODE_OPTIONS', 'BASH_ENV', 'LD_PRELOAD', 'DATABASE_URL', 'OM_ROOT_KEY', 'FOO_ROOT_KEY', 'HTTP_PROXY', 'OM_AGENT_TOKEN', 'JINI_API_KEY', 'OPENCODE_CONFIG', 'aws_region', ''])
  expect(cliSavedKeyNameAllowed({ name }), name).toBe(false);
});
it('accepts a catalog provider with a dotted id, several fields and no help page', () => {
 const entry = { providerId: 'wafer.ai', envName: 'WAFER_API_KEY', label: 'x'.repeat(100), helpUrl: '', requiredOneOf: [['WAFER_API_KEY']],
  fields: [{ envName: 'WAFER_API_KEY', label: 'API key', secret: true, required: true }] };
 expect(savableCliKeySchema.safeParse(entry).success).toBe(true);
 expect(savableCliKeySchema.safeParse({ ...entry, fields: [{ ...entry.fields[0], value: 'fake-key' }] }).success).toBe(false);
 expect(savableCliKeySchema.safeParse({ ...entry, envName: 'PATH' }).success).toBe(false);
});
it('shares one credential-name predicate and a bounded value check', () => {
 expect(cliProviderEnvAllowed({ name: 'SUBQ_API_KEY' })).toBe(true);
 for (const name of ['OPENAI_API_KEY', 'GITHUB_API_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'LD_PRELOAD', 'DYLD_API_KEY', 'SSL_KEY', 'ELECTRON_API_KEY', 'NPM_TOKEN', 'GIT_TOKEN', 'SSH_KEY', 'HTTP_PROXY', 'X' + 'A'.repeat(130) + '_KEY', 'lower_key', ''])
  expect(cliProviderEnvAllowed({ name }), name).toBe(false);
 expect(cliProviderEnvValue({ value: 'fake-subq-key-000' })).toBe('fake-subq-key-000');
 for (const value of [undefined, 3, '', '   ', 'a\nb', 'a\rb', 'a\0b', 'x'.repeat(4097)]) expect(cliProviderEnvValue({ value })).toBeUndefined();
 expect(cliProviderEnvValue({ value: 'x'.repeat(4096) })).toBe('x'.repeat(4096));
});
it('carries provider env names only in the launch snapshot, inventory and the saved selection', () => {
 expect(cliLaunchSchema.safeParse({ ...launchPolicy, providerEnv: ['SUBQ_API_KEY'] }).success).toBe(true);
 for (const name of ['OPENAI_API_KEY', 'NODE_OPTIONS', 'OPENCODE_CONFIG_CONTENT', 'HTTPS_PROXY', 'PATH'])
  expect(cliLaunchSchema.safeParse({ ...launchPolicy, providerEnv: [name] }).success, name).toBe(false);
 expect(cliLaunchSchema.safeParse({ ...launchPolicy, providerEnv: Array.from({ length: 17 }, (_, index) => 'K' + index + '_API_KEY') }).success).toBe(false);
 const runtime = { runtimeId: 'opencode', name: 'OpenCode', installed: true, authStatus: 'ok', modelsSource: 'live', models: [], reasoningOptions: [], supportsNativeToolAccess: false, fullAccessOnly: false, httpBridge: true };
 expect(cliRuntimeSchema.safeParse({ ...runtime, missingProviderEnv: ['SUBQ_API_KEY'] }).success).toBe(true);
 expect(cliRuntimeSchema.safeParse({ ...runtime, missingProviderEnv: ['OPENAI_API_KEY'] }).success).toBe(false);
 const saved = { mode: 'model', model: 'm', connectionId: 'c' };
 expect(assistantSettingsSchema.safeParse({ ...saved, cliProviderKeys: { opencode: ['subq'] } }).success).toBe(true);
 expect(assistantSettingsSchema.safeParse({ ...saved, cliProviderKeys: { opencode: ['SUBQ_API_KEY'] } }).success).toBe(false);
 expect(assistantSettingsSchema.safeParse({ ...saved, cliProviderKeys: { opencode: Array.from({ length: 17 }, (_, index) => 'p' + index) } }).success).toBe(false);
});
it('round-trips the inventory provider env query and rejects anything malformed', () => {
 const providerEnv = { opencode: ['SUBQ_API_KEY', 'OTHER_API_KEY'], other: ['X_TOKEN'] };
 expect(parseCliProviderEnvQuery({ value: cliProviderEnvQuery({ providerEnv }) })).toEqual(providerEnv);
 expect(parseCliProviderEnvQuery({ value: '' })).toEqual({});
 expect(parseCliProviderEnvQuery({ value: '__proto__:SUBQ_API_KEY' })).toEqual(Object.fromEntries([['__proto__', ['SUBQ_API_KEY']]]));
 for (const value of ['opencode', 'opencode:OPENAI_API_KEY', 'a:B_KEY:c', ':SUBQ_API_KEY', Array.from({ length: 65 }, (_, index) => 'r' + index + ':SUBQ_API_KEY').join(',')])
  expect(parseCliProviderEnvQuery({ value }), value).toBeUndefined();
});

it('accepts a bounded CLI failure detail alongside the existing category and usage', () => {
 const payload = { code: 'unavailable', category: 'cli_failed', detail: 'Free usage limit reached', usage: { inputTokens: 1 } };
 expect(cliFailureSchema.parse(payload)).toEqual(payload);
 expect(cliFailureSchema.safeParse({ ...payload, detail: 'x'.repeat(501) }).success).toBe(false);
});

it('accepts the browser download guidance in the assistant tool result', () => {
 const message = 'This link starts a file download. Open the browser Downloads folder and attach the file to this chat. Download is starting.';
 expect(toolResultPayloadSchema.safeParse({ type: 'tool_result', operationId: 'op',
  result: { status: 'failed', error: { code: 'unavailable', message } } }).success).toBe(true);
});

it("accepts a provider without a static catalog and invents no models", () => {
 const { protocol, endpoint, label } = providerDeclaration;
 expect(modelProviderSchema.parse({ protocol, endpoint, label }).models).toEqual([]);
});

it("preserves known rates in assistant choices and leaves missing rates absent", () => {
 const pricing = { inputUsdPerMTok: "1", outputUsdPerMTok: "2" };
 const models = [{ id: "known", label: "Known", pricing }, { id: "new", label: "New", reasoning: [] }];
 expect(assistantSettingsStatusSchema.parse({ settings, models, ready: true, status: "ready" }).models).toEqual(models);
});
