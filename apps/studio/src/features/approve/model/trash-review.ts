import { idSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ApprovalText } from './approval-text.js';

const reviewSchema = z.object({ ids: z.array(idSchema).min(1).max(25), names: z.array(z.string().min(1).max(4096)).min(1).max(25) })
  .refine(({ ids, names }) => ids.length === names.length);

export function trashReview({ args, t, locale }: { args: Record<string, unknown>; t: ApprovalText; locale?: string }) {
  const empty = args.tool === 'om_media_empty_trash';
  if (!empty && args.tool !== 'om_media_trash_batch') return undefined;
  const parsed = reviewSchema.safeParse(empty ? args.emptyTrash : args.trashBatch);
  if (!parsed.success) return undefined;
  const names = parsed.data.names;
  const count = t('Count: {count}', { count: new Intl.NumberFormat(locale).format(names.length) });
  const consequence = empty ? t('These items will be permanently deleted.') : t('You can restore these items from Trash.');
  return { title: empty ? t('Empty Trash permanently?') : t('Move these items to Trash?'), description: `${count} · ${consequence}`, media: names };
}
