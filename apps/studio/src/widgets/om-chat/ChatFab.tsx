import { useT } from '@jini-ai/ui';
import type { MouseEventHandler } from "react";
import type { useChatFabDrag } from "@jini-ai/chat/react";
import { NAV_ICONS } from "../../shared/navigation/index.js";

/** Visual-only assistant trigger; the chat hook continues to own toggling and focus return. */
export function ChatFab({ open, buttonRef, position, ...handlers }: ReturnType<typeof useChatFabDrag> & { open: boolean; onClick: MouseEventHandler<HTMLButtonElement> }) {
  const t = useT();
  const style = { touchAction: 'none', ...(position ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' } : {}) };
  return <button className="chat-fab" type="button" hidden={open} ref={buttonRef} aria-label={t('Assistant')} title={t('Open assistant')} aria-expanded={open} aria-controls="om-chat" style={style} {...handlers}>
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: NAV_ICONS.assistant }} />
  </button>;
}
