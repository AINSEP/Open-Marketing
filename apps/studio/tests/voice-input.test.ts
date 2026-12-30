/** @vitest-environment jsdom */
import { captureEventSchema } from '@open-marketing/contracts';
import { VoiceCaptureError } from '@jini-ai/voice/browser';
import type { PushToTalkCapture } from '@jini-ai/voice';
import type { StudioVoiceInput } from '../src/shared/api/index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverVoiceInput } from '../src/composition/adapters/server-voice.js';
import { createHttpStudioApi, instrumentStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { VoiceInputError } from '../src/shared/api/index.js';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { testStudio } from './support/studio.js';

afterEach(() => vi.unstubAllGlobals());

/** Web Audio stand-ins at the browser boundary, so Jini's real capture runs. */
function stubMicrophone({ frames }: { frames: Float32Array[] }) {
  type Frame = { inputBuffer: { getChannelData(): Float32Array } };
  const processor = { connect() {}, disconnect() {}, onaudioprocess: null as ((event: Frame) => void) | null };
  const track = { stop: vi.fn() };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) } });
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16000; state = 'running'; destination = {};
    createMediaStreamSource() { return { connect() {} }; }
    createScriptProcessor() { return processor; }
    async close() {}
  });
  return { speak() { for (const frame of frames) processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => frame } }); }, track };
}

