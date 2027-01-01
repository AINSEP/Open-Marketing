import { digestSchema, epochSchema, idSchema, mediaShareLinkSchema, mediaShareInputSchema, mediaShareRevokeSchema, mediaShareStatusSchema,
    type CallContext, type ClockPort, type Outcome } from '@open-marketing/contracts';
import type { createJiniLibraryFiles } from './library-files.js';
import { z } from 'zod';
import { fail } from './validation.js';
import type { createMediaShareStore, ShareReservation } from './media-share-store.js';

type Input = z.infer<typeof mediaShareInputSchema>;
type Target = { context: CallContext; mediaId: string; signal?: AbortSignal };
type Link = z.infer<typeof mediaShareLinkSchema>;
export const mediaShareReviewSchema = z.strictObject({
    provider: idSchema, connectionId: idSchema, sha256: digestSchema, label: z.string().max(100),
    filename: z.string().min(1).max(256), expiresAt: epochSchema.optional(),
});
type Review = z.infer<typeof mediaShareReviewSchema>;
type ProviderCall = { accessToken: string; trace: Readonly<Record<string, string>>; signal?: AbortSignal };
export interface MediaShareProvider {
    id: string;
    label: string;
    expiry: boolean;
    priority: number;
    upload(input: ProviderCall & { operationId: string; filename: string; contentType: string; bytes: Uint8Array }): Promise<string>;
    publish(input: ProviderCall & { remoteRef: string; expiresAt?: number }): Promise<Omit<Link, 'provider'>>;
    revoke(input: ProviderCall & { remoteRef: string; url?: string }): Promise<void>;
}
export interface MediaShareConnections {
    /** Null means inactive. An active provider without a saved connection returns undefined. */
    current(input: { context: CallContext; provider: string; signal?: AbortSignal }): Promise<string | undefined | null>;
    token(input: { context: CallContext; provider: string; connectionId: string; signal?: AbortSignal }): Promise<Outcome<string>>;
}
type Intent = { mediaId: string; provider: string; action: 'publish' | 'revoke'; reviewedDigest?: string; shareOperationId?: string };
export interface MediaShareJobs {
    run<T>(input: { context: CallContext; operationId: string; intent: Intent; signal?: AbortSignal;
        reserve?: ShareReservation; work(): Promise<Outcome<T>> }): Promise<Outcome<T>>;
}

type Dependencies = {
    media: Pick<ReturnType<typeof createJiniLibraryFiles>, 'get' | 'readLibraryFile'>;
    providers: readonly MediaShareProvider[];
    connections: MediaShareConnections;
    store: ReturnType<typeof createMediaShareStore>;
    clock: ClockPort;
    jobs: MediaShareJobs;
    locked<T>(input: { key: string; work(): Promise<T> }): Promise<T>;
};
type Publish = Target & { review: Review; operationId: string; reviewedDigest: string };
type Revoke = Target & z.infer<typeof mediaShareRevokeSchema> & { operationId: string };

export function createMediaSharing(deps: Dependencies) {
    const providers = [...deps.providers].sort((a, b) => a.priority - b.priority);
    async function status(input: Target): Promise<Outcome<z.infer<typeof mediaShareStatusSchema>>> {
        const [shares, entries] = await Promise.all([deps.store.list(input), Promise.all(providers.map(async ({ id, label, expiry }) => {
            const connection = await deps.connections.current({ ...input, provider: id });
            return connection === null ? [] : [{ id, label, expiry, connected: Boolean(connection) }];
        }))]);
        const choices = entries.flat();
        return { ok: true, value: { providers: choices, shares: shares.map(share => ({
            provider: share.provider, createdAt: share.createdAt, ...(share.url ? { url: share.url } : {}),
            ...(share.expiresAt !== null ? { expiresAt: share.expiresAt } : {}),
        })) } };
    }

    async function prepare(input: Target & Input): Promise<Outcome<Review>> {
        const destination = await connectedProvider({ ...input, providers, connections: deps.connections });
        if (!destination) return fail({ code: 'invalid_input', message: 'Connect a sharing account to create a link. Open Media and choose Share to connect.' });
        const { provider, connectionId } = destination;
        if (input.expiry && !provider.expiry) return fail({ code: 'invalid_input', message: provider.label + ' does not offer expiry for public links.' });
        const asset = await deps.media.get({ context: input.context, assetId: input.mediaId }, { signal: input.signal });
        if (!asset.ok) return asset;
        if (asset.value.record.status !== 'active') return fail({ code: 'forbidden', message: 'Restore this media item before sharing it.' });
        if (await deps.store.find({ ...input, provider: provider.id })) return existingShare();
        const { record, blob } = asset.value;
        const filename = (record.originalFilename || record.title || 'Media file').slice(0, 256);
        return { ok: true, value: { provider: provider.id, connectionId, sha256: blob.sha256, label: provider.label, filename,
            ...(input.expiry ? { expiresAt: Math.floor(deps.clock.now({}) / 1000) * 1000 + input.expiry * 86_400_000 } : {}) } };
    }

    async function create(input: Publish): Promise<Outcome<Link>> {
        const { review } = input;
        const provider = providers.find(candidate => candidate.id === review.provider);
        if (!provider) return fail({ code: 'forbidden', message: 'The reviewed sharing provider is unavailable.' });
        return deps.locked({ key: lockKey(input), work: () => publish({ ...input, provider, deps }) });
    }

    async function revoke(input: Revoke): Promise<Outcome<{ revoked: true }>> {
        if (input.context.principal.kind !== 'owner') return fail({ code: 'forbidden', message: 'Only the owner can stop sharing.' });
        return deps.locked({ key: lockKey(input), work: () => revokeLink({ ...input, providers, deps }) });
    }
    function guardPurge(input: Target & { work(): Promise<Outcome<void>> }): Promise<Outcome<void>> {
        return deps.locked({ key: lockKey(input), async work() {
            if ((await deps.store.list(input)).length) return fail({ code: 'conflict', message: 'Stop sharing this media item before deleting it forever.' });
            return input.work();
        } });
    }
    return { status, prepare, create, revoke, guardPurge, supports: ({ provider }: { provider: string }) => providers.some(candidate => candidate.id === provider) };
}

