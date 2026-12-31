import { createHash } from 'node:crypto';
import { TurnLock } from '@jini-ai/db/kernel';
import { redactSecrets } from '@jini-ai/core/redaction';
import { createObservabilityServer } from '@jini-ai/observability/server';
import { createOtlpExporter } from '@jini-ai/provider-plugins/observability-opentelemetry/exporter';
import type { ExportedRecord, ObservabilityExporterFactory, ObservabilityExportTarget } from '@jini-ai/core/contracts/observability-module';
import { diagnosticExportSettingsSchema } from '@open-marketing/contracts';
import type { CallContext, DiagnosticExportCredential, DiagnosticExportSettings, DiagnosticExportView, Outcome, PluginSecretStatus, SqlSession } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import { readOwnerSetting, writeOwnerSetting } from '../storage/owner-settings-store.js';

type Input = {
    db: Pick<SqlSession, 'query'>;
    context: CallContext;
    stateRoot: string;
    integrations(): {
        hostSecret(required: { context: CallContext; id: string }): Promise<Outcome<string | null>>;
        setHostSecret(required: { context: CallContext; id: string; value: string }): Promise<Outcome<PluginSecretStatus>>;
    } | undefined;
    exactSecrets: readonly string[];
    stopEnvironmentExport(): Promise<void>;
    environmentConfigured(): boolean;
};
const key = 'diagnostic-export';
const off: DiagnosticExportSettings = { enabled: false };

function sameScope({ context, expected }: { context: CallContext; expected: CallContext }) {
    return context.scope.ownerId === expected.scope.ownerId && context.scope.workspaceId === expected.scope.workspaceId;
}

function credentialId({ endpoint, ref }: { endpoint: string; ref: string }) {
    // Only the owner can store credentials, and they can be used at exactly this address.
    const address = new URL(endpoint).href.replace(/\/+$/, '');
    return 'diag-export-' + createHash('sha256').update(JSON.stringify([address, ref])).digest('hex');
}

function refs({ target }: { target: ObservabilityExportTarget }): string[] {
    return [...new Set([...(target.credentialRef ? [target.credentialRef] : []), ...Object.values(target.headers ?? {})
        .flatMap(header => 'credentialRef' in header ? [header.credentialRef] : [])])];
}

