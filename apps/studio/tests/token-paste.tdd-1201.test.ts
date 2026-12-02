/** @vitest-environment jsdom */
import { createElement, useRef, useSyncExternalStore } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { UiKitProvider } from '@jini-ai/ui';
import type { UiKit } from '@jini-ai/ui';
import { afterEach, expect, it } from 'vitest';
import type { Outcome, TokenPasteResult } from '@open-marketing/contracts';
import type { ChatSession } from '../src/features/chat-run/index.js';
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { useTokenPaste } from '../src/widgets/om-chat/token-paste.hooks.js';
import { testStudio } from './support/studio.js';

const token = 'aB3xQ9mZ'.repeat(6);
const pasted = token + ' Check the account';
const replacement = 'My Fixture token was just saved through the secure path, so do not ask for it again. Verify it with a read and tell me what you find. I also wrote: Check the account';
const saved = { ok: true, value: { status: 'saved', pluginId: 'fixture', target: 'fixture-key', title: 'Connect Fixture', text: 'Check the account' } } as const;
const failed = { ok: false, error: { code: 'unavailable', message: 'Storage failure for ' + token, retryable: false } } as const;
const kits: UiKit = {
  components: { SecretInput() { throw new Error('The chat composer does not render a credential input'); } },
  hooks: {
    useOverlayContainer: () => null,
    useSecretReveal() { throw new Error('The chat composer has no credential reveal control'); },
  },
};

afterEach(() => { cleanup(); localStorage.clear(); });

function chat({ responses, allowed = [replacement] }: { responses: Array<Promise<Outcome<TokenPasteResult>>>; allowed?: string[] }) {
  const host = testStudio();
  const secure: string[] = [];
  const outgoing: string[] = [];
  host.props.api.tokenPaste = ({ request }) => {
    const index = secure.push(request.text) - 1;
    if (request.text !== pasted || !responses[index]) return Promise.resolve(failed);
    return responses[index];
  };
  host.props.api.start = async ({ message }) => {
    outgoing.push(message.text);
    if (!allowed.includes(message.text)) return failed;
    return { ok: true, value: { runId: 'verified-' + outgoing.length, status: 'pending', expiresAt: 61000 } };
  };
  host.props.api.events = async function* ({ runId }) {
    if (runId !== 'verified-' + outgoing.length) throw new Error('Unexpected verification stream');
    yield { ok: true, value: { protocolVersion: 1, eventId: 'done-' + runId, runId, sequence: 1, correlationId: 'correlation', traceId: 'trace',
      kind: 'ended', payload: { type: 'status', text: 'Verified' } } };
  };
  const view = render(createElement(UiKitProvider, { kit: kits, children: createElement(OMChatPane, {
    ...host.props, sample: true, available: true, open: true, toggle() {},
  }) }));
  const draft = screen.getByPlaceholderText<HTMLTextAreaElement>('Ask the assistant to do something…');
  return { host, view, secure, outgoing, draft, user: userEvent.setup(),
    edit({ text }: { text: string }) { fireEvent.change(draft, { target: { value: text } }); },
    send() { return screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }); },
    close() { view.unmount(); host.dispose(); },
  };
}

type ComposerFixture = {
  session: ChatSession; readText: (input: { text: string }) => void; readKey?: (input: { key: string }) => void; stop?: () => void; sendDisabled?: boolean;
};

function useComposerFixture({ session, readText, readKey }: ComposerFixture) {
  const panelRef = useRef<HTMLElement>(null);
  const capture = useTokenPaste({ session, panelRef });
  const current = useSyncExternalStore(listener => session.subscribe({ listener }), session.getSnapshot);
  function readSend(event: MouseEvent<HTMLButtonElement>) {
    const text = event.currentTarget.form!.querySelector('textarea')!.value;
    readText({ text });
  }
  function readEnter(event: KeyboardEvent<HTMLTextAreaElement>) { readKey?.({ key: event.key }); }
  return { panelRef, capture, current, readSend, readEnter };
}

function Composer(props: ComposerFixture) {
  const { stop, sendDisabled } = props;
  const { panelRef, capture, current, readSend, readEnter } = useComposerFixture(props);
  return createElement('section', { ref: panelRef, onClickCapture: capture.click, onKeyDownCapture: capture.keyDown },
    createElement('form', {},
      createElement('textarea', { className: 'jini-composer-input', 'aria-label': 'Draft', onKeyDown: readEnter }),
      createElement('button', { type: 'button', className: 'jini-composer-send', onClick: readSend, disabled: sendDisabled }, 'Send'),
      createElement('button', { type: 'button', className: 'jini-composer-send jini-composer-send--stop', onClick: stop }, 'Stop')),
    current.secureRefused ? createElement('p', { role: 'alert' }, current.secureNotice) : null);
}

