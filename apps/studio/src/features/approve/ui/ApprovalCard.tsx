import { useApprovalText } from '../model/approval-text.js';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import { useActivationSummary, useLaunchSummary } from "../model/rules.js";
import type { LaunchDestinationSummary } from "../model/rules.js";
import { useApprovalCard } from "./ApprovalCard.hooks.js";
import type { ApprovalCardProps, ApprovalButton } from "./ApprovalCard.hooks.js";

/** Server-owned exact review card, rendered with native accessible controls. */
export function ApprovalCard(props: ApprovalCardProps & { inChat?: boolean; titleId?: string }) {
  const t = useApprovalText();
  const card = useApprovalCard(props);
  const activation = useActivationSummary({ card: props.card });
  const launch = useLaunchSummary({ card: props.card });
  if (card.plain) return <article className="approval-card" aria-label={card.title}>
    <h3 id={props.titleId}>{card.title}</h3>
    <fieldset data-agent-private disabled={card.disabled}><legend className="sr-only">{t('Approval choices')}</legend>{card.buttons.map(renderApprovalButton)}</fieldset>
    <p role="status" className="card-status">{card.statusText}</p>
  </article>;
  const handle = 'approval-card-' + agentHandleSegment({ value: props.card.cardId });
  return <article className="approval-card" aria-label={card.title} {...(!props.inChat && agentHandle({ handle }, { label: card.title, role: 'region' }))}>
    <header><span className="eyebrow">{card.classification}</span><h3 id={props.titleId}>{card.title}</h3></header>
    {launch && <section aria-label={t('Grouped campaign launch')}>
      <div className="approval-summary"><div><h3>{launch.name}</h3><p>{t('{objective} · {count} destination sequences', { objective: launch.objective, count: launch.callCount })}</p></div><span className="integration-status">{t('Exact launch review')}</span></div>
      <p>{launch.schedule}</p><p>{t('Creatives: {creatives}', { creatives: launch.creatives })}</p><p>{t('Expires: {date}', { date: launch.expires })}</p>
      <ul className="approval-destinations">{launch.destinations.map(renderDestination)}</ul>
      <p className="muted">{t('The nominal flight estimate multiplies the daily budget by elapsed days rounded up. Activation requires another exact review.')}</p>
    </section>}
    {activation && <section aria-label={t('Exact launch review')}>
      <h3>{activation.name}</h3><p>{activation.destination}</p><p>{activation.schedule}</p><p>{t('Expires: {date}', { date: activation.expires })}</p>
      <p>{activation.budget}</p><p>{activation.ceilings}</p><p>{activation.account}</p><p>{activation.workspace}</p>
      <ul>{activation.entities.map(renderActivationEntity)}</ul>
    </section>}
    <p className="muted">{t('Review the exact arguments before deciding.')}</p>
    <pre data-agent-private aria-label={t('Exact arguments')}>{card.argumentsText}</pre>
    {card.valid && <details data-agent-private><summary>{t('Operation and argument digest')}</summary><code>{card.operationId}</code><code>{card.digest}</code></details>}
    <fieldset data-agent-private disabled={card.disabled}><legend className="sr-only">{t('Approval choices')}</legend>{card.buttons.map(renderApprovalButton)}</fieldset>
    <p role="status" className="card-status">{card.statusText}</p>
  </article>;
}
function renderApprovalButton(button: ApprovalButton) { return <button key={button.choice} type="button" className="approval-choice" data-choice={button.choice} onClick={button.onClick}>{button.label}</button>; }

/** Narrow map callback for a parsed destination; exact JSON remains visible immediately below. */
function renderDestination(item: LaunchDestinationSummary) { return <li key={item.key}><strong>{item.vendor}</strong><span>{item.account}</span>
  <span>{item.state}</span><span>{item.budgetText}</span>
  {item.ages && <span>{item.ages}</span>}{item.geography && <span>{item.geography}</span>}<span>{item.validation}</span></li>; }

function renderActivationEntity(entity: { id: string; text: string }) { return <li key={entity.id}>{entity.text}</li>; }
