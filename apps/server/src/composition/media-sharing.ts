import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withSha256Lock } from '@jini-ai/cms/media';
import { createDeadlineSignal, readFetchResponseText } from '@jini-ai/platform/fetch-with-timeout';
import { idSchema, type CallContext, type ClockPort, type IdPort, type SqlSession, type UnitOfWork } from '@open-marketing/contracts';
import { z } from 'zod';
import { pluginBackendCredentialServiceId, type Integrations } from '../integrations.js';
import { createMediaShareStore, createMediaSharing, type MediaShareConnections, type MediaShareProvider } from '@open-marketing/media-library';
import type { bindServerAddons } from './addons.js';
import type { bindCatalogMedia } from './catalog.js';
import { bindMediaShareJobs } from './media-share-jobs.js';
import { localFailure } from './local-auth.js';

export type SharePlugins = { providers: readonly MediaShareProvider[]; oauth: ReadonlyMap<string, unknown>;
    clients: ReadonlyMap<string, { clientId: string; clientSecret?: string }> };
export type ShareRuntime = SharePlugins & { connections?: MediaShareConnections };
const metadata = z.object({ id: idSchema, label: z.string().min(1).max(100), expiry: z.boolean(), priority: z.number().int(),
    upload: z.custom<MediaShareProvider['upload']>(value => typeof value === 'function'),
    publish: z.custom<MediaShareProvider['publish']>(value => typeof value === 'function'),
    revoke: z.custom<MediaShareProvider['revoke']>(value => typeof value === 'function'),
});
const envNames = z.strictObject({ clientId: z.string().regex(/^[A-Z][A-Z0-9_]{1,100}$/), clientSecret: z.string().regex(/^[A-Z][A-Z0-9_]{1,100}$/).optional() });
type RegistryJson = (input: { path: string }) => unknown;
const factory = z.object({
    createMediaShareProvider: z.custom<(input: { fetch: typeof fetch; json: typeof providerJson; createDeadlineSignal: typeof createDeadlineSignal }) => unknown>(value => typeof value === 'function'),
    oauth: z.custom<(input: { registryJson: RegistryJson }) => unknown>(value => typeof value === 'function').optional(),
});

/** Only packaged first-party provider modules run here. Installed copies and arbitrary uploads cannot add sharing egress. */
export async function loadMediaSharePlugins(input: { projectRoot: string; env: Readonly<Record<string, string | undefined>>;
    entries(input: { path: string }): Promise<string[]>; read(input: { path: string }): Promise<string>; fetch: typeof fetch;
    load(input: { moduleUrl: string }): Promise<unknown>; registryJson: RegistryJson }): Promise<SharePlugins> {
    const root = join(input.projectRoot, 'content/agent-plugins');
    const providers: MediaShareProvider[] = [];
    const oauth = new Map<string, unknown>();
    const clients = new Map<string, { clientId: string; clientSecret?: string }>();
    for (const id of (await names({ root, entries: input.entries })).filter(name => idSchema.safeParse(name).success)) {
        const path = join(root, id, 'io.github.ainsep.openmarketing');
        const module = await readProvider({ ...input, path });
        if (!module) continue;
        const provider = metadata.parse(module.createMediaShareProvider({ fetch: input.fetch, json: providerJson, createDeadlineSignal }));
        if (provider.id !== id || providers.length >= 10) throw new Error('Invalid bundled sharing providers');
        providers.push(provider);
        if (module.oauth) oauth.set(id, module.oauth({ registryJson: input.registryJson }));
        const client = await configuredClient({ ...input, path });
        if (client) clients.set(id, client);
    }
    return { providers, oauth, clients };
}

