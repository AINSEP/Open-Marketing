import { useT } from '@jini-ai/ui';
import { Button } from '@jini-ai/ui-kit/react';
import { PageTabs } from '../../shared/ui/index.js';
import { inboxActions } from './inbox-actions.js';

export function InboxPage({ openPrompt }: { openPrompt: Parameters<typeof inboxActions>[0]['openPrompt'] }) {
  const t = useT();
  const actions = inboxActions({ openPrompt, t });
  return <PageTabs page="/inbox" tabs={[
    { id: 'comments', label: t('Comments'), content: <InboxCheck action={actions.comments} label={t('Check my comments')} /> },
    { id: 'messages', label: t('Messages'), content: <InboxCheck action={actions.messages} label={t('Check my messages')} /> },
  ]} />;
}

function InboxCheck({ action, label }: { action: () => void; label: string }) {
  const t = useT();
  return <div className="settings-card" data-shell-surface="card">
    <p>{t('The assistant checks this in your browser.')}</p>
    <Button variant="primary" onPress={action}>{label}</Button>
  </div>;
}
