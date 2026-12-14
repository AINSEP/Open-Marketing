import { A2UI_DISPLAY_ONLY_PROPERTY, displayOnlySurfaceIdOf } from '@jini-ai/protocol/a2ui';
import type { A2uiSurfacePayload } from '@open-marketing/contracts';

export const a2uiSlotName = 'a2ui';

/** Live delivery and rehydrated chat must resolve the same validated surface. */
export function a2uiSlotId({ runId, surfaceId }: Pick<A2uiSurfacePayload, 'runId' | 'surfaceId'>): string {
    return runId + ':' + surfaceId;
}

/** Keep Jini's activity signal on the small slot event without copying the report rows. */
export function surfaceSlotData(surface: A2uiSurfacePayload) {
    const id = a2uiSlotId(surface);
    if (displayOnlySurfaceIdOf({ message: surface.messages[0] }) !== surface.surfaceId) return { id };
    return { id, createSurface: { surfaceId: id, surfaceProperties: { [A2UI_DISPLAY_ONLY_PROPERTY]: true } } };
}
