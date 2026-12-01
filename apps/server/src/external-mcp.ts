/** One server-only store for manually connected and agent-plugin-declared MCP servers. */
import { z } from 'zod';
import { boundedJsonSchema, callContextSchema, idSchema } from '@open-marketing/contracts';
import type { CallContext, ObserverPort, Outcome } from '@open-marketing/contracts';
import type { CredentialSqlPort } from '@open-marketing/credentials';
import { parseAgentPluginMcpConfig } from '@jini-ai/agent-plugins/lifecycle';
import type { McpServerConfig } from '@jini-ai/agent-plugins/lifecycle';
import { addonBoundary, addonFailure } from './addons.js';

/** Configuration never leaves the server. Credentials are referenced, resolved only at dispatch. */
export type ExternalMcpConnection = { connectionId: string; pluginId: string | null; revision: string; enabled: boolean;
    server: McpServerConfig; credentialConnectionId?: string };
/** I-2 binds this to the existing federation session owner; this module creates no transport. */
export interface ExternalMcpSessions {
    reload(required: { context: CallContext; connection: ExternalMcpConnection }): Promise<void>;
    close(required: { context: CallContext; connectionId: string }): Promise<void>;
}
export interface ExternalMcpStore {
    list(required: { context: CallContext; pluginId?: string }): Promise<Outcome<ExternalMcpConnection[]>>;
    save(required: { context: CallContext; connection: ExternalMcpConnection }): Promise<Outcome<void>>;
    provision(required: { context: CallContext; pluginId: string; revision: string; configuration: unknown }): Promise<Outcome<void>>;
    replacePlugin(required: { context: CallContext; pluginId: string; connections: readonly ExternalMcpConnection[] }): Promise<void>;
    setPluginEnabled(required: { context: CallContext; pluginId: string; enabled: boolean }): Promise<Outcome<void>>;
    removePlugin(required: { context: CallContext; pluginId: string }): Promise<Outcome<void>>;
    dispose(required: { context: CallContext }): Promise<Outcome<void>>;
}

export const mcpSessionUnavailable = 'Agent Plugin MCP session unavailable.';

/** Persistent configuration and activation with one injected federation owner.
 * Save closes the old session before changing bytes; failures leave closed, disabled rows.
 * @example const externalMcp = createExternalMcpStore({ db, observer, sessions });
 * @complexity <=100 rows/scope and <=64 KiB JSON/configuration. No hidden retries.
 */
