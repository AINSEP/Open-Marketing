/** Owner hold-to-talk routes. Local-origin and sign-in checks run before this module. */
import {
    voiceAvailabilityPath, voiceAvailabilityQuerySchema, voiceAvailabilitySchema, voiceMaxSamplesBase64,
    voiceTranscribePath, voiceTranscribeSchema,
} from '@open-marketing/contracts';
import type { AppError, VoiceFailureKind } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import type { VoiceService } from '../composition/voice.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { matchesRoute } from './route-match.js';

type Input = { request: HttpRequest; voice?: VoiceService };
const noStore = { 'cache-control': 'no-store' };

/** The reply's message is the fixed failure word Studio records. */
function refusal({ kind }: { kind: VoiceFailureKind }): HttpResponse {
    const known: Partial<Record<VoiceFailureKind, [number, AppError['code']]>> = {
        recording_invalid: [400, 'invalid_input'], recording_too_large: [413, 'limit_exceeded'], busy: [429, 'limit_exceeded'],
    };
    const [status, code] = known[kind] ?? [503, 'unavailable'];
    return { status, headers: noStore, body: localFailure({ code, message: kind }) };
}

async function availability({ request, voice }: Required<Input>): Promise<HttpResponse> {
    const query = voiceAvailabilityQuerySchema.safeParse(request.query ?? {});
    if (!query.success) return refusal({ kind: 'recording_invalid' });
    const value = voiceAvailabilitySchema.parse(await voice.availability(query.data));
    return { status: 200, headers: noStore, body: { ok: true, value } };
}

/** Decode to whole finite samples, or nothing. */
function decodeSamples({ encoded }: { encoded: string }): Float32Array | undefined {
    if (encoded.length > voiceMaxSamplesBase64) return undefined;
    const bytes = Buffer.from(encoded, 'base64');
    if (!bytes.length || bytes.length % Float32Array.BYTES_PER_ELEMENT || bytes.toString('base64') !== encoded) return undefined;
    // A copy: a pooled Buffer need not start on a four-byte boundary.
    const samples = new Float32Array(Uint8Array.from(bytes).buffer);
    return samples.every(Number.isFinite) ? samples : undefined;
}

async function transcribe({ request, voice }: Required<Input>): Promise<HttpResponse> {
    const body = request.readBody ? await request.readBody({}) : { ok: true as const, value: request.body };
    if (!body.ok) return refusal({ kind: body.error.code === 'limit_exceeded' ? 'recording_too_large' : 'recording_invalid' });
    const parsed = voiceTranscribeSchema.safeParse(body.value);
    const samples = parsed.success ? decodeSamples({ encoded: parsed.data.samples }) : undefined;
    if (!parsed.success || !samples) return refusal({ kind: 'recording_invalid' });
    const result = await voice.transcribe({ language: parsed.data.language, sampleRate: parsed.data.sampleRate, samples });
    return result.ok ? { status: 200, headers: noStore, body: { ok: true, value: result.value } } : refusal({ kind: result.kind });
}

export function handleVoiceRequest({ request, voice }: Input): Promise<HttpResponse> | HttpResponse {
    if (!voice) return refusal({ kind: 'transcription_failed' });
    if (matchesRoute({ request, route: 'GET ' + voiceAvailabilityPath })) return availability({ request, voice });
    if (matchesRoute({ request, route: 'POST ' + voiceTranscribePath })) return transcribe({ request, voice });
    return { status: 404, body: localFailure({ code: 'invalid_input', message: 'Unknown voice route' }) };
}
