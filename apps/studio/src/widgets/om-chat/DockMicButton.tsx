import { PushToTalkMicButton, type PushToTalkMicButtonProps } from '@jini-ai/voice/react';
import { useDockHostProps } from './dock-host.hooks.js';
import { useSupportedMicView, useVoiceCopy } from './dock-voice.hooks.js';
import '@jini-ai/voice/react/styles.css';

export function StudioMicButton({ onTranscript }: Pick<PushToTalkMicButtonProps, 'onTranscript'>) {
  const { runtime, open, available } = useDockHostProps();
  return open && available && runtime.voiceInput ? <PushToTalkMicButton source={runtime.voiceInput}
    onTranscript={onTranscript} useTHook={useVoiceCopy} useMicButtonViewHook={useSupportedMicView} /> : null;
}
