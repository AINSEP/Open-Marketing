import type { BrowserBackendList } from '@open-marketing/contracts';

type Backend = BrowserBackendList['items'][number];
type CompanionBackend = Backend & { companion: NonNullable<Backend['companion']> };

/** Discover onboarding metadata without consulting the owner's current backend choice. */
export function browserCompanion({ inventory }: { inventory?: BrowserBackendList['items'] }): CompanionBackend | undefined {
  return inventory?.find((item): item is CompanionBackend => item.companion !== undefined);
}
