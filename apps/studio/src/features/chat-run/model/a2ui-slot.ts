import { A2UI_DISPLAY_ONLY_PROPERTY, displayOnlySurfaceIdOf } from '@jini-ai/protocol/a2ui';
import type { A2uiSurfacePayload } from '@open-marketing/contracts';

export const a2uiSlotName = 'a2ui';
/** Stands in a reply for saved charts that were too large to send back with the chat. */
export const omittedChartsSlotName = 'om.omitted-charts';

/** Live delivery and rehydrated chat must resolve the same validated surface. */
export type ChatSurface = A2uiSurfacePayload & { anchorRunId?: string };

export function a2uiSlotId({ runId, surfaceId, anchorRunId }: Pick<ChatSurface, 'runId' | 'surfaceId' | 'anchorRunId'>): string {
    return (anchorRunId ?? runId) + ':' + surfaceId;
}

export function updateChatSurface({ surfaces, payload }: { surfaces: readonly ChatSurface[]; payload: A2uiSurfacePayload }): ChatSurface[] {
    const previous = surfaces.find(surface => surface.surfaceId === payload.surfaceId);
    if (!previous) return [...surfaces, payload];
    return surfaces.map(surface => surface === previous ? { ...payload, anchorRunId: previous.anchorRunId ?? previous.runId } : surface);
}

/** Keep Jini's activity signal on the small slot event without copying the report rows. */
export function surfaceSlotData(surface: ChatSurface) {
    const id = a2uiSlotId(surface);
    if (displayOnlySurfaceIdOf({ message: surface.messages[0] }) !== surface.surfaceId) return { id };
    return { id, createSurface: { surfaceId: id, surfaceProperties: { [A2UI_DISPLAY_ONLY_PROPERTY]: true } } };
}
