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
    const revision = revisionNumberSchema.describe('Saved revision from a brand result.');
    const draft = z.strictObject({ kit: brandKitSchema.refine(kit => Buffer.byteLength(JSON.stringify(kit), 'utf8') <= 60 * 1024, 'Kit exceeds 60 KiB').describe('Complete brand profile with business, audience, voice and assets.'),
        expectedRevision: expectedRevisionSchema.describe('Latest saved revision, or 0 for the first draft.') });
    const preflight: NonNullable<OmToolDefinition['preflight']> = async ({ context, input, signal }) => {
        const parsed = draft.safeParse(input);
        if (!parsed.success) return localFailure({ code: 'invalid_input', message: 'Invalid brand draft' });
        const current = await getBrandRevision({ context, repo: brand.repo }, { signal });
        if (!current.ok) return current;
        return (current.value?.revision ?? 0) === parsed.data.expectedRevision ? { ok: true, value: undefined }
            : localFailure({ code: 'conflict', message: 'Brand revision changed' });
    };
    return [
        { ...serviceDefinition({ name: 'om_brand_get', capability: `Read the latest brand profile or a specific saved revision.
Use when: You need the working brand voice, offers, audience or design rules, including drafts.
Don't use when: You need only approved statements — use om_brand_confirmed instead.
Arguments: Omit revision for the latest snapshot. Use revision from a previous brand result to reload that snapshot.
Returns: A brand revision with kit, status and revision, or null if absent. Use kit.voice for writing guidance.
Side effects: None; read-only.
Fails when: The revision is malformed (invalid_input) or the brand repository cannot be read (unavailable)`, policy: 'read', schema: z.strictObject({ revision: revision.optional().describe('Revision to load. Omit it for the latest profile.') }), outputSchema: brandRevisionSchema.nullable(),
            invoke: ({ context, value, signal }) => getBrandRevision({ context, repo: brand.repo, ...value }, { signal }) }),
            search: { keywords: ['brand profile', 'brand guidelines', 'revision'],
                queries: ['What are my current brand guidelines?', 'Can you show me the previous version of our brand?'] } },
        { ...serviceDefinition({ name: 'om_brand_confirmed', capability: `Read the last approved brand profile and offers.
Use when: You need confirmed marketing facts or want to see whether the workspace has approved a brand kit.
Don't use when: You want the working draft or an older version — use om_brand_get instead.
Arguments: The workspace comes from the current session.
Returns: The latest confirmed revision or null if nothing has been confirmed. Read kit for the approved facts.
Side effects: None; read-only.
Fails when: The lookup is cancelled (cancelled) or the confirmed brand store is inaccessible (unavailable)`, policy: 'read', schema: z.strictObject({}), outputSchema: brandRevisionSchema.nullable(),
            invoke: ({ context, signal }) => getConfirmedBrand({ context, repo: brand.repo }, { signal }) }),
            search: { keywords: ['confirmed brand', 'approved facts', 'current offer'],
                queries: ['What offers have I approved?', 'What facts about the brand are confirmed?'] } },
        { ...serviceDefinition({ name: 'om_brand_save_draft', capability: `Save a complete brand profile as a new draft.
Use when: You have updated brand voice, audience, offers or style guidance to save for review.
Don't use when: The current draft already has the right content and needs approval — use om_brand_confirm instead.
Arguments: Load om_brand_get and pass its revision as expectedRevision, or use 0 for the first draft. Send the complete kit.
Returns: The saved draft with its new revision. Pass that revision to om_brand_confirm once approved.
Side effects: Appends a draft revision. The confirmed profile stays as it was.
Fails when: Another edit advanced the revision (conflict) or the kit is invalid or exceeds 60 KiB (invalid_input)`, policy: 'write', schema: draft, outputSchema: brandRevisionSchema,
            invoke: ({ context, value, signal }) => saveBrandDraft({ ...brand, context, ...value }, { signal }) }),
            search: { keywords: ['brand draft', 'change guidelines', 'save voice'],
                queries: ['Can you save these brand guidelines as a draft?', 'Save this new brand voice for review.'] }, preflight },
        { ...serviceDefinition({ name: 'om_brand_confirm', capability: `Approve the current draft of the brand profile.
Use when: You have reviewed the entire saved kit and want that version treated as approved.
Don't use when: The kit still needs edits — use om_brand_save_draft instead.
Arguments: Get the latest draft from om_brand_get and pass its revision.
Returns: A new confirmed revision with the approved kit and actor. Use kit as the approved profile.
Side effects: Appends a confirmation with the same kit content. Earlier revisions are retained.
Fails when: The requested revision is no longer the current draft (conflict) or the caller cannot confirm it (forbidden)`, policy: 'write', schema: z.strictObject({ revision }), outputSchema: brandRevisionSchema,
            invoke: ({ context, value, signal }) => confirmBrandRevision({ ...brand, context, ...value }, { signal }) }),
            search: { keywords: ['confirm brand', 'approve guidelines', 'approve brand draft'],
                queries: ['Can you confirm this version of the brand profile?', 'Approve the current brand draft.'] } },
    ];
}
