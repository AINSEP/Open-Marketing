import type { RefObject } from 'react';
import { PopoverMenu, RemixIcon } from '@jini-ai/ui';
import { useChatAttachments } from './ChatAttachments.hooks.js';

/** Only supported upload actions are exposed. The footer slot shares Jini's draft lifecycle. */
export function ChatAttachments(props: { panelRef: RefObject<HTMLElement | null>; disabled: boolean }) {
  const menu = useChatAttachments(props);
  return <div className="om-chat-attachments" ref={menu.containerRef} data-agent-element="chat-attachments">
    <button type="button" className="om-chat-icon" disabled={props.disabled} aria-label="Add attachments" aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle} data-agent-element="chat-attachments-toggle"><RemixIcon name="add-line" size={20} /></button>
    {menu.open && <PopoverMenu><div role="menu" aria-label="Attachments">
      <button type="button" role="menuitem" onClick={menu.pick} data-agent-element="chat-attachments-pick">Attach images</button>
    </div></PopoverMenu>}
  </div>;
}
