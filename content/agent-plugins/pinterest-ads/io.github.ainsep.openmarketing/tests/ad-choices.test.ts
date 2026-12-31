import { expect, it } from 'vitest';
import { campaignChoices, campaignChoicesRequest } from '../src/ad-choices.js';

it('requests one bounded page for the bound account and reports continuation', () => {
  expect(campaignChoicesRequest({ accountId: '12' })).toEqual({ method: 'GET',
    url: 'https://api.pinterest.com/v5/ad_accounts/12/campaigns?page_size=100' });
  const items = [{ id: '42', name: '  Launch  ' }, { id: '43', name: null }];
  expect(campaignChoices({ body: { items, bookmark: 'next' } })).toEqual({
    ok: true, value: { items: [{ id: '42', label: 'Launch' }, { id: '43', label: '43' }], hasMore: true } });
  expect(campaignChoices({ body: { items: [] } })).toEqual({ ok: true, value: { items: [], hasMore: false } });
});

it('returns a protocol failure for oversized or malformed pages', () => {
  for (const items of [Array(101).fill({ id: '42', name: 'Launch' }), [{ name: 'Missing identifier' }]]) {
    expect(campaignChoices({ body: { items } })).toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } });
  }
});

