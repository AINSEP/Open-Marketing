import type { A2uiSurfacePayload } from '@open-marketing/contracts';

export const a2uiSlotName = 'a2ui';

/** Live delivery and rehydrated chat must resolve the same validated surface. */
export function a2uiSlotId({ runId, surfaceId }: Pick<A2uiSurfacePayload, 'runId' | 'surfaceId'>): string {
    return runId + ':' + surfaceId;
}
