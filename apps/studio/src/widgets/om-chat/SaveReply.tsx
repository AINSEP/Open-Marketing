import type { ChatMessage } from '@jini-ai/chat';
import { RemixIcon, useT } from '@jini-ai/ui';
import { IconButton } from '@jini-ai/ui-kit/react';
import { savedTextInput } from '../../features/saved-text/model.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useSaveReply } from './save-reply.hooks.js';

type Host = { api: StudioApiPort; runtime: StudioRuntime };
export function renderSaveReply(required: Host) {
  // Jini supplies the message directly when it renders the footer.
  return renderMessageAction.bind(null, required);
}

function renderMessageAction({ api, runtime }: Host, message: ChatMessage) {
  if (message.role !== 'assistant' || !api.tool) return null;
  const text = message.content;
  const title = text.trim().split('\n', 1)[0].slice(0, 200);
  const parsed = savedTextInput.safeParse({ id: 'chat-reply:' + message.id, title, text });
  if (!parsed.success) return null;
  return <SaveReply key={parsed.data.id} input={parsed.data} api={api} runtime={runtime} />;
}

function SaveReply({ input, api, runtime }: Host & { input: ReturnType<typeof savedTextInput.parse> }) {
  const t = useT();
  const { status, save } = useSaveReply({ input, api, runtime });
  return <>
    <IconButton variant="ghost" label={t('Save reply')} onPress={save} pending={status === 'saving'} disabled={status === 'saved'}>
      <RemixIcon name="bookmark-line" size={16} />
    </IconButton>
    {status === 'saved' && <span role="status">{t('Reply saved.')}</span>}
    {status === 'failed' && <span role="alert">{t('Could not save the reply.')}</span>}
  </>;
}
