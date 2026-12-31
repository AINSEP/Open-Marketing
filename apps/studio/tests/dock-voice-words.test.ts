/** @vitest-environment jsdom */
import { I18nProvider } from '@jini-ai/ui';
import { cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, expect, it } from 'vitest';
import { useVoiceCopy } from '../src/widgets/om-chat/dock-voice.hooks.js';

afterEach(cleanup);

function voiceCopy({ words }: { words: Record<string, string> }) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(I18nProvider, { initialLocale: 'fr', dictionaries: { fr: words }, children });
  return renderHook(() => useVoiceCopy(), { wrapper }).result.current;
}

it("translates Jini's reasonless failure", () => {
  expect(voiceCopy({ words: { 'Voice input failed.': 'fr: failed' } })('Voice input failed')).toBe('fr: failed');
});

it.each(['Microphone access was denied. Allow microphone access and try again.',
  'The recording could not be transcribed. Try recording again. (error ERR-0000-1111-2222-3333)'])(
  'shows the specific reason, in English until it is translated: %s', label => {
    expect(voiceCopy({ words: { 'Voice input failed.': 'fr: failed' } })(label)).toBe(label);
  });
