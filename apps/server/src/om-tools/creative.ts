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
    const generationId = z.strictObject({ generationId: idSchema });
    return [
        { name: 'om_creative_generate', capability: 'Creative generation', description: 'Queue a zero-cost sandbox image preview. Use model sandbox and surface image, then check om_creative_status for the saved Media asset. This is not live vendor rendering.',
            effects: ['write'], policy: 'write', revision: '2', inputSchema: toolInputSchema({ schema: creativeToolInputSchema }),
            parse: input => parseBoundary({ schema: creativeToolInputSchema, input: input.input }),
            async invoke({ context, input, operationId }) {
                if (!operationId) return localFailure({ code: 'invalid_input', message: 'Generation requires an operation ID' });
                const parsed = parseBoundary({ schema: creativeToolInputSchema, input });
                if (!parsed.ok) return parsed;
                const outcome = await binding.generate({ context, input: parsed.value, operationId });
                return outcome.ok ? sandboxReceipt({ value: outcome.value }) : redactAddonOutcome({ outcome });
            } },
        serviceDefinition({ name: 'om_creative_status', capability: 'Creative status', policy: 'read', schema: generationId,
            invoke: async ({ context, value, signal }) => creativeStatusOutput({ outcome: await binding.service.refreshJob({ context, ...value }, { signal }) }) }),
        serviceDefinition({ name: 'om_creative_cancel', sideEffects: 'local', capability: 'Creative cancellation', policy: 'write', schema: generationId,
            invoke: async ({ context, value, signal }) => creativeStatusOutput({ outcome: await binding.service.cancelGeneration({ context, ...value }, { signal }) }) }),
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
