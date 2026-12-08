import type { CampaignKey, TimeWindow } from '@open-marketing/contracts';

type InboxFilters = { leadId?: string; tag?: string; campaign?: CampaignKey; createdAt?: TimeWindow };

export function leadInboxHref({ leadId, tag, campaign, createdAt }: InboxFilters) {
    const params = new URLSearchParams({ tab: 'leads' });
    if (leadId) params.set('lead', leadId);
    if (tag) params.set('tag', tag);
    if (campaign) params.set('campaign', JSON.stringify(campaign));
    if (createdAt) params.set('createdAt', JSON.stringify(createdAt));
    return '#activity?' + params.toString();
}
