import { approvalTitle, approvalTranslator, readApprovalCard, summaryMoney, type ApprovalText } from '../../features/approve/index.js';
import { moneySchema } from '@open-marketing/contracts';

const fallback = approvalTranslator();

/** Summarize validated primitive context without reconstructing the authoritative arguments.
 * @complexity O(b) validation, b <=128 KiB; presentation reads at most four fields. No effects.
 */
export function approvalSummary(required: { card: unknown; t?: ApprovalText; locale?: string }): { title: string; description: string; argumentsText: string } {
  const t = required.t ?? fallback;
  const parsed = readApprovalCard({ input: required.card });
  if (!parsed.ok) return { title: t('Approval unavailable'), description: t('The server card could not be validated.'), argumentsText: t('Invalid server card.') };
  const args = parsed.value.arguments;
  const description = summaryFields({ args, t, locale: required.locale });
  return { title: approvalTitle({ classification: parsed.value.classification, t }), description: description || t('Review this exact request before allowing the server to proceed.'), argumentsText: JSON.stringify(args, null, 2) };
}

/** Strings are text-only React content; the full frozen request stays in the shared card. */
function summaryFields(required: { args: Record<string, unknown>; t: ApprovalText; locale?: string }): string {
  const { t } = required;
  const text = ['tool', 'action', 'brief', 'campaignId', 'format'].map(key => required.args[key]).filter((value): value is string => typeof value === 'string' && value.length > 0).map(value => value.slice(0, 200));
  if (typeof required.args.count === 'number') text.push(t('Count: {count}', { count: new Intl.NumberFormat(required.locale ?? 'en').format(required.args.count) }));
  const money = moneySchema.safeParse(required.args.quotedCost ?? required.args.exposure);
  if (money.success) text.push(summaryMoney({ money: money.data, locale: required.locale, t }));
  return text.join(' · ');
}
