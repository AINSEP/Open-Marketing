const account = { id: 'act_123', account_id: '123', name: 'Fixture Ads', currency: 'USD', timezone_name: 'UTC' };
const shop = { ...account, id: 'act_456', account_id: '456', name: 'Fixture Shop' };
const page = { id: '456', instagram_business_account: { id: '789' } };
// One owned page with one lead form and one consented submission. The page token is synthetic.
const leadFormReads = {
  '/me/accounts': { data: [{ ...page, name: 'Fixture Page', access_token: 'EAAFixtureOnlyPageToken0123456789' }] },
  '/456/leadgen_forms': { data: [{ id: '900', name: 'Fixture sign-up form', status: 'ACTIVE' }] },
  '/900/leads': { data: [{ id: '906', created_time: '2026-01-05T10:00:00+0000',
    field_data: [{ name: 'full_name', values: ['Fixture Lead'] }, { name: 'email', values: ['lead@example.invalid'] }],
    custom_disclaimer_responses: [{ is_checked: '1' }] }] },
};

function insights({ selection, day }) {
  const isShop = selection === shop;
  return { data: [{ account_id: selection.account_id, account_currency: 'USD', date_start: day,
    date_stop: day, campaign_id: isShop ? '202' : '201', spend: isShop ? '4.56' : '12.34',
    impressions: isShop ? '2000' : '1000', clicks: isShop ? '71' : '23' }] };
}

export function graph({ path, dates, url, dual, deployment, attribution }) {
  const reads = {
    '/debug_token': { data: { is_valid: true, expires_at: 0, scopes: ['ads_read', 'ads_management', 'pages_show_list', 'pages_read_engagement', 'instagram_basic'] } },
    '/me/adaccounts': { data: dual ? [account, shop] : [account] },
    '/me/accounts': { data: [page] },
    '/456': page,
    '/act_123': { ...account, account_status: 1, funding_source: 'fixture-billing' },
    '/act_123/campaigns': { data: [{ id: '201', account_id: '123', effective_status: 'PAUSED', daily_budget: '1200' }] },
    '/act_123/ads': { data: [] },
    '/act_123/insights': readInsights({ selection: account, days: deployment ? [dates.lastWeekDay] : [dates.day], url, deployment }),
  };
  if (deployment) Object.assign(reads, leadFormReads);
  if (attribution) Object.assign(reads, {
    '/act_123/adsets': { data: [{ id: '204', account_id: '123', campaign_id: '201', promoted_object: { pixel_id: '205' } }] },
    '/act_123/adspixels': { data: [{ id: '205', code: '<!-- Fixture tracking tag, no third-party script -->' }] },
  });
  if (dual) Object.assign(reads, {
    '/act_456': { ...shop, account_status: 1, funding_source: 'fixture-billing' },
    '/act_456/campaigns': { data: [{ id: '202', account_id: '456', effective_status: 'PAUSED', daily_budget: '1200' }] },
    '/act_456/ads': { data: [] },
    '/act_456/insights': readInsights({ selection: shop, days: [dates.day], url }),
  });
  return Object.hasOwn(reads, path) ? reads[path] : undefined;
}

/** @param {{ selection: Parameters<typeof insights>[0]['selection'], days: string[], url: URL, deployment?: boolean }} required */
export function readInsights({ selection, days, url, deployment }) {
  const raw = url.searchParams.get('time_range');
  const window = parsedWindow({ raw });
  if (!window) return undefined;
  const { since, until } = window;
  const observed = days.filter(day => !since || day >= since && day <= until);
  const data = observed.flatMap(day => insights({ selection, day }).data);
  if (deployment && observed.length) data.push({ ...data[0], campaign_id: '202', impressions: '3000', clicks: '7' });
  return { data };
}

function parsedWindow({ raw }) {
  if (raw === null) return {};
  try {
    const value = JSON.parse(raw);
    const day = /^\d{4}-\d{2}-\d{2}$/;
    return day.test(value?.since) && day.test(value?.until) && value.since <= value.until ? value : undefined;
  } catch { /* Malformed fixture input cannot specify a date range. */ return undefined; }
}
