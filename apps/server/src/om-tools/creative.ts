import { idSchema, parseBoundary, type Outcome } from '@open-marketing/contracts';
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
    const generationId = z.strictObject({ generationId: idSchema.describe('Generation ID returned by the creative request.') });
    return [
        { name: 'om_creative_generate', capability: 'Creative generation', description: `Make a free test image in the local sandbox.
Use when: you want a placeholder image to try the creative workflow without live rendering.
Don't use when: you already started a preview — use om_creative_status instead.
Arguments: Use model sandbox and surface image. Supply a rights evidence ID and an epoch-millisecond deadline.
Returns: A sandbox receipt with generationId, operationId, asyncOperationId and status. Use generationId to check progress.
Side effects: Starts the sandbox preview lifecycle, which can save an image asset. It uses the local sandbox renderer.
Fails when: The operation ID or request is invalid (invalid_input), the requested surface is unsupported (unavailable), or dispatch cannot verify the free sandbox allowance (forbidden).`,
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
        { ...serviceDefinition({ name: 'om_creative_status', capability: `Check the status and saved assets of a creative generation.
Use when: you are waiting for a preview or looking for the image asset created by a completed generation.
Don't use when: you want to stop the generation — use om_creative_cancel instead.
Arguments: Use generationId from the request receipt.
Returns: An object with state, dispatchState, assetIds and actualCost. Choose an asset ID from assetIds once available.
Side effects: May reconcile stored completion, cost and media records while refreshing status. It does not submit new generation work.
Fails when: The generation is outside scope (forbidden), or refreshed evidence differs from the saved request (protocol_mismatch).`, policy: 'read', schema: generationId,
            invoke: async ({ context, value, signal }) => creativeStatusOutput({ outcome: await binding.service.refreshJob({ context, ...value }, { signal }) }) }),
            search: { keywords: ['image progress', 'status', 'generated asset'],
                queries: ['Is my image ready yet?', 'Where is the sandbox picture?'] } },
        { ...serviceDefinition({ name: 'om_creative_cancel', sideEffects: 'local', capability: `Request cancellation of a creative generation.
Use when: you no longer want an unfinished preview to continue.
Don't use when: you only need to check whether the image is ready — use om_creative_status instead.
Arguments: Use generationId from the creative request receipt.
Returns: A status object with state and dispatchState. A generation that already succeeded keeps its succeeded state.
Side effects: Marks unfinished generation cancelled locally and may ask the renderer to stop. Existing charges and late evidence are retained.
Fails when: The generation is inaccessible (forbidden), or the cancellation cannot be saved (unavailable).`, policy: 'write', schema: generationId,
            invoke: async ({ context, value, signal }) => creativeStatusOutput({ outcome: await binding.service.cancelGeneration({ context, ...value }, { signal }) }) }),
            search: { keywords: ['stop generation', 'cancel image', 'abort render'],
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
    if (!required.outcome.ok) return redactAddonOutcome(required);
    const status = required.outcome.value;
    return { ok: true, value: { generationId: status.generationId, state: status.state, dispatchState: status.dispatchState,
        ...(status.quote.pluginId === sandboxImageProviderId ? { ...sandboxPreview, quotedCost: status.quote.upperBound } : {}),
        asyncOperationId: status.asyncOperationId, assetIds: status.assetIds, actualCost: status.actualCost } };
}
