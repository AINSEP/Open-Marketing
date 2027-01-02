/** @vitest-environment jsdom */
/** The wiring on the chat pane: the switch, what a send carries, and how a saved screen is shown. */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { setPlaygroundRenderTarget } from '@jini-ai/admin/shell/lib/playground-render-target-bus';
import { createElement } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { drawnScreensKey } from '../src/features/screen-engines/index.js';
import { openUiEntry } from '../src/features/screen-engines/registry.js';
import { screenFence } from '../src/features/screen-engines/reply.js';
import { screenWords } from '../src/features/screen-engines/ScreenSlot.hooks.js';
import { OMChatPane } from '../src/widgets/om-chat/index.js';
import { openChatSettings, renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  await openUiEntry.load();
  vi.unstubAllGlobals();
}, 60_000);
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

function renderPane({ host, fullPage }: { host: ReturnType<typeof testStudio>; fullPage: boolean }) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  return render(createElement(OMChatPane, { ...host.props, fullPage, sample: true, available: true, open: true, toggle() {}, storage: localStorage }));
}

async function sendAndRead({ fullPage, on }: { fullPage: boolean; on: boolean }) {
  if (on) localStorage.setItem(drawnScreensKey, 'on');
  const host = testStudio();
  const start = vi.spyOn(host.props.api, 'start');
  try {
    renderPane({ host, fullPage });
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Show my results.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(start).toHaveBeenCalled(), { timeout: 5000 });
    return start.mock.calls[0]![0];
  } finally { cleanup(); host.dispose(); }
}

it.each([
  ['the full chat page', { fullPage: true, on: true }],
  ['the chat docked at the side', { fullPage: false, on: true }],
])('sends the engine instructions from %s when the choice is on', async (_name, state) => {
  const sent = await sendAndRead(state);
  expect(sent.screenEngine).toEqual({ id: 'openui', version: '1', instructions: expect.stringContaining('```om-screen openui@1') });
  expect(sent.message.text).toBe('Show my results.');
});

it('sends no instructions when the choice is off', async () => {
  expect((await sendAndRead({ fullPage: true, on: false })).screenEngine).toBeUndefined();
});

it('offers the switch on the full chat page only, off by default, and saves it', async () => {
  const docked = testStudio();
  renderPane({ host: docked, fullPage: false });
  openChatSettings();
  expect(screen.queryByRole('switch', { name: 'Drawn screens (trial)' })).toBeNull();
  cleanup(); docked.dispose();
  const host = testStudio();
  try {
    renderPane({ host, fullPage: true });
    openChatSettings();
    const toggle = await screen.findByRole('switch', { name: 'Drawn screens (trial)' });
    expect(toggle.getAttribute('aria-checked') ?? String((toggle as HTMLInputElement).checked)).toBe('false');
    fireEvent.click(toggle);
    expect(localStorage.getItem(drawnScreensKey)).toBe('on');
  } finally { host.dispose(); }
});

const saved = 'Your results:\n' + screenFence({ id: 'openui', version: '1' }) + '\nroot = Col([t])\nt = Title("Spring results")\n```';

/** A chat with one saved reply that holds a screen. */
function savedChat() {
  const host = testStudio();
  const snapshot = host.props.session.getSnapshot.bind(host.props.session);
  const history = { ...snapshot(), messages: [{ id: 'reply', role: 'assistant' as const, text: saved }] };
  vi.spyOn(host.props.session, 'getSnapshot').mockReturnValue(history);
  return host;
}

it.each([
  ['draws it on the full page', { fullPage: true, on: true }],
  ['draws it in the chat docked at the side', { fullPage: false, on: true }],
  ['says how to see it when switched off', { fullPage: true, on: false }],
])('reopens a saved chat with a screen and %s', async (_name, state) => {
  const { fullPage, on } = state;
  if (on) localStorage.setItem(drawnScreensKey, 'on');
  const host = savedChat();
  try {
    renderPane({ host, fullPage });
    expect(await screen.findByText('Your results:')).toBeTruthy();
    if (on) expect(await screen.findByText('Spring results', undefined, { timeout: 5000 })).toBeTruthy();
    else expect(screen.getByText(screenWords.off)).toBeTruthy();
    expect(screen.queryByText(/root = Col/)).toBeNull();
  } finally { cleanup(); host.dispose(); }
});

it('draws a screen on the Playground board while it is open, and removes it from there', async () => {
  localStorage.setItem(drawnScreensKey, 'on');
  const board = document.body.appendChild(document.createElement('div'));
  setPlaygroundRenderTarget({ node: board });
  const host = savedChat();
  try {
    renderPane({ host, fullPage: false });
    await waitFor(() => expect(board.textContent).toContain('Spring results'), { timeout: 5000 });
    expect(screen.getAllByText('Spring results')).toHaveLength(1);
    fireEvent.click(within(board).getByRole('button', { name: 'Remove from canvas' }));
    expect(screen.queryByText('Spring results')).toBeNull();
  } finally { cleanup(); host.dispose(); setPlaygroundRenderTarget({ node: null }); board.remove(); }
});
