import { expect, it } from 'vitest';
import { campaignChoices, campaignChoicesRequest } from '../src/ad-choices.js';

it('requests one bounded page for the bound account and reports continuation', () => {
  expect(campaignChoicesRequest({ accountId: '12' })).toEqual({ method: 'GET', restliMethod: 'FINDER',
    url: 'https://api.linkedin.com/rest/adAccounts/12/adCampaigns?q=search&pageSize=100&search=(status:(values:List(ACTIVE,PAUSED,DRAFT,COMPLETED)))' });
  const elements = [{ id: 42, name: '  Launch  ' }, { id: '43', name: '' }];
  expect(campaignChoices({ body: { elements, metadata: { nextPageToken: 'next' } } })).toEqual({
    ok: true, value: { items: [{ id: '42', label: 'Launch' }, { id: '43', label: '43' }], hasMore: true } });
  expect(campaignChoices({ body: { elements: [] } })).toEqual({ ok: true, value: { items: [], hasMore: false } });
});

it('returns a protocol failure for oversized or malformed pages', () => {
  for (const elements of [Array(101).fill({ id: '42', name: 'Launch' }), [{ name: 'Missing identifier' }]]) {
    expect(campaignChoices({ body: { elements } })).toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } });
  }
});

