import type { PushToTalkCapture, TranscriptionResult } from '@jini-ai/voice';
import type { StudioRuntime, StudioVoiceInput, VoicePreview } from '../../shared/api/index.js';

interface SpeechRecognitionPort {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionConstructor = new () => SpeechRecognitionPort;
type SpeechWindow = Window & { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
type CaptureEffects = Pick<StudioRuntime, 'clock' | 'timers'>;

export function browserVoiceInput({ host, clock, timers }: CaptureEffects & { host: SpeechWindow }): StudioVoiceInput | undefined {
  const Recognition = host.SpeechRecognition ?? host.webkitSpeechRecognition;
  if (typeof Recognition !== 'function') return undefined;
  return {
    async isAvailable() { return { available: true }; },
    createCapture: (preview?: VoicePreview) => recognitionCapture({ recognition: new Recognition(), clock, timers, language: host.document.documentElement.lang, preview }),
  };
}

function recognitionCapture({ recognition, clock, timers, language, preview }: CaptureEffects & {
  recognition: SpeechRecognitionPort; language: string; preview: VoicePreview | undefined;
}): PushToTalkCapture {
  const ready = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<TranscriptionResult>();
  // Recognition can fail before release, when Jini has yet to await the transcript.
  void finished.promise.catch(() => { /* The capture still returns the original rejection to Jini when it awaits the transcript. */ });
  void ready.promise.catch(() => { /* The start caller still receives the original rejection through ready. */ });
  let startedAt = 0;
  let transcript = '';
  let deadline: unknown;
  recognition.lang = language;
  // Without this Chrome ends the session at the first pause and the rest of a held sentence is lost.
  recognition.continuous = true;
  // Words show in the box while the person is still speaking.
  recognition.interimResults = true;

  function detach() {
    if (deadline !== undefined) timers.cancel({ handle: deadline });
    recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null;
  }

  function cancel() {
    detach();
    preview?.clear();
    ready.reject(new DOMException('Voice input cancelled', 'AbortError'));
    finished.resolve({ text: '', elapsedMs: 0 });
    recognition.abort();
  }

  recognition.onresult = ({ results }) => {
    const bounded = Array.from({ length: Math.min(results.length, 64) }, (_, index) => results[index]?.[0]?.transcript.slice(0, 8192) ?? '');
    transcript = bounded.join(' ').replace(/\s+/g, ' ').trim().slice(0, 8192);
    preview?.show({ text: transcript });
  };
  recognition.onerror = ({ error }) => {
    if (error === 'no-speech') return;
    detach();
    const failure = new DOMException('Speech recognition failed', error === 'not-allowed' ? 'NotAllowedError' : 'OperationError');
    ready.reject(failure);
    finished.reject(failure);
  };
  recognition.onend = () => {
    detach();
    ready.reject(new DOMException('Speech recognition ended', 'AbortError'));
    // The composer inserts the final transcript itself, so the preview leaves first. On an error the words stay.
    preview?.clear();
    finished.resolve({ text: transcript, elapsedMs: Math.max(0, clock.now({}) - startedAt) });
  };

  return {
    async start(options) {
      startedAt = clock.now({});
      recognition.onstart = () => {
        timers.cancel({ handle: deadline });
        deadline = timers.schedule({ delayMs: 60_000, callback: options?.onDurationLimit ?? cancel });
        ready.resolve();
      };
      deadline = timers.schedule({ delayMs: 15_000, callback: cancel });
      try { recognition.start(); }
      catch (error) { detach(); throw error; }
      return ready.promise;
    },
    async stopAndTranscribe() {
      if (recognition.onend) {
        timers.cancel({ handle: deadline });
        deadline = timers.schedule({ delayMs: 10_000, callback: cancel });
        recognition.stop();
      }
      return finished.promise;
    },
    async cancel() { if (recognition.onend) cancel(); },
  };
}
