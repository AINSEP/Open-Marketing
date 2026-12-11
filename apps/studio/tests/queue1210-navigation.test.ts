import { expect, it } from 'vitest';
import { SOON_TARGETS } from '../src/shared/navigation/index.js';
import { pageTabWriteHandles, studioPageTabs } from '../src/shared/ui/page-tab-handles.js';

it('publishes all queue tabs as navigable and removes Inbox from Soon', () => {
  expect(studioPageTabs({ page: 'measure' })).toEqual(expect.arrayContaining(['results', 'reviews']));
  expect(studioPageTabs({ page: 'creative' })).toContain('saved-text');
  expect(studioPageTabs({ page: 'activity' })).toContain('privacy');
  expect(studioPageTabs({ page: '/inbox' })).toEqual(['comments', 'messages']);
  expect(pageTabWriteHandles).toEqual(expect.arrayContaining(['measure-tab-results', 'measure-tab-reviews',
    'creative-tab-saved-text', 'activity-tab-privacy', 'inbox-tab-comments', 'inbox-tab-messages']));
  expect(SOON_TARGETS.has('/inbox')).toBe(false);
});
