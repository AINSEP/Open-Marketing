/** Hold-to-talk wire data between Studio and its local server. Audio is transcribed on this computer. */
import { z } from 'zod';

export const voiceAvailabilityPath = '/api/voice/availability';
export const voiceTranscribePath = '/api/voice/transcribe';

/** Longest clip accepted. Jini's capture stops at 60 s; the margin covers frames buffered as it stops. */
export const voiceMaxSeconds = 65;
export const voiceMinSampleRate = 8000;
export const voiceMaxSampleRate = 96_000;
const sampleBytes = Float32Array.BYTES_PER_ELEMENT;
export const voiceMaxSamplesBase64 = 4 * Math.ceil(voiceMaxSeconds * voiceMaxSampleRate * sampleBytes / 3);
/** Request-body limit of the transcribe route: the largest clip plus its short JSON envelope. */
export const voiceMaxBodyBytes = voiceMaxSamplesBase64 + 1024;

/** Every way voice input can fail. Fixed words only: never audio, transcript text or device names. */
export const voiceFailureKindSchema = z.enum([
    'microphone_denied', 'microphone_missing', 'capture_unavailable', 'capture_failed', 'empty_recording',
    'unsupported_platform', 'compiler_missing', 'compiler_failed', 'speech_not_authorized', 'speech_assets_missing',
    'recording_invalid', 'recording_too_large', 'busy', 'transcription_failed', 'request_failed',
]);
export type VoiceFailureKind = z.infer<typeof voiceFailureKindSchema>;

/** A UI language tag such as `en` or `pt-BR`. */
const language = z.string().regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/);
export const voiceAvailabilityQuerySchema = z.strictObject({ language: language.optional() });
export const voiceAvailabilitySchema = z.strictObject({ available: z.boolean(), reason: voiceFailureKindSchema.optional() });
export type VoiceAvailability = z.infer<typeof voiceAvailabilitySchema>;

export const voiceTranscribeSchema = z.strictObject({
    language: language.optional(),
    sampleRate: z.number().int().min(voiceMinSampleRate).max(voiceMaxSampleRate),
    /** Base64 of mono little-endian Float32 samples. */
    samples: z.string().min(1),
});
export const voiceTranscriptSchema = z.strictObject({ text: z.string().max(8192), elapsedMs: z.number().nonnegative() });
export type VoiceTranscript = z.infer<typeof voiceTranscriptSchema>;
