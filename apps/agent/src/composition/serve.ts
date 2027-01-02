#!/usr/bin/env node
import { failureCause } from "@open-marketing/contracts";
/** Executable OM composition. Server-issued run grants choose sandbox or the Jini model runtime. */
import * as files from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageCliImages, createAgentRuntimeBindings, createNativeAgentRuntime, getRuntimeModelDiscoveryDeps } from '@jini-ai/agent-runtime';
import { createAgentExecutor, createInMemoryEventLog, createRunLifecycle } from '@jini-ai/daemon';
import { createCliFailureSecrets } from '../runtime/cli-failure.js';
import type { AgentExecutorRuntimePorts } from '@jini-ai/daemon/ports/runtime';
import { createAtomicWriterPort, createFileLockPort } from '@jini-ai/node-adapters/fs';
import { createProcessControlPort, nodeCommandShell, nodeSpawnPort } from '@jini-ai/node-adapters/process';
import { backupOriginalOnce, withFileLock, writeFileAtomicAsync, writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { listProcessSnapshots, stopProcesses, waitForProcessExit } from '@jini-ai/platform/process';
import { readLoginShellEnvironment } from '@jini-ai/platform/child-environment';
import { installOwnedJsonAgent, startMcpHttpToolServer } from '@jini-ai/mcp';
import { createExternalDriverTurn } from './external-driver.js';
import { createCliExecutors, createCliRuntime, hostEnvironment } from '../runtime/cli.js';
import { redactCliDetail } from '../runtime/cli-failure.js';
import { prepareCliBridge } from '../runtime/cli-bridge.js';
import { createCliStdioRegistration } from '../runtime/cli-stdio-registration.js';
import { providerTurnAdapters } from '@jini-ai/agent-runtime/providers/tool-turn';
import { createModelRuntime } from '../runtime/model.js';
import { createBuiltInEngine } from '../runtime/engine.js';
import { callbackTrace, createOmModelClient, createSavedKeySource, readCallbackResponse } from '../om-client/index.js';
import { createServer } from 'node:http';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { cliHostEnvironmentSchema, savedCliKeysTokenLabel, windowsRuntimeEnvironment } from '@open-marketing/contracts';
import type { ClockPort, ObserverPort, Outcome, StartRunRequest } from '@open-marketing/contracts';
import { createAgentApp } from './index.js';
import { takeProviderEnvironment } from './provider-env.js';
import { createAgentHttpListener } from '../inbound/http.js';
import { createSandboxRuntime, type SandboxContextClient } from '../runtime/sandbox.js';
import { bootFailureLine } from './boot-failure.js';

const environmentSchema = z.strictObject({
    OM_MODE: z.literal('local-sandbox'), OM_AGENT_CONTROL_TOKEN: z.string().regex(/^[a-f0-9]{64}$/),
    OM_AGENT_GRANT_KEY: z.string().regex(/^[a-f0-9]{64}$/), OM_AGENT_INSTANCE_ID: z.uuid(),
    OM_AGENT_CODEX_STORE: z.string().max(4096).refine(isAbsolute).refine(value => !value.includes('\0')),
    OM_AGENT_EXTERNAL_DRIVER_DIR: z.string().max(4096).refine(isAbsolute).refine(value => !value.includes('\0')).optional(),
    OM_AGENT_SERVER_URL: z.url().refine(value => { const url = new URL(value); return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash; }),
});
type Configuration = z.infer<typeof environmentSchema>;

/** Parse only the explicitly passed sandbox environment; no vendor configuration is consumed.
 * @example parseAgentEnvironment({ env: childEnv });
 */
export function parseAgentEnvironment(required: { env: Readonly<Record<string, string | undefined>> }): Outcome<Configuration> {
    const keys = Object.keys(environmentSchema.shape);
    const parsed = environmentSchema.safeParse(Object.fromEntries(keys.map(key => [key, required.env[key]])));
    if (parsed.success) return { ok: true, value: parsed.data };
    const fields = keys.filter(key => parsed.error.issues.some(issue => issue.path[0] === key));
    return { ok: false, error: { code: 'invalid_input', message: 'Check configuration fields: ' + fields.join(', '), retryable: false } };
}

/** Callback token is derived per server-issued grant, never serialized into events/receipts.
 * Two fixed routes, 5s deadlines, no redirects/retries or arbitrary URL selection.
 */
export function createContextClient(required: { config: Configuration; fetch: typeof fetch; observer: ObserverPort }): SandboxContextClient {
    async function call<T>(input: { run: StartRunRequest; operation: 'context' | 'events'; body?: unknown; signal: AbortSignal; schema: z.ZodType<T> }): Promise<Outcome<T>> {
        const authorization = 'Bearer ' + createHmac('sha256', required.config.OM_AGENT_GRANT_KEY).update(input.run.grant.grantId).digest('hex');
        let outcome = 'unavailable';
        let cause: string | undefined;
        try {
            const response = await required.fetch(required.config.OM_AGENT_SERVER_URL + '/api/agent/v1/runs/' + encodeURIComponent(input.run.runId) + '/' + input.operation, {
                method: input.operation === 'context' ? 'GET' : 'POST', redirect: 'error',
                headers: { authorization, 'content-type': 'application/json', ...callbackTrace(input) },
                body: input.body === undefined ? undefined : JSON.stringify(input.body), signal: AbortSignal.any([input.signal, AbortSignal.timeout(5000)]),
            });
            const result = await readCallbackResponse({ response, schema: input.schema, maxResponseBytes: 16384, envelope: 'outcome' });
            outcome = result.ok ? 'ok' : result.error.code;
            if (result.ok) return result;
            const message = redactCliDetail({ text: result.error.message, exactSecrets: [authorization.slice(7),
                required.config.OM_AGENT_GRANT_KEY, required.config.OM_AGENT_CONTROL_TOKEN] });
            return { ok: false, error: { ...result.error, message: message ?? '' } };
        } catch (error) {
            cause = failureCause({ error });
            return { ok: false, error: { code: 'unavailable', message: 'Sandbox server callback unavailable', retryable: false } };
        }
        finally {
            try { required.observer.observe({ operation: 'agent.om.' + input.operation, outcome, correlationId: input.run.context.correlationId, traceId: input.run.context.traceId, runId: input.run.runId, ...(cause ? { vendorMessage: cause } : {}) }); }
            catch { /* Diagnostics do not change callback authority or the recorded outcome. */ }
        }
    }
    return {
        load: input => call({ ...input, operation: 'context', schema: z.strictObject({ mode: z.literal('local-sandbox') }) }),
        async publish(input) {
            const result = await call({ ...input, operation: 'events', body: input.event, schema: z.strictObject({ recorded: z.literal(true) }) });
            return result.ok ? { ok: true, value: undefined } : result;
        },
    };
}

/** Supply Jini's Node executor with the host's selected environment and OS ports. */
export function createNodeCliExecutorPorts(required: { hostEnv: NodeJS.ProcessEnv }): AgentExecutorRuntimePorts {
    return {
        spawn: nodeSpawnPort,
        processes: createProcessControlPort({ functions: { listProcessSnapshots, stopProcesses, waitForProcessExit } }),
        fileLock: createFileLockPort({ withFileLock }),
        writer: createAtomicWriterPort({ backupOriginalOnce, writeFileAtomicAsync, writeJsonFileAtomicAsync }),
        commandShell: nodeCommandShell({ env: required.hostEnv }),
    };
}

/** What the engine and its shell commands may see. On Windows neither starts without the system's own variables. */
export async function engineEnvironment({ env, platform, ...person }: { env: NodeJS.ProcessEnv; platform: string } & Parameters<typeof hostEnvironment>[0]): Promise<NodeJS.ProcessEnv> {
    return { ...windowsRuntimeEnvironment({ env, platform }), ...await hostEnvironment(person) };
}

/** Compose one sandbox instance, verify the assigned instance on every run, and reap on signals. */
export async function serveAgent({ host, fetch }: {
    host: Pick<NodeJS.Process, 'env' | 'exitCode'> & {
        stdout: Pick<NodeJS.WriteStream, 'write'>; stderr: Pick<NodeJS.WriteStream, 'write'>;
        on: NodeJS.EventEmitter['on']; off: NodeJS.EventEmitter['off'];
    };
    fetch: typeof globalThis.fetch;
}): Promise<void> {
    const config = parseAgentEnvironment({ env: host.env });
    if (!config.ok) { host.stderr.write(config.error.code + ': ' + config.error.message + '\n'); host.exitCode = 1; return; }
    const clock: ClockPort = { now: () => Date.now() };
    const observer: ObserverPort = { observe(event) { host.stderr.write(JSON.stringify({ service: 'om-agent', ...event }) + '\n'); } };
    const sandbox = createSandboxRuntime({ clock, ids: { next: () => randomUUID() }, contextClient: createContextClient({ config: config.value, fetch, observer }) }, { observer });
    const providerEnvSource = takeProviderEnvironment({ env: host.env });
    const hostEnv = cliHostEnvironmentSchema.parse(Object.fromEntries(Object.keys(cliHostEnvironmentSchema.shape).map(key => [key, host.env[key]])));
    const driverDirectory = config.value.OM_AGENT_EXTERNAL_DRIVER_DIR;
    const driverEnv = driverDirectory ? { JINI_EXTERNAL_DRIVER: '1', JINI_DRIVER_DIR: driverDirectory } : {};
    const native = createNativeAgentRuntime({ env: { ...hostEnv, ...driverEnv } }, {
        codexSessionStoreDir: config.value.OM_AGENT_CODEX_STORE,
        allowExternalDriver: Boolean(driverDirectory),
        isPackaged: Boolean(process.versions.electron),
        externalDriverTimeoutMs: 300_000,
    });
    const agentRuntime = createAgentRuntimeBindings({ runtime: native });
    if (driverDirectory && (!native.getAgentDef({ id: 'external-driver' }) || !agentRuntime.externalDriver)) throw new Error('Jini external driver unavailable');
    const externalDriver = agentRuntime.externalDriver && createExternalDriverTurn({ driver: agentRuntime.externalDriver });
    native.state.discoveryDeps = { ...getRuntimeModelDiscoveryDeps({ state: native.state }), clock: { now: () => clock.now({}) } };
    const eventLog = createInMemoryEventLog({}, { now: () => clock.now({}), maxRuns: 32, maxEntriesPerRun: 8192, terminalRetentionMs: 1000 });
    const { retain: retainFailureSecrets, readExactSecrets } = createCliFailureSecrets();
    const lifecycle = createRunLifecycle({ eventLog }, { readExactSecrets, maxTerminalRuns: 32, terminalRetentionMs: 1000, slowRunThresholdMs: null, dropEventsOnEviction: true, onInternalError() {} });
    await lifecycle.rehydrate({});
    const modelClient = createOmModelClient({ serverOrigin: config.value.OM_AGENT_SERVER_URL, fetch, observer,
        deadline({ timeoutMs }) { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
            return { signal: controller.signal, dispose: () => clearTimeout(timer) }; } });
    const executorRuntime = createNodeCliExecutorPorts({ hostEnv: native.hostEnv });
    const stdioRegistration = createCliStdioRegistration({ profileRoot: dirname(config.value.OM_AGENT_CODEX_STORE), home: homedir(), platform: process.platform,
        command: process.execPath, entry: fileURLToPath(new URL('./cli-stdio-entry.js', import.meta.url)), electron: Boolean(process.versions.electron),
        install: installOwnedJsonAgent, files: { fileLock: executorRuntime.fileLock, writer: executorRuntime.writer } });
    const executors = createCliExecutors({ native, lifecycle, createExecutor: createAgentExecutor, agentRuntime, executorRuntime, stdioRegistration,
        injectRunStop: host.env.OM_AGENT_FAULT === 'run-stop' });
    const stateRoot = dirname(config.value.OM_AGENT_CODEX_STORE);
    const loginEnvironment: NonNullable<Parameters<typeof createCliRuntime>[0]['loginEnvironment']> = ({ env }) =>
        readLoginShellEnvironment({ baseEnv: env, excludedPrefixes: ['OM_', 'JINI_'], excludedKeys: ['DATABASE_URL'], excludedSuffixes: ['_ROOT_KEY'] });
    const prepareBridge: Parameters<typeof createCliRuntime>[0]['prepareBridge'] = input => prepareCliBridge({ ...input, startHttp: startMcpHttpToolServer, fetch });
    const cli = createCliRuntime({ now: () => clock.now({}), native, lifecycle, retainFailureSecrets, stageImages: stageCliImages, attachmentFiles: files, cwd: join(stateRoot, 'cli-workspaces'), system: modelClient.system,
        observer, exitDeadline: modelClient.deadline, executors, stdioRegistration,
        loginEnvironment,
        providerEnvSource,
        savedKeys: createSavedKeySource({ serverOrigin: config.value.OM_AGENT_SERVER_URL, fetch,
            token: createHmac('sha256', config.value.OM_AGENT_GRANT_KEY).update(savedCliKeysTokenLabel).digest('hex') }),
        prepareBridge });
    const engine = createBuiltInEngine({ loadHarness: () => import('@jini-ai/agent-harness/opencode'), prepareBridge, fs: files, fetch,
        environment: () => engineEnvironment({ env: host.env, platform: process.platform, base: native.hostEnv, loginEnvironment }),
        workspaceRoot: join(stateRoot, 'cli-workspaces'), sessionDirectory: join(stateRoot, 'engine-sessions') });
    const model = createModelRuntime({ reporter: { record({ error, operation, step }, options) {
        const runId = options?.attributes?.['om.run_id'];
        if (typeof runId === 'string') observer.observe({ operation, outcome: step, runId, traceId: runId, correlationId: runId, vendorMessage: failureCause({ error }) });
    } }, clock, ids: { next: () => randomUUID() }, client: modelClient, localHome: homedir(), adapters: providerTurnAdapters, cli, externalDriver,
        // Remove this line to answer "Use API" turns with Jini's provider loop again.
        engine });
    const runtimeFor = (input: { runId: string }) => model.hasRun(input) ? model : sandbox;
    const runtime = {
        async startRun(run: StartRunRequest) {
            const selected = run.grant.capabilities.some(capability => capability === 'model' || capability === 'cli') ? model : sandbox;
            const other = selected === model ? sandbox : model;
            if (other.hasRun(run)) return { ok: false as const, error: { code: 'conflict' as const, message: 'Run already exists', retryable: false } };
            return selected.startRun(run);
        },
        cancelRun(input: Parameters<typeof sandbox.cancelRun>[0]) { return runtimeFor(input).cancelRun(input); },
        events(input: Parameters<typeof sandbox.events>[0]) { return runtimeFor(input).events(input); },
        async dispose(_input: Record<string, never>) { try { await Promise.all([sandbox.dispose({}), model.dispose({})]); }
            finally {
                try { await executors.closeLiveChats({ shutdown: true }); }
                finally { await native.dispose({}); }
            } },
    };
    const listener = createAgentHttpListener({ createServer, observer, token: config.value.OM_AGENT_CONTROL_TOKEN });
    const credential = { kind: 'service-control' as const, bearer: config.value.OM_AGENT_CONTROL_TOKEN };
    const app = createAgentApp({ listener, runtime: {
        startRun: run => run.agentInstanceId === config.value.OM_AGENT_INSTANCE_ID ? runtime.startRun(run) : Promise.resolve({ ok: false, error: { code: 'forbidden', message: 'Agent instance mismatch', retryable: false } }),
        inventory: input => cli.inventory(input),
        async closeLiveChat(input) {
            await Promise.all([executors.closeLiveChats(input), engine.closeChat(input)]);
            return { ok: true, value: { closed: true } };
        },
        cancelRun: input => runtime.cancelRun(input), events: input => runtime.events(input),
    }, credential, runtimeAvailable: true, auth: { verify({ supplied }) {
        const value = Buffer.from(supplied ?? ''); const expected = Buffer.from('Bearer ' + credential.bearer);
        return value.length === expected.length && timingSafeEqual(value, expected) ? { ok: true, value: undefined }
            : { ok: false, error: { code: 'unauthenticated', message: 'Agent control credential required', retryable: false } };
    } } });
    let stopping: Promise<void> | undefined;
    function stop() {
        stopping ??= (async () => {
            try { await runtime.dispose({}); }
            finally {
                host.off('SIGTERM', stop);
                host.off('SIGINT', stop);
                const stopped = await app.stop({});
                if (!stopped.ok) {
                    host.stderr.write(stopped.error.message + '\n');
                    host.exitCode = 1;
                }
            }
        })().catch((error: unknown) => {
            host.stderr.write(bootFailureLine({ label: 'Sandbox agent shutdown failed', error }));
            host.exitCode = 1;
        });
    }
    host.on('SIGTERM', stop); host.on('SIGINT', stop);
    const started = await app.start({});
    if (!started.ok) { host.stderr.write(started.error.code + ': ' + started.error.message + '\n'); stop(); await stopping; host.exitCode = 1; return; }
    if (stopping) { await stopping; return; }
    host.stdout.write('OM_AGENT_READY ' + JSON.stringify({ origin: listener.origin({}), pid: process.pid }) + '\n');
}

if (import.meta.main) void serveAgent({ host: process, fetch }).catch((error: unknown) => { process.stderr.write(bootFailureLine({ label: 'Sandbox agent failed', error })); process.exitCode = 1; });
