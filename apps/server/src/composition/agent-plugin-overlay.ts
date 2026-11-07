/** Host metadata projection for unchanged registry payloads; no plugin bytes or grants are mutated. */
import { z } from 'zod';
import { parseAgentPluginMcpConfig, readAgentPluginPortableExtension } from '@jini-ai/agent-plugins/lifecycle';
import { addonToolEffectsSchema, boundedJsonSchema } from '@open-marketing/contracts';

export const hostOverlaySchema = z.object({ hostedMcp: z.literal(true), admitted: z.boolean(), capabilities: z.array(z.unknown()).max(100),
  oauth: boundedJsonSchema, toolEffects: z.record(z.string(), addonToolEffectsSchema), cardDefaults: z.record(z.string(), boundedJsonSchema),
  toolUnavailable: z.record(z.string(), z.string().max(512)), guidance: z.string().max(8192) });
export type HostOverlay = z.infer<typeof hostOverlaySchema>;
const toolsSchema = z.object({ allow: z.array(z.string()).max(100), read: z.array(z.string()).max(100), write: z.array(z.string()).max(100) });

const serverSchema = z.object({ authMode: z.enum(['oauth', 'none']), defaultTools: toolsSchema });

/** Project the payload's own cards and tool lists into OM's namespace; explicit host policy wins.
 * Jini selects portable `extensions.jini`, then legacy `extensions.tovu`; a present malformed portable
 * extension is refused, never replaced by legacy values. Cards stay raw because Jini's parsed cards
 * carry `providerId`, while OM's card contract needs raw `target` and its own fields.
 * @complexity <=100 servers/tools and <=32 cards, bounded JSON at the installed boundary.
 */
export function projectHostManifest(required: { manifest: Record<string, unknown>; mcpJson: unknown; overlay: HostOverlay }): Record<string, unknown> {
  const extensions = z.record(z.string(), z.unknown()).parse(required.manifest.extensions);
  const parsed = parseAgentPluginMcpConfig({ value: required.mcpJson }, { pluginManifest: required.manifest });
  // As external-mcp provisioning: a declared server Jini could not validate refuses the whole package.
  if (!parsed.ok || parsed.config.serverIds.length !== Object.keys(parsed.config.servers).length) throw new Error('Invalid agent plugin MCP metadata');
  const credentialCards = z.array(z.record(z.string(), boundedJsonSchema)).max(32).parse(readAgentPluginPortableExtension({ value: required.manifest })?.credentialCards);
  const servers = Object.fromEntries(Object.entries(parsed.config.servers).map(([id, declared]) => {
    const server = serverSchema.parse(declared);
    return [id, { authMode: server.authMode, unavailableTools: required.overlay.toolUnavailable, defaultTools: server.defaultTools,
      riskHints: Object.fromEntries(server.defaultTools.allow.map(tool => [tool,
        required.overlay.toolEffects[tool] ?? (server.defaultTools.read.includes(tool) ? ['read'] : ['write'])])) }];
  }));
  return { ...required.manifest, extensions: { ...extensions, 'io.github.ainsep.openmarketing': {
    hostedMcp: true, admitted: required.overlay.admitted, capabilities: required.overlay.capabilities, servers,
    credentialCards: credentialCards.map(card => ({ ...card, ...required.overlay.cardDefaults })),
  } } };
}
