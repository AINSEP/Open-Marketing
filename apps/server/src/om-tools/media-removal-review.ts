import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { MediaLibrary } from '@open-marketing/media-library';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';

export const mediaReviewVersion = z.number().int().positive();

/** The same file ID can survive a rename or a restore. Compare the version the owner reviewed. */
export async function recheckMediaRemoval({ media, context, assetId, signal, version }: {
    media: MediaLibrary; context: CallContext; assetId: string; signal?: AbortSignal; version: unknown;
}): Promise<Outcome<number>> {
    const stale = localFailure<never>({ code: 'conflict', message: 'The file changed or is no longer available. Request a new approval.' });
    const expected = mediaReviewVersion.safeParse(version);
    if (!expected.success) return stale;
    const current = await media.get({ context, assetId }, { signal })
        .catch(() => localFailure<never>({ code: 'unavailable', message: 'The reviewed file could not be checked.' }));
    if (!current.ok) return current.error.code === 'forbidden' ? stale : current;
    return current.value.record.version === expected.data ? { ok: true, value: expected.data } : stale;
}
