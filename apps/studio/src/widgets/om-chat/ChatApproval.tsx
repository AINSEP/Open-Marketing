import { useI18n } from '@jini-ai/ui';
import { ApprovalCard, mediaShareReview, useApprovalText } from '../../features/approve/index.js';
import type { ApprovalCardProps } from '../../features/approve/index.js';
import { approvalSummary } from './approval-summary.rules.js';

/** Presentation wrapper only: the original card owns choices, expiry, digest and submission. */
export function ChatApproval(props: ApprovalCardProps) {
  const { locale } = useI18n();
  const t = useApprovalText();
  if (mediaShareReview({ card: props.card })) return <ApprovalCard {...props} inChat />;
  const summary = approvalSummary({ card: props.card, t, locale });
  return <section className="om-chat-approval" aria-label={summary.title}>
    <header><strong>{summary.title}</strong><p>{summary.description}</p></header>
    <details><summary>{t('Exact arguments')}</summary><pre>{summary.argumentsText}</pre></details>
    <ApprovalCard {...props} inChat />
  </section>;
}
