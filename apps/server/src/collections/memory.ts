import type { ClockPort, IdPort } from '@open-marketing/contracts';
import { randomUUID } from 'node:crypto';
import { InMemoryContentTypeRepo, NoopContentTypeIndexProvisioner } from '@jini-ai/cms/content-types';
import { InMemoryEntryRepo } from '@jini-ai/cms/entries';
import { createCollectionsHost } from './host.js';
import { createMemoryCollectionOutbox, type CollectionOutboxEvent } from './outbox.js';
import type { CollectionsHost } from './types.js';

/** Hermetic Collections host for tests and in-process use; nothing persists across instances. */
export function createMemoryCollectionsHost(required: {
    workspaceId: string;
    clock?: ClockPort;
    ids?: IdPort;
}): CollectionsHost & { events(): readonly CollectionOutboxEvent[] } {
    const contentTypeRepo = new InMemoryContentTypeRepo();
    const entryRepo = new InMemoryEntryRepo();
    const outbox = createMemoryCollectionOutbox();
    const clock = required.clock ?? { now: () => Date.now() };
    const ids = required.ids ?? { next: () => randomUUID() };
    const host = createCollectionsHost({
        workspaceId: required.workspaceId,
        contentTypeRepo,
        entryRepo,
        // The memory repositories run no DDL, which is exactly what the no-op provisioner is for.
        indexProvisioner: new NoopContentTypeIndexProvisioner(),
        outbox,
        clock: { nowMs: () => clock.now({}) },
        ids: { newId: () => ids.next({}) },
        async removeEntry({ workspaceId, id, expectedVersion }) {
            const entry = await entryRepo.findById({ workspaceId, id });
            if (!entry) return 'missing';
            if (entry.version !== expectedVersion) return 'version-changed';
            await entryRepo.hardDelete({ workspaceId, id });
            return 'removed';
        },
    });
    return { ...host, events: outbox.events };
}
