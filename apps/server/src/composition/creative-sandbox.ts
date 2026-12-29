import type { CallContext, ClockPort, Outcome } from '@open-marketing/contracts';
import type { AsyncOperationRecord, CreativeRepoPort, GenerationCapabilityPort, GenerationStatus } from '@open-marketing/creative';
import { localFailure } from './local-auth.js';

export type SandboxImageRenderer = () => Promise<Outcome<Uint8Array>>;
export const sandboxImageProviderId = 'om-sandbox';

// A small, deterministic checkerboard. The sandbox renders a sample PNG, not prompt-derived art.
const previewPng = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAMAAAAO0sygAAAACVBMVEUgPFo7YoXc5e+Usjr2AAAAR0lEQVR4nGNgohAwMDFCAAMUMJLGHzUAbAB5GmH8UQOoYwB5GgdVQhoGBpCncVAlpGFgAHkaB1VCGgYGkKdxUCWkgTeAQgAA20cFp810+7MAAAAASUVORK5CYII=';

/** The local renderer completes during dispatch. Persist the terminal result on the existing
 * intent so Media projection can resume after a restart without another render or outbox.
 */
export function createSandboxGeneration(required: { repo: CreativeRepoPort; clock: ClockPort;
    quote: GenerationCapabilityPort['quote']; render?: SandboxImageRenderer }): GenerationCapabilityPort {
    const render: SandboxImageRenderer = required.render ?? (async () => ({ ok: true, value: Buffer.from(previewPng, 'base64') }));
    return {
        quote: required.quote,
        status: required.repo.get,
        // CreativeService has already persisted cancellation. There is no remote work to stop.
        cancel: required.repo.get,
        async pollDue() { return { ok: true, value: { claimed: 0, completed: 0, failed: 0, pending: 0, unknown: 0 } }; },
        async recover() { return { ok: true, value: { leasesReleased: 0, deadlineExpired: 0, unknownCrashGap: 0, resubmittable: [] } }; },
        async generate(input, options) {
            const intent = await required.repo.get(input, options);
            if (!intent.ok) return intent;
            const status = intent.value;
            if (status.state === 'cancelled') return localFailure({ code: 'cancelled', message: 'Sandbox generation cancelled' });
            if (status.reservationId === null || status.dispatchState !== 'dispatching' || status.asyncOperationId !== null)
                return localFailure({ code: 'conflict', message: 'Sandbox render requires a new reserved dispatch' });
            let rendered: Outcome<Uint8Array>;
            try { rendered = await render(); }
            catch {
                rendered = localFailure({ code: 'unavailable', message: 'Sandbox image render failed' });
            }
            const operation = terminalOperation({ context: input.context, status, rendered, now: required.clock.now({}) });
            const saved = await required.repo.save({ context: input.context, status: { ...status, operation, asyncOperationId: operation.id,
                state: rendered.ok ? 'succeeded' : 'failed' } }, options);
            if (!saved.ok) return saved;
            return { ok: true, value: { generationId: status.generationId, operationId: status.request.operationId,
                asyncOperationId: operation.id, status: rendered.ok ? 'succeeded' : 'pending' } };
        },
    };
}

function terminalOperation({ context, status, rendered, now }: {
    context: CallContext; status: GenerationStatus; rendered: Outcome<Uint8Array>; now: number;
}): AsyncOperationRecord {
    const { ownerId, workspaceId } = context.scope;
    return { schemaVersion: 1, id: status.generationId, providerId: sandboxImageProviderId, routeKey: 'sandbox-image-v1',
        ownerRef: JSON.stringify([ownerId, workspaceId, status.generationId]),
        status: rendered.ok ? 'succeeded' : 'failed', attempts: 1, maxAttempts: status.request.maxAttempts,
        deadlineAt: status.request.deadlineAt, nextPollAt: now, leaseOwner: null, leaseExpiresAt: null, state: null,
        result: rendered.ok ? { bytesBase64: Buffer.from(rendered.value).toString('base64'), providerNote: 'Sandbox preview', suggestedExt: 'png' } : null,
        error: rendered.ok ? null : { code: rendered.error.code, message: 'Sandbox image render failed' }, createdAt: now, updatedAt: now };
}
