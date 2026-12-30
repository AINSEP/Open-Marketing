/** @vitest-environment jsdom */
import { I18nProvider } from '@jini-ai/ui';
import { cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, expect, it } from 'vitest';
import { useVoiceCopy } from '../src/widgets/om-chat/dock-voice.hooks.js';

afterEach(cleanup);

/** Every error text Jini's mic button can pass to its translator. */
const failures = [
  'Speech recognition is not available for this language.',
  'This browser cannot guarantee on-device speech recognition.',
  'This microphone session has already started. Start a new recording.',
  'This microphone recording has already stopped. Start a new recording.',
  'The microphone recording was cancelled and discarded.',
  'This browser does not support microphone recording.',
  'No audio was captured. Hold the microphone button while speaking.',
  'Use positive whole-number recording limits within the browser timer range.',
  'Microphone access was denied. Allow microphone access and try again.',
  'The browser blocked the selected speech recognition service.',
  'The browser could not record from this microphone. Check microphone access and try again.',
  'The microphone recording is too large. Try a shorter recording.',
  'The browser did not identify the recording format. Try a different browser.',
  'No microphone was found. Connect a microphone and try again.',
  'Could not open the microphone. Check your microphone settings and try again.',
  'Transcription timed out. Try again.',
  'The recording could not be transcribed. Try recording again.',
];

function voiceCopy({ words }: { words: Record<string, string> }) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(I18nProvider, { initialLocale: 'fr', dictionaries: { fr: words }, children });
  return renderHook(() => useVoiceCopy(), { wrapper }).result.current;
}

it('translates each failure Jini reports', () => {
  const copy = voiceCopy({ words: Object.fromEntries(failures.map(label => [label, `fr: ${label}`])) });
  expect(failures.map(copy)).toEqual(failures.map(label => `fr: ${label}`));
});

it("translates Jini's reasonless failure", () => {
  expect(voiceCopy({ words: { 'Voice input failed.': 'fr: failed' } })('Voice input failed')).toBe('fr: failed');
});

it.each(['A reason Jini adds later.', 'The recording could not be transcribed. Try recording again. (error ERR-0000-1111-2222-3333)'])(
  'shows an unknown label as it is: %s', label => {
    expect(voiceCopy({ words: { 'Voice input failed.': 'fr: failed' } })(label)).toBe(label);
  });
