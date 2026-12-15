/** Overlay hint for a federated generation tool priced in provider units. Host metadata only:
 * it names paths in the provider's own replies and never grants authority. */
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const path = z.array(key).min(1).max(6);
export const toolGenerationSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  // Price with a sibling read tool taking the same arguments, or with a no-submit flag on the tool itself.
  quote: z.strictObject({ tool: key.optional(), flag: z.tuple([key, key]).optional(), amount: z.array(path).min(1).max(4),
    unit: z.strictObject({ code: z.string().regex(/^X[A-Z]{2}$/), label: z.string().trim().min(1).max(40), digits: z.number().int().min(0).max(4) }),
    ttlSeconds: z.number().int().min(60).max(900) }).refine(quote => !quote.tool !== !quote.flag, 'Name exactly one of quote.tool or quote.flag'),
  // Host-pinned argument values, applied to the quote and the submit so both match the card (e.g. pay with credits).
  pinned: z.array(z.strictObject({ path: z.tuple([key, key]), value: z.union([z.boolean(), z.number(), z.string().max(64)]) })).max(4).default([]),
  facts: z.array(z.strictObject({ label: z.string().trim().min(1).max(60), path })).max(4),
  job: z.strictObject({ id: path, statusTool: key, argument: key, status: path, pollAfter: path,
    // The finished file is a resource_link, or an https URL at `url` once the status is one of `done`.
    url: path.optional(), done: z.array(z.string().max(32)).max(8).default([]),
    failed: z.array(z.string().max(32)).max(8), timeoutSeconds: z.number().int().min(10).max(240) }),
  media: z.strictObject({ credit: z.string().trim().min(1).max(200), license: z.string().trim().min(1).max(64), evidenceId: idSchema,
    permittedUses: z.array(z.string().max(64)).max(8), prompt: path, model: path.optional() }),
});
export const toolGenerationsSchema = z.record(key, toolGenerationSchema);
export type ToolGeneration = z.infer<typeof toolGenerationSchema>;
