import type { BrowserBackendList, BrowserCompanionInstallation } from '@open-marketing/contracts';

/** The two AINSEP onboarding surfaces refer to this backend, not the owner's current browser choice. */
export function ainsepInstallation({ inventory }: { inventory?: BrowserBackendList['items'] }): BrowserCompanionInstallation {
  return inventory?.find(item => item.pluginId === 'ainsep-browser')?.installation ?? 'unavailable';
}
