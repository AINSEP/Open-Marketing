import { z } from 'zod';
import { toolDescriptorSchema } from '@open-marketing/contracts';
import type { ToolDescriptor } from '@open-marketing/contracts';

/** Validate Zod's generated schema with the bounded JSON object contract before exposing it.
 * @throws z.ZodError if generated data exceeds the wire contract; Zod rejects unsupported schemas.
 * @example toolInputSchema({ schema: toolSearchSchema });
 * @complexity O(s) time/space for generated schema size s; wire output <=64 KiB/depth 16.
 */
export function toolInputSchema(required: { schema: z.ZodType }): ToolDescriptor['inputSchema'] {
    return toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(required.schema, { io: 'input' }));
}
