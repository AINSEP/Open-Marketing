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
 * No count cap: a plugin's declared tool set (`allow`) narrows the catalog; an operator-added server keeps every tool.
 * @complexity O(n) tools; schema nesting depth <=64 per tool. Transport bounds the wire bytes.
 */
export function parseRemoteTools({ tools, allow }: { tools: unknown[]; allow?: readonly string[] }): RemoteTool[] {
  const entries = allow ? tools.filter(entry => allow.includes(z.object({ name: z.string() }).safeParse(entry).data?.name ?? '')) : tools;
  const parsed = entries.flatMap(entry => {
    const result = remoteTool.safeParse(entry);
    return result.success ? [result.data] : [];
  });
  if (entries.length && !parsed.length) throw new Error('No valid remote MCP descriptors');
  return parsed;
}
