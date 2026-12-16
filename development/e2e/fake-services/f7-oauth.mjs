import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { paths, loopback } from '../environment.mjs';
import { seedBindings } from './c1-ad-status.mjs';

const base = '/api/addons/v1/integrations/oauth';
const code = 'f7-synthetic-auth-code';
const secret = 'f7-synthetic-client-secret';
const access = 'f7-synthetic-access';
const meta = { pluginId: 'meta-ads', client: { clientId: '12345', configId: '999', clientSecret: secret } };
const google = { pluginId: 'google-ads', externalId: '1234567890', client: { clientId: 'f7-google', clientSecret: secret } };
const linkedin = { pluginId: 'linkedin-ads', externalId: '123', client: { clientId: 'f7-linkedin', clientSecret: secret } };
const tokenOrigins = new Set(['https://oauth2.googleapis.com/token', 'https://www.linkedin.com/oauth/v2/accessToken']);
const graph = 'https://graph.facebook.com/v26.0/';
const scopes = ['ads_read', 'ads_management', 'business_management', 'pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'];
const token = { access_token: access, token_type: 'Bearer', expires_in: 3600 };

function standardToken({ url, init }) {
  if (!tokenOrigins.has(String(url)) || init?.method !== 'POST') return;
  const body = new URLSearchParams(String(init.body));
  assert.equal(body.get('code'), code);
  assert.equal(body.get('client_secret'), secret);
  return Response.json({ ...token, refresh_token: 'f7-synthetic-refresh' });
}

function metaToken({ url, init }) {
  if (!String(url).startsWith(graph) || init?.method !== 'GET') return;
  const { pathname, searchParams: params } = new URL(url);
  if (pathname.endsWith('/debug_token')) {
    assert.equal(params.get('input_token'), access);
    assert.equal(params.get('access_token'), meta.client.clientId + '|' + secret);
    return Response.json({ data: { app_id: meta.client.clientId, type: 'USER', is_valid: true, expires_at: 0, data_access_expires_at: 0, scopes } });
  }
  if (!pathname.endsWith('/oauth/access_token')) return;
  assert.equal(params.get('client_secret'), secret);
  assert(params.get('code') === code || params.get('fb_exchange_token') === access);
  return Response.json(token);
}

async function accounts({ request }) {
  const { origin, pathname } = new URL(request.url);
  if (request.method === 'GET' && origin + pathname === graph + 'me/adaccounts')
    return Response.json({ data: [{ id: 'act_123', account_id: '123', name: 'F7 Meta fixture', currency: 'USD', timezone_name: 'UTC', account_status: 1 }] });
  if (request.method === 'GET' && origin + pathname === 'https://api.linkedin.com/rest/adAccounts')
    return Response.json({ elements: [{ id: linkedin.externalId, name: 'F7 LinkedIn fixture', currency: 'USD', status: 'ACTIVE', test: true }] });
  // The background metrics sync may poll LinkedIn reporting once the account connects; answer empty instead of tripping the outside-host guard.
  if (request.method === 'GET' && origin + pathname === 'https://api.linkedin.com/rest/adAnalytics')
    return Response.json({ elements: [] });
  if (request.method === 'GET' && origin + pathname === 'https://api.linkedin.com/rest/adAccounts/123')
    return Response.json({ id: linkedin.externalId, currency: 'USD' });
  if (request.method !== 'POST' || origin + pathname !== 'https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search') return;
  const { query } = await request.clone().json();
  assert.match(query, /^SELECT customer\.id, customer\.currency_code, customer\.time_zone(?:, customer\.test_account)? FROM customer(?: LIMIT 2)?$/);
  return Response.json({ results: [{ customer: { id: google.externalId, currencyCode: 'USD', timeZone: 'UTC', testAccount: true } }] });
}

