// One isolated app per data state: scratch home, fixture server, no model turns, no outside network.
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { loopback, ownerSetupTimeoutMs, paths, scratch } from '../environment.mjs';
import { openWeb } from '../web.mjs';

const config = () => ({ fixtureOrigin: 'http://127.0.0.1:9', scenario: 'ui-pass', live: false, liveCli: false,
  key: 'sk-fixture-ui-pass-' + randomUUID(), turns: [], values: {}, priorMicros: 0, maxMicros: 1,
  model: { provider: 'none', model: 'none', protocol: 'openai', endpoint: 'https://model.invalid' } });

function ownerApi({ web, token }) {
  return async ({ path, body }) => {
    const url = loopback({ address: web.origin + path });
    if (url.origin !== web.origin || !path.startsWith('/api/')) throw new Error('Seed request left the fixture app');
    const raw = body instanceof Uint8Array;
    const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + token, origin: web.origin,
        'content-type': raw ? 'application/octet-stream' : 'application/json' },
      body: raw ? body : JSON.stringify(body), signal: AbortSignal.timeout(ownerSetupTimeoutMs) });
    const outcome = await response.json();
    if (!response.ok || !outcome.ok) throw new Error('Seed call ' + url.pathname + ' failed (' + response.status + ') ' + JSON.stringify(outcome.error ?? '').slice(0, 200));
    return outcome.value;
  };
}

async function loadSeed() {
  try { return (await import('../seed/index.mjs')).seed; }
  catch (error) { if (error.code === 'ERR_MODULE_NOT_FOUND') return undefined; throw error; }
}

/** Seed failures are reported with the photos, not fatal: the screens still get photographed as "unseeded". */
async function runSeed({ api, ctx }) {
  const seed = await loadSeed();
  if (!seed) return { seeded: false, ids: {}, cannot: ['No seed module: every screen is unseeded'] };
  try {
    const { ids = {}, cannot = [] } = await seed({ api, ctx });
    return { seeded: true, ids, cannot };
  } catch (error) {
    return { seeded: false, ids: {}, cannot: ['Seed failed: ' + error.message.split('\n')[0]] };
  }
}

export async function openSession({ seeded }) {
  const isolated = await scratch();
  let web;
  try {
    const files = paths(isolated);
    await writeFile(files.config, JSON.stringify(config()), { mode: 0o600 });
    web = await openWeb(isolated);
    await web.page.locator('#studio-sidebar').waitFor({ state: 'attached', timeout: 60_000 });
    const { token } = JSON.parse(await readFile(files.owner, 'utf8'));
    const data = seeded ? await runSeed({ api: ownerApi({ web, token }), ctx: { ...isolated, files, origin: web.origin } })
      : { seeded: false, ids: {}, cannot: [] };
    return { ...data, page: web.page, origin: web.origin, async close() {
      try { await web.close(); } finally { await isolated.remove(); }
    } };
  } catch (error) {
    try { await web?.close(); } finally { await isolated.remove(); }
    throw error;
  }
}
