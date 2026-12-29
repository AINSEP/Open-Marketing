import { useT } from '@jini-ai/ui';
import type { ReactNode } from 'react';
import { useApprovalText } from '../model/approval-text.js';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import { useActivationSummary, useLaunchSummary } from "../model/rules.js";
import type { LaunchDestinationSummary } from "../model/rules.js";
import { ArgumentList } from './ArgumentList.js';
import { useApprovalCard } from "./ApprovalCard.hooks.js";
import type { ApprovalCardProps, ApprovalButton } from "./ApprovalCard.hooks.js";

/** `generic` marks a chat summary that knows nothing about the tool, so the card lists its arguments. */
type Preview = { title: string; description: string; content?: string; destination?: string; media?: readonly string[]; generic?: boolean; details?: Record<string, unknown> };
type Card = ReturnType<typeof useApprovalCard>;
type CardProps = ApprovalCardProps & { preview?: Preview; titleId?: string };

/** Server-owned exact review card, rendered with native accessible controls. */
export function ApprovalCard(props: CardProps) {
  const t = useApprovalText();
  const card = useApprovalCard(props);
  if (props.card.decision) return <details className="approval-card om-chat-approval" data-shell-surface="card">
    <summary>{t(props.card.decision === 'approved' ? 'Approved' : 'Denied')} · {card.reviewTitle ?? props.preview?.title ?? card.title}</summary>
    {props.preview?.description && <p>{props.preview.description}</p>}
    {card.picture && <PicturePost picture={card.picture} />}
    {card.reviewFacts && <dl className="approval-review-facts">{card.reviewFacts.map(renderReviewFact)}</dl>}
    <ReviewDetails card={card} />
  </details>;
  if (card.plain) return <article className="approval-card" data-shell-surface="card" aria-label={card.title}>
    <h3 id={props.titleId}>{card.title}</h3>
    <Choices card={card} />
    <DecisionStatus card={card} />
  </article>;
  if (card.reviewTitle || card.reviewFacts?.length) return <ReadableReview card={card} titleId={props.titleId} />;
  return <ExactReview card={card} props={props} />;
}

function ExactReview({ card, props }: { card: Card; props: CardProps }) {
  const t = useApprovalText();
  const activation = useActivationSummary({ card: props.card });
  const launch = useLaunchSummary({ card: props.card, compact: Boolean(props.preview) });
  const handle = 'approval-card-' + agentHandleSegment({ value: props.card.cardId });
  const title = launch ? t('Send paused to ad platforms') : props.preview?.title ?? card.title;
  const className = props.preview ? 'approval-card om-chat-approval' : 'approval-card';
  return <article className={className} data-shell-surface="card" aria-label={title} {...(!props.preview && agentHandle({ handle }, { label: title, role: 'region' }))}>
    <ReviewHeading title={title} titleId={props.titleId} classification={props.preview ? undefined : card.classification}
      description={launch ? undefined : props.preview?.description} />
    <ReviewBody card={card} preview={props.preview} launch={launch} activation={activation} />
  </article>;
}

function ReviewHeading({ title, titleId, classification, description }: { title: string; titleId?: string; classification?: string; description?: string }) {
  return <header>{classification && <span className="eyebrow">{classification}</span>}<h3 id={titleId}>{title}</h3>
    {description && <p>{description}</p>}</header>;
}

function ReadableReview({ card, titleId }: { card: Card; titleId?: string }) {
  const title = card.reviewTitle ?? card.title;
  return <article className="approval-card om-chat-approval" data-shell-surface="card" aria-label={title}>
    <ReviewHeading title={title} titleId={titleId} />
    {card.picture && <PicturePost picture={card.picture} />}
    {card.reviewFacts && <dl className="approval-review-facts">{card.reviewFacts.map(renderReviewFact)}</dl>}
    {card.draft && <PreviewDraft preview={{ content: card.draft.content, media: card.draft.media }} />}
    {!card.reviewFacts?.length && !card.draft && <ArgumentList args={card.readableArguments} />}
    <ReviewDetails card={card} listed={!card.reviewFacts?.length || Boolean(card.draft)} />
    <Choices card={card} />
    {card.disabled && <DecisionStatus card={card} />}
  </article>;
}

