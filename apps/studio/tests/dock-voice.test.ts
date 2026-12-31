/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { browserRuntime } from '../src/composition/adapters/browser.js';
import { OMChatPane } from '../src/widgets/om-chat/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

it('inserts a held voice transcript into the dock draft without sending', async () => {
  const host = testStudio();
  const start = vi.spyOn(host.props.api, 'start');
  const capture = {
    start: vi.fn(async () => {}),
    stopAndTranscribe: vi.fn(async () => ({ text: 'spoken words', elapsedMs: 0 })),
    cancel: vi.fn(async () => {}),
  };
  const voiceInput = { isAvailable: async () => ({ available: true }), createCapture: () => capture };
  try {
    render(createElement(OMChatPane, { ...host.props, runtime: { ...host.props.runtime, voiceInput },
      sample: true, available: true, open: true, toggle() {} }));
    const mic = await screen.findByRole('button', { name: 'Hold to talk' });
    // Jini holds only for a primary pointer, which jsdom events are not unless they say so.
    const pointer = { pointerId: 1, isPrimary: true, button: 0 };
    await act(async () => { fireEvent.pointerDown(mic, pointer); });
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    await act(async () => { fireEvent.pointerUp(mic, pointer); });
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'spoken words');
    expect(capture.start).toHaveBeenCalledOnce();
    expect(capture.stopAndTranscribe).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  } finally { cleanup(); host.dispose(); }
});

it.each([false, undefined])('hides the mic when speech support is %s', async supported => {
  const host = testStudio();
  const voiceInput = supported === undefined ? undefined : {
    isAvailable: async () => ({ available: supported }), createCapture: () => { throw new Error('Unavailable'); },
  };
  try {
    const view = render(createElement(OMChatPane, { ...host.props, runtime: { ...host.props.runtime, voiceInput },
      sample: true, available: true, open: true, toggle() {} }));
    await act(async () => {});
    expect(view.container.querySelector('.jini-push-to-talk')).toBeNull();
  } finally { cleanup(); host.dispose(); }
});

/** Chrome's recognizer: unless it is continuous, the first pause ends it and later speech is never heard. */
class FakeSpeechRecognition {
  lang = '';
  continuous = false;
  interimResults = false;
  listening = false;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult: ((event: { results: { isFinal: boolean; 0: { transcript: string } }[] }) => void) | null = null;
  readonly heard: { isFinal: boolean; 0: { transcript: string } }[] = [];
  start = vi.fn(() => { this.listening = true; this.onstart?.(); });
  stop = vi.fn(() => this.end());
  abort = vi.fn(() => { this.listening = false; });
  /** One spoken phrase followed by a pause. */
  say({ transcript }: { transcript: string }) {
    if (!this.listening) return;
    this.heard.push({ isFinal: true, 0: { transcript } });
    this.onresult?.({ results: [...this.heard] });
    if (!this.continuous) this.end();
  }
  end() {
    if (!this.listening) return;
    this.listening = false;
    this.onend?.();
  }
}

/** The dock on the real browser runtime, with only the browser's recognizer replaced. */
function browserDock({ recognizer }: { recognizer: boolean }) {
  const host = testStudio();
  const recognitions: FakeSpeechRecognition[] = [];
  if (recognizer) vi.stubGlobal('SpeechRecognition', class extends FakeSpeechRecognition {
    constructor() { super(); recognitions.push(this); }
  });
  const { voiceInput } = browserRuntime({ host: window, now: () => 0, nextId: () => 'id' });
  const view = render(createElement(OMChatPane, { ...host.props, runtime: { ...host.props.runtime, voiceInput },
    sample: true, available: true, open: true, toggle() {} }));
  const dispose = () => { cleanup(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('lang'); host.dispose(); };
  /** The recognizer of the current hold; the availability probe builds none. */
  return { view, recognition: () => recognitions.at(-1)!, dispose };
}

// Jini holds only for a primary pointer, which jsdom events are not unless they say so.
const pointer = { pointerId: 1, isPrimary: true, button: 0 };
const press = (mic: HTMLElement) => act(async () => { fireEvent.pointerDown(mic, pointer); });
const release = (mic: HTMLElement) => act(async () => { fireEvent.pointerUp(mic, pointer); });

it('keeps every phrase of one hold, pauses included', async () => {
  const dock = browserDock({ recognizer: true });
  try {
    const mic = await screen.findByRole('button', { name: 'Hold to talk' });
    await press(mic);
    await act(async () => { dock.recognition().say({ transcript: 'first phrase' }); });
    await act(async () => { dock.recognition().say({ transcript: 'second phrase' }); });
    await release(mic);
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'first phrase second phrase');
  } finally { dock.dispose(); }
});