async function names({ root, entries }: { root: string; entries(input: { path: string }): Promise<string[]> }): Promise<string[]> {
    try { return (await entries({ path: root })).slice(0, 1000); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return [];
    }
}
async function readProvider(input: { path: string; entries(input: { path: string }): Promise<string[]>; load(input: { moduleUrl: string }): Promise<unknown> }) {
    if (!(await names({ root: input.path, entries: input.entries })).includes('media-share.mjs')) return undefined;
    const moduleUrl = pathToFileURL(join(input.path, 'media-share.mjs')).href;
    return factory.parse(await input.load({ moduleUrl }));
}
async function configuredClient(input: { path: string; read(input: { path: string }): Promise<string>; env: Readonly<Record<string, string | undefined>> }) {
    const config = envNames.parse(JSON.parse(await input.read({ path: join(input.path, 'oauth-client-env.json') })));
    const clientId = input.env[config.clientId];
    if (!clientId) return undefined;
    return { clientId, clientSecret: config.clientSecret ? input.env[config.clientSecret] : undefined };
}
async function providerJson({ response, acceptedStatus, signal }: { response: Response; acceptedStatus?: number; signal?: AbortSignal }): Promise<unknown> {
    if (!response.ok && response.status !== acceptedStatus) {
        void response.body?.cancel().catch(() => { /* Preserve the HTTP failure while releasing its unused body. */ return undefined; });
        throw new Error('Sharing provider refused the request');
    }
    const { text } = await readFetchResponseText({ response, maxResponseBytes: 65_536, strictUtf8: true, result: "details", signal });
    return JSON.parse(text);
}

/** Reuse sealed account records and freeze the selected connection in the exact review. */
export function bindMediaSharing(input: { plugins?: ShareRuntime; db: Pick<SqlSession, 'query'>; media: ReturnType<typeof bindCatalogMedia>;
    integrations: Integrations; addons?: Pick<ReturnType<typeof bindServerAddons>, 'agentPluginState'>; clock: ClockPort; ids: IdPort; unit: UnitOfWork }) {
    const { integrations, addons, plugins } = input;
    if (!plugins) return { media: input.media };
    const contextFor = ({ context }: { context: CallContext }): CallContext => ({ ...context, principal: { kind: 'service', serviceId: pluginBackendCredentialServiceId } });
    async function enabled(request: { context: CallContext; provider: string }): Promise<boolean> {
        const state = await addons?.agentPluginState({ context: request.context, pluginId: request.provider });
        return state?.bundled === true && state.enabled;
    }
    const connections: MediaShareConnections = plugins.connections ?? {
        async current(request) {
            if (!await enabled(request)) return undefined;
            const result = await integrations.list({ context: contextFor(request), query: { pluginId: request.provider, limit: 100 } }, { signal: request.signal });
            if (!result.ok) throw new Error('Sharing connections unavailable');
            return result.value.items.find(item => item.status === 'saved')?.connectionId;
        },
        async token(request) {
            if (!await enabled(request)) return localFailure({ code: 'forbidden', message: 'Enable the sharing provider in Agent Plugins.' });
            const result = await integrations.access({ context: contextFor(request), pluginId: request.provider, connectionId: request.connectionId }, { signal: request.signal });
            return result.ok ? { ok: true, value: result.value.accessToken } : result;
        },
    };
    const jobs = bindMediaShareJobs({ database: input.unit, clock: input.clock, ids: input.ids });
    const sharing = { history: jobs.history, ...createMediaSharing({ media: input.media, providers: plugins.providers, connections, clock: input.clock, jobs,
        store: createMediaShareStore({ db: input.db }), locked: ({ key, work }) => withSha256Lock({ key, criticalSection: work }) }) };
    const media = { ...input.media, purge: (request: Parameters<typeof input.media.purge>[0], options?: Parameters<typeof input.media.purge>[1]) =>
        sharing.guardPurge({ context: request.context, mediaId: request.assetId, signal: options?.signal, work: () => input.media.purge(request, options) }) };
    return { sharing, media };
}

/** Install operator-provided app configuration only when the plugin has no saved client. */
export async function provisionMediaShareClients({ context, integrations, clients }: {
    context: CallContext; integrations: Integrations; clients?: SharePlugins['clients'];
}) {
    for (const [pluginId, client] of clients ?? []) {
        const status = await integrations.oauthStatus({ context, pluginId });
        if (status.ok && 'configured' in status.value && status.value.configured === false) {
            await integrations.setOAuthClient({ context, request: { pluginId, client } });
        }
    }
}
