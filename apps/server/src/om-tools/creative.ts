import { idSchema, parseBoundary, toolFailureDetails, type Outcome } from '@open-marketing/contracts';
import { toolInputSchema } from '../om-tool-schema.js';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import { creativeToolInputSchema, type CreativeToolBinding, type OmToolDefinition } from '../om-tool-types.js';
import type { GenerationStatus } from '@open-marketing/creative';
import { serviceDefinition } from './service-definition.js';
import { redactAddonOutcome } from './addon-errors.js';
import { sandboxImageProviderId } from '../composition/creative-sandbox.js';

const sandboxPreview = { source: 'sandbox_preview', label: 'Sandbox preview (not live generation)' } as const;

/** The host-owned sandbox renderer is free. Paid vendor generation uses financial admission. */
export function creativeDefinitions(required: { creative?: CreativeToolBinding }): OmToolDefinition[] {
    const binding = required.creative;
    if (!binding) return [];
    const generationId = z.strictObject({ generationId: idSchema.describe('Generation ID from the original creation receipt.') });
    return [
        { name: 'om_creative_generate', capability: 'Creative generation', description: `Make a free test image with the local sandbox renderer.
Use when: You want to try an image concept or test the generation workflow without invoking a paid model.
Don't use when: You want to crop an existing media item — use om_media_crop instead.
Arguments: Choose model sandbox and surface image. Include actual usage-rights evidence and a request deadline in epoch milliseconds.
Returns: A sandbox generation receipt with generationId and status. Use generationId in om_creative_status to find the saved asset.
Side effects: Creates a local sandbox generation request and test image. It does not call a live image provider or charge money.
Fails when: The operation ID is missing or the generation input is invalid (invalid_input).`,
            effects: ['write'], policy: 'write', revision: '2', inputSchema: toolInputSchema({ schema: creativeToolInputSchema }),
            parse: input => parseBoundary({ schema: creativeToolInputSchema, input: input.input }),
            async invoke({ context, input, operationId }) {
                if (!operationId) return localFailure({ code: 'invalid_input', message: 'Generation requires an operation ID' });
                const parsed = parseBoundary({ schema: creativeToolInputSchema, input });
                if (!parsed.ok) return parsed;
                const outcome = await binding.generate({ context, input: parsed.value, operationId });
                return outcome.ok ? sandboxReceipt({ value: outcome.value }) : redactAddonOutcome({ outcome });
            },
            search: { keywords: ['mockup', 'make test image', 'sandbox preview'],
                queries: ['Can you make a free test image for this ad?', 'Generate a sandbox creative preview.'] },
        },
        { ...serviceDefinition({ name: 'om_creative_status', capability: `Check an image generation's progress and saved assets.
Use when: You want to see whether a generated preview finished or find its library image ID.
Don't use when: You need to stop a generation that is still pending — use om_creative_cancel instead.
Arguments: Use generationId from the creation receipt.
Returns: Generation state, dispatchState and assetIds. Sandbox status confirms no charge and gives a reason if rendering failed. Use assetIds to locate finished media.
Side effects: May update the local job, record observations and import verified output. This call does not start a new generation.
Fails when: The generation cannot be found (not_found) or its provider status does not match the original intent (protocol_mismatch)`, policy: 'read', schema: generationId,
            invoke: async ({ context, value, signal }) => creativeStatusOutput({ outcome: await binding.service.refreshJob({ context, ...value }, { signal }) }) }),
            search: { keywords: ['image progress', 'generation status', 'generated asset'],
                queries: ['Is my image ready yet?', 'Where is the sandbox picture?'] } },
        { ...serviceDefinition({ name: 'om_creative_cancel', sideEffects: 'local', capability: `Cancel one pending image generation request.
Use when: You want to stop a preview or generation that has not already succeeded.
Don't use when: You only want to check readiness and the saved file — use om_creative_status instead.
Arguments: Use generationId from the original job receipt. An already completed generation can be returned unchanged.
Returns: The resulting generation state and any existing assetIds. Check state before reporting cancellation.
Side effects: Records local cancellation and asks the generation service to stop submitted work. Existing output and charges are preserved.
Fails when: The generation is unavailable (unavailable) or the caller cannot act in its workspace scope (forbidden)`, policy: 'write', schema: generationId,
            invoke: async ({ context, value, signal }) => creativeStatusOutput({ outcome: await binding.service.cancelGeneration({ context, ...value }, { signal }) }) }),
            search: { keywords: ['stop generation', 'cancel image', 'cancel preview job'],
                queries: ['Cancel that image generation.', 'Can you stop the preview job?'] } },
    ];
}

function sandboxReceipt(required: { value: unknown }): Outcome<unknown> {
    const parsed = parseBoundary({ schema: z.strictObject({ generationId: idSchema, operationId: idSchema,
        asyncOperationId: idSchema.nullable(), status: z.enum(['pending', 'succeeded']) }), input: required.value });
    return parsed.ok ? { ok: true, value: { ...parsed.value, ...sandboxPreview } } : parsed;
}

/** Deliberately project lifecycle metadata; remote operation errors and state never enter chat. */
function creativeStatusOutput(required: { outcome: Outcome<GenerationStatus> }): Outcome<unknown> {
    if (!required.outcome.ok) {
        const { error } = required.outcome;
        if (error.reason === 'not_found') {
            return { ok: false, error: { code: error.code, reason: error.reason, retryable: error.retryable, message: toolFailureDetails.not_found } };
        }
        return redactAddonOutcome(required);
    }
    const status = required.outcome.value;
    return { ok: true, value: { generationId: status.generationId, state: status.state, dispatchState: status.dispatchState,
        ...sandboxStatus({ status }),
        asyncOperationId: status.asyncOperationId, assetIds: status.assetIds, actualCost: status.actualCost } };
}

function sandboxStatus({ status }: { status: GenerationStatus }) {
    if (status.quote.pluginId !== sandboxImageProviderId || status.quote.upperBound?.minorUnits !== 0) return {};
    if (status.operation && status.operation.providerId !== sandboxImageProviderId) return {};
    if ((status.actualCost?.minorUnits ?? 0) !== 0 || status.costs.some(cost => cost.amount.minorUnits !== 0)) return {};
    return { ...sandboxPreview, quotedCost: status.quote.upperBound, chargeStatus: 'not_charged' as const,
        ...(status.state === 'failed' && status.operation?.status === 'failed' ? { reason: 'render_failed' as const } : {}) };
}
