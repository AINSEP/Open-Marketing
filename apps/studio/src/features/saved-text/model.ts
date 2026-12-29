import { epochSchema, idSchema } from '@open-marketing/contracts';
import { z } from 'zod';

export const savedTextInput = z.strictObject({
  id: idSchema, title: z.string().trim().min(1).max(200), text: z.string().max(8000).refine(value => value.trim().length > 0),
});
export const savedText = savedTextInput.extend({ channel: z.string().max(100).optional(), updatedAt: epochSchema });
export const savedTextPage = z.strictObject({ items: z.array(savedText).max(20), cursor: z.string().max(2048).nullable() });
