/** Overlay hint for a federated generation tool priced in provider units. Host metadata only:
 * it names paths in the provider's own replies and never grants authority. */
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const path = z.array(key).min(1).max(6);
export const toolGenerationSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  quote: z.strictObject({ flag: z.tuple([key, key]), amount: z.array(path).min(1).max(4),
    unit: z.strictObject({ code: z.string().regex(/^X[A-Z]{2}$/), label: z.string().trim().min(1).max(40), digits: z.number().int().min(0).max(4) }),
    ttlSeconds: z.number().int().min(60).max(900) }),
  facts: z.array(z.strictObject({ label: z.string().trim().min(1).max(60), path })).max(4),
  job: z.strictObject({ id: path, statusTool: key, argument: key, status: path, pollAfter: path,
    failed: z.array(z.string().max(32)).max(8), timeoutSeconds: z.number().int().min(10).max(240) }),
  media: z.strictObject({ credit: z.string().trim().min(1).max(200), license: z.string().trim().min(1).max(64), evidenceId: idSchema,
    permittedUses: z.array(z.string().max(64)).max(8), prompt: path, model: path.optional() }),
});
export const toolGenerationsSchema = z.record(key, toolGenerationSchema);
export type ToolGeneration = z.infer<typeof toolGenerationSchema>;
