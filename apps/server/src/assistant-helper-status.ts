import { z } from 'zod';
import type { AssistantHelperStatus } from '@open-marketing/contracts';

export type AssistantHelperState = AssistantHelperStatus['state'];

export const helperStopped = 'The assistant helper stopped.';
export const helperRestarting = 'The assistant helper is restarting.';
export const helperInterrupted = { category: 'helper_stopped', detail: helperStopped + ' This run was interrupted.' } as const;
export const helperInterruptedSchema = z.strictObject({ code: z.literal('unavailable'),
    category: z.literal(helperInterrupted.category), detail: z.literal(helperInterrupted.detail) });

export function helperUnavailable({ state }: AssistantHelperStatus) {
    return { code: 'unavailable' as const, message: state === 'restarting' ? helperRestarting : helperStopped, retryable: state === 'restarting' };
}