function captureOnly(options: { secureMessage?: ChatSession['secureMessage']; sendDisabled?: boolean } = {}) {
  const host = testStudio();
  const session = { ...host.props.session, ...('secureMessage' in options ? { secureMessage: options.secureMessage! } : {}) };
  const sent: string[] = [];
  const keys: string[] = [];
  let running = true;
  const readText = ({ text }: { text: string }) => { sent.push(text); };
  const readKey = ({ key }: { key: string }) => { keys.push(key); };
  const stop = () => { running = false; };
  const props = { session, readText, readKey, stop, sendDisabled: options.sendDisabled };
  const view = render(createElement(Composer, props));
  const draft = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Draft' });
  return { view, props, draft, sent, keys, running: () => running, dispose: host.dispose,
    send: () => screen.getByRole('button', { name: 'Send' }) };
}

it('passes ordinary text through to the composer synchronously', () => {
  const f = captureOnly();
  try {
    fireEvent.change(f.draft, { target: { value: 'Show the campaign report' } });
    fireEvent.click(f.send());
    expect(f.sent).toEqual(['Show the campaign report']);
  } finally { f.dispose(); }
});

it('sends only the safe replacement to the real composer, transcript and recall after saving a pasted key', async () => {
  const pending = Promise.withResolvers<Outcome<TokenPasteResult>>();
  const f = chat({ responses: [pending.promise] });
  try {
    f.edit({ text: pasted });
    await f.user.click(f.send());
    expect({ draft: f.draft.value, secure: f.secure, outgoing: f.outgoing }).toEqual({ draft: pasted, secure: [pasted], outgoing: [] });
    await act(async () => pending.resolve(saved));
    await waitFor(() => expect(f.outgoing).toEqual([replacement]));
    expect(f.draft.value).toBe('');
    expect(screen.getByText(replacement).textContent).toBe(replacement);
    expect(JSON.stringify([f.outgoing, f.view.container.textContent, localStorage, f.host.props.session.getSnapshot()])).not.toContain(token);
  } finally { f.close(); }
});

it('keeps Enter and a concurrent Send to one secure save and permits another paste after settlement', async () => {
  const pending = Promise.withResolvers<Outcome<TokenPasteResult>>();
  const f = chat({ responses: [pending.promise, Promise.resolve(saved)] });
  try {
    f.edit({ text: pasted });
    f.draft.focus();
    await f.user.keyboard('{Enter}');
    await f.user.click(f.send());
    expect({ secure: f.secure, outgoing: f.outgoing }).toEqual({ secure: [pasted], outgoing: [] });
    await act(async () => pending.resolve(saved));
    await waitFor(() => expect(f.outgoing).toEqual([replacement]));
    await waitFor(() => expect(f.host.props.session.getSnapshot().status).toBe('complete'));
    f.edit({ text: pasted });
    await f.user.click(f.send());
    await waitFor(() => expect(f.outgoing).toEqual([replacement, replacement]));
    expect(f.secure).toEqual([pasted, pasted]);
  } finally { f.close(); }
});

it.each([
  { gesture: 'Shift+Enter', event: { key: 'Enter', shiftKey: true } },
  { gesture: 'IME Enter', event: { key: 'Enter', isComposing: true } },
])('leaves $gesture in the composer and does not start a save', ({ event }) => {
  const f = captureOnly();
  try {
    fireEvent.change(f.draft, { target: { value: pasted } });
    expect(fireEvent.keyDown(f.draft, event)).toBe(true);
    expect({ keys: f.keys, draft: f.draft.value, sent: f.sent }).toEqual({ keys: ['Enter'], draft: pasted, sent: [] });
  } finally { f.dispose(); }
});

it('lets the composer Stop control end the run while a pasted draft stays untouched', () => {
  const f = captureOnly();
  try {
    fireEvent.change(f.draft, { target: { value: pasted } });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect({ running: f.running(), sent: f.sent, draft: f.draft.value }).toEqual({ running: false, sent: [], draft: pasted });
  } finally { f.dispose(); }
});