type Launch = ReturnType<typeof useLaunchSummary>;
type Activation = ReturnType<typeof useActivationSummary>;

function ReviewBody({ card, preview, launch, activation }: { card: Card; preview?: Preview; launch: Launch; activation: Activation }) {
  const compact = Boolean(preview);
  const list = listedArguments({ card, preview, summarized: Boolean(launch || activation) });
  return <>
    {launch ? <CampaignReview launch={launch} compact={compact} /> : preview && <PreviewDraft preview={preview} />}
    {activation && <ActivationReview activation={activation} capEdit={card.capEdit} />}
    <ArgumentList {...list} />
    <ReviewDetails card={card} inputs={preview?.details} listed={Boolean(list.args || launch || activation)} />
    <Choices card={card} compact={compact} />
    {(!compact || card.disabled) && <DecisionStatus card={card} />}
  </>;
}

/** The list is for cards with no written review: no launch summary and no preview that knows the tool. */
function listedArguments({ card, preview, summarized }: { card: Card; preview?: Preview; summarized: boolean }) {
  const previewed = preview && !preview.generic && Boolean(preview.description || preview.content || preview.media?.length);
  return { args: summarized || previewed ? undefined : card.readableArguments, shown: preview?.description };
}

function CampaignReview({ launch, compact }: { launch: NonNullable<Launch>; compact: boolean }) {
  const t = useApprovalText();
  return <section aria-label={t('Grouped campaign launch')}>
    <div className="approval-summary"><div><h3>{launch.name}</h3><p>{t('{objective} · {count} ad accounts', { objective: launch.objective, count: launch.callCount })}</p></div><span className="integration-status">{t('No ad spend')}</span></div>
    <p>{t('Allow sends the campaign and its images to the accounts below. The ads stay off. Cancel keeps them here.')}</p>
    {!compact && launch.notice && <p>{launch.notice}</p>}
    <p>{launch.schedule}</p><p>{t('Images to send: {count}', { count: launch.creativeCount })}</p><p>{t('Expires: {date}', { date: launch.expires })}</p>
    <ul className="approval-destinations">{launch.destinations.map(renderDestination)}</ul>
    <p className="muted">{t('The budgets shown are settings for later. Turning ads on requires a separate approval.')}</p>
  </section>;
}

function ActivationReview({ activation, capEdit }: { activation: NonNullable<Activation>; capEdit: Card['capEdit'] }) {
  const t = useApprovalText();
  return <section aria-label={t('Exact launch review')}>
    <h3>{activation.name}</h3><p>{activation.destination}</p><p>{activation.schedule}</p><p>{t('Expires: {date}', { date: activation.expires })}</p>
    <p>{activation.budget}</p><p>{activation.ceilings}</p><p>{activation.account}</p><p>{activation.workspace}</p>
    {activation.spendCap && <BudgetCapReview capEdit={capEdit} amount={activation.spendCap} />}
    {activation.entities.length > 0 && <ul>{activation.entities.map(renderActivationEntity)}</ul>}
  </section>;
}

function BudgetCapReview({ capEdit, amount }: { capEdit: Card['capEdit']; amount: string }) {
  const t = useApprovalText();
  if (!capEdit.editable) return <p>{t('Spend cap') + ' · ' + amount}</p>;
  return <div data-agent-private>
    <label>{t('Spend cap')} <input type="number" min="1" step="1" value={capEdit.text} onChange={capEdit.change}
      disabled={capEdit.status === 'revising'} /> {t('{amount} minor units {currency}', { amount: '', currency: capEdit.cap?.currency ?? '' }).trim()}</label>
    <button type="button" disabled={!capEdit.canRevise} onClick={capEdit.revise}>{t('Review tool call')}</button>
    {capEdit.status === 'failed' && <p role="status">{t('Choice could not be confirmed · refresh from the server before retrying')}</p>}
  </div>;
}

function PicturePost({ picture }: { picture: NonNullable<Card['picture']> }) {
  const t = useApprovalText();
  return <figure className="approval-picture">
    {picture.url && <img src={picture.url} alt={t('Image')} />}
    <figcaption data-agent-private>{picture.caption}</figcaption>
  </figure>;
}

