import { useMicButtonView, type PushToTalkMicButtonProps } from '@jini-ai/voice/react';
import { useDockChatI18n } from './dock-chrome.hooks.js';

export const useSupportedMicView: typeof useMicButtonView = input => {
  const view = useMicButtonView(input);
  return input.available ? view : null;
};

/** Jini's failure texts, which are also Studio's translation keys. */
const failureLabels = [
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
/** Every label Jini passes that Studio translates, against its translation key. */
const voiceKeys: ReadonlyMap<string, string> = new Map([
  ['Hold to talk', 'Hold to talk'],
  ['Recording — release to send', 'Recording. Release to insert text.'],
  ['Requesting microphone…', 'Requesting microphone…'],
  ['Transcribing…', 'Transcribing…'],
  ['Voice input failed', 'Voice input failed.'],
  ...failureLabels.map(label => [label, label] as const),
]);

export const useVoiceCopy: NonNullable<PushToTalkMicButtonProps['useTHook']> = () => {
  const { t } = useDockChatI18n();
  return label => {
    const key = voiceKeys.get(label);
    return key === undefined ? label : t(key);
  };
};
