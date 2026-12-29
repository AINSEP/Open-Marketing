import { useT } from '@jini-ai/ui';
import { OwnerApprovalCard } from '../../../features/approve/index.js';
import { LaunchSetup } from './LaunchSetup.js';
import { useNeedsYou, type NeedsYouProps } from './needs-you.hooks.js';

type Queue = ReturnType<typeof useNeedsYou>;

export function NeedsYou(props: NeedsYouProps) {
  const t = useT();
  const queue = useNeedsYou(props);
  if (!props.api.tool && !props.api.addons && !(props.api.approvalQueue && props.api.approvalCard)) return null;
  return <section aria-label={t('Needs you')}>
    <h2>{t('Needs you')}</h2>
    {queue.status && <p role="status">{t(queue.status)}</p>}
    {queue.cards.map(renderApproval.bind(null, queue))}
    {queue.hasMoreApprovals && <button type="button" disabled={queue.busy} onClick={queue.moreApprovals}>{t('Next approvals')}</button>}
    {queue.reconnects.map(renderReconnect)}
    {queue.hasMoreConnections && <button type="button" disabled={queue.busy} onClick={queue.moreConnections}>{t('Next connections')}</button>}
    {queue.opened && <div>
      <button type="button" onClick={queue.close}>{t('Close approval')}</button>
      <OwnerApprovalCard key={queue.opened.cardId} api={props.api} runtime={props.runtime} card={queue.opened} sample={false} onDecision={queue.decided} />
    </div>}
    <LaunchSetup api={props.api} runtime={props.runtime} />
  </section>;
}

function renderApproval(queue: Queue, card: Queue['cards'][number]) {
  return <ApprovalEntry key={card.cardId} card={card} open={queue.open} busy={queue.busy} />;
}

function ApprovalEntry({ card, open, busy }: { card: Queue['cards'][number]; open: Queue['open']; busy: boolean }) {
  const t = useT();
  return <article aria-label={card.reviewTitle ?? t('Approval waiting')}>
    <h3>{card.reviewTitle ?? t('Approval waiting')}</h3>
    <button type="button" value={card.cardId} onClick={open} disabled={busy}>{t('Open approval')}</button>
  </article>;
}

function renderReconnect(row: Queue['reconnects'][number]) {
  return <ReconnectEntry key={row.connectionId} row={row} />;
}

function ReconnectEntry({ row }: { row: Queue['reconnects'][number] }) {
  const t = useT();
  return <article aria-label={t('Reconnect required')}>
    <h3>{t('Reconnect required')}</h3>
    <p>{row.pluginId}</p>
    <a href={row.href}>{t('Reconnect')}</a>
  </article>;
}
