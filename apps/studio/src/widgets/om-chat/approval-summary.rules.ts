import { approvalTitle, approvalTranslator, readApprovalCard, summaryMoney, type ApprovalText } from '../../features/approve/index.js';
import { moneySchema, postGuardName, postGuardSchema, postingAccountSchema } from '@open-marketing/contracts';
import { z } from 'zod';

const fallback = approvalTranslator();

/** Summarize validated primitive context without reconstructing the authoritative arguments.
 * @complexity O(b) validation, b <=128 KiB; presentation reads at most four fields. No effects.
 */
export function approvalSummary(required: { card: unknown; t?: ApprovalText; locale?: string }) {
  const t = required.t ?? fallback;
  const parsed = readApprovalCard({ input: required.card });
  if (!parsed.ok) return { title: t('Approval unavailable'), description: t('The server card could not be validated.') };
  const args = parsed.value.arguments;
  const posting = browserPost({ args, t });
  if (posting) return posting;
  const description = summaryFields({ args, t, locale: required.locale });
  return { title: parsed.value.classification === 'write' ? t('Approve this action?') : approvalTitle({ classification: parsed.value.classification, t }),
    description: description || t('Review this exact request before allowing the server to proceed.') };
}

/** Strings are text-only React content; the full frozen request stays in the shared card. */
function summaryFields(required: { args: Record<string, unknown>; t: ApprovalText; locale?: string }): string {
  const { t } = required;
  const text = ['brief', 'campaignId'].map(key => required.args[key]).filter((value): value is string => typeof value === 'string' && value.length > 0).map(value => value.slice(0, 200));
  if (typeof required.args.count === 'number') text.push(t('Count: {count}', { count: new Intl.NumberFormat(required.locale ?? 'en').format(required.args.count) }));
  const money = moneySchema.safeParse(required.args.quotedCost ?? required.args.exposure);
  if (money.success) text.push(summaryMoney({ money: money.data, locale: required.locale, t }));
  return text.join(' · ');
}

const draft = postGuardSchema.pick({ destination: true, content: true, media: true }).strip();
const browserCommit = z.object({ kind: z.enum(['post', 'publish', 'send', 'spend']), posting: draft });
const accountReview = z.object({ origin: z.url(), observed: postingAccountSchema, expected: postingAccountSchema.nullable() });
const browserTitles = { post: 'Post to {site} as {account}?', publish: 'Post to {site} as {account}?',
  send: 'Send on {site} as {account}?', spend: 'Approve spending on {site} as {account}?', native: 'Continue on {site} as {account}?' } as const;

function browserDraft({ args }: { args: Record<string, unknown> }) {
  if (args.tool === postGuardName) {
    const parsed = draft.safeParse(args.input);
    return parsed.success ? { kind: 'native' as const, ...parsed.data } : null;
  }
  if (args.tool !== 'om_browser_commit') return null;
  const parsed = browserCommit.safeParse(args.input);
  return parsed.success ? { kind: parsed.data.kind, ...parsed.data.posting } : null;
}

function browserPost({ args, t }: { args: Record<string, unknown>; t: ApprovalText }) {
  const post = browserDraft({ args });
  const review = accountReview.safeParse(args.posting);
  if (!post || !review.success) return null;
  const account = review.data.observed.handle;
  const host = new URL(review.data.origin).host;
  return {
    title: t(browserTitles[post.kind], { site: host === 'x.com' ? 'X' : host, account }),
    description: review.data.expected ? t('Signed in as {account}, the account you saved.', { account })
      : t('Is {account} the right account? Approving saves it for next time.', { account }),
    content: post.content, media: post.media, destination: post.destination,
  };
}
