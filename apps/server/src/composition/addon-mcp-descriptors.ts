import { z } from 'zod';
import { toolDescriptorSchema } from '@open-marketing/contracts';

const remoteTool = z.object({
  name: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  description: z.string().transform(value => value.slice(0, 4096)).optional(),
  inputSchema: toolDescriptorSchema.shape.inputSchema.refine(schema => schema.type === 'object'),
  outputSchema: toolDescriptorSchema.shape.inputSchema.optional(),
});
export type RemoteTool = z.infer<typeof remoteTool>;

/** Each remote tool owns its schema limits. An unsupported descriptor cannot erase valid siblings.
 * A plugin's declared tool set (`allow`) is applied before the cap, so a large hosted catalog keeps only the tools it grants.
 * @complexity <=1000 listed, then at most 100 tools with 64 KiB and depth 16 per schema. Transport bounds the wire bytes.
 */
export function parseRemoteTools({ tools, allow }: { tools: unknown[]; allow?: readonly string[] }): RemoteTool[] {
  const listed = z.array(z.unknown()).max(1000).parse(tools);
  const granted = allow ? listed.filter(entry => allow.includes(z.object({ name: z.string() }).safeParse(entry).data?.name ?? '')) : listed;
  const entries = z.array(z.unknown()).max(100).parse(granted);
  const parsed = entries.flatMap(entry => {
    const result = remoteTool.safeParse(entry);
    return result.success ? [result.data] : [];
  });
  if (entries.length && !parsed.length) throw new Error('No valid remote MCP descriptors');
  return parsed;
}