it('listens in the language the document has when the hold starts', async () => {
  const dock = browserDock({ recognizer: true });
  try {
    const mic = await screen.findByRole('button', { name: 'Hold to talk' });
    for (const language of ['fr', 'de']) {
      document.documentElement.lang = language;
      await press(mic);
      expect(dock.recognition().lang).toBe(language);
      await release(mic);
    }
  } finally { dock.dispose(); }
});

it('shows the words in the draft while the hold lasts and keeps one copy after release', async () => {
  const dock = browserDock({ recognizer: true });
  try {
    const mic = await screen.findByRole('button', { name: 'Hold to talk' });
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'Keep this' } });
    await press(mic);
    await act(async () => { dock.recognition().say({ transcript: 'first phrase' }); });
    expect(box).toHaveProperty('value', 'Keep this first phrase');
    await release(mic);
    expect(box).toHaveProperty('value', 'Keep this first phrase');
  } finally { dock.dispose(); }
});

it('holding Space works again after the first time, with text already in the box', async () => {
  const dock = browserDock({ recognizer: true });
  try {
    await screen.findByRole('button', { name: 'Hold to talk' });
    const box = screen.getByRole('textbox');
    vi.useFakeTimers();
    for (const [phrase, after] of [['one', 'one'], ['two', 'one two']]) {
      // The keydown itself types one space; the hold takes it back when it engages.
      const before = (box as HTMLTextAreaElement).value;
      await act(async () => { fireEvent.keyDown(box, { key: ' ' }); fireEvent.change(box, { target: { value: before + ' ' } }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      await act(async () => { dock.recognition().say({ transcript: phrase! }); });
      await act(async () => { fireEvent.keyUp(box, { key: ' ' }); await vi.advanceTimersByTimeAsync(0); });
      expect(box).toHaveProperty('value', after);
    }
  } finally { vi.useRealTimers(); dock.dispose(); }
});

it('keeps what the person typed during a hold', async () => {
  const dock = browserDock({ recognizer: true });
  try {
    const mic = await screen.findByRole('button', { name: 'Hold to talk' });
    const box = screen.getByRole('textbox');
    await press(mic);
    await act(async () => { dock.recognition().say({ transcript: 'spoken' }); });
    fireEvent.change(box, { target: { value: 'spoken, and typed' } });
    await release(mic);
    expect((box as HTMLTextAreaElement).value.startsWith('spoken, and typed')).toBe(true);
  } finally { dock.dispose(); }
});

it('shows no mic button where the browser has no speech recognition', async () => {
  const dock = browserDock({ recognizer: false });
  try {
    await act(async () => {});
    expect(dock.view.container.querySelector('.jini-push-to-talk')).toBeNull();
  } finally { dock.dispose(); }
});

it('tells the user why the browser recognizer failed', async () => {
  const dock = browserDock({ recognizer: true });
  try {
    const mic = await screen.findByRole('button', { name: 'Hold to talk' });
    await press(mic);
    await act(async () => { dock.recognition().onerror?.({ error: 'not-allowed' }); });
    await release(mic);
    expect(mic.getAttribute('aria-label')).toBe('Microphone access was denied. Allow microphone access and try again.');
  } finally { dock.dispose(); }
});
