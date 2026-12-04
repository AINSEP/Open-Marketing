import { idSchema, parseBoundary, type Outcome } from '@open-marketing/contracts';
import { toolInputSchema } from '../om-tool-schema.js';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import { creativeToolInputSchema, type CreativeToolBinding, type OmToolDefinition } from '../om-tool-types.js';
import type { GenerationStatus } from '@open-marketing/creative';
import { serviceDefinition } from './service-definition.js';
import { redactAddonOutcome } from './addon-errors.js';

/** Queued generation uses the same verified safety/allowance policy as every other financial tool. */
export function creativeDefinitions(required: { creative?: CreativeToolBinding }): OmToolDefinition[] {
    const binding = required.creative;
    if (!binding) return [];
    const generationId = z.strictObject({ generationId: idSchema });
    return [
        { name: 'om_creative_generate', capability: 'Creative generation', description: 'Queue a zero-cost local sandbox generation. model is sandbox; this fixture creates durable pending intent. Vendor rendering is I-2.',
            effects: ['generation'], policy: 'generation', sideEffects: 'external', revision: '1', inputSchema: toolInputSchema({ schema: creativeToolInputSchema }),
            safety: binding.safety, prepareEffect: binding.prepareEffect, parse: input => parseBoundary({ schema: creativeToolInputSchema, input: input.input }),
            async invoke({ context, input, authorization, permit }) {
                if (!authorization || !permit) return localFailure({ code: 'forbidden', message: 'Generation requires verified dispatch authority' });
                const parsed = parseBoundary({ schema: creativeToolInputSchema, input });
                return parsed.ok ? redactAddonOutcome({ outcome: await binding.generate({ context, input: parsed.value, authorization, permit }) }) : parsed;
            } },
        serviceDefinition({ name: 'om_creative_status', sideEffects: 'none', capability: 'Creative status', policy: 'read', schema: generationId,
            invoke: async ({ context, value, signal }) => creativeStatusOutput({ outcome: await binding.service.refreshJob({ context, ...value }, { signal }) }) }),
        serviceDefinition({ name: 'om_creative_cancel', sideEffects: 'local', capability: 'Creative cancellation', policy: 'write', schema: generationId,
            invoke: async ({ context, value, signal }) => creativeStatusOutput({ outcome: await binding.service.cancelGeneration({ context, ...value }, { signal }) }) }),
    ];
}

/** Deliberately project lifecycle metadata; remote operation errors and state never enter chat. */
function creativeStatusOutput(required: { outcome: Outcome<GenerationStatus> }): Outcome<unknown> {
    if (!required.outcome.ok) return redactAddonOutcome(required);
    const status = required.outcome.value;
    return { ok: true, value: { generationId: status.generationId, state: status.state, dispatchState: status.dispatchState,
        asyncOperationId: status.asyncOperationId, assetIds: status.assetIds, actualCost: status.actualCost } };
}
