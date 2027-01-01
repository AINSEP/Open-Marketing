import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { pausedAds } from './paused-ads.mjs';
import { publicFormProxy } from './public-form.mjs';
import { hardPage } from './hard-sites.mjs';
import { graph } from './ads.mjs';
import { serveReceipt } from '../f10-receipt-fixture.mjs';
import { browserTrustSite } from './browser-trust.mjs';
import { acmeReports, monthValues, northstarReports } from './analytics.mjs';

export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
export const alternateImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWM44KAAAALkASHUOOV+AAAAAElFTkSuQmCC', 'base64');
const accounts = '<h1>Fixture accounts</h1><ul><li>om-fixture-main</li><li>om-fixture-shop</li></ul>';
const walls = { '/sign-in': 'Sign in', '/captcha': 'CAPTCHA' };
const compose = '<h1>Fixture draft</h1><button type="button">om-fixture-main</button><p>Synthetic fixture draft.</p>'
  + '<form method="post"><button formaction="/publish">Publish fixture draft</button><button formaction="/send">Send fixture draft</button></form>';

export function fixtureValues({ now }) {
  const today = new Date(now).setUTCHours(0, 0, 0, 0);
  const day = ({ delta }) => new Date(today + delta * 86_400_000).toISOString().slice(0, 10);
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * 86_400_000;
  const iso = ({ value }) => new Date(value).toISOString().slice(0, 10);
  return { lastWeekStart: iso({ value: monday - 7 * 86_400_000 }), lastWeekEnd: iso({ value: monday }), lastWeekDay: iso({ value: monday - 86_400_000 }),
    nextWeekStart: monday + 7 * 86_400_000, nextWeekEnd: monday + 14 * 86_400_000, tomorrowDay: day({ delta: 1 }),
    generationDeadline: now + 45 * 60_000, alternateDigest: createHash('sha256').update(alternateImage).digest('hex'),
    ...monthValues({ now }), startDay: day({ delta: -7 }), endDay: day({ delta: 0 }), day: day({ delta: -1 }),
    chartStart: day({ delta: -30 }), chartMiddle: day({ delta: -60 }), chartOldest: day({ delta: -90 }), scheduleStart: today + 86_400_000,
    scheduleEnd: today + 172_800_000, imageDigest: createHash('sha256').update(png).digest('hex'), creativeDigest: createHash('sha256').update('["sandbox-creative"]').digest('hex') };
}

function payload({ path, cleared, dates, url, dual, deployment, attribution }) {
  if (path.startsWith('/graph/')) {
    const value = graph({ path: path.replace(/^\/graph\/v\d+\.\d+/, ''), dates, url, dual, deployment, attribution });
    return value && ['application/json', JSON.stringify(value)];
  }
  if (path === '/favicon.ico' || path === '/logo.png') return ['image/png', png];
  if (Object.hasOwn(walls, path) && !cleared)
    return ['text/html', '<h1>' + walls[path] + '</h1><a href="' + path + '?owner=done">Complete fixture handoff</a>'];
  const html = { '/accounts': accounts, '/fixture-shared': '<h1>fixture-shared</h1>', '/sign-in': accounts, '/captcha': accounts, '/compose': compose };
  return Object.hasOwn(html, path) ? ['text/html', '<!doctype html><meta charset="utf-8"><title>OM fixture</title>' + html[path]] : undefined;
}

