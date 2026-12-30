/** Hold-to-talk through Jini's browser PCM capture; the local server turns the recording into text. */
import type { VoiceInputSource } from '@jini-ai/voice';
import { createPcmVoiceSource } from '@jini-ai/voice/browser';
import { voiceFailureKindSchema, voiceMaxSeconds, type Outcome } from '@open-marketing/contracts';
import type { StudioApiPort } from '../../shared/api/index.js';
import { VoiceInputError } from '../../shared/api/index.js';

const chunkBytes = 0x8000;

/** A refusal carries the server's fixed failure word at the start of its message. */
function replyValue<T>({ reply }: { reply: Outcome<T> }): T {
  if (reply.ok) return reply.value;
  const kind = voiceFailureKindSchema.safeParse(reply.error.message.split(' ')[0]);
  throw new VoiceInputError({ kind: kind.success ? kind.data : 'request_failed' });
}

function base64({ host, samples }: { host: Window; samples: Float32Array }): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  for (let at = 0; at < bytes.length; at += chunkBytes) binary += String.fromCharCode(...bytes.subarray(at, at + chunkBytes));
  return host.btoa(binary);
}

function language({ host }: { host: Window }): { language?: string } {
  const tag = host.document.documentElement.lang;
  return tag ? { language: tag } : {};
}

/** @example const voiceInput = serverVoiceInput({ host: window, voice: api.voice });
 * @complexity O(n) in the recording length per transcription. */
export function serverVoiceInput({ host, voice }: { host: Window; voice: NonNullable<StudioApiPort['voice']> }): VoiceInputSource {
  return createPcmVoiceSource({
    async isAvailable() { return replyValue({ reply: await voice.availability(language({ host })) }); },
    async transcribe({ samples, sampleRate }) {
      const recording = samples instanceof Float32Array ? samples : Float32Array.from(samples);
      if (!recording.length) throw new VoiceInputError({ kind: 'empty_recording' });
      if (recording.length > voiceMaxSeconds * sampleRate) throw new VoiceInputError({ kind: 'recording_too_large' });
      return replyValue({ reply: await voice.transcribe({ ...language({ host }), sampleRate, samples: base64({ host, samples: recording }) }) });
    },
  });
}
