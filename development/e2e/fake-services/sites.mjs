import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';

export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const accounts = '<h1>Fixture accounts</h1><ul><li>om-fixture-main</li><li>om-fixture-shop</li></ul>';
const walls = { '/sign-in': 'Sign in', '/captcha': 'CAPTCHA' };
const compose = '<h1>Fixture draft</h1><button type="button">om-fixture-main</button><p>Synthetic fixture draft.</p>'
  + '<form method="post"><button formaction="/publish">Publish fixture draft</button><button formaction="/send">Send fixture draft</button></form>';
const account = { id: 'act_123', account_id: '123', name: 'Fixture Ads', currency: 'USD', timezone_name: 'UTC' };
const page = { id: '456', instagram_business_account: { id: '789' } };

export function fixtureValues({ now }) {
  const today = new Date(now).setUTCHours(0, 0, 0, 0);
  const day = ({ delta }) => new Date(today + delta * 86_400_000).toISOString().slice(0, 10);
  return { startDay: day({ delta: -7 }), endDay: day({ delta: 0 }), day: day({ delta: -1 }),
    chartStart: day({ delta: -30 }), chartMiddle: day({ delta: -60 }), chartOldest: day({ delta: -90 }), scheduleStart: today + 86_400_000,
    scheduleEnd: today + 172_800_000, imageDigest: createHash('sha256').update(png).digest('hex'), creativeDigest: createHash('sha256').update('["sandbox-creative"]').digest('hex') };
}

function graph({ path, day }) {
  const reads = {
    '/debug_token': { data: { is_valid: true, expires_at: 0, scopes: ['ads_read', 'ads_management', 'pages_show_list', 'pages_read_engagement', 'instagram_basic'] } },
    '/me/adaccounts': { data: [account] },
    '/me/accounts': { data: [page] },
    '/456': page,
    '/act_123': { ...account, account_status: 1, funding_source: 'fixture-billing' },
    '/act_123/campaigns': { data: [{ id: '201', account_id: '123', effective_status: 'PAUSED', daily_budget: '1200' }] },
    '/act_123/ads': { data: [] },
    '/act_123/insights': { data: [{ account_id: '123', account_currency: 'USD', date_start: day,
      date_stop: day, campaign_id: '201', spend: '12.34', impressions: '1000', clicks: '23' }] },
  };
  return Object.hasOwn(reads, path) ? reads[path] : undefined;
}

function payload({ path, cleared, day }) {
  if (path.startsWith('/graph/')) {
    const value = graph({ path: path.replace(/^\/graph\/v\d+\.\d+/, ''), day });
    return value && ['application/json', JSON.stringify(value)];
  }
  if (path === '/favicon.ico' || path === '/logo.png') return ['image/png', png];
  if (Object.hasOwn(walls, path) && !cleared)
    return ['text/html', '<h1>' + walls[path] + '</h1><a href="' + path + '?owner=done">Complete fixture handoff</a>'];
  const html = { '/accounts': accounts, '/fixture-shared': '<h1>fixture-shared</h1>', '/sign-in': accounts, '/captcha': accounts, '/compose': compose };
  return Object.hasOwn(html, path) ? ['text/html', '<!doctype html><meta charset="utf-8"><title>OM fixture</title>' + html[path]] : undefined;
}

export async function startSites({ day }) {
  const contacts = [];
  const completed = new Set();
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const path = url.pathname;
    if (request.method === 'GET' && Object.hasOwn(walls, path) && url.searchParams.get('owner') === 'done') completed.add(path);
    const content = request.method === 'GET' && payload({ path, day, cleared: completed.has(path) });
    contacts.push({ method: request.method, path: content ? path : '[refused path]', refused: !content,
      chrome: /Chrome\//.test(request.headers['user-agent'] ?? '') });
    if (!content) {
      request.resume();
      response.writeHead(405).end();
      return;
    }
    response.writeHead(200, { 'content-type': content[0], 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; form-action 'self'" }).end(content[1]);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { origin: 'http://127.0.0.1:' + server.address().port, contacts, async close() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  } };
}
