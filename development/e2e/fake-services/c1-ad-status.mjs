import assert from 'node:assert/strict';
import { paths } from '../environment.mjs';

const tiktok = 'https://business-api.tiktok.com/open_api/v1.3/';
const accountId = '123';
const snapAccount = '11111111-1111-1111-1111-111111111111';
const snapCampaign = '22222222-2222-2222-2222-222222222222';
const bindings = {
  '88-reddit': { 'reddit-ads': 'a2_fixture' },
  '88-pinterest': { 'pinterest-ads': accountId },
  // LinkedIn signs in by OAuth only, so c1-oauth-ads makes the connection and its binding; only the reads are here.
  '88-linkedin': {},
  '88-tiktok': { 'tiktok-ads': accountId },
  '67-adstatus': { 'kakao-ads': accountId, 'line-ads': accountId, 'tiktok-ads': accountId },
  '69-adstatus': { 'pinterest-ads': accountId, 'reddit-ads': 'a2_fixture', 'snapchat-ads': snapAccount,
    'naver-ads': '222', 'x-ads': 'abc1', 'yandex-direct': accountId },
};
const reads = {
  'https://apis.moment.kakao.com/openapi/v4/campaigns/11': {
    id: 11, adAccountId: 123, config: 'OFF', systemConfig: 'ON', isDailyBudgetAmountOver: false, status: ['OFF'],
  },
  'https://ads.line.me/api/v3/adaccounts/123/campaigns': {
    datas: [{ id: 456, configuredStatus: 'ACTIVE', deliveryStatus: 'NOT_APPROVED',
      deliveryStatusReasons: [{ code: 'CREATIVE_REVIEW_NOT_APPROVED', description: 'Fixture policy review' }] }],
    paging: { page: 1, size: 100, totalElements: 1 },
  },
  'https://ads.line.me/api/v3/groups/fixture-group/adaccounts': {
    datas: [{ id: 123, name: 'Fixture account', country: 'JP', currency: 'JPY', timezone: 'Asia/Tokyo' }],
    paging: { page: 1, size: 100, totalElements: 1 },
  },
  [tiktok + 'campaign/get/']: { code: 0, data: {
    list: [{ advertiser_id: accountId, campaign_id: '11', campaign_name: 'Fixture campaign', operation_status: 'DISABLE' }],
    page_info: { page: 1, page_size: 100, total_page: 1, total_number: 1 },
  } },
  [tiktok + 'advertiser/info/']: { code: 0, data: { list: [
    { advertiser_id: accountId, advertiser_name: 'Fixture advertiser', currency: 'USD', timezone: 'America/Los_Angeles' },
  ] } },
  'https://ads-api.reddit.com/api/v3/ad_accounts/a2_fixture': { data: { id: 'a2_fixture', name: 'Fixture account', currency: 'USD' } },
  'https://ads-api.reddit.com/api/v3/ad_accounts/a2_fixture/campaigns': { data: [{ id: '456', name: 'Fixture campaign' }] },
  'https://api.pinterest.com/v5/ad_accounts': { items: [{ id: '123', name: 'Fixture account' }] },
  'https://api.pinterest.com/v5/ad_accounts/123/campaigns': { items: [{ id: '456', name: 'Fixture campaign' }] },
  'https://api.linkedin.com/rest/adAccounts': { elements: [{ id: 123, name: 'Fixture account' }] },
  'https://api.linkedin.com/rest/adAccounts/123/adCampaigns': { elements: [{ id: 456, name: 'Fixture campaign' }] },
  'https://api.pinterest.com/v5/ad_accounts/123/campaigns/456': { id: '456', ad_account_id: accountId, status: 'PAUSED' },
  'https://api.pinterest.com/v5/ad_accounts/123/ads': { items: [] },
  'https://ads-api.reddit.com/api/v3/campaigns/456': {
    data: { id: '456', account_id: 'a2_fixture', configured_status: 'ACTIVE', effective_status: 'REJECTED' },
  },
  ['https://adsapi.snapchat.com/v1/campaigns/' + snapCampaign]: { request_status: 'SUCCESS', campaigns: [{
    sub_request_status: 'SUCCESS',
    campaign: { id: snapCampaign, ad_account_id: snapAccount, status: 'ACTIVE', delivery_status: ['DELIVERING'] },
  }] },
  'https://api.searchad.naver.com/ncc/campaigns/cmp-fixture-1': {
    nccCampaignId: 'cmp-fixture-1', customerId: 222, name: 'Fixture campaign', campaignTp: 'WEB_SITE', status: 'PAUSED', userLock: true,
  },
  'https://api.searchad.naver.com/ncc/adgroups': [],
  'https://ads-api.x.com/12/accounts/abc1/campaigns': { request: { params: { account_id: 'abc1' } }, next_cursor: null,
    data: [{ id: 'camp1', currency: 'USD', deleted: false, entity_status: 'ACTIVE', servable: true, reasons_not_servable: [] }] },
};

