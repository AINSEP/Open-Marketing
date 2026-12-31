import { createElement, useId } from 'react';
import { useI18n } from '@jini-ai/ui';
import { ApprovalCard } from '../../../features/approve/index.js';
import { credentialSetupHref } from '../../../shared/navigation/credential-setup.js';
import { isPendingPost, findReviewCard, formatReviewTime, useDraftsAndReviews, type EmailDraft, type PostReview } from '../model/reviews.hooks.js';

type Props = Parameters<typeof useDraftsAndReviews>[0];
type State = ReturnType<typeof useDraftsAndReviews>;

export function DraftsAndReviews(props: Props) {
  const { t } = useI18n();
  const state = useDraftsAndReviews(props);
  const { emptyMail, emptySocial } = state;
  return <>
    <section className="settings-card email-drafts" data-shell-surface="card" aria-label={t('Email drafts')} data-agent-element="email-drafts">
      <h2>{t('Email drafts')}</h2>
      <p>{t('Drafts and reviews stay in this workspace. Nothing is sent, and no consent is recorded.')}</p>
      <button type="button" onClick={state.refresh}>{t('Refresh drafts and reviews')}</button>
      {state.error && <p role="alert">{t(state.error)}</p>}
      {state.status && <p role="status">{t(state.status)}</p>}
      {emptyMail && <p>{t('No saved email drafts.')}</p>}
      <ul>{state.drafts.map(renderDraftButton.bind(null, state))}</ul>
      {state.draft && <EmailDraftForm key={state.draft.draftId + ':' + state.draft.revision} draft={state.draft} state={state} />}
      {!props.mail.settings?.selected && state.candidate && <a data-agent-element="email-provider-setup"
        href={credentialSetupHref({ pluginId: state.candidate.pluginId })}>{t('Connect {name}', { name: state.candidate.label })}</a>}
    </section>
    <section className="settings-card" data-shell-surface="card" aria-label={t('Organic post reviews')} data-agent-element="organic-image-reviews">
      <h2>{t('Organic post reviews')}</h2>
      {emptySocial && <p>{t('No image post reviews.')}</p>}
      <ul>{state.posts.map(renderPost.bind(null, { ...props, state }))}</ul>
    </section>
  </>;
}

const reviewStatuses: Record<string, string> = { scheduled: 'Scheduled for review', awaiting_approval: 'Ready for review', declined: 'Post review declined.',
  reviewed: 'Reviewed. Nothing was published.', cancelled: 'Review cancelled.', review_unavailable: 'Review unavailable. Nothing was published.' };
const publishStatuses: Record<string, string> = { ...reviewStatuses, scheduled: 'Scheduled to publish', cancelled: 'Cancelled', published: 'Published', rejected: 'Rejected by the platform', unknown: 'Needs a check' };

/** A picture that publishes is never worded as a preview review. */
function postStatus(post: PostReview): string {
  if (post.imageMode === 'publish' && isPendingPost(post.state)) {
    return publishStatuses[post.state] ?? 'Waiting for publication…';
  }
  const statuses = post.imageMode === 'publish' ? publishStatuses : reviewStatuses;
  return statuses[post.state] ?? 'Review status unavailable.';
}

function renderDraftButton(state: State, draft: EmailDraft) {
  return <li key={draft.draftId}><button type="button" value={draft.draftId} onClick={state.select} aria-pressed={state.draft?.draftId === draft.draftId}>{draft.subject}</button></li>;
}

function EmailDraftForm({ draft, state }: { draft: EmailDraft; state: State }) {
  const { t, locale } = useI18n();
  const bodyId = useId();
  return <>
    <p>{draft.review ? t(draft.state === 'due_for_review' ? 'Ready for manual review' : 'Scheduled for manual review') : t('Unsent draft')}</p>
    <form onSubmit={state.edit}>
      <fieldset disabled={state.busy || Boolean(draft.review)}>
        <label>{t('Recipient email')}<input name="recipient" type="email" maxLength={254} defaultValue={draft.recipient ?? ''} /></label>
        <label>{t('Subject')}<input name="subject" required maxLength={200} defaultValue={draft.subject} /></label>
        <label htmlFor={bodyId}>{t('Email body')}</label><textarea id={bodyId} name="body" required maxLength={4000} defaultValue={draft.body} rows={5} />
        <button type="submit">{t('Save unsent draft')}</button>
      </fieldset>
    </form>
    {draft.review && <div>
      <dl>
        <dt>{t('From address')}</dt><dd>{draft.review.from}</dd>
        <dt>{t('Sending connection')}</dt><dd>{draft.review.pluginId} · {draft.review.connectionId}</dd>
        <dt>{t('Review time')}</dt><dd><time dateTime={new Date(draft.review.scheduledAt).toISOString()}>{formatReviewTime({ ...draft.review, locale })}</time></dd>
        <dt>{t('Time zone')}</dt><dd>{draft.review.timeZone}</dd>
      </dl>
      <p>{t('Review cost: USD 0.00')}</p>
      <p>{t('Sending is unavailable here. Delivery cost and sender verification are not established by a review.')}</p>
      <button type="button" onClick={state.cancel} disabled={state.busy}>{t('Cancel email review')}</button>
    </div>}
  </>;
}

function renderPost({ state, ...props }: Props & { state: State }, post: PostReview) {
  const card = findReviewCard({ cards: state.cards, id: post.cardId });
  return createElement(PostReviewRow, { key: post.scheduleId, ...props, post, card, refresh: state.refresh });
}

function PostReviewRow(props: Props & { post: PostReview; card?: State['cards'][number]; refresh(): void }) {
  const { t, locale } = useI18n();
  const { post } = props;
  const imageUrl = post.image && props.api.media?.contentUrl({ id: post.image.assetId });
  const publishes = post.imageMode === 'publish';
  return <li>
    <h3>{post.image?.title}</h3>
    {imageUrl && <img src={imageUrl} alt={post.image?.title} width={240} />}
    <p>{post.publisher.arguments.text}</p>
    <dl>
      <dt>{t('Destination')}</dt><dd>{post.destination}</dd>
      <dt>{t(publishes ? 'Publishes at' : 'Review time')}</dt><dd><time dateTime={new Date(post.scheduledAt).toISOString()}>{formatReviewTime({ ...post, locale })}</time></dd>
      <dt>{t('Time zone')}</dt><dd>{post.timeZone}</dd>
    </dl>
    <p>{t(postStatus(post))}</p>
    {props.card && <ApprovalCard card={props.card} api={props.api} runtime={props.runtime} sample={false} humanOnly allowLabel={publishes ? undefined : t('Mark reviewed')} onDecision={props.refresh} />}
  </li>;
}
