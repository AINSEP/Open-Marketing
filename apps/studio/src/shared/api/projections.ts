import { useCallback, useSyncExternalStore } from 'react';
import { z } from 'zod';

export const projectionSchema = z.enum(['campaigns', 'brand', 'local-access', 'media', 'language', 'assistant-settings']);
export type WorkspaceProjection = z.infer<typeof projectionSchema>;

function revisionSource() {
    let revision = 0;
    const listeners = new Set<() => void>();
    return {
        getSnapshot: () => revision,
        subscribe({ listener }: { listener: () => void }) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        invalidate() { revision++; for (const listener of listeners) listener(); },
    };
}

export function createProjectionRevisions() {
    return { campaigns: revisionSource(), brand: revisionSource(), 'local-access': revisionSource(), media: revisionSource(), language: revisionSource(), 'assistant-settings': revisionSource() };
}

export type ProjectionRevisions = Record<WorkspaceProjection, Pick<ReturnType<typeof revisionSource>, 'getSnapshot' | 'subscribe'>>;
const initialRevision: ProjectionRevisions[WorkspaceProjection] = { getSnapshot: () => 0, subscribe: () => () => undefined };

export function useProjectionRevision({ revisions, projection }: { revisions?: ProjectionRevisions; projection: WorkspaceProjection }): number {
    const store = revisions?.[projection] ?? initialRevision;
    // Adapt the object-shaped port at React's subscription boundary.
    const subscribe = useCallback<Parameters<typeof useSyncExternalStore>[0]>((listener: () => void) => store.subscribe({ listener }), [store]);
    return useSyncExternalStore(subscribe, store.getSnapshot);
}
