import { expect, it } from 'vitest';
import { campaignDates, editFields, updateInput } from '../src/widgets/workspace-canvas/ui/CampaignDetail.rules.js';
import type { StudioRow } from '../src/shared/api/index.js';

it('shows the last day of a half-open flight, not the midnight that ends it', () => {
  const schedule = { timezone: 'UTC', window: { start: Date.UTC(2026, 11, 21), end: Date.UTC(2026, 11, 28) } };
  expect(campaignDates({ schedule, locale: 'en-US' })).toBe('Dec 21 – Dec 27');
});

it.each([
  { end: '2026-03-10', endEpoch: Date.UTC(2026, 2, 10, 7) },
  { end: '2026-03-11', endEpoch: Date.UTC(2026, 2, 11, 7) },
])('saves the entered dates at midnight in the selected time zone with end $end', ({ end, endEpoch }) => {
  const row: StudioRow = { id: 'campaign', title: 'Spring', detail: '', status: 'Draft', revision: 0,
    schedule: { timezone: 'UTC', window: { start: Date.UTC(2026, 2, 7), end: Date.UTC(2026, 2, 10) } } };
  const original = editFields({ row });
  const fields = { ...original, end, timezone: 'America/Los_Angeles' };
  const schedule = updateInput({ row, original, fields })?.patch.schedule;
  expect(schedule).toEqual({ timezone: fields.timezone, window: { start: Date.UTC(2026, 2, 7, 8), end: endEpoch } });
  expect(editFields({ row: { ...row, schedule } })).toMatchObject({ start: fields.start, end, timezone: fields.timezone });
});