export function createExternalMcpStore(required: { db: CredentialSqlPort; observer: ObserverPort; sessions: ExternalMcpSessions }): ExternalMcpStore {
    const boundary = <T>(input: { context: CallContext; operation: string; run: () => Promise<Outcome<T>> }) => addonBoundary({ ...input, dependencies: required });

    /** Strict row boundary validates transport declarations with Jini before session use. */
    async function listRows(input: { context: CallContext; pluginId?: string }): Promise<ExternalMcpConnection[]> {
        callContextSchema.parse(input.context);
        const filter = input.pluginId === undefined ? '' : ' AND plugin_id=$3';
        const values = [input.context.scope.ownerId, input.context.scope.workspaceId];
        if (input.pluginId !== undefined) values.push(input.pluginId);
        const result = await required.db.query({ text: 'SELECT connection_id,plugin_id,revision,enabled,configuration FROM addon_external_mcp WHERE owner_id=$1 AND workspace_id=$2' + filter + ' ORDER BY connection_id LIMIT 101', values });
        if (result.rows.length > 100) throw new RangeError('MCP connection cap');
        return result.rows.map(row => parseExternalMcpConnection({ value: {
            ...z.record(z.string(), z.unknown()).parse(JSON.parse(z.string().max(65536).parse(row.configuration))),
            connectionId: row.connection_id, pluginId: row.plugin_id, revision: row.revision,
            enabled: z.union([z.literal(0), z.literal(1)]).parse(row.enabled) === 1,
        } }));
    }

    async function writeRow(input: { context: CallContext; connection: ExternalMcpConnection }): Promise<void> {
        const row = parseExternalMcpConnection({ value: input.connection });
        await required.db.query({ text: 'INSERT INTO addon_external_mcp (owner_id,workspace_id,connection_id,plugin_id,revision,enabled,configuration) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(owner_id,workspace_id,connection_id) DO UPDATE SET plugin_id=excluded.plugin_id,revision=excluded.revision,enabled=excluded.enabled,configuration=excluded.configuration',
            values: [input.context.scope.ownerId, input.context.scope.workspaceId, row.connectionId, row.pluginId, row.revision, Number(row.enabled), JSON.stringify({ server: row.server, credentialConnectionId: row.credentialConnectionId })] });
    }

    /** Publish disabled first, reload last. A missing session owner refuses enable, never fakes it. */
    async function saveRow(input: { context: CallContext; connection: ExternalMcpConnection }): Promise<void> {
        const connection = parseExternalMcpConnection({ value: input.connection });
        const rows = await listRows(input);
        if (rows.length >= 100 && !rows.some(row => row.connectionId === connection.connectionId)) throw new RangeError('MCP connection cap');
        await writeRow({ ...input, connection: { ...connection, enabled: false } });
        await required.sessions.close({ context: input.context, connectionId: connection.connectionId });
        if (!connection.enabled) return;
        try {
            await required.sessions.reload({ context: input.context, connection });
            await writeRow({ ...input, connection });
        } catch {
            await required.sessions.close({ context: input.context, connectionId: connection.connectionId });
            throw new Error('MCP enable failed');
        }
    }

    /** SQL-only publication. The caller owns the transaction and closes the previous sessions first. */
    async function replacePlugin(input: Parameters<ExternalMcpStore['replacePlugin']>[0]): Promise<void> {
        const { ownerId, workspaceId } = input.context.scope;
        const keys = await required.db.query({ text: 'SELECT connection_id,plugin_id FROM addon_external_mcp WHERE owner_id=$1 AND workspace_id=$2 LIMIT 101', values: [ownerId, workspaceId] });
        const other = new Set(keys.rows.filter(row => row.plugin_id !== input.pluginId).map(row => row.connection_id));
        if (keys.rows.length > 100 || other.size + input.connections.length > 100) throw new RangeError('MCP connection cap');
        if (input.connections.some(row => row.pluginId !== input.pluginId || other.has(row.connectionId))) throw new Error('MCP roster identity conflict');
        const previous = await listRows(input);
        await required.db.query({ text: 'DELETE FROM addon_external_mcp WHERE owner_id=$1 AND workspace_id=$2 AND plugin_id=$3', values: [ownerId, workspaceId, input.pluginId] });
        for (const row of input.connections) {
            const retained = previous.find(old => old.connectionId === row.connectionId && old.revision === row.revision);
            await writeRow({ context: input.context, connection: { ...row, enabled: false,
                credentialConnectionId: row.credentialConnectionId ?? retained?.credentialConnectionId } });
        }
    }

    return {
        list: input => boundary({ ...input, operation: 'addons.mcp.list', run: async () => ({ ok: true, value: await listRows(input) }) }),
        save: input => boundary({ ...input, operation: 'addons.mcp.save', run: async () => { await saveRow(input); return { ok: true, value: undefined }; } }),
        provision: input => boundary({ ...input, operation: 'addons.mcp.provision', run: async () => {
            let connections: ExternalMcpConnection[];
            try { connections = parseAgentPluginRoster({ ...input, pluginManifest: undefined }); }
            catch { return addonFailure({ code: 'invalid_input', message: invalidAgentRoster }); }
            const existing = await listRows({ context: input.context });
            for (const connection of connections) {
                if (existing.some(row => row.connectionId === connection.connectionId && row.revision === connection.revision)) continue;
                await saveRow({ context: input.context, connection });
            }
            return { ok: true, value: undefined };
        } }),
        replacePlugin,
        setPluginEnabled: input => boundary({ ...input, operation: 'addons.mcp.set_enabled', run: async () => {
            if (!input.enabled) {
                await disablePlugin(input);
                return { ok: true, value: undefined };
            }
            const rows = await listRows(input);
            try {
                for (const row of rows) await required.sessions.reload({ context: input.context, connection: { ...row, enabled: true } });
            } catch {
                await disablePlugin(input);
                return addonFailure({ code: 'unavailable', message: mcpSessionUnavailable });
            }
            try { await writePluginEnabled(input); }
            catch (error) {
                await disablePlugin(input);
                throw error;
            }
            return { ok: true, value: undefined };
        } }),
        removePlugin: input => boundary({ ...input, operation: 'addons.mcp.remove', run: async () => {
            await disablePlugin(input);
            await required.db.query({ text: 'DELETE FROM addon_external_mcp WHERE owner_id=$1 AND workspace_id=$2 AND plugin_id=$3', values: [input.context.scope.ownerId, input.context.scope.workspaceId, input.pluginId] });
            return { ok: true, value: undefined };
        } }),
        dispose: input => boundary({ ...input, operation: 'addons.mcp.dispose', run: async () => {
            for (const row of await listRows(input)) await required.sessions.close({ context: input.context, connectionId: row.connectionId });
            return { ok: true, value: undefined };
        } }),
    };

    async function writePluginEnabled(input: { context: CallContext; pluginId: string; enabled: boolean }): Promise<void> {
        const { ownerId, workspaceId } = input.context.scope;
        await required.db.query({ text: 'UPDATE addon_external_mcp SET enabled=$4 WHERE owner_id=$1 AND workspace_id=$2 AND plugin_id=$3',
            values: [ownerId, workspaceId, input.pluginId, Number(input.enabled)] });
    }

    /** Close every session even when one close fails or the stored declaration cannot be parsed. */
    async function disablePlugin(input: { context: CallContext; pluginId: string }): Promise<void> {
        const { ownerId, workspaceId } = input.context.scope;
        const result = await required.db.query({ text: 'SELECT connection_id FROM addon_external_mcp WHERE owner_id=$1 AND workspace_id=$2 AND plugin_id=$3 LIMIT 101',
            values: [ownerId, workspaceId, input.pluginId] });
        if (result.rows.length > 100) throw new RangeError('MCP connection cap');
        try { await writePluginEnabled({ ...input, enabled: false }); }
        finally {
            const closed = await Promise.allSettled(result.rows.map(async row => required.sessions.close({ context: input.context, connectionId: idSchema.parse(row.connection_id) })));
            if (closed.some(result => result.status === 'rejected')) throw new Error('MCP cleanup incomplete');
        }
    }
}

