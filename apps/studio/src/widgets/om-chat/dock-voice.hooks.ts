import { useMicButtonView, type PushToTalkMicButtonProps } from '@jini-ai/voice/react';
import { useDockChatI18n } from './dock-chrome.hooks.js';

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
      case 'Voice input failed': return t('Voice input failed.');
      // Anything else is Jini's reason for a failure. Without a translation it shows in English.
      default: return t(label);
    }
  };
};