async function connectedProvider(input: Target & Input & { providers: MediaShareProvider[]; connections: MediaShareConnections }) {
    for (const provider of input.providers) {
        if (input.provider && input.provider !== provider.id) continue;
        const connectionId = await input.connections.current({ ...input, provider: provider.id });
        if (connectionId) return { provider, connectionId };
    }
}

async function publish(input: Publish & { provider: MediaShareProvider; deps: Dependencies }): Promise<Outcome<Link>> {
    const { review, deps, signal } = input;
    const current = await deps.media.get({ context: input.context, assetId: input.mediaId }, { signal });
    if (!current.ok) return current;
    if (current.value.record.status !== 'active' || current.value.blob.sha256 !== review.sha256)
        return fail({ code: 'forbidden', message: 'Media changed after review. Request a new share.' });
    if (review.expiresAt !== undefined && review.expiresAt <= deps.clock.now({}))
        return fail({ code: 'expired', message: 'The reviewed expiry has passed.' });
    const token = await deps.connections.token({ ...input, provider: review.provider, connectionId: review.connectionId });
    if (!token.ok) return token;
    const file = await deps.media.readLibraryFile({ context: input.context, assetId: input.mediaId }, { signal });
    if (!file.ok) return file;
    return deps.jobs.run({ context: input.context, operationId: input.operationId, signal,
        intent: { action: 'publish', mediaId: input.mediaId, provider: review.provider, reviewedDigest: input.reviewedDigest },
        reserve: { context: input.context, mediaId: input.mediaId, provider: review.provider, operationId: input.operationId,
            connectionId: review.connectionId, createdAt: deps.clock.now({}), expiresAt: review.expiresAt ?? null },
        work: () => uploadAndPublish({ ...input, file: file.value, accessToken: token.value }),
    });
}

/** Persist a remote reference before any public access is granted, so a lost link response can be revoked. */
async function uploadAndPublish(input: Publish & { provider: MediaShareProvider; deps: Dependencies;
    file: { bytes: Uint8Array; contentType: string }; accessToken: string }): Promise<Outcome<Link>> {
    const { deps, review, provider, accessToken, signal } = input;
    const target = { ...input, provider: review.provider };
    const call = providerCall({ ...input, accessToken, signal });
    const remoteRef = z.string().min(1).max(512).parse(await provider.upload({
        ...call, ...input.file, filename: review.filename, operationId: input.operationId,
    }));
    await deps.store.uploaded({ ...target, remoteRef });
    const link = mediaShareLinkSchema.parse({ ...await provider.publish({ ...call, remoteRef, expiresAt: review.expiresAt }), provider: provider.id });
    if (link.expiresAt !== review.expiresAt) throw new Error('Provider did not confirm the reviewed expiry');
    await deps.store.published({ ...target, url: link.url, expiresAt: link.expiresAt ?? null });
    return { ok: true, value: link };
}

async function revokeLink(input: Revoke & { providers: MediaShareProvider[]; deps: Dependencies }): Promise<Outcome<{ revoked: true }>> {
    const { deps, provider, signal } = input;
    const share = await deps.store.find(input);
    if (!share) return { ok: true, value: { revoked: true } };
    if (share.remoteRef) {
        const adapter = input.providers.find(candidate => candidate.id === provider);
        if (!adapter) return fail({ code: 'unavailable', message: 'Sharing provider unavailable. Retry when it is enabled.' });
        const token = await deps.connections.token({ ...input, connectionId: share.connectionId });
        if (!token.ok) return token;
        const remoteRef = share.remoteRef;
        return deps.jobs.run({ context: input.context, operationId: input.operationId, signal,
            intent: { action: 'revoke', mediaId: input.mediaId, provider, shareOperationId: share.operationId },
            async work() {
                await adapter.revoke({ ...providerCall({ ...input, accessToken: token.value, signal }), remoteRef, url: share.url ?? undefined });
                return removeShare({ ...input, operationId: share.operationId });
            },
        });
    }
    return removeShare({ ...input, operationId: share.operationId });
}

async function removeShare(input: Revoke & { deps: Dependencies }): Promise<Outcome<{ revoked: true }>> {
    await input.deps.store.remove(input);
    return { ok: true, value: { revoked: true } };
}

function providerCall({ context, accessToken, signal }: Pick<Target, 'context' | 'signal'> & { accessToken: string }): ProviderCall {
    return { accessToken, signal, trace: { 'x-om-correlation-id': context.correlationId, 'x-om-trace-id': context.traceId,
        ...(context.runId ? { 'x-om-run-id': context.runId } : {}) } };
}

function lockKey(input: Target): string {
    return 'om-share:' + JSON.stringify([input.context.scope.ownerId, input.context.scope.workspaceId, input.mediaId]);
}
function existingShare(): Outcome<never> {
    return fail({ code: 'conflict', message: 'A share already exists for this file and provider. Open Share in Media to copy it or stop sharing.' });
}
