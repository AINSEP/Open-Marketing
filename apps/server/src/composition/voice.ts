/** On-device speech recognition for hold-to-talk, over Jini's macOS port. Nothing runs until first use. */
import { join } from 'node:path';
import type { TranscriptionPort } from '@jini-ai/voice';
import { buildDefaultTranscriptionPort, type MacSpeechHost } from '@jini-ai/voice/macos';
import { encodeMonoWav } from '@jini-ai/voice/desktop';
import { voiceFailureKindSchema, voiceMaxSeconds, voiceTranscriptSchema } from '@open-marketing/contracts';
import type { VoiceAvailability, VoiceFailureKind, VoiceTranscript } from '@open-marketing/contracts';

/** One recognizer per speech locale. */
export type TranscriptionPortFactory = (required: { locale: string }) => TranscriptionPort;

export type VoiceRecognition = { ok: true; value: VoiceTranscript } | { ok: false; kind: VoiceFailureKind };
export interface VoiceService {
    availability(required: { language?: string }): Promise<VoiceAvailability>;
    transcribe(required: { language?: string; samples: Float32Array; sampleRate: number }): Promise<VoiceRecognition>;
}

/** Each running recognition holds a whole recording and a helper process. */
const maxRunning = 2;
const maxLocales = 32;
/** The helper says this for a recording without words. That is an empty transcript, not a failure. */
const silence = /no speech detected/i;

/** The helper's reason text becomes one fixed word; its prose never leaves the server. */
function failureKind({ reason }: { reason: string }): VoiceFailureKind {
    const known = voiceFailureKindSchema.safeParse(reason);
    if (known.success) return known.data;
    if (reason.startsWith('speech-recognition-not-authorized')) return 'speech_not_authorized';
    if (reason === 'on-device-recognition-unavailable' || reason === 'no-recognizer-for-locale') return 'speech_assets_missing';
    return 'transcription_failed';
}

const fixed = ({ kind }: { kind: VoiceFailureKind }) => (): string => kind;
/** Jini takes the error wording from its host. OM's wording is the fixed failure word. */
function speechHost({ stateRoot }: { stateRoot: string }): MacSpeechHost {
    return {
        transcriptionMessages: { unsupportedPlatform: fixed({ kind: 'unsupported_platform' }), unavailable: ({ reason }) => reason },
        mac: {
            // Jini adds a folder named by the helper source hash, so this grows by one small binary per changed helper.
            binaryPath: join(stateRoot, 'voice', 'speech-helper'), tempFilePrefix: 'om-voice-',
            messages: {
                compilerMissing: 'compiler_missing',
                // Without the Command Line Tools, /usr/bin/swiftc is a stub that fails instead of being absent.
                compilerFailed: ({ stderr }) => /xcode-select|developer tools/i.test(stderr) ? 'compiler_missing' : 'compiler_failed',
                invalidOutput: fixed({ kind: 'transcription_failed' }),
                cannotTranscribe: ({ reason }) => reason,
                recognitionFailed: ({ reason }) => silence.test(reason) ? 'no_speech' : reason,
            },
        },
    };
}

/** @example const port = createMacVoicePorts({ stateRoot, platform: process.platform })({ locale: 'en-US' }); */
export function createMacVoicePorts({ stateRoot, platform }: { stateRoot: string; platform: string }): TranscriptionPortFactory {
    return ({ locale }) => buildDefaultTranscriptionPort({ platform, host: speechHost({ stateRoot }) }, { locale });
}

/** A bare language gets its usual region (`es` → `es-ES`); Apple's recognizers are regional. */
function speechLocale({ language }: { language?: string }): string {
    try {
        const { language: base, region } = new Intl.Locale(language ?? 'en').maximize();
        return region ? `${base}-${region}` : base;
    } catch { return 'en-US'; }
}

export function createVoiceService({ ports }: { ports: TranscriptionPortFactory }): VoiceService {
    const byLocale = new Map<string, TranscriptionPort>();
    let running = 0;
    function portFor({ language }: { language?: string }): TranscriptionPort {
        const locale = speechLocale({ language });
        const port = byLocale.get(locale) ?? ports({ locale });
        if (byLocale.size < maxLocales) byLocale.set(locale, port);
        return port;
    }
    async function recognize({ port, wavBuffer }: { port: TranscriptionPort; wavBuffer: Uint8Array }): Promise<VoiceRecognition> {
        try {
            const result = await port.transcribe({ wavBuffer });
            const value = voiceTranscriptSchema.parse({ text: result.text.slice(0, 8192), elapsedMs: result.elapsedMs });
            return { ok: true, value };
        } catch (error) {
            const reason = error instanceof Error ? error.message : '';
            if (reason === 'no_speech') return { ok: true, value: { text: '', elapsedMs: 0 } };
            return { ok: false, kind: failureKind({ reason }) };
        }
    }
    return {
        async availability({ language }) {
            try {
                const { available, reason } = await portFor({ language }).isAvailable();
                // macOS asks for speech permission on the first recording, so "not asked yet" must offer the mic.
                if (available || reason === 'speech-recognition-not-authorized:not-determined') return { available: true };
                return { available: false, reason: failureKind({ reason: reason ?? '' }) };
            } catch { return { available: false, reason: 'transcription_failed' }; }
        },
        async transcribe({ language, samples, sampleRate }) {
            if (samples.length > voiceMaxSeconds * sampleRate) return { ok: false, kind: 'recording_too_large' };
            if (running >= maxRunning) return { ok: false, kind: 'busy' };
            running++;
            try { return await recognize({ port: portFor({ language }), wavBuffer: encodeMonoWav({ samples, sampleRate }) }); }
            finally { running--; }
        },
    };
}
