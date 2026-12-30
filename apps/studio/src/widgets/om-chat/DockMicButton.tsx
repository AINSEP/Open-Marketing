import { PushToTalkMicButton, type PushToTalkMicButtonProps } from '@jini-ai/voice/react';
import { useDockHostProps } from './dock-host.hooks.js';
import { useLiveVoiceInput, useSupportedMicView, useVoiceCopy } from './dock-voice.hooks.js';
import '@jini-ai/voice/react/styles.css';

export function StudioMicButton({ onTranscript }: Pick<PushToTalkMicButtonProps, 'onTranscript'>) {
  const { runtime, open, available } = useDockHostProps();
  const { anchor, source } = useLiveVoiceInput(runtime.voiceInput);
  return open && available && source ? <span ref={anchor} style={{ display: 'contents' }}><PushToTalkMicButton source={source}
    onTranscript={onTranscript} useTHook={useVoiceCopy} useMicButtonViewHook={useSupportedMicView} /></span> : null;
}
