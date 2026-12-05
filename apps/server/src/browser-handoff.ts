import { z } from 'zod';
import { browserTabIdSchema } from '@open-marketing/contracts';
import type { ToolCall } from '@open-marketing/contracts';

export const browserHandoffBodySchema = z.strictObject({ tabId: browserTabIdSchema, op: z.enum(['take_over', 'resume']) });

/** Map the owner handoff vocabulary onto the browser tool's request variants. */
export function browserHandoffInput({ op, tabId }: z.infer<typeof browserHandoffBodySchema>): ToolCall['input'] {
    return op === 'resume' ? { op, tabId } : { op: 'request', tabId, reason: 'manual' };
}
