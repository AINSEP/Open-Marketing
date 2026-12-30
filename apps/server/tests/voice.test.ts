import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TranscriptionPort } from '@jini-ai/voice';
import { createNativeMacTranscriptionPort } from '@jini-ai/voice/macos';
import { localAccessPath, voiceAvailabilityPath, voiceTranscribePath } from '@open-marketing/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMacVoicePorts, createVoiceService, type TranscriptionPortFactory } from '../src/composition/voice.js';
import { createFixture } from './boot-fixture.js';

const fixtures: Awaited<ReturnType<typeof createFixture>>[] = [];
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.close(); });

const transcript = 'private spoken words';
function stubPort(overrides: Partial<TranscriptionPort> = {}): TranscriptionPort {
    return { isAvailable: async () => ({ available: true }), transcribe: async () => ({ text: transcript, elapsedMs: 12 }), ...overrides };
}
const tone = ({ length }: { length: number }) => Float32Array.from({ length }, (_, index) => Math.sin(index / 5) / 2);
const encode = (samples: Float32Array) => Buffer.from(samples.buffer).toString('base64');

async function boot({ ports }: { ports: TranscriptionPortFactory }) {
    const fixture = await createFixture({});
    fixtures.push(fixture);
    const started = await fixture.start({ io: { voicePorts: ports } });
    if (!started.ok) throw new Error(started.error.message);
    const landing = await fetch(started.value.studioUrl, { redirect: 'manual' });
    const cookie = landing.headers.get('set-cookie')!.split(';')[0]!;
    const origin = new URL(started.value.studioUrl).origin;
    const send = ({ body, headers = {} }: { body: object; headers?: Record<string, string> }) => fetch(origin + voiceTranscribePath,
        { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const probe = ({ query }: { query: string }) => fetch(origin + voiceAvailabilityPath + query, { headers: { cookie } });
    return { fixture, origin, cookie, send, probe };
}

describe('voice routes', () => {
    it('hands the recording to the recognizer as a mono WAV and returns its words', async () => {
        const transcribe = vi.fn<TranscriptionPort['transcribe']>(async () => ({ text: transcript, elapsedMs: 12 }));
        const ports = vi.fn(() => stubPort({ transcribe }));
        const app = await boot({ ports });
        const reply = await app.send({ body: { sampleRate: 16000, language: 'es', samples: encode(tone({ length: 1600 })) } });
        expect(reply.status).toBe(200);
        expect(await reply.json()).toEqual({ ok: true, value: { text: transcript, elapsedMs: 12 } });
        expect(ports).toHaveBeenCalledWith({ locale: 'es-ES' });
        const wav = Buffer.from(transcribe.mock.calls[0]![0].wavBuffer);
        expect([wav.toString('ascii', 0, 4), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.length]).toEqual(['RIFF', 1, 16000, 44 + 3200]);
    });

    it('applies the same origin, sign-in and JSON rules as the other routes before reading audio', async () => {
        const transcribe = vi.fn<TranscriptionPort['transcribe']>();
        const app = await boot({ ports: () => stubPort({ transcribe }) });
        const body = { sampleRate: 16000, samples: encode(tone({ length: 16 })) };
        expect((await app.send({ body, headers: { origin: 'https://foreign.test' } })).status).toBe(403);
        expect((await fetch(app.origin + localAccessPath, { method: 'POST', headers: { cookie: app.cookie, origin: app.origin, 'content-type': 'application/json' },
            body: JSON.stringify({ localAccess: 'locked' }) })).status).toBe(200);
        expect((await app.send({ body, headers: { cookie: 'none=1' } })).status).toBe(401);
        expect((await app.send({ body, headers: { 'content-type': 'text/plain' } })).status).toBe(415);
        expect((await fetch(app.origin + voiceAvailabilityPath)).status).toBe(401);
        expect(transcribe).not.toHaveBeenCalled();
    });

    it.each([
        { name: 'not base64', body: { sampleRate: 16000, samples: '***' }, status: 400 },
        { name: 'a partial sample', body: { sampleRate: 16000, samples: Buffer.alloc(3).toString('base64') }, status: 400 },
        { name: 'a non-finite sample', body: { sampleRate: 16000, samples: encode(Float32Array.of(Number.NaN)) }, status: 400 },
        { name: 'an unusable rate', body: { sampleRate: 1000, samples: encode(tone({ length: 16 })) }, status: 400 },
        { name: 'more than 65 seconds', body: { sampleRate: 8000, samples: encode(new Float32Array(8000 * 66)) }, status: 413 },
        { name: 'a body over the route limit', body: { sampleRate: 16000, samples: 'A'.repeat(34_000_000) }, status: 413 },
    ])('refuses $name without recognizing anything', async ({ body, status }) => {
        const transcribe = vi.fn<TranscriptionPort['transcribe']>();
        const app = await boot({ ports: () => stubPort({ transcribe }) });
        expect((await app.send({ body })).status).toBe(status);
        expect(transcribe).not.toHaveBeenCalled();
    });

    it('accepts a full minute of 48 kHz audio, beyond the ordinary JSON limit', async () => {
        const app = await boot({ ports: () => stubPort() });
        expect((await app.send({ body: { sampleRate: 48000, samples: encode(new Float32Array(48000 * 60)) } })).status).toBe(200);
    });

    it('answers with a fixed word when recognition fails, never the recognizer prose', async () => {
        const app = await boot({ ports: () => stubPort({ transcribe: async () => { throw new Error('/private/tmp/om-voice-secret.wav exploded'); } }) });
        const reply = await app.send({ body: { sampleRate: 16000, samples: encode(tone({ length: 16 })) } });
        expect(reply.status).toBe(503);
        expect(await reply.json()).toEqual({ ok: false, error: { code: 'unavailable', message: 'transcription_failed', retryable: false, incidentId: expect.any(String) } });
    });
});

describe('availability', () => {
    it.each([
        { reason: undefined, expected: { available: true } },
        { reason: 'speech-recognition-not-authorized:not-determined', expected: { available: true } },
        { reason: 'speech-recognition-not-authorized:denied', expected: { available: false, reason: 'speech_not_authorized' } },
        { reason: 'on-device-recognition-unavailable', expected: { available: false, reason: 'speech_assets_missing' } },
        { reason: 'no-recognizer-for-locale', expected: { available: false, reason: 'speech_assets_missing' } },
        { reason: 'compiler_missing', expected: { available: false, reason: 'compiler_missing' } },
    ])('maps $reason', async ({ reason, expected }) => {
        const app = await boot({ ports: () => stubPort({ isAvailable: async () => ({ available: reason === undefined, reason }) }) });
        expect(await (await app.probe({ query: '?language=en' })).json()).toEqual({ ok: true, value: expected });
    });

    it('is unavailable off macOS, without compiling or starting anything', async () => {
        const service = createVoiceService({ ports: createMacVoicePorts({ stateRoot: '/nowhere', platform: 'linux' }) });
        expect(await service.availability({})).toEqual({ available: false, reason: 'unsupported_platform' });
        expect(await service.transcribe({ samples: tone({ length: 8 }), sampleRate: 16000 })).toEqual({ ok: false, kind: 'unsupported_platform' });
    });

    // Not on a Mac: the real Jini port, with a PATH that holds no swiftc (Linux CI images ship one).
    it.skipIf(process.platform === 'darwin')('reports a missing swiftc through the real port', async () => {
        const stateRoot = await mkdtemp(join(tmpdir(), 'om-voice-'));
        vi.stubEnv('PATH', stateRoot);
        try {
            const service = createVoiceService({ ports: createMacVoicePorts({ stateRoot, platform: 'darwin' }) });
            expect(await service.availability({})).toEqual({ available: false, reason: 'compiler_missing' });
            expect(await service.transcribe({ samples: tone({ length: 8 }), sampleRate: 16000 })).toEqual({ ok: false, kind: 'compiler_missing' });
        } finally {
            vi.unstubAllEnvs();
            await rm(stateRoot, { recursive: true, force: true });
        }
    });

    /** Jini's real macOS port with only the files and process calls replaced. */
    function macService({ run }: { run: (required: { file: string }) => { stdout: string } }) {
        const stateRoot = '/om-state';
        const calls: string[][] = [];
        const service = createVoiceService({ ports: ({ locale }) => createNativeMacTranscriptionPort(
            { binaryPath: join(stateRoot, 'voice', 'speech-helper'), tempFilePrefix: 'om-voice-', messages: {
                compilerMissing: 'compiler_missing', compilerFailed: () => 'compiler_failed', invalidOutput: () => 'transcription_failed',
                cannotTranscribe: ({ reason }) => reason, recognitionFailed: ({ reason }) => reason } },
            { locale, fs: { existsSync: () => false, mkdirSync: () => undefined, writeFileSync: () => undefined, rmSync: () => undefined },
                execFileAsync: async ({ file, args }) => {
                    calls.push([file, ...args]);
                    return run({ file });
                } }) });
        return { service, calls };
    }

    it('keeps the compiled helper under the app state folder', async () => {
        const { service, calls } = macService({ run: ({ file }) => ({ stdout: file === 'swiftc' ? '' : '{"available":true,"reason":null}' }) });
        expect(await service.availability({})).toEqual({ available: true });
        expect(calls[0]!.at(-1)).toMatch(/^\/om-state\/voice\/[0-9a-f]{64}\/speech-helper$/);
    });
});
