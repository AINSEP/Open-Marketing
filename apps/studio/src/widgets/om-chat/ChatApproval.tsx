import { postGuardName } from '@open-marketing/contracts';
import { useI18n } from '@jini-ai/ui';
import { ApprovalCard, mediaShareReview, useApprovalText } from '../../features/approve/index.js';
import type { ApprovalCardProps } from '../../features/approve/index.js';
import { approvalSummary } from './approval-summary.rules.js';

/** The shared card still owns validation, expiry, digest and submission. */
export function ChatApproval(props: ApprovalCardProps) {
  const { locale } = useI18n();
  const t = useApprovalText();
  const post = props.card.arguments.tool === postGuardName;
  if ((post && props.card.reviewTitle) || mediaShareReview({ card: props.card })) return <ApprovalCard {...props} />;
  const summary = approvalSummary({ card: props.card, t, locale });
  return <ApprovalCard {...props} preview={summary} allowLabel={post ? t('Allow') : t('Allow once')} />;
}
