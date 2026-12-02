import { approvalTitle, approvalTranslator, readApprovalCard, summaryMoney, type ApprovalText } from '../../features/approve/index.js';
import { moneySchema } from '@open-marketing/contracts';

const fallback = approvalTranslator();

/** Summarize validated primitive context without reconstructing the authoritative arguments.
 * @complexity O(b) validation, b <=128 KiB; presentation reads at most four fields. No effects.
 */
export function approvalSummary(required: { card: unknown; t?: ApprovalText }): { title: string; description: string; argumentsText: string } {
  const t = required.t ?? fallback;
  const parsed = readApprovalCard({ input: required.card });
  if (!parsed.ok) return { title: 'Approval unavailable', description: 'The server card could not be validated.', argumentsText: 'Invalid server card.' };
  const args = parsed.value.arguments;
  const description = summaryFields({ args, t });
  return { title: approvalTitle({ classification: parsed.value.classification, t }), description: description || t('Review this exact request before allowing the server to proceed.'), argumentsText: JSON.stringify(args, null, 2) };
}

/** Strings are text-only React content; the full frozen request stays in the shared card. */
function summaryFields(required: { args: Record<string, unknown>; t: ApprovalText }): string {
  const { t } = required;
  const text = ['tool', 'action', 'brief', 'campaignId', 'format'].map(key => required.args[key]).filter((value): value is string => typeof value === 'string' && value.length > 0).map(value => value.slice(0, 200));
  if (typeof required.args.count === 'number') text.push(t('Count: {count}', { count: required.args.count }));
  const money = moneySchema.safeParse(required.args.quotedCost ?? required.args.exposure);
  if (money.success) text.push(summaryMoney({ money: money.data }));
  return text.join(' · ');
}
