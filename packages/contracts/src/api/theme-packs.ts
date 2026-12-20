import { z } from 'zod';

export const themePackCapability = 'om_appearance_theme_pack';
export const themePackJsonLimit = 16_384;
export const themePackIdSchema = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const themePackActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('install'), json: z.string().min(1).max(themePackJsonLimit) }),
  z.strictObject({ action: z.literal('remove'), id: themePackIdSchema }),
]);
