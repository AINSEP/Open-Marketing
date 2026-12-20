import type { BrowserBackendList } from '@open-marketing/contracts';

export type BrowserCompanion = BrowserBackendList['items'][number];

export function browserCompanion({ inventory }: { inventory?: BrowserCompanion[] }): BrowserCompanion | undefined {
  return inventory?.find(item => item.installation === 'installed')
    ?? inventory?.find(item => item.installation === 'missing' && item.installUrl)
    ?? inventory?.find(item => item.installation !== undefined);
}
