import { expect, it } from 'vitest';
import { campaignChoices, campaignChoicesRequest } from '../src/ad-choices.js';

it('requests one bounded page for the bound account and reports continuation', () => {
  expect(campaignChoicesRequest({ accountId: '12' })).toEqual({ method: 'GET',
    url: 'https://ads-api.reddit.com/api/v3/ad_accounts/12/campaigns?page.size=100' });
  const data = [{ id: '42', name: '  Launch  ' }, { id: '43', name: null }];
  expect(campaignChoices({ body: { data, pagination: { next_url: 'https://next.invalid' } } })).toEqual({
    ok: true, value: { items: [{ id: '42', label: 'Launch' }, { id: '43', label: '43' }], hasMore: true } });
  expect(campaignChoices({ body: { data: [] } })).toEqual({ ok: true, value: { items: [], hasMore: false } });
});

it('returns a protocol failure for oversized or malformed pages', () => {
  for (const data of [Array(101).fill({ id: '42', name: 'Launch' }), [{ name: 'Missing identifier' }]]) {
    expect(campaignChoices({ body: { data } })).toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } });
  }
});

