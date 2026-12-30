/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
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

class FakeSpeechRecognition {
  lang = '';
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror = null;
  onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
  start = vi.fn(() => this.onstart?.());
  stop = vi.fn(() => {
    this.onresult?.({ results: [[{ transcript: 'browser transcript' }]] });
    this.onend?.();
  });
  abort = vi.fn();
}

it('starts the browser recognizer on the hold and collects the result after release', async () => {
  const { browserVoiceInput } = await import('../src/composition/adapters/browser-speech.js');
  const host = testStudio();
  const recognition = new FakeSpeechRecognition();
  vi.stubGlobal('SpeechRecognition', function Recognition() { return recognition; });
  try {
    const voiceInput = browserVoiceInput({ host: window, ...host.props.runtime });
    const capture = voiceInput?.createCapture();
    expect(recognition.start).not.toHaveBeenCalled();
    await capture?.start();
    await expect(capture?.stopAndTranscribe()).resolves.toMatchObject({ text: 'browser transcript' });
    expect(recognition.stop).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); host.dispose(); }
});

it('shows the words in the draft during the hold and keeps one copy after release', async () => {
  const { browserVoiceInput } = await import('../src/composition/adapters/browser-speech.js');
  const host = testStudio();
  const recognition = new FakeSpeechRecognition();
  vi.stubGlobal('SpeechRecognition', function Recognition() { return recognition; });
  try {
    const voiceInput = browserVoiceInput({ host: window, ...host.props.runtime });
    render(createElement(OMChatPane, { ...host.props, runtime: { ...host.props.runtime, voiceInput },
      sample: true, available: true, open: true, toggle() {} }));
    const mic = await screen.findByRole('button', { name: 'Hold to talk' });
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'Keep this' } });
    const pointer = { pointerId: 1, isPrimary: true, button: 0 };
    await act(async () => { fireEvent.pointerDown(mic, pointer); });
    await act(async () => { recognition.onresult?.({ results: [[{ transcript: 'browser' }]] }); });
    expect(box).toHaveProperty('value', 'Keep this browser');
    await act(async () => { fireEvent.pointerUp(mic, pointer); });
    expect(box).toHaveProperty('value', 'Keep this browser transcript');
  } finally { cleanup(); vi.unstubAllGlobals(); host.dispose(); }
});

it('removes only the preview when the same words are already in the draft', async () => {
  const { browserVoiceInput } = await import('../src/composition/adapters/browser-speech.js');
  const host = testStudio();
  const recognition = new FakeSpeechRecognition();
  vi.stubGlobal('SpeechRecognition', function Recognition() { return recognition; });
  try {
    const voiceInput = browserVoiceInput({ host: window, ...host.props.runtime });
    render(createElement(OMChatPane, { ...host.props, runtime: { ...host.props.runtime, voiceInput },
      sample: true, available: true, open: true, toggle() {} }));
    const mic = await screen.findByRole('button', { name: 'Hold to talk' });
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'browser. ' } });
    const pointer = { pointerId: 1, isPrimary: true, button: 0 };
    await act(async () => { fireEvent.pointerDown(mic, pointer); });
    await act(async () => { recognition.onresult?.({ results: [[{ transcript: 'browser' }]] }); });
    fireEvent.change(box, { target: { value: 'browser. browser!' } });
    await act(async () => { fireEvent.pointerUp(mic, pointer); });
    expect((box as HTMLTextAreaElement).value.startsWith('browser. !')).toBe(true);
  } finally { cleanup(); vi.unstubAllGlobals(); host.dispose(); }
});