it('keeps the draft and gives a credential-free error until a deliberate retry succeeds', async () => {
  const f = chat({ responses: [Promise.resolve(failed), Promise.resolve(saved)] });
  try {
    f.edit({ text: pasted });
    await f.user.click(f.send());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Token save failed. Your draft is still here. Ask me for the connection card.');
    expect({ draft: f.draft.value, outgoing: f.outgoing }).toEqual({ draft: pasted, outgoing: [] });
    await f.user.click(f.send());
    await waitFor(() => expect(f.outgoing).toEqual([replacement]));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(JSON.stringify([f.view.container.textContent, localStorage])).not.toContain(token);
  } finally { f.close(); }
});

it('preserves a draft edit during the save and requires the edited message to be sent deliberately', async () => {
  const pending = Promise.withResolvers<Outcome<TokenPasteResult>>();
  const edit = 'Show yesterday’s spend';
  const f = chat({ responses: [pending.promise], allowed: [edit] });
  try {
    f.edit({ text: pasted });
    await f.user.click(f.send());
    f.edit({ text: edit });
    await act(async () => pending.resolve(saved));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Your message changed while it was being checked. Press Send again.');
    expect({ draft: f.draft.value, outgoing: f.outgoing }).toEqual({ draft: edit, outgoing: [] });
    await f.user.click(f.send());
    await waitFor(() => expect(f.outgoing).toEqual([edit]));
  } finally { f.close(); }
});

it('does not replay a save through a different composer after the original textarea unmounts', async () => {
  const pending = Promise.withResolvers<Outcome<{ text: string; saved: boolean }>>();
  const secureMessage: ChatSession['secureMessage'] = ({ text }) => {
    expect(text).toBe(pasted);
    return pending.promise;
  };
  const f = captureOnly({ secureMessage });
  try {
    fireEvent.change(f.draft, { target: { value: pasted } });
    fireEvent.click(f.send());
    f.view.rerender(createElement(Composer, { ...f.props, key: 'replacement' }));
    const nextDraft = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Draft' });
    fireEvent.change(nextDraft, { target: { value: 'Replacement draft' } });
    await act(async () => pending.resolve({ ok: true, value: { text: replacement, saved: true } }));
    expect({ draft: nextDraft.value, sent: f.sent }).toEqual({ draft: 'Replacement draft', sent: [] });
    expect(screen.queryByRole('alert')).toBeNull();
  } finally { f.dispose(); }
});

it('reports a refused replay if Send becomes disabled while the save is in flight', async () => {
  const pending = Promise.withResolvers<Outcome<{ text: string; saved: boolean }>>();
  const f = captureOnly({ secureMessage: ({ text }) => {
    expect(text).toBe(pasted);
    return pending.promise;
  } });
  try {
    fireEvent.change(f.draft, { target: { value: pasted } });
    fireEvent.click(f.send());
    f.view.rerender(createElement(Composer, { ...f.props, sendDisabled: true }));
    await act(async () => pending.resolve({ ok: true, value: { text: replacement, saved: true } }));
    expect(screen.getByRole('alert').textContent).toBe('Could not send right now. Your draft is still here.');
    expect({ sent: f.sent, draft: f.draft.value }).toEqual({ sent: [], draft: replacement });
  } finally { f.dispose(); }
});

it('reports a rejected secure session promise and releases Send for retry', async () => {
  let attempt = false;
  const f = captureOnly({ secureMessage: async ({ text }) => {
    expect(text).toBe(pasted);
    if (!attempt) { attempt = true; throw new Error('Private port failure ' + token); }
    return { ok: true, value: { text: replacement, saved: true } };
  } });
  try {
    fireEvent.change(f.draft, { target: { value: pasted } });
    await act(async () => { fireEvent.click(f.send()); });
    expect(screen.getByRole('alert').textContent).toBe('Could not send right now. Your draft is still here.');
    expect(f.draft.value).toBe(pasted);
    await act(async () => { fireEvent.click(f.send()); });
    expect(f.sent).toEqual([replacement]);
  } finally { f.dispose(); }
});

it('replays a checked public identifier once without going through the secure check again', async () => {
  const identifier = 'campaign-audience-' + '0123456789abcdef'.repeat(2);
  const f = captureOnly({ secureMessage: async ({ text }) => {
    expect(text).toBe(identifier);
    return { ok: true, value: { text: identifier, saved: false } };
  } });
  try {
    fireEvent.change(f.draft, { target: { value: identifier } });
    await act(async () => { fireEvent.click(f.send()); });
    expect(f.sent).toEqual([identifier]);
  } finally { f.dispose(); }
});
