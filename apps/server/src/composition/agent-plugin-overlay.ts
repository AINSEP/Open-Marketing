/** Host metadata projection for unchanged registry payloads; no plugin bytes or grants are mutated. */
import { z } from 'zod';
import { addonToolEffectsSchema, boundedJsonSchema } from '@open-marketing/contracts';

const argumentKey = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const toolArgumentConstraintsSchema = z.record(argumentKey, z.strictObject({
  path: z.tuple([argumentKey, argumentKey]), equals: z.number().int(),
}));
export const hostOverlaySchema = z.object({ hostedMcp: z.literal(true), admitted: z.boolean(), capabilities: z.array(z.unknown()).max(100),
  oauth: boundedJsonSchema, toolEffects: z.record(z.string(), addonToolEffectsSchema), cardDefaults: z.record(z.string(), boundedJsonSchema),
  toolArgumentConstraints: toolArgumentConstraintsSchema.optional(),
  toolUnavailable: z.record(z.string(), z.string().max(512)), guidance: z.string().max(8192) });
export type HostOverlay = z.infer<typeof hostOverlaySchema>;
const toolsSchema = z.object({ allow: z.array(z.string()).max(100), read: z.array(z.string()).max(100), write: z.array(z.string()).max(100) });
const authModeSchema = z.enum(['oauth', 'none']);
const legacyServerSchema = z.object({ tovuAuthMode: authModeSchema, tovuDefaultTools: toolsSchema });
const registryServerSchema = z.union([
  z.object({ authMode: authModeSchema, defaultTools: toolsSchema }),
  legacyServerSchema.transform(legacy => ({ authMode: legacy.tovuAuthMode, defaultTools: legacy.tovuDefaultTools })),
]);
const registryExtensionSchema = z.object({ credentialCards: z.array(z.record(z.string(), boundedJsonSchema)).max(32),
  mcpServers: z.record(z.string(), registryServerSchema) });

/** Project the payload's own cards and tool lists into OM's namespace; explicit host policy wins.
 * @complexity <=100 servers/tools and <=32 cards, bounded JSON at the installed boundary.
 */
export function projectHostManifest(required: { manifest: Record<string, unknown>; overlay: HostOverlay }): Record<string, unknown> {
  const extensions = z.record(z.string(), z.unknown()).parse(required.manifest.extensions);
  const source = registryExtensionSchema.parse(extensions.jini ?? extensions.tovu);
  const servers = Object.fromEntries(Object.entries(source.mcpServers).map(([id, server]) => [id, {
    authMode: server.authMode, unavailableTools: required.overlay.toolUnavailable, defaultTools: server.defaultTools,
    argumentConstraints: required.overlay.toolArgumentConstraints,
    riskHints: Object.fromEntries(server.defaultTools.allow.map(tool => [tool,
      required.overlay.toolEffects[tool] ?? (server.defaultTools.read.includes(tool) ? ['read'] : ['write'])])),
  }]));
  return { ...required.manifest, extensions: { ...extensions, 'io.github.ainsep.openmarketing': {
    hostedMcp: true, admitted: required.overlay.admitted, capabilities: required.overlay.capabilities, servers,
    credentialCards: source.credentialCards.map(card => ({ ...card, ...required.overlay.cardDefaults })),
  } } };
}
