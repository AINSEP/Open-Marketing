import { z } from 'zod';
import { toolDescriptorSchema } from '@open-marketing/contracts';

const remoteTool = z.object({
  name: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  description: z.string().optional(),
  annotations: z.object({ readOnlyHint: z.boolean().optional(), destructiveHint: z.boolean().optional() }).optional().catch(undefined),
  inputSchema: toolDescriptorSchema.shape.inputSchema.refine(schema => schema.type === 'object'),
  // An unusable output schema is dropped on its own; the tool stays callable.
  outputSchema: toolDescriptorSchema.shape.inputSchema.optional().catch(undefined),
});
export type RemoteTool = z.infer<typeof remoteTool>;

/** Each remote tool owns its schema checks. An unsupported descriptor cannot erase valid siblings.
 * @complexity O(n) tools; schema nesting depth <=64 per tool. Transport bounds the wire bytes.
 */
export function parseRemoteTools({ tools }: { tools: unknown[] }): RemoteTool[] {
  const parsed = tools.flatMap(entry => {
    const result = remoteTool.safeParse(entry);
    return result.success ? [result.data] : [];
  });
  if (tools.length && !parsed.length) throw new Error('No valid remote MCP descriptors');
  return parsed;
}
