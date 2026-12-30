import { findComposerTextarea, useMicButtonView, type PushToTalkMicButtonProps } from '@jini-ai/voice/react';
import { useMemo, useRef } from 'react';
import type { StudioVoiceInput, VoicePreview } from '../../shared/api/index.js';
import { useDockChatI18n } from './dock-chrome.hooks.js';

/** Writes the words heard so far into the composer, and takes them out again before the final insert. */
function composerPreview(textarea: HTMLTextAreaElement): VoicePreview {
  const base = textarea.value;
  let shown = base;
  let added = '';
  const write = ({ value }: { value: string }) => {
    if (value === textarea.value) return;
    textarea.setRangeText(value, 0, textarea.value.length, 'end');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  };
  return {
    show({ text }) {
      // The person typed or sent during the hold, so the box is theirs again.
      if (textarea.value !== shown) return;
      added = text && base && !/\s$/.test(base) ? ` ${text}` : text;
      shown = base + added;
      write({ value: shown });
    },
    clear() {
      const value = textarea.value;
      // Remove the preview only from where it was put: the same words may appear elsewhere.
      if (added && value.slice(base.length, shown.length) === added) write({ value: base + value.slice(shown.length) });
      shown = textarea.value;
      added = '';
    },
  };
}

/** The host's voice source, previewing into the composer that owns the element given `anchor`. */
export function useLiveVoiceInput(input: StudioVoiceInput | undefined) {
  const anchor = useRef<HTMLSpanElement>(null);
  // Jini starts a new voice session when the source changes, so it must stay the same object.
  const source = useMemo(() => input && {
    ...input,
    createCapture: () => {
      const textarea = findComposerTextarea({ anchor: anchor.current });
      return input.createCapture(textarea ? composerPreview(textarea) : undefined);
    },
  }, [input]);
  return { anchor, source };
}

export const useSupportedMicView: typeof useMicButtonView = input => {
  const view = useMicButtonView(input);
  return input.available ? view : null;
};

export const useVoiceCopy: NonNullable<PushToTalkMicButtonProps['useTHook']> = () => {
  const { t } = useDockChatI18n();
  return label => {
    switch (label) {
      case 'Hold to talk': return t('Hold to talk');
      case 'Recording — release to send': return t('Recording. Release to insert text.');
      case 'Requesting microphone…': return t('Requesting microphone…');
      case 'Transcribing…': return t('Transcribing…');
      default: return t('Voice input failed.');
    }
  };
};
