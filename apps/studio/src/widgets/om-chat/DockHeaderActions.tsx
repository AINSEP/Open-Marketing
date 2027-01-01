import { RemixIcon, useT } from '@jini-ai/ui';
import { IconButton } from '@jini-ai/ui-kit/react';
import { useDockChatI18n } from './dock-chrome.hooks.js';
import { useDockHost } from './dock-host.hooks.js';

/** New chat and API keys are one click away in the chat header. */
export function DockHeaderActions() {
  const { history, keys } = useDockHost();
  const chatText = useDockChatI18n();
  const t = useT();
  return <span className="om-chat-header-actions">
    <IconButton variant="ghost" className="om-chat-header-action" onPress={history.create} disabled={history.navigationDisabled} label={chatText.t('New chat')}>
      <RemixIcon name="add-line" size={18} />
    </IconButton>
    <IconButton ref={keys.ref} variant="ghost" className="om-chat-header-action" onPress={keys.show} label={t('API keys')}
      agentHandle="chat-api-keys" attrs={{ 'aria-haspopup': 'dialog' }}>
      <RemixIcon name="key-2-line" size={18} />
    </IconButton>
  </span>;
}
