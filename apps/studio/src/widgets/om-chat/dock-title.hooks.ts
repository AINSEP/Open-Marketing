import { useCallback, useState, type RefCallback } from 'react';
import type { ConversationTitleProps } from '@jini-ai/chat/react';

/** Switches the header title between its button and Jini's rename editor. */
export function useDockTitle({ onRename }: Pick<ConversationTitleProps, 'onRename'>) {
  const [editing, setEditing] = useState(false);
  const commit: ConversationTitleProps['onRename'] = title => { setEditing(false); return onRename(title); };
  return { editing, edit: () => setEditing(true), cancel: () => setEditing(false), commit };
}

/** Jini puts the title slot inside its heading, which would otherwise be named after the header buttons too. */
export function useHeadingName({ name }: { name: string }) {
  return useCallback<RefCallback<HTMLElement>>(node => { node?.closest('h1, h2')?.setAttribute('aria-label', name); }, [name]);
}
