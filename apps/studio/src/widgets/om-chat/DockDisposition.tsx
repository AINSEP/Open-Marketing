import { useT } from '@jini-ai/chat/react';
import { Button } from '@jini-ai/ui-kit/react';
import type { WiredChatCleanup } from '@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks';
import { dispositionRowProps, useArchiveSelected, useDispositionHistory } from './dock-disposition.hooks.js';

export function DockArchiveSelected({ cleanup }: { cleanup: WiredChatCleanup }) {
  const archive = useArchiveSelected({ cleanup });
  return archive.enabled && <>
    <Button variant="ghost" onPress={archive.archive} disabled={archive.disabled}>{archive.label}</Button>
    {archive.error && <p role="alert" className="jini-chat-cleanup-error">{archive.error}</p>}
  </>;
}

export function DockDispositionHistory() {
  const history = useDispositionHistory();
  const t = useT();
  return history.enabled && <div className="jini-chat-cleanup">
    <Button variant="ghost" onPress={history.archive} disabled={history.waiting}>{t('Archived chats')}</Button>
    <Button variant="ghost" onPress={history.trash} disabled={history.waiting}>{t('Trashed chats')}</Button>
    {history.error && <p role="alert" className="jini-chat-cleanup-error">{history.error}</p>}
    {history.page && <DispositionRows page={history.page} waiting={history.waiting} restore={history.restore} />}
    {history.page?.cursor && <Button variant="ghost" onPress={history.more} disabled={history.waiting}>{t('Load more')}</Button>}
  </div>;
}

function DispositionRows({ page, waiting, restore }: Pick<ReturnType<typeof useDispositionHistory>, 'restore' | 'waiting'> & {
  page: NonNullable<ReturnType<typeof useDispositionHistory>['page']>;
}) {
  const t = useT();
  const rows = dispositionRowProps({ page, waiting, restore, t }).map(DispositionRow);
  return rows.length ? <ul>{rows}</ul> : <p role="status">{t('No chats here.')}</p>;
}

function DispositionRow({ id, onPress, label, disabled }: ReturnType<typeof dispositionRowProps>[number]) {
  return <li key={id}><Button variant="ghost" onPress={onPress} disabled={disabled}>{label}</Button></li>;
}
