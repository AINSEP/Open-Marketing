import { useI18n } from '@jini-ai/ui';
import { useApprovalText } from '../model/approval-text.js';
import { trashReview } from '../model/trash-review.js';
import { ApprovalCard } from './ApprovalCard.js';
import type { ApprovalCardProps } from './ApprovalCard.hooks.js';

export function OwnerApprovalCard(props: ApprovalCardProps & { titleId?: string }) {
  const { locale } = useI18n();
  const t = useApprovalText();
  const preview = trashReview({ args: props.card.arguments, t, locale });
  return <ApprovalCard {...props} preview={preview} />;
}
