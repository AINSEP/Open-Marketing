import { z } from 'zod';
import { brandKitSchema, brandRevisionSchema, revisionNumberSchema, expectedRevisionSchema, getBrandRevision, getConfirmedBrand, saveBrandDraft, confirmBrandRevision } from '@open-marketing/brand';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

/** Expose the existing revision service through the shared HTTP/MCP/CLI dispatcher.
 * Confirmation always needs a fresh owner card; the continuation supplies its real actor.
 * @complexity O(1) declarations; validation is O(b) for kits capped at 60 KiB, one service call.
 */
export function brandDefinitions(required: { brand?: OmFeatureServices['brand'] }) {
    const brand = required.brand;
    if (!brand) return [];
    const revision = revisionNumberSchema;
    const draft = z.strictObject({ kit: brandKitSchema.refine(kit => Buffer.byteLength(JSON.stringify(kit), 'utf8') <= 60 * 1024, 'Kit exceeds 60 KiB'),
        expectedRevision: expectedRevisionSchema });
    const preflight: NonNullable<OmToolDefinition['preflight']> = async ({ context, input, signal }) => {
        const parsed = draft.safeParse(input);
        if (!parsed.success) return localFailure({ code: 'invalid_input', message: 'Invalid brand draft' });
        const current = await getBrandRevision({ context, repo: brand.repo }, { signal });
        if (!current.ok) return current;
        return (current.value?.revision ?? 0) === parsed.data.expectedRevision ? { ok: true, value: undefined }
            : localFailure({ code: 'conflict', message: 'Brand revision changed' });
    };
    return [
        serviceDefinition({ name: 'om_brand_get', sideEffects: 'none', capability: 'Latest or exact brand revision', policy: 'read', schema: z.strictObject({ revision: revision.optional() }), outputSchema: brandRevisionSchema.nullable(),
            invoke: ({ context, value, signal }) => getBrandRevision({ context, repo: brand.repo, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_brand_confirmed', sideEffects: 'none', capability: 'Last confirmed brand facts and offers', policy: 'read', schema: z.strictObject({}), outputSchema: brandRevisionSchema.nullable(),
            invoke: ({ context, signal }) => getConfirmedBrand({ context, repo: brand.repo }, { signal }) }),
        { ...serviceDefinition({ name: 'om_brand_save_draft', sideEffects: 'local', capability: 'Save a complete brand draft with the loaded expectedRevision', policy: 'write', schema: draft, outputSchema: brandRevisionSchema,
            invoke: ({ context, value, signal }) => saveBrandDraft({ ...brand, context, ...value }, { signal }) }), preflight },
        serviceDefinition({ name: 'om_brand_confirm', sideEffects: 'local', capability: 'Owner confirmation of the exact current brand draft', policy: 'write', ownerOnly: true, schema: z.strictObject({ revision }), outputSchema: brandRevisionSchema,
            invoke: ({ context, value, signal }) => confirmBrandRevision({ ...brand, context, ...value }, { signal }) }),
    ];
}