type ReviewFact = { label: string; value: string };
const renderReviewFact = ((fact: ReviewFact, index: number) => <div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>) satisfies Parameters<ReadonlyArray<ReviewFact>['map']>[0];

function PreviewDraft({ preview }: { preview: Pick<Preview, 'destination' | 'content' | 'media'> }) {
  return <>{preview.destination && <p>{preview.destination}</p>}
    {preview.content && <p className="approval-draft">{preview.content}</p>}
    {!!preview.media?.length && <ul>{preview.media.map(renderMediaName)}</ul>}</>;
}
const renderMediaName = ((name: string, index: number) => <li key={index}>{name}</li>) satisfies Parameters<ReadonlyArray<string>['map']>[0];

/** Plain words come first: the card itself, then Details. The exact request and its ids stay one more step away,
 * closed; nothing the decision is checked against is removed. Cards with no readable inputs (refused, or chat
 * settings) already carry a plain sentence, which stays in view. `listed` means the card shows the inputs above. */
function ReviewDetails({ card, inputs, listed }: { card: Card; inputs?: Record<string, unknown>; listed?: boolean }) {
  const t = useApprovalText();
  const args = inputs ?? card.readableArguments;
  if (!args) return <><ExactArguments card={card} /><TechnicalDetails card={card} /></>;
  const technical = <TechnicalDetails card={card} request={<ExactArguments card={card} />} />;
  if (listed) return technical;
  return <details data-agent-private><summary>{t('Details')}</summary><ArgumentList args={args} />{technical}</details>;
}

function TechnicalDetails({ card, request }: { card: Card; request?: ReactNode }) {
  const t = useApprovalText();
  return card.valid && <details data-agent-private><summary>{t('Technical details')}</summary>
    {request}<code>{card.operationId}</code><code>{card.digest}</code>
  </details>;
}

function ExactArguments({ card }: { card: Card }) {
  const t = useApprovalText();
  return <pre data-agent-private aria-label={t('Exact arguments')}>{card.argumentsText}</pre>;
}

function DecisionStatus({ card }: { card: Card }) {
  const t = useT();
  return <p role="status" className="card-status">{card.needsSignIn
    ? <><span>{t("This browser isn't signed in to approve")}</span> <a href="/signin">{t('Sign in')}</a></>
    : card.statusText}</p>;
}

function Choices({ card, compact }: { card: Card; compact?: boolean }) {
  const t = useApprovalText();
  const buttons = compact ? card.buttons.filter(oneTimeOrRemembered) : card.buttons;
  return <fieldset data-agent-private disabled={card.disabled}><legend className="sr-only">{t('Approval choices')}</legend>{buttons.map(renderApprovalButton)}</fieldset>;
}
function oneTimeOrRemembered(button: ApprovalButton) { return button.choice !== 'allow_chat'; }
function renderApprovalButton(button: ApprovalButton) { return <button key={button.choice} type="button" className="approval-choice" data-choice={button.choice} data-irreversible={button.irreversible || undefined} onClick={button.onClick}>{button.label}</button>; }

/** Narrow map callback for a parsed destination; exact JSON remains visible immediately below. */
function renderDestination(item: LaunchDestinationSummary) { return <li key={item.key}><strong>{item.vendor}</strong><span>{item.account}</span><span>{item.connection}</span>
  <span>{item.state}</span><span>{item.budgetText}</span>
  {item.specialCategory && <span>{item.specialCategory}</span>}{item.ages && <span>{item.ages}</span>}{item.gender && <span>{item.gender}</span>}{item.interests && <span>{item.interests}</span>}{item.geography && <span>{item.geography}</span>}{item.savedAudienceExclusion && <span>{item.savedAudienceExclusion}</span>}{item.nativeLeadForm && <span>{item.nativeLeadForm}</span>}{item.formPage && <span>{item.formPage}</span>}{item.validation && <span>{item.validation}</span>}</li>; }

function renderActivationEntity(entity: { id: string; text: string }) { return <li key={entity.id}>{entity.text}</li>; }
