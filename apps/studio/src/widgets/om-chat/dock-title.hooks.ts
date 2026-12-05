import { useState } from 'react';
import type { ConversationTitleProps } from '@jini-ai/chat/react';

/** Switches the header title between its button and Jini's rename editor. */
export function useDockTitle({ onRename }: Pick<ConversationTitleProps, 'onRename'>) {
  const [editing, setEditing] = useState(false);
  const commit: ConversationTitleProps['onRename'] = title => { setEditing(false); return onRename(title); };
  return { editing, edit: () => setEditing(true), cancel: () => setEditing(false), commit };
}
