/** Hold-to-talk through Jini's browser PCM capture; the local server turns the recording into text. */
import type { VoiceInputSource } from '@jini-ai/voice';
import { createPcmVoiceSource } from '@jini-ai/voice/browser';
import {
  voiceAvailabilityPath, voiceAvailabilitySchema, voiceFailureKindSchema, voiceMaxSeconds, voiceTranscribePath, voiceTranscriptSchema,
} from '@open-marketing/contracts';
import type { StudioRuntime } from '../../shared/api/index.js';
import { timeoutReason, VoiceInputError } from '../../shared/api/index.js';

/** The first probe on a Mac compiles the speech helper. */
const availabilityTimeoutMs = 120_000;
/** Under Jini's 30 s wait, so a slow reply is recorded here before Jini gives up. */
const transcribeTimeoutMs = 28_000;
const chunkBytes = 0x8000;

type Effects = Pick<StudioRuntime, 'timers' | 'abort'> & { host: Window; serverUrl: string };

async function request(effects: Effects & { path: string; timeoutMs: number; init: RequestInit }): Promise<unknown> {
  const controller = effects.abort();
  const handle = effects.timers.schedule({ delayMs: effects.timeoutMs, callback: () => controller.abort(timeoutReason()) });
  try {
    // Read the host's fetch at call time: the entry point replaces it with the traced one.
    const response = await effects.host.fetch(new URL(effects.path, effects.serverUrl).href,
      { ...effects.init, signal: controller.signal, credentials: 'same-origin', redirect: 'error' });
    return await response.json() as unknown;
  } catch { throw new VoiceInputError('request_failed'); }
  finally { effects.timers.cancel({ handle }); }
}

/** A refusal carries the server's fixed failure word as its message. */
function replyValue({ reply }: { reply: unknown }): unknown {
  const { ok, value, error } = (reply ?? {}) as { ok?: unknown; value?: unknown; error?: { message?: unknown } };
  if (ok === true) return value;
  const kind = voiceFailureKindSchema.safeParse(error?.message);
  throw new VoiceInputError(kind.success ? kind.data : 'request_failed');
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

/** @example const voiceInput = serverVoiceInput({ host: window, serverUrl: location.origin, timers, abort });
 * @complexity O(n) in the recording length per transcription. */
export function serverVoiceInput(effects: Effects): VoiceInputSource {
  return createPcmVoiceSource({
    async isAvailable() {
      const query = new URLSearchParams(language(effects)).toString();
      const reply = await request({ ...effects, path: voiceAvailabilityPath + (query && '?' + query), timeoutMs: availabilityTimeoutMs, init: { method: 'GET' } });
      return voiceAvailabilitySchema.parse(replyValue({ reply }));
    },
    async transcribe({ samples, sampleRate }) {
      const recording = samples instanceof Float32Array ? samples : Float32Array.from(samples);
      if (!recording.length) throw new VoiceInputError('empty_recording');
      if (recording.length > voiceMaxSeconds * sampleRate) throw new VoiceInputError('recording_too_large');
      const reply = await request({ ...effects, path: voiceTranscribePath, timeoutMs: transcribeTimeoutMs, init: {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...language(effects), sampleRate, samples: base64({ host: effects.host, samples: recording }) }),
      } });
      return voiceTranscriptSchema.parse(replyValue({ reply }));
    },
  });
}
