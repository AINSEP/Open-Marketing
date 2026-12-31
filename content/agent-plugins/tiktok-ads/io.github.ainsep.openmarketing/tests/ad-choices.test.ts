import { expect, it } from 'vitest';
import { campaignChoices } from '../src/ad-choices.js';

it('maps campaign names and derives continuation from the page count', () => {
  const list = [{ campaign_id: '42', campaign_name: '  Launch  ' }];
  for (const total_page of [1, 2]) {
    expect(campaignChoices({ decoded: { data: { list, page_info: { total_page } } } })).toEqual({
      ok: true, value: { items: [{ id: '42', label: 'Launch' }], hasMore: total_page > 1 } });
  }
  expect(campaignChoices({ decoded: { data: { list: Array(101).fill(list[0]), page_info: { total_page: 1 } } } }))
    .toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } });
});

