/** Declarative metadata only; no declaration executes code or grants authority.
 * Host forms bind pluginId/saveTarget to the installed package, never a submitted field.
 * oauth -> existing policy-controlled start; oauth-client -> existing sealed client route.
 * api-key -> sealed token plaintext; app-credentials -> exact JSON of declared public/password
 * fields (integer fields stay numbers); plugin-secret -> declared sealed plugin fields.
 * Secret values travel directly to owner ingress, never tool arguments, status or logs.
 * Zod callbacks below use its fixed value/context ABI.
 */
import { isProviderSettingRequired } from '@jini-ai/plugins/host';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { cardSchema, conversionSettingsDeclarationSchema, credentialSetupUrlSchema, digestSchema, idSchema } from '@open-marketing/contracts';
import type { CallContext, ConversionSettingsDeclaration, CredentialCard, Outcome } from '@open-marketing/contracts';

const assetPath = cardSchema.shape.icon.unwrap();
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
export const maxCredentialAssetBytes = 256 * 1024;
export const nonblankCredentialSchema = z.string().refine(value => /\S/.test(value));
/** Match the whole token even when a manifest pattern has alternatives. */
export function credentialTokenPattern({ pattern }: { pattern: string }): RegExp {
    return new RegExp('^(?:' + pattern + ')$');
}
export type CredentialCardManifest = { pluginId: string; credentialCards: CredentialCard[]; credentialAssets: Record<string, string>;
    credentialSetupUrl?: string; conversionSettings?: ConversionSettingsDeclaration | null };
export type CredentialCardReader = (required: { context: CallContext; pluginId: string }, options?: { withAssets?: boolean }) =>
    Promise<Outcome<CredentialCardManifest & { readAsset?(required: { path: string }): Promise<Outcome<Uint8Array>> }>>;
const extensionSchema = z.object({ credentialCards: z.array(z.record(z.string(), z.unknown())).max(32).default([]),
    credentialSetupUrl: credentialSetupUrlSchema.optional(),
    credentialAssets: z.record(z.string(), digestSchema).refine(value => Object.keys(value).length <= 96).default({}) });
const credentialAssetsSchema = z.record(assetPath, digestSchema);
const manifestSchema = z.object({ name: idSchema, extensions: z.record(z.string(), z.unknown()).optional() });

/** Parse one installed package, binding every save target to its identity. Errors contain no input.
 * @example parseCredentialCardManifest({ raw: manifestText, pluginId: 'fixture-plugin' });
 * @complexity O(b + cards + fields) time/space; b <=64 KiB, <=32 cards and <=16 fields/card.
 */
export function parseCredentialCardManifest(required: { raw: string; pluginId: string }): Outcome<CredentialCardManifest> {
    try {
        if (Buffer.byteLength(required.raw) > 65536) return cardFailure({});
        const manifest = manifestSchema.parse(JSON.parse(required.raw));
        if (manifest.name !== required.pluginId) return cardFailure({});
        const extension = manifest.extensions?.['io.github.ainsep.openmarketing'] ?? {};
        const data = extensionSchema.parse(extension);
        // Conversion declarations cannot make otherwise usable credentials unavailable.
        const conversionSettings = conversionSettingsDeclarationSchema.safeParse(z.object({ conversionSettings: z.unknown().optional() }).parse(extension).conversionSettings);
        const { cards, credentialAssets } = parseDeclaredCards(data);
        if (new Set(cards.map(card => card.target)).size !== cards.length) return cardFailure({});
        if (cards.some(card => card.saveTarget && card.saveTarget !== manifest.name)) return cardFailure({});
        const credentialCards = cards.map(card => {
            const { icon, ...metadata } = card;
            return { ...metadata, pluginId: manifest.name, saveTarget: manifest.name, actionSupported: credentialCardAction({ card, oauthRegistered: false }),
                ...(icon && credentialAssets[icon] ? { icon, iconDigest: credentialAssets[icon] } : {}) };
        });
        return { ok: true, value: { pluginId: manifest.name, credentialCards, credentialAssets,
            ...(data.credentialSetupUrl ? { credentialSetupUrl: data.credentialSetupUrl } : {}), conversionSettings: conversionSettings.success ? conversionSettings.data : null } };
    } catch { return cardFailure({}); }
}

/** Unsafe icon paths are omitted with their associated asset declarations. All remaining metadata
 * and asset paths still go through the existing strict schemas.
 */
function parseDeclaredCards(required: z.infer<typeof extensionSchema>) {
    const ignoredPaths = new Set<string>();
    const cards = required.credentialCards.map(card => {
        const { icon, ...metadata } = card;
        if (typeof icon !== 'string' || assetPath.safeParse(icon).success) return cardSchema.parse(card);
        ignoredPaths.add(icon);
        return cardSchema.parse(metadata);
    });
    const credentialAssets = credentialAssetsSchema.parse(Object.fromEntries(
        Object.entries(required.credentialAssets).filter(([path]) => !ignoredPaths.has(path)),
    ));
    return { cards, credentialAssets };
}

