/** Turns a screen's action into what the app does. A message goes out as the person's own chat message,
 * so anything it asks for passes through the same approval cards as typed words. */
import type { ScreenAction } from './contract.js';

export interface ScreenActionPorts {
  send(required: { text: string }): unknown;
  openLink(required: { url: string }): unknown;
}

export function actionText({ message, values }: { message: string; values?: Readonly<Record<string, unknown>> }): string {
  const entries = Object.entries(values ?? {});
  if (!entries.length) return message;
  return message + '\n\n' + JSON.stringify(Object.fromEntries(entries)).slice(0, 4000);
}

export function linkUrl({ url }: { url: string }): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    // Not an address: null is safe because the caller then opens nothing.
    return null;
  }
}

export function runScreenAction({ action, ports }: { action: ScreenAction; ports: ScreenActionPorts }): void {
  if (action.type === 'open_link') {
    const url = linkUrl(action);
    if (url) ports.openLink({ url });
    return;
  }
  if (action.message.trim()) ports.send({ text: actionText(action) });
}

/** Runs a screen's action in the chat it was drawn in. */
export function runChatAction({ action, send, insert }: { action: ScreenAction; send?: (required: { text: string }) => Promise<void>; insert(required: { text: string }): void }): void {
  runScreenAction({ action, ports: {
    send: ({ text }) => void send?.({ text }).catch((error: unknown) => {
      // A send the pane refuses stays in the draft, so nothing the person clicked is lost.
      console.warn('A screen message was not sent.', error);
      insert({ text });
    }),
    openLink: ({ url }) => window.open(url, '_blank', 'noopener,noreferrer'),
  } });
}