const invalidAgentRoster = 'Check mcp.json. Use valid declarations for every server and keep the file within 64 KiB.';

/** Check every declared server and its derived roster row before touching package or SQL state. */
export function parseAgentPluginRoster(required: { pluginId: string; revision: string; configuration: unknown; pluginManifest: unknown }): ExternalMcpConnection[] {
    if (required.configuration === undefined) return [];
    const bytes = required.configuration instanceof Uint8Array ? required.configuration : undefined;
    if (bytes && bytes.byteLength > 65536) throw addonFailure({ code: 'invalid_input', message: invalidAgentRoster }).error;
    try {
        const configuration = bytes ? JSON.parse(Buffer.from(bytes).toString('utf8')) : required.configuration;
        const parsed = parseAgentPluginMcpConfig({ value: boundedJsonSchema.parse(configuration), extensionNamespace: 'io.github.ainsep.openmarketing' },
            { pluginManifest: required.pluginManifest });
        if (!parsed.ok || parsed.config.serverIds.length > 100 || parsed.config.serverIds.length !== Object.keys(parsed.config.servers).length)
            throw new Error('MCP declarations refused');
        return Object.entries(parsed.config.servers).map(([name, server]) => parseExternalMcpConnection({ value: {
            connectionId: 'agent-plugin:' + required.pluginId + ':' + name, pluginId: required.pluginId, revision: required.revision, enabled: false, server,
        } }));
    } catch {
        throw addonFailure({ code: 'invalid_input', message: invalidAgentRoster }).error;
    }
}

/** Validate an immutable connection at storage and session reload boundaries; Jini checks transport declarations.
 * @example parseExternalMcpConnection({ value: connection });
 * @throws On invalid or oversized (64 KiB) configuration. @complexity O(b) time/space for bounded JSON bytes.
 */
export function parseExternalMcpConnection(required: { value: unknown }): ExternalMcpConnection {
    const shape = z.strictObject({ connectionId: idSchema, pluginId: idSchema.nullable(), revision: idSchema,
        enabled: z.boolean(), credentialConnectionId: idSchema.optional(), server: boundedJsonSchema });
    const value = shape.parse(required.value);
    if (Buffer.byteLength(JSON.stringify(value)) > 65536) throw new RangeError('MCP config cap');
    const parsed = parseAgentPluginMcpConfig({ value: { $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: { connection: value.server } }, extensionNamespace: 'io.github.ainsep.openmarketing' });
    if (!parsed.ok || !parsed.config.servers.connection) throw new Error('Invalid MCP transport');
    return { ...value, server: parsed.config.servers.connection };
}
