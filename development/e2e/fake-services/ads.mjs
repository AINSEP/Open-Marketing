const account = { id: 'act_123', account_id: '123', name: 'Fixture Ads', currency: 'USD', timezone_name: 'UTC' };
const shop = { ...account, id: 'act_456', account_id: '456', name: 'Fixture Shop' };
const page = { id: '456', instagram_business_account: { id: '789' } };

function insights({ selection, day }) {
  const isShop = selection === shop;
  return { data: [{ account_id: selection.account_id, account_currency: 'USD', date_start: day,
    date_stop: day, campaign_id: isShop ? '202' : '201', spend: isShop ? '4.56' : '12.34',
    impressions: isShop ? '2000' : '1000', clicks: isShop ? '71' : '23' }] };
}

export function graph({ path, day, dual }) {
  const reads = {
    '/debug_token': { data: { is_valid: true, expires_at: 0, scopes: ['ads_read', 'ads_management', 'pages_show_list', 'pages_read_engagement', 'instagram_basic'] } },
    '/me/adaccounts': { data: dual ? [account, shop] : [account] },
    '/me/accounts': { data: [page] },
    '/456': page,
    '/act_123': { ...account, account_status: 1, funding_source: 'fixture-billing' },
    '/act_123/campaigns': { data: [{ id: '201', account_id: '123', effective_status: 'PAUSED', daily_budget: '1200' }] },
    '/act_123/ads': { data: [] },
    '/act_123/insights': insights({ selection: account, day }),
  };
  if (dual) Object.assign(reads, {
    '/act_456': { ...shop, account_status: 1, funding_source: 'fixture-billing' },
    '/act_456/campaigns': { data: [{ id: '202', account_id: '456', effective_status: 'PAUSED', daily_budget: '1200' }] },
    '/act_456/ads': { data: [] },
    '/act_456/insights': insights({ selection: shop, day }),
  });
  return Object.hasOwn(reads, path) ? reads[path] : undefined;
}
