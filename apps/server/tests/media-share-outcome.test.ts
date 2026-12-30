import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { bindServerDatabase, provisionWorkspace } from '../src/composition/database.js';
import { migrationManifest } from '../src/composition/migrations.js';
import { bindMediaShareJobs } from '../src/composition/media-share-jobs.js';
import { mediaShareDefinitions, type MediaShareService } from '../src/om-tools/media-share.js';
import { isUnsentRefusal } from '../src/om-tools/unsent-refusal.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'correlation', traceId: 'trace', runId: 'fixture-run' };
const refusal = ({ code }: { code: 'forbidden' | 'unavailable' }) => ({ ok: false as const, error: { code, message: 'Media changed after review', retryable: false } });
const noJob = async (): Promise<Outcome<unknown>> => refusal({ code: 'forbidden' });
const hasJob = async (): Promise<Outcome<unknown>> => ({ ok: true, value: { id: 'job' } });

function share({ code, history }: { code: 'forbidden' | 'unavailable'; history: MediaShareService['history'] }) {
    const sharing = { history, create: async () => refusal({ code }) } as unknown as MediaShareService;
    const definition = mediaShareDefinitions({ sharing }).find(definition => definition.name === 'media_share')!;
    const reviewed = { envelope: { operationId: 'share-operation', argumentsDigest: 'digest' },
        arguments: { share: { provider: 'fixture', connectionId: 'connection', sha256: 'a'.repeat(64), label: 'Fixture', filename: 'clip.mp4' } } };
    return definition.invoke({ context, input: { mediaId: 'media' }, reviewed: reviewed as never });
}

it('reports a link refused before any job as not sent', async () => {
    const result = await share({ code: 'forbidden', history: noJob });
    expect(result.ok || isUnsentRefusal({ result })).toBe(true);
});

it.each([
    { name: 'a repeat of an operation with a job', code: 'forbidden' as const, history: hasJob },
    { name: 'a timeout', code: 'unavailable' as const, history: noJob }
])('leaves $name unknown', async ({ code, history }) => {
    const result = await share({ code, history });
    expect(result.ok || isUnsentRefusal({ result })).toBe(false);
});

it('finds a publish job only for an operation that recorded one', async () => {
    const native = new Database(':memory:');
    native.pragma('foreign_keys = ON');
    for (const entry of migrationManifest) native.exec(readFileSync(new URL('../../../' + entry.path, import.meta.url), 'utf8'));
    const database = bindServerDatabase({ native, observer: { observe() {} }, context });
    try {
        await provisionWorkspace({ database: database.workspace, scope: context.scope });
        const jobs = bindMediaShareJobs({ database: database.unit, clock: { now: () => 1000 }, ids: { next: () => randomUUID() } });
        expect(await jobs.history({ context, operationId: 'sent' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        await jobs.run({ context, operationId: 'sent', intent: { action: 'publish', mediaId: 'media', provider: 'fixture' },
            work: async () => ({ ok: true as const, value: {} }) });
        expect(await jobs.history({ context, operationId: 'sent' })).toMatchObject({ ok: true });
    } finally { native.close(); }
});
