import { z } from 'zod';
import { addonNavigationTargetSchema } from './api/index.js';

/** Display metadata names existing Studio bindings and never conveys access. */
const studioContributionSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('settings'), id: z.literal('allowance') }),
    z.strictObject({ kind: z.literal('admin'), id: addonNavigationTargetSchema.exclude(['/addons/integrations']) }),
]);
export type StudioContribution = Readonly<z.infer<typeof studioContributionSchema>>;

export const studioContributionsSchema = studioContributionSchema.array().max(4)
    .refine(entries => new Set(entries.map(entry => entry.id)).size === entries.length)
    .default([]).readonly();
