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
    const draft = z.strictObject({ kit: brandKitSchema.refine(kit => Buffer.byteLength(JSON.stringify(kit), 'utf8') <= 60 * 1024, 'Kit exceeds 60 KiB').describe('Complete brand kit, including fields that have not changed.'),
        expectedRevision: expectedRevisionSchema.describe('Latest saved revision, or 0 if no profile exists.') });
    const preflight: NonNullable<OmToolDefinition['preflight']> = async ({ context, input, signal }) => {
        const parsed = draft.safeParse(input);
        if (!parsed.success) return localFailure({ code: 'invalid_input', message: 'Invalid brand draft' });
        const current = await getBrandRevision({ context, repo: brand.repo }, { signal });
        if (!current.ok) return current;
        return (current.value?.revision ?? 0) === parsed.data.expectedRevision ? { ok: true, value: undefined }
            : localFailure({ code: 'conflict', message: 'Brand revision changed' });
    };
    return [
        { ...serviceDefinition({ name: 'om_brand_get', capability: `Read your latest brand profile or retrieve a specific saved revision.
Use when: you need the recorded business facts, voice, offers or visual guidelines.
Don't use when: you need the last approved version — use om_brand_confirmed instead.
Arguments: Omit revision for the latest record, or use a prior result's revision for history.
Returns: A revision record with kit and status, or null if absent.
Side effects: None; read-only.
Fails when: Brand storage is unavailable (unavailable), the revision input is invalid (invalid_input), or the read is cancelled (cancelled).`, policy: 'read', schema: z.strictObject({ revision: revision.optional().describe('Saved brand revision to retrieve. Defaults to the latest.') }), outputSchema: brandRevisionSchema.nullable(),
            invoke: ({ context, value, signal }) => getBrandRevision({ context, repo: brand.repo, ...value }, { signal }) }),
            search: { keywords: ['brand profile', 'brand guidelines', 'revision'],
                queries: ['What are my current brand guidelines?', 'Can you show me the previous version of our brand?'] } },
        { ...serviceDefinition({ name: 'om_brand_confirmed', capability: `Read the most recently approved brand profile.
Use when: you need confirmed claims, offers, voice or visual guidelines even when a newer draft exists.
Don't use when: you need the latest draft — use om_brand_get instead.
Arguments: The current workspace supplies the scope.
Returns: The confirmed record with kit and revision, or null if no revision has been confirmed.
Side effects: None; read-only.
Fails when: The approved record cannot be read from storage (unavailable), or the request is cancelled (cancelled).`, policy: 'read', schema: z.strictObject({}), outputSchema: brandRevisionSchema.nullable(),
            invoke: ({ context, signal }) => getConfirmedBrand({ context, repo: brand.repo }, { signal }) }),
            search: { keywords: ['confirmed brand', 'approved facts', 'current offer'],
                queries: ['What offers have I approved?', 'What facts about the brand are confirmed?'] } },
        { ...serviceDefinition({ name: 'om_brand_save_draft', capability: `Save a complete draft of your brand profile.
Use when: you have revised your business details, voice, palette or claims and want to keep the draft.
Don't use when: you are approving an existing draft — use om_brand_confirm instead.
Arguments: Load the latest revision with om_brand_get and send its revision as expectedRevision, or send 0 when it returns null.
Returns: The saved draft record. Use revision when requesting approval of this draft.
Side effects: Appends a draft and leaves the confirmed profile in place.
Fails when: The expected revision is stale (conflict), the kit is invalid (invalid_input), or the draft cannot be stored (unavailable).`, policy: 'write', schema: draft, outputSchema: brandRevisionSchema,
            invoke: ({ context, value, signal }) => saveBrandDraft({ ...brand, context, ...value }, { signal }) }),
            search: { keywords: ['brand draft', 'change guidelines', 'save voice'],
                queries: ['Can you save these brand guidelines as a draft?', 'Save this new brand voice for review.'] }, preflight },
        { ...serviceDefinition({ name: 'om_brand_confirm', capability: `Approve the current draft of your brand profile.
Use when: the owner wants the exact saved draft to become the approved reference.
Don't use when: you still need to edit the draft — use om_brand_save_draft instead.
Arguments: Read the latest draft with om_brand_get and pass its revision.
Returns: The new confirmed record with kit, status and revision.
Side effects: Appends a confirmed revision without editing the draft contents.
Fails when: The target is not the current draft (conflict), confirmation requires a scoped owner or agent (forbidden), or storage fails (unavailable).`, policy: 'write', schema: z.strictObject({ revision: revision.describe('Exact current draft revision to approve.') }), outputSchema: brandRevisionSchema,
            invoke: ({ context, value, signal }) => confirmBrandRevision({ ...brand, context, ...value }, { signal }) }),
            search: { keywords: ['confirm brand', 'approve guidelines', 'lock brand profile'],
                queries: ['Can you confirm this version of the brand profile?', 'Approve the current brand draft.'] } },
    ];
}
