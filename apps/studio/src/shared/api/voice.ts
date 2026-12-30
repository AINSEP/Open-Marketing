/** Hold-to-talk failures: one fixed word each, so records never hold audio or transcript text. */
import type { PushToTalkCapture } from '@jini-ai/voice';
import { voiceFailureKindSchema, type VoiceFailureKind } from '@open-marketing/contracts';
import type { StudioVoiceInput, VoicePreview } from './types.js';

export class VoiceInputError extends Error {
  readonly kind: VoiceFailureKind;
  constructor({ kind }: { kind: VoiceFailureKind }) {
    super(kind);
    this.name = 'VoiceInputError';
    this.kind = kind;
  }
}

/** Browser error names and Jini capture codes OM records under its own word. */
const known: Readonly<Record<string, VoiceFailureKind | null>> = {
  NotAllowedError: 'microphone_denied', 'microphone-access-denied': 'microphone_denied', NotFoundError: 'microphone_missing',
  'capture-unavailable': 'capture_unavailable', 'empty-recording': 'empty_recording', 'recording-too-large': 'recording_too_large',
  // The person let go before the microphone opened, or closed the chat. Nothing failed.
  'capture-cancelled': null,
};

function classify({ error, fallback }: { error: unknown; fallback: VoiceFailureKind }): VoiceFailureKind | null {
  if (error instanceof VoiceInputError) return error.kind;
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  const word = [code, name].find(value => typeof value === 'string' && value in known);
  return typeof word === 'string' ? known[word]! : fallback;
}

type Report = (required: { kind: VoiceFailureKind }) => void;

async function observed<T>({ run, fallback, report }: { run: () => Promise<T>; fallback: VoiceFailureKind; report: Report }): Promise<T> {
  try { return await run(); }
  catch (error) {
    const kind = classify({ error, fallback });
    if (kind) report({ kind });
    throw error;
  }
}

function observedCapture({ capture, report }: { capture: PushToTalkCapture; report: Report }): PushToTalkCapture {
  return {
    start: options => observed({ run: () => capture.start(options), fallback: 'capture_failed', report }),
    stopAndTranscribe: () => observed({ run: () => capture.stopAndTranscribe(), fallback: 'transcription_failed', report }),
    cancel: () => capture.cancel(),
  };
}

/** Report every capture and transcription failure of one voice source. A recognizer that cannot run is
 * reported once, except on a computer that is not a Mac, where that is simply how it is.
 * Jini still receives each result and rejection unchanged.
 * @complexity O(1) per call. */
export function observeVoiceInput({ source, report }: { source: StudioVoiceInput; report: Report }): StudioVoiceInput {
  let toldUnavailable = false;
  function unavailable({ reason }: { reason?: string }): void {
    const parsed = voiceFailureKindSchema.safeParse(reason === 'capture-unavailable' ? 'capture_unavailable' : reason);
    if (toldUnavailable || !parsed.success || parsed.data === 'unsupported_platform') return;
    toldUnavailable = true;
    report({ kind: parsed.data });
  }
  return {
    async isAvailable() {
      const result = await observed({ run: () => source.isAvailable(), fallback: 'request_failed', report });
      if (!result.available) unavailable(result);
      return result;
    },
    createCapture: (preview?: VoicePreview) => observedCapture({ capture: source.createCapture(preview), report }),
  };
}
