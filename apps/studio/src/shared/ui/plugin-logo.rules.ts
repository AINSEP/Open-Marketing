import { cardSchema, digestSchema, idSchema } from '@open-marketing/contracts';
import type { CredentialCard } from '@open-marketing/contracts';

export type PluginLogoAsset = Pick<CredentialCard, 'pluginId' | 'icon' | 'iconDigest'>;

/** Use initials for multiword names and the first two letters for single-word names. */
export function pluginMonogram({ name }: { name: string }): string {
  const [first = '', second] = name.normalize('NFC').match(/\p{L}+/gu) ?? [];
  const [initial, following] = Array.from(first);
  if (!initial) return '··';
  const next = second ? Array.from(second)[0] : following;
  return Array.from((initial + (next ?? initial)).toUpperCase()).slice(0, 2).join('');
}

/** The path is a declaration to validate. Only the host's digest-addressed route is an image source. */
export function pluginLogoSource({ pluginId, icon, iconDigest }: PluginLogoAsset): string | null {
  if (!icon?.endsWith('.png') || !cardSchema.shape.icon.safeParse(icon).success) return null;
  const id = idSchema.safeParse(pluginId);
  const digest = digestSchema.safeParse(iconDigest);
  if (!id.success || !digest.success) return null;
  return '/api/addons/v1/integrations/credential-asset?' + new URLSearchParams({ pluginId: id.data, digest: digest.data });
}

export function findPluginLogo({ cards, pluginId }: { cards: readonly PluginLogoAsset[]; pluginId: string }): PluginLogoAsset | undefined {
  return cards.find(card => card.pluginId === pluginId && pluginLogoSource(card) !== null);
}
