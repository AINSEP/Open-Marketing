import { agentSubHandle } from '@jini-ai/core/agent-handles';

export function pageTabHandle({ page, kind, id }: { page: string; kind: 'tab' | 'panel'; id: string }): string {
  return agentSubHandle({ base: page.replace(/^\//, '').replaceAll('/', '-') + '-' + kind, action: id });
}

// Update this allowlist when adding a Studio tab.
const tabsByPage = {
  creative: ['brand-profile', 'generations', 'saved-text'], 'media-library': ['library', 'trash'],
  measure: ['results', 'campaign-results', 'tracking-setup'], observability: ['pages', 'requests', 'database', 'jobs', 'startup', 'assistant-runs'], settings: ['local-access', 'chart-renderer', 'budget-alerts', 'allowance', 'language', 'privacy', 'developer'],
  '/inbox': ['comments', 'messages'],
  activity: ['leads', 'alerts', 'activity'], '/addons/plugins': ['installed', 'add'],
  '/addons/skills': ['installed', 'add'], '/addons/agent-plugins': ['installed', 'advanced', 'add'],
  '/marketplace/plugins': ['plugins', 'agent-plugins'], '/marketplace/creators': ['ugc', 'influencers', 'affiliates', 'on-camera', 'local'],
  '/marketplace/sponsorships': ['newsletters', 'podcasts', 'streams'],
  '/marketplace/freelancers': ['video-editors', 'designers', 'copywriters', 'voice-over', 'translators', 'social-media', 'media-buyers'],
} as const;

export function studioPageTabs({ page }: { page: string }): readonly string[] {
  return Object.hasOwn(tabsByPage, page) ? tabsByPage[page as keyof typeof tabsByPage] : [];
}

export const pageTabWriteHandles: readonly string[] = Object.entries(tabsByPage).flatMap(([page, ids]) => ids.map(id => pageTabHandle({ page, kind: 'tab', id })));
