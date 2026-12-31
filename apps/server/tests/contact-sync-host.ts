import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { createSqlContactRepo } from '@open-marketing/contacts';
import { createMemoryAccountDispatchLock, createMemorySafetyRepo } from '@open-marketing/safety';
import { fakeHubspotToken } from '../../../development/e2e/fake-services/hubspot.mjs';
import { bindAgentPluginBackends, bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';
import { bindServerDatabase, provisionWorkspace } from '../src/composition/database.js';
import { createEgressLane } from '../src/composition/egress-lane.js';
import { bindIdentity, createVisitTokens } from '../src/composition/identity.js';
import { loadMigrations, migrateConnectorVault } from '../src/composition/migrations.js';
import { createSubjectLane } from '../src/composition/subject-lane.js';
import { runMigrations } from '../src/platform/jini-compat/db/src/migrations.js';

export const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'sync', traceId: 'sync' };
export const binding = { pluginId: 'fixture-crm', connectionId: 'connection', accountId: '4242' };
type Options = { file: string; origin: string; legacy?: boolean };
const clock = { now: () => Date.now() }, ids = { next: () => randomUUID() }, observer = { observe() {} };

export function value<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
}

async function openStore({ file, legacy }: Options) {
    const native = new Database(file);
    native.pragma('foreign_keys = ON');
    const db = bindServerDatabase({ native, observer, context });
    const migrations = await loadMigrations({ readSql: ({ path }) => readFile(new URL('../../../' + path, import.meta.url), 'utf8') });
    await migrateConnectorVault({ kernel: db.kernel, clock });
    await runMigrations({ pool: db.pool, migrations: legacy ? migrations.map(({ version, name, sql }) => ({ version, name, sql })) : migrations });
    await provisionWorkspace({ database: db.workspace, scope: context.scope });
    return { native, unit: db.unit };
}

export async function openSync(options: Options) {
    const { native, unit } = await openStore(options);
    const subjectLane = createSubjectLane({ resolveSubject: createSqlContactRepo({ uow: unit }).get });
    const key = new Uint8Array([1, 2, 3]);
    const identity = bindIdentity({ unit, clock, ids, observer, digestKey: key, subjectLane,
        tokens: createVisitTokens({ key, clock, ids }).tokens });
    const plugin = { installed: true, enabled: true };
    const entryUrl = new URL('../../../content/agent-plugins/hubspot/io.github.ainsep.openmarketing/src/index.ts', import.meta.url).href;
    const host = bindAgentPluginBackends({
        projectRoot: process.cwd(), clock, observer, unit, mode: 'production', crmContacts: identity.contacts, subjectLane,
        policyForTransaction: ({ unit }) => identity.forTransaction({ unit }).policy,
        safetyRepo: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }), accountLocks: createMemoryAccountDispatchLock({ ids }),
        jobs: bindAgentPluginJobs({ unit, clock, ids, observer }),
        addons: { async list() { return { ok: true, value: { items: [], cursor: null } }; } },
        state: async () => plugin.installed ? { enabled: plugin.enabled, admitted: true, bundled: false, revision: 'a'.repeat(64), entryUrl, metadata: {} } : null,
        moduleDigest: async () => 'b'.repeat(64), loadModule: () => import('../../../content/agent-plugins/hubspot/io.github.ainsep.openmarketing/src/index.js'),
        integrations: { async access() { return { ok: true, value: { accessToken: fakeHubspotToken } }; } },
        accounts: { async find({ externalAccountId }) { return { ok: true, value: { id: 'account', scope: context.scope, connectionId: binding.connectionId, externalAccountId } }; } },
        egressLane: createEgressLane({ clock, wait: async () => ({ ok: true, value: undefined }) }),
        async wait({ milliseconds }, options) {
            try { await delay(milliseconds, undefined, { signal: options?.signal }); }
            catch (error) {
                if (!options?.signal?.aborted) throw error;
                return { ok: false, error: { code: 'cancelled', retryable: false, message: 'Deadline cancelled' } };
            }
            return { ok: true, value: undefined };
        },
        // Native fetch ABI. All provider traffic stays on the ephemeral loopback listener.
        fetch(input, init) {
            const url = new URL(String(input));
            return fetch(options.origin + url.pathname + url.search, init);
        },
    });
    const tools = value({ result: await host.definitions({ context }) });
    const preview = tools.find(tool => tool.name === 'om_crm_sync_preview')!;
    const apply = tools.find(tool => tool.name === 'om_crm_sync_apply')!;
    const read = () => preview.invoke({ context, input: binding });
    const review = async () => value({ result: await read() }) as Record<string, unknown>;
    const commit = (page: Record<string, unknown>) => apply.invoke({ context, input: { ...page, operationId: randomUUID() } });
    return { native, plugin, contacts: identity.contacts, read, review, commit,
        step: async () => value({ result: await commit(await review()) }) };
}