/** Declarations select the existing ingress; OAuth also needs a registered provider.
 * No declaration grants authority. @complexity O(1) time/space; pure.
 * @example credentialCardAction({ card, oauthRegistered: providers.has(pluginId) });
 */
export function credentialCardAction(required: { card: z.infer<typeof cardSchema>; oauthRegistered: boolean }): boolean {
    switch (required.card.saveKind) {
        case 'api-key': case 'app-credentials': return true;
        case 'plugin-secret': return Boolean(required.card.secretFields?.length);
        case 'oauth': case 'oauth-client': return required.oauthRegistered;
        default: { const exhaustive: never = required.card.saveKind; return exhaustive; }
    }
}

type CardField = NonNullable<CredentialCard['fields']>[number] | NonNullable<CredentialCard['secretFields']>[number];

/** A field may narrow its text to its declared choices, or to the shape the service's keys have. */
function fieldText({ field }: { field: CardField }) {
    const text = nonblankCredentialSchema.max(8192);
    if ('options' in field && field.options) return z.enum(field.options.map(option => option.value));
    return field.pattern === undefined ? text : text.regex(new RegExp(field.pattern));
}

/** Jini's own rule decides what is required, given the entered choices and the declared defaults. */
function hasRequired({ fields, values }: { fields: readonly CardField[]; values: Readonly<Record<string, unknown>> }): boolean {
    const defaults = Object.fromEntries(fields.flatMap(field => 'default' in field && field.default !== undefined ? [[field.name, field.default]] : []));
    const effective: Record<string, string> = { ...defaults, ...Object.fromEntries(Object.entries(values).map(([name, value]) => [name, String(value)])) };
    return fields.every(field => values[field.name] !== undefined
        || !isProviderSettingRequired({ field: { ...field, required: field.required ?? false }, values: effective }));
}

/** Validate answers from the secure card or the JSON token route against the same declared fields.
 * Returns null for malformed input. O(bytes + fields) time and space, with at most 16 fields.
 */
export function credentialConnectionValues(required: { card: CredentialCard } & (
    { values: Readonly<Record<string, unknown>> } | { plaintext: string }
)): Record<string, string | number | undefined> | null {
    const { card } = required;
    const fields = [...(card.fields ?? []), ...(card.secretFields ?? [])];
    const shape = Object.fromEntries(fields.map(field => {
        const scalar = card.saveKind === 'app-credentials' && 'type' in field && field.type === 'integer'
            ? z.number().int().safe() : fieldText({ field });
        return [field.name, scalar.optional()];
    }));
    try {
        const values: unknown = 'plaintext' in required ? JSON.parse(required.plaintext) : required.values;
        const parsed = z.strictObject(shape).refine(value => Object.keys(value).length > 0 && hasRequired({ fields, values: value })).safeParse(values);
        return parsed.success ? parsed.data : null;
    } catch { /* Invalid credential input must not produce a submission. */ return null; }
}

/** Extra OAuth client keys come only from public oauth-client fields, never secretFields.
 * Shared by save, status and exchange. @complexity O(cards + fields), <=32 cards/16 fields each.
 * @example credentialOAuthClientFields({ cards: manifest.credentialCards });
 */
export function credentialOAuthClientFields(required: { cards: readonly CredentialCard[] }): readonly string[] {
    return [...new Set(required.cards.filter(card => card.saveKind === 'oauth-client').flatMap(card => card.fields ?? []).map(field => field.name).filter(name => name !== 'clientId'))];
}

/** Check the existing package asset cap and integrity before using any asset bytes. */
export function credentialAssetMatches(required: { digest: string; bytes: Uint8Array }): boolean {
    return required.bytes.byteLength <= maxCredentialAssetBytes && createHash('sha256').update(required.bytes).digest('hex') === required.digest;
}

/** Check the existing plugin asset path contract before opening a PNG logo. */
export function isCredentialPngPath(required: { path: string }): boolean {
    return required.path.endsWith('.png') && assetPath.safeParse(required.path).success;
}

export type CredentialPng = { bytes: Uint8Array; contentType: 'image/png' };

/** Validate the logo slot after a bounded, contained read. O(b) time, b <=256 KiB. */
export function credentialIcon(required: { path: string; digest: string; bytes: Uint8Array }): Outcome<CredentialPng> {
    if (!isCredentialPngPath(required) || !credentialAssetMatches(required)) return cardFailure({});
    if (!Buffer.from(required.bytes.subarray(0, 8)).equals(pngSignature)) return cardFailure({});
    return { ok: true, value: { bytes: required.bytes, contentType: 'image/png' } };
}

/** Fixed boundary diagnostic never reflects manifest content, paths or credential values. */
function cardFailure(_required: Record<string, never>): { ok: false; error: { code: 'invalid_input'; message: string; retryable: false } } {
    return { ok: false, error: { code: 'invalid_input', message: 'Invalid credential card or asset', retryable: false } };
}