function validAddress({ endpoint }: { endpoint: string }): boolean {
    try {
        const url = new URL(endpoint);
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.protocol === 'http:';
        return (url.protocol === 'https:' || local) && !url.username && !url.password && !/[?#]/.test(endpoint)
            && redactSecrets({ input: url.pathname }) === url.pathname;
    } catch { /* An invalid endpoint cannot receive diagnostic data. */ return false; }
}

async function readStored(input: Input): Promise<DiagnosticExportSettings | undefined> {
    const row = await readOwnerSetting({ db: input.db, scope: input.context.scope, key });
    if (!row) return undefined;
    try { return diagnosticExportSettingsSchema.parse(JSON.parse(String(row.value_json))); }
    catch { /* Unreadable settings provide no permission to export. */ return off; }
}

async function readCredential(input: Input & { endpoint: string; ref: string }): Promise<string | undefined> {
    const result = await input.integrations()?.hostSecret({ context: input.context, id: credentialId(input) });
    return result?.ok ? result.value ?? undefined : undefined;
}

/** Keep error prose local. The shared pipeline handles type-only recording, structured fields,
 * and exact-secret masking. Drop any record that still contains a current collector credential. */
function exportRecords({ batch, secrets }: { batch: readonly ExportedRecord[]; secrets: readonly string[] }): ExportedRecord[] {
    const encoded = secrets.map(value => JSON.stringify(value).slice(1, -1));
    return batch.filter(record => {
        const json = JSON.stringify(record);
        return !encoded.some(secret => json.includes(secret));
    });
}

function exporterFactory(input: Input & { active(target: ObservabilityExportTarget): boolean }): ObservabilityExporterFactory {
    return ({ target }) => {
        let current = new Map<string, string>();
        const exporter = createOtlpExporter({ target: { ...target, options: { serviceName: 'open-marketing' } },
            resolveCredential: async ref => current.get(ref) });
        return { ...exporter, async export(batch) {
            const resolved = await Promise.all(refs({ target }).map(async ref => [ref, await readCredential({ ...input, endpoint: target.endpoint, ref })] as const));
            if (resolved.some(([, value]) => !value)) throw new Error('A stored export credential is unavailable');
            if (!input.active(target)) return;
            current = new Map(resolved.map(([name, value]) => [name, value!]));
            try { await exporter.export(exportRecords({ batch, secrets: [...current.values()] })); }
            finally { current.clear(); }
        } };
    };
}

async function checkCredentials(input: Input & { settings: DiagnosticExportSettings }): Promise<Outcome<void>> {
    if (!input.settings.enabled) return { ok: true, value: undefined };
    const { target } = input.settings;
    if (!validAddress(target)) return localFailure({ code: 'invalid_input', message: 'Use an HTTPS collector address, or HTTP on this computer, with no credentials in the address' });
    const values = await Promise.all(refs({ target }).map(ref => readCredential({ ...input, endpoint: target.endpoint, ref })));
    return values.every(Boolean) ? { ok: true, value: undefined }
        : localFailure({ code: 'invalid_input', message: 'Store each named export credential for this address first' });
}

/** One Jini export pipeline beside the existing local recorder. The owner setting is the durable source.
 * @example await bindDiagnosticExport({ db, context, stateRoot, integrations, exactSecrets, environmentConfigured, stopEnvironmentExport })
 */
export async function bindDiagnosticExport(input: Input) {
    const stored = await readStored(input);
    let settings = stored ?? off;
    let managed = stored !== undefined;
    const lock = new TurnLock();
    const server = createObservabilityServer({ appName: 'open-marketing', dataDir: input.stateRoot, openStore: () => undefined }, {
        exporter: exporterFactory({ ...input, active: target => settings.enabled && settings.target === target }),
        exportSettings: settings, store: { errorText: 'type', exactSecrets: input.exactSecrets }, sampling: false, freezes: false, warnings: false,
    });
    const view = (): DiagnosticExportView => ({ settings, environmentConfigured: !managed && input.environmentConfigured() });

    async function persist(next: DiagnosticExportSettings) {
        try { server.applyExportSettings?.(next); }
        catch { return localFailure<DiagnosticExportView>({ code: 'invalid_input', message: 'The export address or a credential reference could not be used' }); }
        try {
            await writeOwnerSetting({ db: input.db, scope: input.context.scope, key, value: JSON.stringify(next) });
        } catch {
            server.applyExportSettings?.(settings);
            return localFailure<DiagnosticExportView>({ message: 'Export settings could not be saved' });
        }
        await input.stopEnvironmentExport();
        settings = next;
        managed = true;
        return { ok: true as const, value: view() };
    }

    return {
        port: server.recorder.observability, close: server.close,
        hasSettings: () => managed, exporting: () => settings.enabled || view().environmentConfigured,
        get({ context }: { context: CallContext }): Outcome<DiagnosticExportView> {
            return sameScope({ context, expected: input.context }) ? { ok: true, value: view() } : wrongScope();
        },
        validate({ context, settings: next }: { context: CallContext; settings: DiagnosticExportSettings }): Promise<Outcome<void>> {
            return sameScope({ context, expected: input.context }) ? checkCredentials({ ...input, settings: next }) : Promise.resolve(wrongScope());
        },
        async set({ context, settings: next, requireAlreadyEnabled }: { context: CallContext; settings: DiagnosticExportSettings; requireAlreadyEnabled?: true }): Promise<Outcome<DiagnosticExportView>> {
            if (!sameScope({ context, expected: input.context })) return wrongScope();
            await lock.acquire('exclusive');
            try {
                if (requireAlreadyEnabled && next.enabled && !settings.enabled) return localFailure({ code: 'conflict', message: 'Export is off. Review the request to switch it on.' });
                const valid = await checkCredentials({ ...input, settings: next });
                return valid.ok ? await persist(next) : valid;
            } finally { lock.release('exclusive'); }
        },
        storeCredential: (request: { context: CallContext; credential: DiagnosticExportCredential }) => storeCredential({ ...request, input }),
    };
}

async function storeCredential({ input, context, credential }: { input: Input; context: CallContext; credential: DiagnosticExportCredential }): Promise<Outcome<{ stored: boolean }>> {
    if (!sameScope({ context, expected: input.context }) || context.principal.kind !== 'owner' || context.principal.ownerId !== context.scope.ownerId) return wrongScope();
    if (!validAddress(credential)) return localFailure({ code: 'invalid_input', message: 'Enter a collector address without embedded credentials' });
    if (redactSecrets({ input: credential.ref }) !== credential.ref) return localFailure({ code: 'invalid_input', message: 'Give the credential a name' });
    const integrations = input.integrations();
    if (!integrations) return localFailure({ message: 'The credential store is unavailable' });
    const saved = await integrations.setHostSecret({ context, id: credentialId(credential), value: credential.value });
    return saved.ok ? { ok: true, value: { stored: true } } : saved;
}

function wrongScope<T>(): Outcome<T> {
    return localFailure({ code: 'forbidden', message: 'Export settings belong to this workspace' });
}

export type DiagnosticExport = Awaited<ReturnType<typeof bindDiagnosticExport>>;
