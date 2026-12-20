import { z } from 'zod';
import { idSchema } from './index.js';

/** Native command activity is informational and never carries execution authority or output. */
export const nativeCommandPayloadSchema = z.strictObject({ type: z.literal('native_command'), id: idSchema,
 state: z.enum(['started', 'completed', 'failed']), command: z.string().max(1024).optional() });
export type NativeCommandPayload = z.infer<typeof nativeCommandPayloadSchema>;
