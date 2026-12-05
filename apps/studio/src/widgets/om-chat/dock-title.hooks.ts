import { useState } from 'react';

/** Switches the header title between its button and Jini's rename editor. */
export function useDockTitle({ onRename }: { onRename: (title: string) => void | Promise<void> }) {
  const [editing, setEditing] = useState(false);
  return {
    editing,
    edit: () => setEditing(true),
    cancel: () => setEditing(false),
    commit: (title: string) => { setEditing(false); return onRename(title); },
  };
}