async function ownerRequest({ origin, owner, route, body }) {
  const response = await fetch(origin + base + route, { redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { authorization: 'Bearer ' + owner, origin, 'content-type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  assert(response.ok, 'OAuth fixture owner request failed at ' + route + ' (' + response.status + ')');
  const result = await response.json();
  assert(result.ok);
  return result.value;
}

async function consent({ origin, owner, provider }) {
  const { pluginId, client } = provider;
  const send = ({ route, body }) => ownerRequest({ origin, owner, route, body });
  const clientBody = { pluginId, client };
  // Local access starts open, so same-origin loopback needs no credential; a foreign origin is still refused.
  const crossOrigin = await fetch(origin + base + '/client', { method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { origin: 'https://foreign.invalid', 'content-type': 'application/json' }, body: JSON.stringify(clientBody) });
  assert.equal(crossOrigin.status, 403, 'Secret ingress accepted a cross-origin request');
  await crossOrigin.body?.cancel();
  assert.equal((await send({ route: '/client', body: clientBody })).configured, true);
  const start = await send({ route: '/start', body: { pluginId } });
  assert.equal(start.status, 'completed');
  const { authorizationUrl, transactionId } = start.output;
  const auth = new URL(authorizationUrl);
  const status = () => send({ route: '/status?transactionId=' + encodeURIComponent(transactionId) });
  assert.deepEqual(await status(), { status: 'pending' });
  const redirect = new URL(auth.searchParams.get('redirect_uri'));
  assert.equal(redirect.href, origin + base + '/callback');
  const state = auth.searchParams.get('state');
  assert(state);
  redirect.search = new URLSearchParams({ state, code }).toString();
  const callback = await fetch(redirect, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  assert.equal(callback.status, 200, 'Synthetic callback failed for ' + pluginId);
  assert(!((await callback.text()).includes(code)), 'Callback reflected the authorization code');
  const receipt = await status();
  assert.equal(receipt.status, 'complete');
  assert.equal(receipt.connection.pluginId, pluginId);
  assert.equal(receipt.connection.status, 'saved');
  const repeated = await fetch(redirect, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  assert.equal(repeated.status, 400, 'The already consumed callback was accepted again');
  await repeated.body?.cancel();
  return { pluginId, externalId: provider.externalId, connectionId: transactionId };
}

export function configureFix7OAuth({ io }) {
  const state = process.env.OM_STATE_ROOT;
  const { db, owner } = paths({ state });
  const { openSqlite } = io;
  const { fetchFn, pluginExchangeGet } = io.oauth;
  const fallback = io.agentPlugins.fetch;
  let database;
  io.openSqlite = ({ path }) => {
    const opened = openSqlite({ path });
    if (path === db) database = opened;
    return opened;
  };
  io.oauth.fetchFn = exchangeStandard;
  io.oauth.pluginExchangeGet = exchangeMeta;
  /** OAuth transport ABI. @param {{url: string | URL}} input @param {RequestInit} [init] */
  function exchangeStandard(input, init) { return standardToken({ ...input, init }) ?? fetchFn(input, init); }
  /** OAuth transport ABI. @param {{url: string | URL}} input @param {RequestInit} [init] */
  function exchangeMeta(input, init) { return metaToken({ ...input, init }) ?? pluginExchangeGet(input, init); }
  /** @type {typeof globalThis.fetch} */
  const verifiedAccounts = async (input, init) => {
    const request = new Request(input, init);
    const response = await accounts({ request });
    if (!response) return fallback(input, init);
    assert.equal(request.headers.get('authorization'), 'Bearer ' + access);
    return response;
  };
  io.agentPlugins.fetch = verifiedAccounts;
  io.catalogEvidence = async () => {
    const { serverUrl } = JSON.parse(await readFile(join(state, 'server.json'), 'utf8'));
    const { token: ownerToken } = JSON.parse(await readFile(owner, 'utf8'));
    const { origin } = loopback({ address: serverUrl });
    const connected = [];
    for (const provider of [meta, google, linkedin]) connected.push(await consent({ origin, owner: ownerToken, provider }));
    seedBindings({ database, accounts: connected.filter(account => account.externalId) });
  };
}
