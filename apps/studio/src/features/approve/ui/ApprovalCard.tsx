import { useApprovalText } from '../model/approval-text.js';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import { useActivationSummary, useLaunchSummary } from "../model/rules.js";
import type { LaunchDestinationSummary } from "../model/rules.js";
import { useApprovalCard } from "./ApprovalCard.hooks.js";
import type { ApprovalCardProps, ApprovalButton } from "./ApprovalCard.hooks.js";

type Preview = { title: string; description: string; content?: string; destination?: string; media?: readonly string[] };
type Card = ReturnType<typeof useApprovalCard>;

/** Server-owned exact review card, rendered with native accessible controls. */
export function ApprovalCard(props: ApprovalCardProps & { preview?: Preview; titleId?: string }) {
  const t = useApprovalText();
  const card = useApprovalCard(props);
  const activation = useActivationSummary({ card: props.card });
  const launch = useLaunchSummary({ card: props.card, compact: Boolean(props.preview) });
  const summarized = Boolean(props.preview?.description || launch || activation);
  if (card.plain) return <article className="approval-card" aria-label={card.reviewTitle ?? card.title}>
    <h3 id={props.titleId}>{card.reviewTitle ?? card.title}</h3>
    {card.factsText && <pre data-agent-private>{card.factsText}</pre>}
    <Choices card={card} />
    <p role="status" className="card-status">{card.statusText}</p>
  </article>;
  const handle = 'approval-card-' + agentHandleSegment({ value: props.card.cardId });
  const title = card.reviewTitle ?? (launch ? t('Send paused to ad platforms') : props.preview?.title ?? card.title);
  return <article className={props.preview ? 'approval-card om-chat-approval' : 'approval-card'} aria-label={title} {...(!props.preview && agentHandle({ handle }, { label: title, role: 'region' }))}>
    <header>{!props.preview && <span className="eyebrow">{card.classification}</span>}<h3 id={props.titleId}>{title}</h3>
      {props.preview?.description && !launch && <p>{props.preview.description}</p>}</header>
    {props.preview && !launch && <PreviewDraft preview={props.preview} />}
    {launch && <section aria-label={t('Grouped campaign launch')}>
      <div className="approval-summary"><div><h3>{launch.name}</h3><p>{t('{objective} · {count} ad accounts', { objective: launch.objective, count: launch.callCount })}</p></div><span className="integration-status">{t('No ad spend')}</span></div>
      <p>{t('Allow sends the campaign and its images to the accounts below. The ads stay off. Cancel keeps them here.')}</p>
      {!props.preview && launch.notice && <p>{launch.notice}</p>}
      <p>{launch.schedule}</p><p>{t('Images to send: {count}', { count: launch.creativeCount })}</p><p>{t('Expires: {date}', { date: launch.expires })}</p>
      <ul className="approval-destinations">{launch.destinations.map(renderDestination)}</ul>
      <p className="muted">{t('The budgets shown are settings for later. Turning ads on requires a separate approval.')}</p>
    </section>}
    {activation && <section aria-label={t('Exact launch review')}>
      <h3>{activation.name}</h3><p>{activation.destination}</p><p>{activation.schedule}</p><p>{t('Expires: {date}', { date: activation.expires })}</p>
      <p>{activation.budget}</p><p>{activation.ceilings}</p><p>{activation.account}</p><p>{activation.workspace}</p>
      <ul>{activation.entities.map(renderActivationEntity)}</ul>
    </section>}
    <ReviewDetails card={card} compact={Boolean(props.preview || launch)} expanded={!summarized} />
    <Choices card={card} compact={Boolean(props.preview)} />
    {(!props.preview || card.disabled) && <p role="status" className="card-status">{card.statusText}</p>}
  </article>;
}

function PreviewDraft({ preview }: { preview: Preview }) {
  return <>{preview.destination && <p>{preview.destination}</p>}
    {preview.content && <p className="approval-draft">{preview.content}</p>}
    {!!preview.media?.length && <ul>{preview.media.map(renderMediaName)}</ul>}</>;
}
const renderMediaName = ((name: string, index: number) => <li key={index}>{name}</li>) satisfies Parameters<ReadonlyArray<string>['map']>[0];

function ReviewDetails({ card, compact, expanded }: { card: Card; compact: boolean; expanded: boolean }) {
  const t = useApprovalText();
  if (compact || card.factsText) return card.valid && <>
    {card.factsText && <pre data-agent-private>{card.factsText}</pre>}
    <details data-agent-private open={expanded && !card.factsText || undefined}><summary>{t('Details')}</summary>
      <pre aria-label={t('Exact arguments')}>{card.argumentsText}</pre><code>{card.operationId}</code><code>{card.digest}</code>
    </details></>;
  return <><p className="muted">{t('Review the exact arguments before deciding.')}</p>
    <pre data-agent-private aria-label={t('Exact arguments')}>{card.argumentsText}</pre>
    {card.valid && <details data-agent-private><summary>{t('Operation and argument digest')}</summary><code>{card.operationId}</code><code>{card.digest}</code></details>}</>;
}

function Choices({ card, compact }: { card: Card; compact?: boolean }) {
  const t = useApprovalText();
  const buttons = compact ? card.buttons.filter(oneTimeOrRemembered) : card.buttons;
  return <fieldset data-agent-private disabled={card.disabled}><legend className="sr-only">{t('Approval choices')}</legend>{buttons.map(renderApprovalButton)}</fieldset>;
}
function oneTimeOrRemembered(button: ApprovalButton) { return button.choice !== 'allow_chat'; }
function renderApprovalButton(button: ApprovalButton) { return <button key={button.choice} type="button" className="approval-choice" data-choice={button.choice} onClick={button.onClick}>{button.label}</button>; }

/** Narrow map callback for a parsed destination. */
function renderDestination(item: LaunchDestinationSummary) { return <li key={item.key}><strong>{item.vendor}</strong><span>{item.account}</span><span>{item.connection}</span>
  <span>{item.state}</span><span>{item.budgetText}</span>
  {item.ages && <span>{item.ages}</span>}{item.geography && <span>{item.geography}</span>}{item.validation && <span>{item.validation}</span>}</li>; }

function renderActivationEntity(entity: { id: string; text: string }) { return <li key={entity.id}>{entity.text}</li>; }
