import { z } from 'zod';
import type { AssistantHelperStatus, ChatFailure, RunEvent } from '@open-marketing/contracts';

export type AssistantHelperState = AssistantHelperStatus['state'];

export const helperStopped = 'The assistant helper stopped.';
export const helperRestarting = 'The assistant helper is restarting.';
export const helperInterrupted = { category: 'helper_stopped', detail: helperStopped + ' This run was interrupted.' } as const;
export const helperInterruptedSchema = z.strictObject({ code: z.literal('unavailable'),
    category: z.literal(helperInterrupted.category), detail: z.literal(helperInterrupted.detail) });

/** The durable run event keeps the helper diagnosis. The chat uses its existing interruption guidance. */
export function helperFailureForChat({ failure }: { failure?: ChatFailure }): ChatFailure | undefined {
    return failure?.category === helperInterrupted.category ? undefined : failure;
}

export function helperEventForChat({ event }: { event: RunEvent }): RunEvent {
    if (event.kind !== 'error' || !helperInterruptedSchema.safeParse(event.payload).success) return event;
    return { ...event, payload: { code: 'unavailable' } };
}

export function helperUnavailable({ state }: AssistantHelperStatus) {
    return { code: 'unavailable' as const, message: state === 'restarting' ? helperRestarting : helperStopped, retryable: state === 'restarting' };
}
