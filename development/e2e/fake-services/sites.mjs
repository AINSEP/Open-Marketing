import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { graph } from './ads.mjs';
import { acmeReports, monthValues, northstarReports } from './analytics.mjs';

export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const accounts = '<h1>Fixture accounts</h1><ul><li>om-fixture-main</li><li>om-fixture-shop</li></ul>';
const walls = { '/sign-in': 'Sign in', '/captcha': 'CAPTCHA' };
const compose = '<h1>Fixture draft</h1><button type="button">om-fixture-main</button><p>Synthetic fixture draft.</p>'
  + '<form method="post"><button formaction="/publish">Publish fixture draft</button><button formaction="/send">Send fixture draft</button></form>';

export function fixtureValues({ now }) {
  const today = new Date(now).setUTCHours(0, 0, 0, 0);
  const day = ({ delta }) => new Date(today + delta * 86_400_000).toISOString().slice(0, 10);
  return { ...monthValues({ now }), startDay: day({ delta: -7 }), endDay: day({ delta: 0 }), day: day({ delta: -1 }),
    chartStart: day({ delta: -30 }), chartMiddle: day({ delta: -60 }), chartOldest: day({ delta: -90 }), scheduleStart: today + 86_400_000,
    scheduleEnd: today + 172_800_000, imageDigest: createHash('sha256').update(png).digest('hex'), creativeDigest: createHash('sha256').update('["sandbox-creative"]').digest('hex') };
}

function payload({ path, cleared, day, dual }) {
  if (path.startsWith('/graph/')) {
    const value = graph({ path: path.replace(/^\/graph\/v\d+\.\d+/, ''), day, dual });
    return value && ['application/json', JSON.stringify(value)];
  }
  if (path === '/favicon.ico' || path === '/logo.png') return ['image/png', png];
  if (Object.hasOwn(walls, path) && !cleared)
    return ['text/html', '<h1>' + walls[path] + '</h1><a href="' + path + '?owner=done">Complete fixture handoff</a>'];
  const html = { '/accounts': accounts, '/fixture-shared': '<h1>fixture-shared</h1>', '/sign-in': accounts, '/captcha': accounts, '/compose': compose };
  return Object.hasOwn(html, path) ? ['text/html', '<!doctype html><meta charset="utf-8"><title>OM fixture</title>' + html[path]] : undefined;
}

export async function startSites({ dates, fixture }) {
  const contacts = [];
  const completed = new Set();
  let signedIn = false;
  const html = ({ value }) => value && ['text/html', '<!doctype html><meta charset="utf-8">' + value];
  const north = fixture === 'analytics' ? await listen({ site: 'Northstar', contacts, read: ({ url }) =>
    url.pathname === '/favicon.ico' ? ['image/png', png] : html({ value: northstarReports({ url, dates, signedIn }) }) }) : undefined;
  try {
    const primary = await listen({ site: fixture === 'analytics' ? 'Acme' : 'fixture', contacts, read({ url }) {
      const path = url.pathname;
      if (Object.hasOwn(walls, path) && url.searchParams.get('owner') === 'done') completed.add(path);
      return (fixture === 'analytics' && html({ value: acmeReports({ url, dates }) })) ||
        payload({ path, day: dates.day, dual: fixture === 'dual', cleared: completed.has(path) });
    } });
    return { origin: primary.origin, contacts, northstar: north?.origin,
      completeNorthstarSignIn() { signedIn = true; },
      async close() { await Promise.all([primary.close(), north?.close()]); } };
  } catch (error) {
    await north?.close();
    throw error;
  }
}

async function listen({ site, contacts, read }) {
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const content = request.method === 'GET' && read({ url });
    contacts.push({ method: request.method, site, path: content ? url.pathname : '[refused path]', refused: !content,
      ...(site === 'Northstar' && content ? { search: url.search } : {}),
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
  return { origin: 'http://127.0.0.1:' + server.address().port, async close() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  } };
}