export async function startSites({ dates, fixture, tls }) {
  const contacts = [];
  const ads = fixture === 'hard3-deployment' ? pausedAds({ creativeDigest: dates.imageDigest }) : undefined;
  const completed = new Set();
  const browserTrust = trustSite({ fixture, contacts });
  let signedIn = false;
  const html = ({ value }) => value && ['text/html', '<!doctype html><meta charset="utf-8">' + value];
  const north = fixture === 'analytics' ? await listen({ site: 'Northstar', contacts, read: ({ url }) =>
    url.pathname === '/favicon.ico' ? ['image/png', png] : html({ value: northstarReports({ url, dates, signedIn }) }) }) : undefined;
  const form = tls && publicFormProxy({ contacts });
  const landing = tls ? await listen({ site: 'landing', contacts, tls, serve: form.serve, read: ({ url }) =>
    url.pathname === '/favicon.ico' ? ['image/png', png] : html({ value: hardPage({ url }) }) }) : undefined;
  try {
    const primary = await listen({ site: fixture === 'analytics' ? 'Acme' : 'fixture', contacts, serve: browserTrust?.serve ?? (fixture === 'hard3-creative' ? ({ request, response, url }) => serveReceipt({ request, response, url }, { contacts }) : undefined), write: ads && (({ ...input }) => ads.write({ ...input, path: graphPath(input) })), read({ url }) {
      const path = url.pathname;
      const remote = ads?.read({ path: graphPath({ url }), fields: url.searchParams.get('fields') });
      if (remote) return ['application/json', JSON.stringify(remote)];
      if (Object.hasOwn(walls, path) && url.searchParams.get('owner') === 'done') completed.add(path);
      return (fixture === 'analytics' && html({ value: acmeReports({ url, dates }) })) ||
        (fixture?.startsWith('hard3-') && html({ value: hardPage({ url }) })) ||
        payload({ path, dates, url, deployment: fixture === 'hard3-deployment', attribution: fixture === 'hard3-attribution', dual: fixture === 'dual', cleared: completed.has(path) });
    } });
    return { origin: primary.origin, contacts, authorizePaused: () => ads?.authorize(), resumeRemote: ({ id }) => ads?.resume({ id }), remoteState: ({ id }) => ads?.state({ id }), landing: landing?.origin, northstar: north?.origin,
      connectPublicForm: form?.connect, authorizeFixtureSubmit: browserTrust?.authorize, completeNorthstarSignIn() { signedIn = true; },
      async close() { await Promise.all([primary.close(), north?.close(), landing?.close()]); } };
  } catch (error) {
    await Promise.all([north?.close(), landing?.close()]);
    throw error;
  }
}

function trustSite({ fixture, contacts }) {
  return fixture === 'browser-trust' ? browserTrustSite({ contacts }) : undefined;
}

const graphPath = ({ url }) => url.pathname.replace(/^\/graph\/v\d+\.\d+/, '');

const routeWord = /^(?:[a-z_-]{1,32}|v\d{1,3}\.\d{1,2}|favicon\.ico)?$/;
/** A refused route names the missing fixture without its query, ids or any other free text.
 * @param {{ pathname: string }} required */
const routeShape = ({ pathname }) => pathname.split('/').slice(0, 8)
  .map(part => routeWord.test(part) ? part : /^act_\d+$/.test(part) ? 'act_:id' : ':id').join('/');

async function listen({ site, contacts, read, write, tls, serve }) {
  const handler = async ({ request, response }) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (serve?.({ request, response, url })) return;
    if (request.method === 'POST' && write) return replyWrite({ request, response, site, contacts, write, url });
    const content = request.method === 'GET' && read({ url });
    contacts.push({ method: request.method, site, path: content ? url.pathname : routeShape(url), refused: !content,
      ...(['Northstar', 'fixture'].includes(site) && content && url.search ? { search: url.search } : {}),
      chrome: /Chrome\//.test(request.headers['user-agent'] ?? '') });
    if (!content) {
      request.resume();
      response.writeHead(405).end();
      return;
    }
    response.writeHead(200, { 'content-type': content[0], 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; form-action 'self'" }).end(content[1]);
  };
  const server = tls ? createSecureServer(tls, (request, response) => handler({ request, response }))
    : createServer((request, response) => handler({ request, response }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { origin: (tls ? 'https' : 'http') + '://127.0.0.1:' + server.address().port, async close() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  } };
}

async function replyWrite({ request, response, contacts, site, write, url }) {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 256_000) throw new Error('Fixture Graph payload exceeded its bound');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const type = request.headers['content-type'] ?? '';
    const image = type.startsWith('multipart/form-data') ? await multipartImage({ bytes, type }) : undefined;
    const { code, value, lost, checked } = write({ url, body: image ? undefined : bytes.toString('utf8'), image });
    contacts.push({ method: 'POST', path: url.pathname, site, refused: code !== 200, accepted: code === 200, lost: !!lost, validateOnly: !!checked });
    if (lost) return response.destroy();
    response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(value ?? {}));
  } catch { /* Record a refused contact and return the fixture error to the client. */
    contacts.push({ method: 'POST', path: url.pathname, site, refused: true });
    response.writeHead(400).end();
  }
}

async function multipartImage({ bytes, type }) {
  const form = await new Response(bytes, { headers: { 'content-type': type } }).formData();
  const file = form.get('filename');
  if ([...form.keys()].length !== 1 || !(file instanceof File)) throw new Error('Unexpected fixture image upload');
  return Buffer.from(await file.arrayBuffer());
}
