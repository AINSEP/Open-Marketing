import { useT } from '@jini-ai/ui';
import { useMemo } from 'react';
import type { ReactNode } from 'react';
import type { MarketplaceNavigationTarget } from '@open-marketing/contracts';
import type { PageTabsProps } from '../../../shared/ui/index.js';

export type PlannedTarget = Exclude<MarketplaceNavigationTarget, '/marketplace/plugins'>;
type PlannedTab = { readonly id: string; readonly label: string };

/** One tab per future listing on each marketplace page; the English label is the translation key. */
const PLANNED: Readonly<Record<PlannedTarget, readonly PlannedTab[]>> = {
  '/marketplace/creators': [
    { id: 'ugc', label: 'UGC creators' }, { id: 'influencers', label: 'Influencers' }, { id: 'affiliates', label: 'Affiliates and ambassadors' },
    { id: 'on-camera', label: 'On-camera talent' }, { id: 'local', label: 'Local and event help' },
  ],
  '/marketplace/sponsorships': [{ id: 'newsletters', label: 'Newsletters' }, { id: 'podcasts', label: 'Podcasts' }, { id: 'streams', label: 'Streams' }],
  '/marketplace/freelancers': [
    { id: 'video-editors', label: 'Video editors' }, { id: 'designers', label: 'Designers' }, { id: 'copywriters', label: 'Copywriters' },
    { id: 'voice-over', label: 'Voice-over artists' }, { id: 'translators', label: 'Translators' },
    { id: 'social-media', label: 'Social media managers' }, { id: 'media-buyers', label: 'Media buyers' },
  ],
};

/** Translated, stable tab list for a placeholder marketplace page; every tab shows the same panel.
 * Each PLANNED list has at least two entries, which is what PageTabs requires.
 */
export function usePlannedTabs(required: { readonly target: PlannedTarget; readonly content: ReactNode }): PageTabsProps['tabs'] {
  const t = useT();
  const { target, content } = required;
  return useMemo(() => PLANNED[target].map(tab => ({ id: tab.id, label: t(tab.label), content })) as unknown as PageTabsProps['tabs'], [target, content, t]);
}
