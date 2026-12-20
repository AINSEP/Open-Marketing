import { z } from 'zod';
import { brandKitSchema, brandRevisionSchema, revisionNumberSchema, expectedRevisionSchema, getBrandRevision, getConfirmedBrand, saveBrandDraft, confirmBrandRevision } from '@open-marketing/brand';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

/** Expose the existing revision service through the shared HTTP/MCP/CLI dispatcher.
 * Confirmation records the real caller and still compares the exact current draft.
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
        { ...serviceDefinition({ name: 'om_brand_get', capability: 'Show your latest or a specified version of the brand profile', policy: 'read', schema: z.strictObject({ revision: revision.optional() }), outputSchema: brandRevisionSchema.nullable(),
            invoke: ({ context, value, signal }) => getBrandRevision({ context, repo: brand.repo, ...value }, { signal }) }),
            search: { keywords: ['brand profile', 'brand guidelines', 'revision'],
                queries: ['What are my current brand guidelines?', 'Can you show me the previous version of our brand?'] } },
        { ...serviceDefinition({ name: 'om_brand_confirmed', capability: 'Show the last approved brand facts and offers', policy: 'read', schema: z.strictObject({}), outputSchema: brandRevisionSchema.nullable(),
            invoke: ({ context, signal }) => getConfirmedBrand({ context, repo: brand.repo }, { signal }) }),
            search: { keywords: ['confirmed brand', 'approved facts', 'current offer'],
                queries: ['What offers have I approved?', 'What facts about the brand are confirmed?'] } },
        { ...serviceDefinition({ name: 'om_brand_save_draft', capability: 'Save a complete brand draft. Use the loaded expectedRevision', policy: 'write', schema: draft, outputSchema: brandRevisionSchema,
            invoke: ({ context, value, signal }) => saveBrandDraft({ ...brand, context, ...value }, { signal }) }),
            search: { keywords: ['brand draft', 'change guidelines', 'save voice'],
                queries: ['Can you save these brand guidelines as a draft?', 'Save this new brand voice for review.'] }, preflight },
        { ...serviceDefinition({ name: 'om_brand_confirm', capability: 'Approve the current draft of your brand profile', policy: 'write', schema: z.strictObject({ revision }), outputSchema: brandRevisionSchema,
            invoke: ({ context, value, signal }) => confirmBrandRevision({ ...brand, context, ...value }, { signal }) }),
            search: { keywords: ['confirm brand', 'approve guidelines'],
                queries: ['Can you confirm this version of the brand profile?', 'Approve the current brand draft.'] } },
    ];
}
