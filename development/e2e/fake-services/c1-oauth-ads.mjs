import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loopback, paths, until } from '../environment.mjs';
import { seedBindings } from './c1-ad-status.mjs';

const providers = [
  { pluginId: 'google-ads', externalId: '1234567890', tokenUrl: 'https://oauth2.googleapis.com/token' },
  { pluginId: 'linkedin-ads', externalId: '123', tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken' },
];
const gbpLocation = 'accounts/111/locations/222';
const gbpProviders = [{ pluginId: 'google-business-profile', externalId: gbpLocation, tokenUrl: 'https://oauth2.googleapis.com/token' }];
const routes = '/api/addons/v1/integrations/oauth';
const fixtureCode = 'c1-synthetic-authorization-code';
const fakeClient = { clientId: 'c1-fixture-client', clientSecret: 'c1-fixture-client-secret' };

function configureTokenExchange({ oauth, providers }) {
  const refuse = oauth.fetchFn;
  /** @param {{ url: string | URL | Request }} required @param {RequestInit} [init] */
  const exchange = ({ url }, init) => {
    const exact = providers.some(({ tokenUrl }) => String(url) === tokenUrl);
    if (exact && init?.method === 'POST' && new URLSearchParams(String(init.body)).get('code') === fixtureCode)
      return Promise.resolve(Response.json({ access_token: 'c1-fixture-access-token', refresh_token: 'c1-fixture-refresh-token',
        expires_in: 3600, token_type: 'Bearer' }));
    return refuse({ url }, init);
  };
  oauth.fetchFn = exchange;
}

async function ownerPost({ origin, ownerToken, route, body }) {
  const reply = await fetch(origin + routes + route, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { authorization: 'Bearer ' + ownerToken, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert(reply.ok, 'Fixture OAuth owner route failed: ' + route + ' (' + reply.status + ')');
  const result = await reply.json();
  assert(result.ok, 'Fixture OAuth owner route did not complete: ' + route);
  return result.value;
}

async function connect({ origin, ownerToken, provider }) {
  const { pluginId } = provider;
  await ownerPost({ origin, ownerToken, route: '/client', body: { pluginId, client: fakeClient } });
  const started = await ownerPost({ origin, ownerToken, route: '/start', body: { pluginId } });
  assert.equal(started.status, 'completed');
  const authorization = new URL(started.output.authorizationUrl);
  const state = authorization.searchParams.get('state');
  assert(state, 'Fixture authorization had no state');
  const redirect = new URL(authorization.searchParams.get('redirect_uri'));
  assert.equal(redirect.href, origin + routes + '/callback');
  redirect.searchParams.set('state', state);
  redirect.searchParams.set('code', fixtureCode);
  const callback = await fetch(redirect, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  assert(callback.ok, 'Synthetic OAuth callback failed: ' + pluginId + ' (' + callback.status + ')');
  await callback.body?.cancel();
  return { ...provider, connectionId: started.output.transactionId };
}

async function seedOAuth({ state, owner, database, providers }) {
  const { serverUrl } = JSON.parse(await readFile(join(state, 'server.json'), 'utf8'));
  const { token: ownerToken } = JSON.parse(await readFile(owner, 'utf8'));
  const { origin } = loopback({ address: serverUrl });
  const accounts = [];
  for (const provider of providers) accounts.push(await connect({ origin, ownerToken, provider }));
  // Let boot's alert scan finish without bound accounts. These lanes do not fixture background metrics.
  const settled = database.prepare("SELECT 1 FROM job WHERE operation = 'alerts.evaluate' AND state = 'succeeded' LIMIT 1");
  await until({ label: 'initial alert evaluation', check: () => settled.get() });
  seedBindings({ database, accounts });
}

function configureOAuthSeed({ io, providers }) {
  const state = process.env.OM_STATE_ROOT;
  const { db, owner } = paths({ state });
  const open = io.openSqlite;
  let database;
  // The fixture server installs its refusal port after registering lane setup. Replace only the
  // exact exchange at boot, and retain that refusal for all other operations.
  io.openSqlite = ({ path }) => {
    const opened = open({ path });
    if (path === db) {
      database = opened;
      configureTokenExchange({ oauth: io.oauth, providers });
    }
    return opened;
  };
  io.catalogEvidence = () => seedOAuth({ state, owner, database, providers }).catch(error => {
    const message = /^Fixture OAuth owner route |^Synthetic OAuth callback |^Fixture authorization /.test(error.message) ? error.message : error.code ?? error.name;
    process.stderr.write('C1 fixture OAuth setup failed (' + message + ')\n');
    throw error;
  });
}

const customer = { id: '1234567890', currencyCode: 'USD', timeZone: 'America/Los_Angeles', testAccount: true };
const campaign = { id: '201', status: 'PAUSED', primaryStatus: 'PAUSED' };
const campaignBudget = { period: 'DAILY', amountMicros: '50000000', explicitlyShared: false };
const metrics = { costMicros: '12450000', clicks: '29', impressions: '1230', conversions: '1.25' };
const rsa = {
  headlines: ['Book a tune-up', 'Fixture workshop', 'Reserve a service'].map(text => ({ text })),
  descriptions: ['Reserve a tune-up in the fixture.', 'See appointment options.'].map(text => ({ text })),
};
const hierarchyCampaign = { ...campaign, name: 'Fixture Search campaign', advertisingChannelType: 'SEARCH', manualCpc: {},
  startDateTime: '2026-03-08 12:00:00', endDateTime: '2026-03-09 12:00:00',
  containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
  geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' },
  networkSettings: { targetGoogleSearch: true, targetPartnerSearchNetwork: false, targetSearchNetwork: false, targetContentNetwork: false },
};
const leadForm = { id: '900', resourceName: 'customers/1234567890/assets/900', leadFormAsset: { headline: 'Fixture sign-up form' } };
const leadSubmission = { id: '906', resourceName: 'customers/1234567890/leadFormSubmissionData/906', asset: leadForm.resourceName,
  submissionDateTime: '2026-01-05 10:00:00+00:00', leadFormSubmissionFields: [
    { fieldType: 'FULL_NAME', fieldValue: 'Fixture Lead' }, { fieldType: 'EMAIL', fieldValue: 'google-lead@example.invalid' },
  ] };
const googleReads = [
  [/^SELECT customer\.id, customer\.descriptive_name FROM customer LIMIT 2$/, [{ customer: { ...customer, descriptiveName: 'Fixture Shop' } }]],
  [/^SELECT asset\.id, asset\.resource_name, asset\.name, asset\.lead_form_asset\.headline FROM asset WHERE asset\.type = 'LEAD_FORM' LIMIT 2501$/, [{ asset: leadForm }]],
  [/^SELECT lead_form_submission_data\..* FROM lead_form_submission_data WHERE lead_form_submission_data\.asset = 'customers\/1234567890\/assets\/900'$/, [{ leadFormSubmissionData: leadSubmission }]],
  [/^SELECT campaign\.id, campaign\.name FROM campaign WHERE /, [{ campaign: { id: '201', name: 'Fixture Search campaign' } }]],
  [/^SELECT customer\.id, customer\.currency_code, customer\.time_zone(?:, customer\.test_account)? FROM customer(?: LIMIT 2)?$/, [{ customer }]],
  [/^SELECT customer\.id, customer\.remarketing_setting\.google_global_site_tag FROM customer LIMIT 2$/, [
    { customer: { id: customer.id, remarketingSetting: { googleGlobalSiteTag: '<!-- Fixture Google tag -->' } } },
  ]],
  [/^SELECT customer\.id, customer\.currency_code, customer\.time_zone, campaign\.id, campaign\.status, campaign\.primary_status, .* FROM campaign WHERE campaign\.id IN \(201\) LIMIT 101$/, [
    { customer, campaign, campaignBudget },
  ]],
  [/^SELECT customer\.id, campaign\.id, ad_group_ad\.ad\.id FROM ad_group_ad WHERE campaign\.id IN \(201\) AND .*LIMIT 1001$/, []],
  [/^SELECT segments\.date, metrics\.cost_micros, metrics\.clicks, metrics\.impressions FROM customer WHERE segments\.date >= '2026-03-08' AND segments\.date < '2026-03-09'$/, [
    { segments: { date: '2026-03-08' }, metrics },
  ]],
  [/^SELECT campaign\.id, ad_group\.id, search_term_view\.search_term, .* FROM search_term_view WHERE campaign\.id = 201 AND .*LIMIT 51$/, [
    { campaign, adGroup: { id: '301' }, searchTermView: { searchTerm: 'fixture tune-up', status: 'NONE' }, metrics },
  ]],
  [/^SELECT campaign\.id, campaign\.name, campaign\.status, .* FROM campaign WHERE campaign\.id = 201$/, [
    { campaign: hierarchyCampaign, campaignBudget: { ...campaignBudget, id: '501' } },
  ]],
  [/^SELECT ad_group\.id, ad_group\.status, ad_group\.cpc_bid_micros FROM ad_group WHERE campaign\.id = 201$/, [
    { adGroup: { id: '301', status: 'PAUSED', cpcBidMicros: '1000000' } },
  ]],
  [/^SELECT ad_group\.id, ad_group_ad\.status, .* FROM ad_group_ad WHERE campaign\.id = 201$/, [
    { adGroup: { id: '301' }, adGroupAd: { status: 'PAUSED', ad: { id: '401', finalUrls: ['https://fixture.example.test/service'], responsiveSearchAd: rsa } } },
  ]],
  [/^SELECT ad_group\.id, ad_group_criterion\.criterion_id, .* FROM ad_group_criterion WHERE campaign\.id = 201$/, [
    { adGroup: { id: '301' }, adGroupCriterion: { criterionId: '601', status: 'PAUSED', type: 'KEYWORD', negative: false, keyword: { text: 'tune-up', matchType: 'EXACT' } } },
  ]],
  [/^SELECT campaign_criterion\.type, campaign_criterion\.negative, .* FROM campaign_criterion WHERE campaign\.id = 201$/, []],
  [/^SELECT campaign\.id, campaign\.advertising_channel_type FROM campaign WHERE campaign\.id = 201 LIMIT 2$/, [
    { campaign: { id: '201', advertisingChannelType: 'SEARCH' } },
  ]],
  [/^SELECT campaign_criterion\.resource_name, .* FROM campaign_criterion WHERE campaign\.id = 201 AND .*keyword\.text = 'free jobs' LIMIT 2$/, [
    { campaignCriterion: { resourceName: 'customers/1234567890/campaignCriteria/201~602', negative: true, type: 'KEYWORD',
      keyword: { text: 'free jobs', matchType: 'EXACT' } } },
  ]],
];
const linkedinReads = {
  '/rest/adAccounts': { elements: [{ id: '123', name: 'Fixture LinkedIn account', status: 'ACTIVE', currency: 'USD', test: true }] },
  '/rest/adAccounts/123': { id: '123', currency: 'USD' },
  '/rest/adAccounts/123/adCampaigns': { results: { '321': { id: '321', account: 'urn:li:sponsoredAccount:123', status: 'PAUSED' } } },
};

function validatedOnly({ body }) {
  const { mutateOperations, partialFailure, validateOnly } = body;
  return validateOnly === true && partialFailure === false && Array.isArray(mutateOperations)
    && mutateOperations.length > 0 && mutateOperations.some(({ campaignOperation }) => campaignOperation?.create?.status === 'PAUSED');
}

async function googleFixture({ request, url }) {
  if (request.method === 'GET' && url.href === 'https://googleads.googleapis.com/v26/customers:listAccessibleCustomers')
    return Response.json({ resourceNames: ['customers/1234567890'] });
  const base = 'https://googleads.googleapis.com/v26/customers/1234567890/googleAds:';
  if (request.method !== 'POST') return;
  if (url.href === base + 'mutate' && validatedOnly({ body: await request.clone().json() })) return Response.json({});
  if (url.href !== base + 'search') return;
  const { query } = await request.clone().json();
  if (/FROM customer_client /.test(query)) return Response.json({ results: [{ customerClient: { id: '1234567890', descriptiveName: 'Fixture Shop', level: '0' } }] });
  const matched = googleReads.find(([pattern]) => typeof query === 'string' && pattern.test(query));
  if (matched) return Response.json({ results: matched[1] });
}

async function adFixture({ request }) {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.origin === 'https://api.linkedin.com' && Object.hasOwn(linkedinReads, url.pathname))
    return Response.json(linkedinReads[url.pathname]);
  return googleFixture({ request, url });
}

/** The one Business Profile write the publish case approves; anything else stays refused. */
async function businessPublishFixture({ request }) {
  if (request.method !== 'POST' || request.url !== 'https://mybusiness.googleapis.com/v4/' + gbpLocation + '/localPosts') return;
  if (request.headers.get('authorization') !== 'Bearer c1-fixture-access-token') return;
  const body = await request.clone().json();
  if (body.topicType === 'STANDARD' && body.summary === 'Synthetic Business Profile publish')
    return Response.json({ name: gbpLocation + '/localPosts/333', state: 'LIVE' });
}

/** One review that shows the reply once it is sent. Any other write stays refused. */
function businessReviewFixture() {
  const url = 'https://businessprofilereviews.googleapis.com/v1alpha/locations/222/reviews';
  const review = { name: 'locations/222/reviews/review-one', reviewer: { displayName: 'Fixture Reviewer' }, starRating: 4,
    comment: 'Synthetic helpful service', createTime: '2026-12-01T10:00:00Z', updateTime: '2026-12-02T12:00:00Z' };
  let reviewReply;
  const current = () => ({ ...review, ...reviewReply && { reviewReply } });
  return async ({ request }) => {
    if (request.headers.get('authorization') !== 'Bearer c1-fixture-access-token') return;
    if (request.method === 'GET' && request.url === url + '?pageSize=5') return Response.json({ reviews: [current()] });
    if (request.method === 'GET' && request.url === url + '/review-one') return Response.json(current());
    if (request.method !== 'PATCH' || request.url !== url + '/review-one/reply?updateMask=comment') return;
    const { comment } = await request.clone().json();
    if (comment !== 'Synthetic thank you') return;
    reviewReply = { comment, updateTime: '2026-12-04T10:00:00Z', reviewReplyState: 'APPROVED' };
    return Response.json(reviewReply);
  };
}

export function configureOAuthAdCoverage({ io, scenario }) {
  const lanes = { '70-oauthads': { providers, answer: adFixture }, '72-google': { providers, answer: adFixture },
    '91-google': { providers: providers.slice(0, 1), answer: adFixture },
    '92-accounts': { providers, answer: adFixture }, '98-publish': { providers: gbpProviders, answer: businessPublishFixture },
    '98-reviews': { providers: gbpProviders, answer: businessReviewFixture() },
    // Its account and campaign reads come from the c1-ad-status fixtures underneath.
    '88-linkedin': { providers: providers.filter(({ pluginId }) => pluginId === 'linkedin-ads'), answer: async () => undefined } };
  const lane = lanes[scenario];
  if (!lane) return;
  configureOAuthSeed({ io, providers: lane.providers });
  const fallback = io.agentPlugins.fetch;
  /** @type {typeof globalThis.fetch} */
  const guarded = async (input, init) => await lane.answer({ request: new Request(input, init) }) ?? fallback(input, init);
  io.agentPlugins.fetch = guarded;
}
