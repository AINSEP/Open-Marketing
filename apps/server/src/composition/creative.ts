/** Sandbox generation with durable creative intent and canonical, guarded media imports. */
import { createHash } from 'node:crypto';
import { generationCostQuoteSchema } from '@open-marketing/contracts';
import type { CallContext, CallOptions, ClockPort, GenerationCostQuote, IdPort, ObserverPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { createCreativeService, createSqlCreativeRepo, createTransactionalCreativeJob, digestGenerationRequest } from '@open-marketing/creative';
import type { CreativeAssetPort, GenerationRequest, GenerationProvenance, GenerationStatus, CreativeSpendPort } from '@open-marketing/creative';
import type { Asset, AssetProvenance, MediaLibrary } from '@open-marketing/media-library';
import { createSafetyService, createMemoryAccountDispatchLock, digestArguments } from '@open-marketing/safety';
import type { EffectRequest, SafetyRepoPort, ConfirmationExchangePort, VerifiedEffectResolverPort } from '@open-marketing/safety';
import type { AuditService } from '@open-marketing/audit';
import { createSqlJobRepo } from '@open-marketing/jobs';
import { creativeToolInputSchema } from '../om-tool-types.js';
import type { CreativeToolBinding, CreativeToolInput } from '../om-tool-types.js';
import { catalogAuditPort } from './catalog.js';
import { formRetryPolicy } from './forms.js';
import { localFailure } from './local-auth.js';
import { createSandboxGeneration, sandboxImageProviderId, type SandboxImageRenderer } from './creative-sandbox.js';

const fixtureDigest = createHash('sha256').update('om.sandbox.generation.v1').digest('hex');
/** Preserve caller deadlines so repeated preparation has identical quote/configuration evidence. */
function requestFor(required: { input: CreativeToolInput; operationId: string; approvalId?: string }): Outcome<GenerationRequest> {
    const request = { ...required.input, operationId: required.operationId, capabilityId: 'sandbox-generation', configurationDigest: fixtureDigest,
        seed: null, maxAttempts: 1, parameters: {}, vendorTermsDigest: null, ...(required.approvalId ? { approvalId: required.approvalId } : {}) };
    const digest = digestGenerationRequest({ request });
    return digest.ok ? { ok: true, value: { ...request, argumentsDigest: digest.value } } : digest;
}
/** Server-owned zero USD quote in contract field order, including nested money values.
 * Safety parses this shape before checking exact provenance. @complexity O(1), no I/O. */
function fixtureQuote(required: { argumentsDigest: string; deadlineAt: number; operationId: string }): GenerationCostQuote {
    return generationCostQuoteSchema.parse({ quoteId: 'sandbox:' + required.operationId, pluginId: 'om-sandbox', pluginDigest: fixtureDigest,
        modelConfigurationDigest: fixtureDigest, argumentsDigest: required.argumentsDigest, estimated: { currency: 'USD', minorUnits: 0 },
        upperBound: { currency: 'USD', minorUnits: 0 }, pricingEvidenceId: 'sandbox-zero-cost-v1', expiresAt: required.deadlineAt, status: 'known' });
}
/** Bind the exact tool envelope to the same reviewed generation inputs and fixture quote.
 * @complexity O(input bytes) bounded digest, no I/O. */
function effectFor(required: { input: CreativeToolInput; operationId: string }): Outcome<EffectRequest> {
    const args = { tool: 'om_creative_generate', input: required.input };
    const digest = digestArguments({ arguments: args });
    if (!digest.ok) return digest;
    return { ok: true, value: { arguments: args, pluginDigest: fixtureDigest, schemaFingerprint: fixtureDigest, operationScope: 'om_creative_generate',
        envelope: { operationId: required.operationId, connectionId: 'sandbox-generation', accountId: null, effects: ['generation'], argumentsDigest: digest.value, moneyExposure: null, requiredLimit: null },
        generation: { request: { operationId: required.operationId, connectionId: 'sandbox-generation', argumentsDigest: digest.value, configurationDigest: fixtureDigest },
            quote: fixtureQuote({ argumentsDigest: digest.value, deadlineAt: required.input.deadlineAt, operationId: required.operationId }) } } };
}
/** Fixed generation-only resolver binds the request deadline and checks expiry against the
 * injected clock on assessment/dispatch. Expiry and provenance failures return typed errors.
 * @complexity O(n) bounded effect bytes/space; no I/O beyond the injected clock. */
function fixtureResolver(required: { clock: ClockPort }): VerifiedEffectResolverPort {
    return { async resolve({ request }) {
        const input = creativeToolInputSchema.safeParse(request.arguments.input);
        if (!input.success || request.arguments.tool !== 'om_creative_generate') return localFailure({ code: 'forbidden', message: 'Unknown sandbox effect' });
        const expected = effectFor({ input: input.data, operationId: request.envelope.operationId });
        if (!expected.ok) return expected;
        const actualDigest = digestArguments({ arguments: request });
        const expectedDigest = digestArguments({ arguments: expected.value });
        if (!actualDigest.ok || !expectedDigest.ok || actualDigest.value !== expectedDigest.value) return localFailure({ code: 'forbidden', message: 'Sandbox effect differs from verified binding' });
        return { ok: true, value: expected.value.envelope };
    }, async verifyGenerationQuote({ request, quote }) {
        const now = required.clock.now({});
        const { expiresAt, ...priceEvidence } = quote;
        if (expiresAt <= now) return localFailure({ code: 'expired', message: 'Sandbox pricing evidence expired' });
        // resolve() binds the exact request deadline; assessment has only the frozen request key.
        const { expiresAt: _expiryThreshold, ...expectedEvidence } = fixtureQuote({ argumentsDigest: request.argumentsDigest, deadlineAt: now, operationId: request.operationId });
        if (request.connectionId !== 'sandbox-generation' || request.configurationDigest !== fixtureDigest || JSON.stringify(expectedEvidence) !== JSON.stringify(priceEvidence)) return localFailure({ code: 'forbidden', message: 'Invalid sandbox price provenance' });
        return { ok: true, value: undefined };
    }, async verifyHaltStop() { return localFailure({ code: 'forbidden', message: 'Typed remote stop is not bound' }); } };
}
/** Real service/repo/outbox with an in-process sandbox renderer and injected canonical media.
 * Live vendor runtime admission is separate from this zero-cost binding.
 * @example bindSandboxCreative({ unit, media, safetyRepo, confirmations, clock, ids, observer, audit })
 * @complexity O(1) construction; media owns guarded URL/byte-storage effects at invocation. */
export function bindSandboxCreative(required: { unit: UnitOfWork; media: MediaLibrary; safetyRepo: SafetyRepoPort; confirmations: ConfirmationExchangePort; clock: ClockPort; ids: IdPort; observer: ObserverPort; audit: AuditService; render?: SandboxImageRenderer }): CreativeToolBinding {
    const repo = createSqlCreativeRepo({ database: required.unit });
    const audit = catalogAuditPort(required);
    const safety = createSafetyService({ repo: required.safetyRepo, confirmations: required.confirmations, clock: required.clock, ids: required.ids, audit,
        effects: fixtureResolver({ clock: required.clock }), accountLocks: createMemoryAccountDispatchLock({ ids: required.ids }),
        policy: { async assess({ envelope }) { return { ok: true, value: { allowed: envelope.connectionId === 'sandbox-generation' && envelope.accountId === null && envelope.effects.every(effect => effect === 'generation') } }; } },
        platformLimits: { async get() { return localFailure({ code: 'forbidden', message: 'Sandbox generation has no ad platform authority' }); } },
    }, { observer: required.observer });
    const generation = createSandboxGeneration({ repo, clock: required.clock, render: required.render, async quote({ request }) {
        if (request.model !== 'sandbox' || request.capabilityId !== 'sandbox-generation' || request.surface !== 'image')
            return localFailure({ code: 'unavailable', message: 'Local sandbox generation only supports image previews' });
        return { ok: true, value: fixtureQuote({ argumentsDigest: request.argumentsDigest, deadlineAt: request.deadlineAt, operationId: request.operationId }) };
    } });
    const spend: CreativeSpendPort = { async assess({ context, request }) {
        const effect = effectFor({ input: creativeInput(request), operationId: request.operationId });
        return effect.ok ? safety.assessGeneration({ context, ...effect.value.generation! }) : effect;
    }, async withDispatch({ context, request, dispatch }, options) {
        const effect = effectFor({ input: creativeInput(request), operationId: request.operationId });
        if (!effect.ok) return effect;
        if (!request.approvalId) {
            // This binding generates its own fixed zero quote. Keep the audited reservation without minting an approval.
            const generation = effect.value.generation!;
            const assessment = await safety.assessGeneration({ context, ...generation }, options);
            if (!assessment.ok) return assessment;
            if (assessment.value.kind !== 'normal_write' || generation.quote.upperBound?.minorUnits !== 0) return localFailure({ code: 'forbidden', message: 'Sandbox generation is not verified free' });
            const reservation = await required.safetyRepo.reserveGeneration({ context, ...generation, expectedKind: 'normal_write', expectedRevision: assessment.value.allowanceRevision }, options);
            return reservation.ok ? dispatch({ reservationId: reservation.value.reservationId }) : reservation;
        }
        return safety.withDispatch({ context, request: { ...effect.value, approvalId: request.approvalId, policyRevision: 0 }, dispatch: ({ permit }) => dispatch({ reservationId: permit.reservationId }) });
    }, settle({ context, reservationId, cost }) {
        return required.safetyRepo.settleGeneration({ context, settlement: { reservationId, observationId: cost.observationId, actual: cost.amount,
            ...(cost.correctionOf ? { correctsObservationId: cost.correctionOf } : {}) } });
    } };
    const jobs = createTransactionalCreativeJob({ transaction: input => required.unit.transaction({ work: ({ session }) => input.run({
        repo: createSqlCreativeRepo({ database: session }),
        enqueue: async request => {
            const joined = createSqlJobRepo({ database: session, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy });
            const result = await joined.enqueue({ context: request.context, job: { handler: 'creative.generate', operationId: request.operationId, idempotencyKey: 'creative:' + request.operationId,
                argumentsDigest: request.argumentsDigest, payload: { generationId: request.generationId } } });
            return result.ok ? { ok: true, value: { jobId: result.value.jobId } } : result;
        },
    }) }) });
    // Canonical media owns storage and dedupe. Each import rechecks recorded authority.
    const assets: CreativeAssetPort = {
        async import(input, options) {
            const current = await repo.get({ context: input.context, generationId: input.generationId }, options);
            if (!current.ok) return current;
            const request = current.value.request;
            if (request.operationId !== input.operationId) return localFailure({ code: 'forbidden', message: 'Asset import lacks original generation authority' });
            const effect = effectFor({ input: creativeInput(request), operationId: request.operationId });
            if (!effect.ok) return effect;
            const authority = await sandboxImportAuthority({ context: input.context, current: current.value, effect: effect.value, ...required }, options);
            if (!authority.ok) return authority;
            if (input.output.kind === 'bytes' && current.value.assetIds[0] !== undefined)
                return { ok: true, value: { assetId: current.value.assetIds[0] } };
            const imported = input.output.kind === 'bytes'
                ? await uploadSandboxImage({ media: required.media, current: current.value, context: input.context, bytesBase64: input.output.result.bytesBase64 }, options)
                : await required.media.importAsset({ context: input.context, request: {
                    sourceUrl: input.output.sourceUrl, operationId: input.operationId, expectedDigest: input.output.expectedDigest,
                    provenance: mediaProvenance({ provenance: input.provenance }) } }, options);
            return imported.ok ? { ok: true, value: { assetId: imported.value.record.id } } : imported;
        },
        recordProvenance(input, options) {
            return required.media.recordProvenance({ context: input.context, link: { provenance: mediaProvenance(input),
                ...(input.provenance.assetId === undefined ? {} : { assetId: input.provenance.assetId }) } }, options);
        },
        recordCost(input, options) {
            const { generationId: _generationId, ...cost } = input.cost;
            return required.media.recordCost({ context: input.context, cost }, options);
        },
    };
    const service = createCreativeService({ repo, generation, jobs, safety: spend, assets, clock: required.clock, ids: required.ids, audit }, { observer: required.observer });
    return { service, safety, async dispatchQueued(input) {
        const current = await repo.get(input);
        if (!current.ok) return current;
        if (current.value.request.argumentsDigest !== input.argumentsDigest || current.value.request.operationId !== input.operationId || input.generationId !== input.operationId) return localFailure({ code: 'conflict', message: 'Creative job differs from its committed intent' });
        const dispatched = await service.dispatchGeneration(input);
        return dispatched.ok ? service.refreshJob(input) : dispatched;
    }, async prepareEffect({ call }) {
        const input = creativeToolInputSchema.safeParse(call.input);
        if (!input.success) return localFailure({ code: 'invalid_input', message: 'Invalid sandbox generation input' });
        if (input.data.deadlineAt <= required.clock.now({}) || input.data.deadlineAt - required.clock.now({}) > 86400000) return localFailure({ code: 'invalid_input', message: 'Generation deadline must be within the next day' });
        return effectFor({ input: input.data, operationId: call.operationId });
    }, async generate({ context, input, operationId }) {
        if (input.deadlineAt - required.clock.now({}) > 86400000) return localFailure({ code: 'invalid_input', message: 'Generation deadline must be within the next day' });
        const request = requestFor({ input, operationId });
        return request.ok ? service.requestGeneration({ context, request: request.value }) : request;
    } };
}
/** Use the existing bounded, digest-deduplicating Media upload only for the local PNG. */
async function uploadSandboxImage({ media, current, context, bytesBase64 }: {
    media: MediaLibrary; current: GenerationStatus; context: CallContext; bytesBase64: string;
}, options?: CallOptions): Promise<Outcome<Asset>> {
    if (current.operation?.providerId !== sandboxImageProviderId || current.verifiedCompletion)
        return localFailure({
            code: 'not_implemented', message: 'Only local sandbox PNG bytes can be imported' });
    return media.uploadImage({ context, bytes: Buffer.from(bytesBase64, 'base64'), filename: 'sandbox-preview.png',
        contentTypes: ['image/png'] }, options);
}

/** Existing approved jobs retain their original check. New sandbox jobs bind imports to the zero-cost reservation. */
async function sandboxImportAuthority({ context, current, effect, confirmations, safetyRepo }: {
    context: CallContext; current: GenerationStatus; effect: EffectRequest; confirmations: ConfirmationExchangePort; safetyRepo: SafetyRepoPort;
}, options?: CallOptions): Promise<Outcome<void>> {
    const { approvalId, operationId } = current.request;
    if (approvalId) return confirmations.verify({ context, request: { ...effect, approvalId, policyRevision: 0 },
        classification: current.approval.kind === 'normal_write' ? 'generation' : 'spend' }, options);
    if (!current.reservationId) return localFailure({ code: 'forbidden', message: 'Sandbox generation reservation missing' });
    const reservation = await safetyRepo.getGenerationReservation({ context, reservationId: current.reservationId }, options);
    if (!reservation.ok) return reservation;
    const { operationId: reservedOperation, quoteId, amount } = reservation.value;
    return reservedOperation === operationId && quoteId === effect.generation?.quote.quoteId && amount.minorUnits === 0
        ? { ok: true, value: undefined } : localFailure({ code: 'forbidden', message: 'Sandbox generation reservation differs' });
}
/** Preserve referenced rights without inventing a license, terms URL or observed monetary charge.
 * Long prompts remain verbatim in the immutable creative request, linked by generation/quote IDs;
 * media's smaller nullable prompt field stays null rather than storing truncated evidence.
 * @complexity O(1) mapping; media validates its own bounded evidence contract. */
function mediaProvenance(required: { provenance: GenerationProvenance }): AssetProvenance {
    const p = required.provenance;
    return { operationId: p.operationId, generationId: p.generationId, quoteId: p.quoteId, source: 'creative-generation',
        prompt: p.prompt.length <= 16000 ? p.prompt : null, model: p.model, seed: p.seed, cost: null, vendorTerms: null,
        rights: { evidenceId: p.rightsEvidenceId, license: 'rights-evidence-reference', permittedUses: [] } };
}
/** Select only original reviewed fields when reconstructing the financial tool envelope. */
function creativeInput(required: GenerationRequest): CreativeToolInput {
    return creativeToolInputSchema.parse({ prompt: required.prompt, surface: required.surface, model: required.model, rightsEvidenceId: required.rightsEvidenceId, deadlineAt: required.deadlineAt });
}
