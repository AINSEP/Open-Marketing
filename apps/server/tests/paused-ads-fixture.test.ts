import { expect, it } from 'vitest';
import { pausedAds } from '../../../development/e2e/fake-services/paused-ads.mjs';

it('serves the ad-set edge the campaign status read asks for, so the fixture guard stays quiet', () => {
    const ads = pausedAds({ creativeDigest: 'unused' });
    const fields = 'id,account_id,campaign_id,daily_budget';
    expect(ads.read({ path: '/act_123/adsets', fields })).toEqual({ data: [] });
    ads.authorize();
    ads.write({ path: '/act_123/adsets', body: new URLSearchParams({ status: 'PAUSED', campaign_id: '903', daily_budget: '500' }).toString() });
    expect(ads.read({ path: '/act_123/adsets', fields }))
        .toEqual({ data: [{ id: '904', account_id: '123', campaign_id: '903', daily_budget: '500' }] });
});
