/** Host metadata projection for unchanged registry payloads; no plugin bytes or grants are mutated. */
import { z } from 'zod';
import { addonToolEffectsSchema, boundedJsonSchema } from '@open-marketing/contracts';
import { toolGenerationsSchema } from './addon-generation-hint.js';

const argumentKey = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** Host-owned form fields for one projected card; the card contract validates the result. */
const cardFieldsSchema = z.strictObject({ fields: z.array(boundedJsonSchema).max(16).optional(), secretFields: z.array(boundedJsonSchema).max(16).optional() });
export const toolArgumentConstraintsSchema = z.record(argumentKey, z.strictObject({
  path: z.tuple([argumentKey, argumentKey]), equals: z.number().int(),
}));
export const hostOverlaySchema = z.object({ hostedMcp: z.literal(true), capabilities: z.array(z.unknown()).max(100),
  oauth: boundedJsonSchema.optional(), toolEffects: z.record(z.string(), addonToolEffectsSchema), cardDefaults: z.record(z.string(), boundedJsonSchema),
  cardUrls: z.record(argumentKey, z.strictObject({ baseUrl: z.url().max(2048).optional(), helpUrl: z.url().max(2048).optional() })).optional(),
  cardFields: z.record(argumentKey, cardFieldsSchema).optional(),
  toolArgumentConstraints: toolArgumentConstraintsSchema.optional(),
  /** Generic priced-generation hints: no-submit price flag, job polling and media credit. */
  toolGenerations: toolGenerationsSchema.optional(),
  oauthClientCard: z.string().optional(),
  /** A card for a package that ships none. */
  addedCards: z.array(z.record(z.string(), boundedJsonSchema)).max(4).optional(),
  toolUnavailable: z.record(z.string(), z.string().max(512)), guidance: z.string().max(8192) });
export type HostOverlay = z.infer<typeof hostOverlaySchema>;
const toolsSchema = z.object({ allow: z.array(z.string()).max(100), read: z.array(z.string()).max(100), write: z.array(z.string()).max(100) });

/** Project the payload's own cards and tool lists into OM's namespace; explicit host policy wins.
 * @complexity <=100 servers/tools and <=32 cards, bounded JSON at the installed boundary.
 */
export function projectHostManifest(required: { manifest: Record<string, unknown>; overlay: HostOverlay }): Record<string, unknown> {
  const extensions = z.record(z.string(), z.unknown()).parse(required.manifest.extensions);
  const source = z.object({ providerPlugin: z.string().regex(/^[a-z0-9-]{1,64}$/).optional(), provides: z.array(z.string().max(128)).max(32).optional(),
    credentialCards: z.array(z.record(z.string(), boundedJsonSchema)).max(32).default([]),
    mcpServers: z.record(z.string(), z.union([
      z.object({ authMode: z.enum(['oauth', 'none']), defaultTools: toolsSchema }),
      z.object({ tovuAuthMode: z.enum(['oauth', 'none']), tovuDefaultTools: toolsSchema })
        .transform(server => ({ authMode: server.tovuAuthMode, defaultTools: server.tovuDefaultTools })),
    ])).default({}) }).parse(extensions.jini ?? extensions.tovu);
  const servers = Object.fromEntries(Object.entries(source.mcpServers).map(([id, server]) => [id, {
    authMode: server.authMode, unavailableTools: required.overlay.toolUnavailable, defaultTools: server.defaultTools,
    argumentConstraints: required.overlay.toolArgumentConstraints, generations: required.overlay.toolGenerations,
    // Host overlay effects may also name helper tools outside the plugin's allow list (e.g. a read-only price quote).
    riskHints: { ...required.overlay.toolEffects, ...Object.fromEntries(server.defaultTools.allow.map(tool => [tool,
      required.overlay.toolEffects[tool] ?? (server.defaultTools.read.includes(tool) ? ['read'] : ['write'])])) },
  }]));
  return { ...required.manifest, extensions: { ...extensions, 'io.github.ainsep.openmarketing': {
    hostedMcp: true, capabilities: required.overlay.capabilities, servers,
    credentialCards: (source.credentialCards.length ? source.credentialCards : required.overlay.addedCards ?? []).map(card => projectCredentialCard({ card, overlay: required.overlay })),
    // A plugin backed by a provider plugin keeps that link, so the host can find it by what it provides.
    ...(source.providerPlugin ? { providerPlugin: source.providerPlugin, provides: source.provides ?? [] } : {}),
  } } };
}

function projectCredentialCard({ card, overlay }: { card: Record<string, unknown>; overlay: HostOverlay }) {
  const target = typeof card.target === 'string' ? card.target : '';
  const projected: Record<string, unknown> = { ...card, ...overlay.cardDefaults, ...overlay.cardUrls?.[target] };
  if (overlay.oauthClientCard && projected.target === overlay.oauthClientCard) {
    delete projected.fields;
    delete projected.ownedApiLabel;
    projected.saveKind = 'oauth-client';
  }
  replaceCardFields({ projected, fields: overlay.cardFields?.[target] });
  if (typeof projected.permissions === 'string') projected.permissions = [projected.permissions.slice(0, 120)];
  return projected;
}

/** Apply declared host fields to the fresh projection after any OAuth-client conversion. */
function replaceCardFields({ projected, fields }: { projected: Record<string, unknown>; fields?: z.infer<typeof cardFieldsSchema> }): void {
  if (fields?.fields) projected.fields = fields.fields;
  if (fields?.secretFields) projected.secretFields = fields.secretFields;
}
