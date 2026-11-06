/** Jini currently has no async pre-send seam. Capture its Send/Enter before the package can
 * redact, persist prompt recall, queue or insert a bubble. Ordinary messages use Jini unchanged.
 */
import { useRef } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { ChatSession } from '../../features/chat-run/index.js';

/** Uses native input ABI to update the controlled Jini composer after the owner save.
 * O(n) message scan; one in-flight save, no token retained beyond the draft/request.
 */
export function useTokenPaste(required: { session: ChatSession; panelRef: RefObject<HTMLElement | null> }) {
  const pending = useRef(false), replay = useRef(false);
  const submit = (event: KeyboardEvent<HTMLElement> | MouseEvent<HTMLElement>): void => {
    if (replay.current) return;
    const textarea = required.panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input');
    if (!textarea || !/\S{40}/.test(textarea.value)) return;
    event.preventDefault(); event.stopPropagation();
    if (pending.current) return;
    const text = textarea.value;
    pending.current = true;
    void required.session.secureMessage({ text }).then(result => {
      if (!result.ok || textarea.value !== text || !textarea.isConnected) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      flushSync(() => { setter.call(textarea, result.value.text); textarea.dispatchEvent(new Event('input', { bubbles: true })); });
      replay.current = true;
      try { required.panelRef.current?.querySelector<HTMLButtonElement>('button.jini-composer-send:not(.jini-composer-send--stop)')?.click(); }
      finally { replay.current = false; }
    }).finally(() => { pending.current = false; });
  };
  const click = (event: MouseEvent<HTMLElement>): void => {
    if ((event.target as Element).closest('button.jini-composer-send:not(.jini-composer-send--stop)')) submit(event);
  };
  const keyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && (event.target as Element).matches('textarea.jini-composer-input')) submit(event);
  };
  return { click, keyDown };
}
