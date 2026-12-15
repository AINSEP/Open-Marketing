import { expect, it } from 'vitest';
import { campaignDates } from '../src/widgets/workspace-canvas/ui/CampaignDetail.rules.js';

it('shows the last day of a half-open flight, not the midnight that ends it', () => {
  const schedule = { timezone: 'UTC', window: { start: Date.UTC(2026, 11, 21), end: Date.UTC(2026, 11, 28) } };
  expect(campaignDates({ schedule, locale: 'en-US' })).toBe('Dec 21 – Dec 27');
});