/** The real HTTP adapter and voice adapter, over a fake server. */
function server({ reply }: { reply: (required: { url: URL; body: unknown }) => { status?: number; body: unknown } }) {
  const host = testStudio();
  const fetch = vi.fn<typeof window.fetch>(async (input, init) => {
    const { status = 200, body } = reply({ url: new URL(String(input)), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(body), { status });
  });
  document.documentElement.lang = 'es';
  const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4100', fetch, runtime: host.props.runtime, observer: { observe() {} } });
  return { host, fetch, source: serverVoiceInput({ host: window, voice: api.voice! }) };
}

describe('server voice input', () => {
  it('posts the captured samples to the local server and returns its words', async () => {
    const microphone = stubMicrophone({ frames: [Float32Array.of(0.5, -0.5), Float32Array.of(0.25)] });
    let posted: { sampleRate: number; language: string; samples: string } | undefined;
    const { host, fetch, source } = server({ reply: ({ url, body }) => {
      if (url.pathname === '/api/voice/availability') return { body: { ok: true, value: { available: true } } };
      posted = body as typeof posted;
      return { body: { ok: true, value: { text: 'spoken words', elapsedMs: 5 } } };
    } });
    try {
      await expect(source.isAvailable()).resolves.toEqual({ available: true });
      expect(String(fetch.mock.calls[0]![0])).toBe('http://127.0.0.1:4100/api/voice/availability?language=es');
      const capture = source.createCapture();
      await capture.start();
      microphone.speak();
      await expect(capture.stopAndTranscribe()).resolves.toEqual({ text: 'spoken words', elapsedMs: 5 });
      expect(posted).toMatchObject({ sampleRate: 16000, language: 'es' });
      const bytes = Buffer.from(posted!.samples, 'base64');
      expect([...new Float32Array(Uint8Array.from(bytes).buffer)]).toEqual([0.5, -0.5, 0.25]);
      expect(microphone.track.stop).toHaveBeenCalled();
    } finally { host.dispose(); }
  });

  it.each([
    { status: 503, code: 'unavailable', message: 'speech_not_authorized', kind: 'speech_not_authorized' },
    { status: 429, code: 'limit_exceeded', message: 'busy', kind: 'busy' },
    { status: 403, code: 'forbidden', message: 'Request origin is not allowed', kind: 'request_failed' },
  ])('rejects a $status refusal as $kind', async ({ status, code, message, kind }) => {
    const microphone = stubMicrophone({ frames: [Float32Array.of(0.5)] });
    const { host, source } = server({ reply: () => ({ status, body: { ok: false, error: { code, message, retryable: false } } }) });
    try {
      const capture = source.createCapture();
      await capture.start();
      microphone.speak();
      await expect(capture.stopAndTranscribe()).rejects.toMatchObject({ kind });
    } finally { host.dispose(); }
  });

  it('posts nothing for an empty recording', async () => {
    stubMicrophone({ frames: [] });
    const { host, fetch, source } = server({ reply: () => ({ body: {} }) });
    try {
      const capture = source.createCapture();
      await capture.start();
      await expect(capture.stopAndTranscribe()).rejects.toMatchObject({ kind: 'empty_recording' });
      expect(fetch).not.toHaveBeenCalled();
    } finally { host.dispose(); }
  });
});

/** The source the app actually renders: wrapped once by the API instrumentation. */
function recorded({ source }: { source: StudioVoiceInput }) {
  const host = testStudio();
  const captureEvent = vi.fn(async (_required: { event: unknown }) => ({ ok: true as const, value: { status: 'recorded' as const } }));
  const { runtime } = instrumentStudioApi({ api: { ...host.props.api, captureEvent } as StudioApiPort,
    runtime: { ...host.props.runtime, voiceInput: source }, observability: createNoopObservabilityPort({}) });
  const events = () => captureEvent.mock.calls.map(([call]) => captureEventSchema.parse(call.event));
  return { host, events, voiceInput: runtime.voiceInput! };
}
const failing = (capture: Partial<PushToTalkCapture>): StudioVoiceInput => ({
  isAvailable: async () => ({ available: true }),
  createCapture: () => ({ start: async () => {}, stopAndTranscribe: async () => ({ text: 'private words', elapsedMs: 0 }), cancel: async () => {}, ...capture }),
});

describe('voice failures reach the diagnostics events', () => {
  it.each([
    { error: new DOMException('Permission denied by user', 'NotAllowedError'), kind: 'microphone_denied' },
    { error: new DOMException('Requested device not found: Studio Mic', 'NotFoundError'), kind: 'microphone_missing' },
    { error: new VoiceCaptureError('capture-unavailable'), kind: 'capture_unavailable' },
    { error: new Error('private words'), kind: 'capture_failed' },
  ])('records a $kind start failure as its word only and still rejects', async ({ error, kind }) => {
    const { host, events, voiceInput } = recorded({ source: failing({ start: async () => { throw error; } }) });
    try {
      await expect(voiceInput.createCapture().start()).rejects.toBe(error);
      expect(events()).toEqual([{ kind: 'error', name: 'studio.voice_failed', errorCode: kind, at: expect.any(Number) }]);
    } finally { host.dispose(); }
  });

  it('records a transcription failure, and nothing for words or a cancelled hold', async () => {
    const refused = new VoiceInputError({ kind: 'speech_assets_missing' });
    const good = recorded({ source: failing({}) });
    const bad = recorded({ source: failing({ stopAndTranscribe: async () => { throw refused; } }) });
    const cancelled = recorded({ source: failing({ start: async () => { throw new VoiceCaptureError('capture-cancelled'); } }) });
    try {
      await good.voiceInput.createCapture().stopAndTranscribe();
      await expect(bad.voiceInput.createCapture().stopAndTranscribe()).rejects.toBe(refused);
      await expect(cancelled.voiceInput.createCapture().start()).rejects.toThrow();
      expect(good.events()).toEqual([]);
      expect(cancelled.events()).toEqual([]);
      expect(bad.events()).toMatchObject([{ errorCode: 'speech_assets_missing' }]);
      expect(JSON.stringify(bad.events())).not.toContain('private');
    } finally { good.host.dispose(); bad.host.dispose(); cancelled.host.dispose(); }
  });

  it.each([
    { reason: 'compiler_missing', expected: ['compiler_missing'] },
    { reason: 'capture-unavailable', expected: ['capture_unavailable'] },
    { reason: 'unsupported_platform', expected: [] },
  ])('reports an unavailable recognizer ($reason) once, except off macOS', async ({ reason, expected }) => {
    const { host, events, voiceInput } = recorded({ source: { ...failing({}), isAvailable: async () => ({ available: false, reason }) } });
    try {
      await voiceInput.isAvailable();
      await voiceInput.isAvailable();
      expect(events().map(event => 'errorCode' in event && event.errorCode)).toEqual(expected);
    } finally { host.dispose(); }
  });
});

it('hands the composer preview through the failure recorder to the source', () => {
  const createCapture = vi.fn(failing({}).createCapture);
  const { host, voiceInput } = recorded({ source: { ...failing({}), createCapture } });
  const preview = { show() {}, clear() {} };
  try {
    voiceInput.createCapture(preview);
    expect(createCapture).toHaveBeenCalledWith(preview);
  } finally { host.dispose(); }
});
