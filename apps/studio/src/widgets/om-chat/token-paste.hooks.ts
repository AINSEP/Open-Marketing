/** Jini currently has no async pre-send seam. Capture its Send/Enter before the package can
 * redact, persist prompt recall, queue or insert a bubble. Ordinary messages use Jini unchanged.
 */
import { useRef } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { mayHoldToken } from '@open-marketing/contracts';
import type { ChatSession } from '../../features/chat-run/index.js';

const SEND_BLOCKED = 'Could not send right now. Your draft is still here.';
const DRAFT_CHANGED = 'Your message changed while it was being checked. Press Send again.';

/** Uses native input ABI to update the controlled Jini composer after the owner save.
 * O(n) message scan; one in-flight save, no token retained beyond the draft/request.
 */
export function useTokenPaste(required: { session: ChatSession; panelRef: RefObject<HTMLElement | null> }) {
  const pending = useRef(false), replay = useRef(false);
  /** Puts the checked text back and presses Send. Any way this stops short tells the owner. */
  const deliver = (input: { textarea: HTMLTextAreaElement; text: string; next: string }): void => {
    if (!input.textarea.isConnected) return;
    if (input.textarea.value !== input.text) { required.session.refuseSend({ message: DRAFT_CHANGED }); return; }
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    flushSync(() => { setter.call(input.textarea, input.next); input.textarea.dispatchEvent(new Event('input', { bubbles: true })); });
    const send = required.panelRef.current?.querySelector<HTMLButtonElement>('button.jini-composer-send:not(.jini-composer-send--stop)');
    if (!send || send.disabled) { required.session.refuseSend({ message: SEND_BLOCKED }); return; }
    replay.current = true;
    try { send.click(); } finally { replay.current = false; }
  };
  const submit = (event: KeyboardEvent<HTMLElement> | MouseEvent<HTMLElement>): void => {
    if (replay.current) return;
    const textarea = required.panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input');
    if (!textarea || !mayHoldToken({ text: textarea.value })) return;
    event.preventDefault(); event.stopPropagation();
    if (pending.current) return;
    const text = textarea.value;
    pending.current = true;
    void required.session.secureMessage({ text }).then(result => {
      if (result.ok) deliver({ textarea, text, next: result.value.text });
    }).catch(() => { /* A failed paste must leave the send action refused. */ required.session.refuseSend({ message: SEND_BLOCKED }); }).finally(() => { pending.current = false; });
  };
  const click = (event: MouseEvent<HTMLElement>): void => {
    if ((event.target as Element).closest('button.jini-composer-send:not(.jini-composer-send--stop)')) submit(event);
  };
  const keyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && (event.target as Element).matches('textarea.jini-composer-input')) submit(event);
  };
  return { click, keyDown };
}
