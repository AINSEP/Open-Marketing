import { expect, it } from 'vitest';
import { leadInboxHref } from '../src/om-tools/lead-links.js';

it('round trips inbox filters without interpreting tag punctuation as another filter', () => {
    expect(leadInboxHref({})).toBe('#activity?tab=leads');
    const campaign = { pluginId: 'ads', accountId: 'a', vendorCampaignId: 'urn:1' };
    const createdAt = { start: 100, end: 200 };
    const href = leadInboxHref({ leadId: 'one', tag: 'A+B &lead=two#', campaign, createdAt });
    expect([...new URLSearchParams(href.split('?')[1])]).toEqual([
        ['tab', 'leads'], ['lead', 'one'], ['tag', 'A+B &lead=two#'],
        ['campaign', JSON.stringify(campaign)], ['createdAt', JSON.stringify(createdAt)],
    ]);
});
