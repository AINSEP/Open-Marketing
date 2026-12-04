import { useEffect, useState, type ChangeEvent } from 'react';
import { useT, useWiredCopyToClipboard } from '@jini-ai/ui';
import type { ShareExpiryControls } from '@jini-ai/devops/react/site-share-expiry';
import { mediaShareInputSchema, mediaShareLinkSchema, mediaShareStatusSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

type Status = z.infer<typeof mediaShareStatusSchema>;
export type ShareRecord = Status['shares'][number];
export type ShareProvider = Status['providers'][number];
export type ShareDialogInput = { api: StudioApiPort; runtime: StudioRuntime; item: { id: string; title: string; active: boolean }; close(): void };
const revokeSchema = z.strictObject({ revoked: z.literal(true) });
export const shareExpiryChoices = [7, 30, 90] as const;

export function shareExpiryCopy({ t }: { t: ReturnType<typeof useT> }): Parameters<typeof ShareExpiryControls>[0]['copy'] {
    return { never: t('Never expires'), days: count => t('{count} days', { count }), expired: '', showExpired: '', acknowledge: '' };
}

export function useMediaShare(input: ShareDialogInput) {
    const operation = useAddonOperation(input);
    const [status, setStatus] = useState<Status>();
    const [selected, setSelected] = useState<string>();
    const [expiresInDays, changeDays] = useState<(typeof shareExpiryChoices)[number] | null>(null);
    const [error, setError] = useState('');
    const [revision, setRevision] = useState('');
    const [created, setCreated] = useState<string>();
    const choices = status?.providers ?? [];
    const labels = new Map(choices.map(({ id, label }) => [id, label]));
    const destination = choices.find(candidate => candidate.id === selected)
        ?? choices.find(candidate => candidate.connected) ?? choices[0];
    const provider = destination?.connected ? destination : undefined;
    const existing = status?.shares.some(share => share.provider === provider?.id) ?? false;

    async function refresh() {
        const result = await operation.run({ name: 'media_share_status', input: { mediaId: input.item.id }, schema: mediaShareStatusSchema });
        if (result.ok) setStatus(result.value);
        else setError(result.error.message);
    }
    useEffect(() => { void refresh(); }, [input.item.id]);
    async function create() {
        if (!provider) return;
        setError('');
        const args = mediaShareInputSchema.parse({ mediaId: input.item.id, provider: provider.id,
            ...(provider.expiry && expiresInDays ? { expiry: expiresInDays } : {}) });
        const result = await operation.run({ name: 'media_share', input: args, schema: mediaShareLinkSchema,
            target: JSON.stringify([input.item.id, provider.id, revision]), settleUnknown: true });
        if (result.ok) setCreated(result.value.url);
        else if (result.error.code !== 'cancelled') setError(result.error.message);
        await refresh();
    }
    async function revoke(required: { provider: string }) {
        setError('');
        const result = await operation.run({ name: 'media_share_revoke', input: { mediaId: input.item.id, ...required }, schema: revokeSchema });
        if (result.ok) {
            setCreated(undefined);
            setRevision(input.runtime.ids.next({}));
        }
        else setError(result.error.message);
        await refresh();
    }
    return { status, provider, destination, choices, labels, error, created, existing, busy: operation.waiting,
        connectedAccount: () => { void refresh(); },
        choose(event: ChangeEvent<HTMLSelectElement>) { setSelected(event.currentTarget.value); changeDays(null); },
        useExpiry: () => ({ expiresInDays, change: ({ expiresInDays: days }: { expiresInDays: typeof expiresInDays }) => changeDays(days),
            acknowledge: () => undefined, setShowExpired: () => undefined }),
        create, revoke, refresh,
    };
}

export function useShareRecord(input: { share: ShareRecord; revoke(input: { provider: string }): Promise<void>; now: number }) {
    const t = useT();
    const clipboard = useWiredCopyToClipboard();
    const [error, setError] = useState('');
    const expired = input.share.expiresAt !== undefined && input.share.expiresAt <= input.now;
    return { expired, error, copied: clipboard.copied,
        async copy() {
            if (input.share.url && !await clipboard.copy(input.share.url)) setError(t('Could not copy the link.'));
        },
        stop: () => input.revoke({ provider: input.share.provider }),
    };
}

export function recordedUrl({ status, url }: { status?: Status; url: string }): boolean {
    return status?.shares.some(share => share.url === url) ?? false;
}