const yandexReads = {
  'https://api.direct.yandex.com/json/v501/clients': { result: { Clients: [{ ClientId: 123, Login: 'fixture-client', Currency: 'RUB' }] } },
  'https://api.direct.yandex.com/json/v501/campaigns': { result: { Campaigns: [
    { Id: 11, Currency: 'RUB', Status: 'REJECTED', State: 'OFF', StatusPayment: 'ALLOWED', StatusClarification: 'Fixture moderation' },
  ] } },
};

/** These adapters expose a bound-account reader but not account discovery. Seed just the
 * synthetic binding in the disposable workspace. Owner API seeds install the credentials.
 * Product admission, credential resolution, transport and output decoding still run. */
export function seedBindings({ database, accounts }) {
  const scopes = database.prepare('SELECT owner_id, workspace_id FROM workspace').all();
  assert.equal(scopes.length, 1, 'Campaign status fixture needs a single scratch workspace');
  const { owner_id, workspace_id } = scopes[0];
  const remember = database.prepare('INSERT INTO workspace_connection_scope (owner_id, workspace_id, connection_id) VALUES (?, ?, ?)');
  const bind = database.prepare(`INSERT INTO workspace_account_binding
    (id, owner_id, workspace_id, connection_id, external_account_id, plugin_id) VALUES (?, ?, ?, ?, ?, ?)`);
  database.transaction(() => {
    for (const { pluginId, externalId, connectionId } of accounts) {
      remember.run(owner_id, workspace_id, connectionId);
      bind.run(connectionId, owner_id, workspace_id, connectionId, externalId, pluginId);
    }
  })();
}

function prepareBindings({ io, accounts }) {
  const { openSqlite, ready } = io;
  const { db } = paths({ state: process.env.OM_STATE_ROOT });
  let database;
  io.openSqlite = ({ path }) => {
    const opened = openSqlite({ path });
    if (path === db) database = opened;
    return opened;
  };
  io.ready = ({ studioUrl }) => {
    assert(database, 'Missing scratch database');
    seedBindings({ database, accounts: Object.entries(accounts).map(([pluginId, externalId]) =>
      ({ pluginId, externalId, connectionId: 'fixture-' + pluginId })) });
    ready({ studioUrl });
  };
}

export function configureAdStatusCoverage({ io, scenario }) {
  if (!Object.hasOwn(bindings, scenario)) return;
  prepareBindings({ io, accounts: bindings[scenario] });
  const fallback = io.agentPlugins.fetch;
  /** @type {typeof globalThis.fetch} */
  const guarded = async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    const key = origin + pathname;
    if (request.method === 'GET' && Object.hasOwn(reads, key)) return Response.json(reads[key]);
    if (scenario === '69-adstatus' && request.method === 'POST' && Object.hasOwn(yandexReads, key)) {
      // The vendor uses POST even for its read-only "get" method.
      const { method } = await request.clone().json();
      if (method === 'get') return Response.json(yandexReads[key]);
    }
    return fallback(input, init);
  };
  io.agentPlugins.fetch = guarded;
}
