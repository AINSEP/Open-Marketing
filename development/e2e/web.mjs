import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';
import { infra, loopback, ownedChild, root } from './environment.mjs';

function studioReady({ child, exited }) {
  const output = createInterface({ input: child.stdout });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish({ error: infra({ message: 'Fixture server readiness timed out' }) }), 45_000);
    function finish({ url, error }) {
      clearTimeout(timeout);
      output.close();
      child.stdout.resume();
      if (error) reject(error);
      else resolve(url);
    }
    output.on('line', line => {
      if (!line.startsWith('OM_READY ')) return;
      try { finish({ url: loopback({ address: JSON.parse(line.slice(9)).studioUrl }) }); }
      catch { finish({ error: infra({ message: 'Invalid OM_READY message' }) }); }
    });
    void exited.then(() => finish({ error: infra({ message: 'Fixture server exited before readiness' }) }));
  });
}

export async function openWeb({ env, base }) {
  const owned = ownedChild({ executable: env.OM_NODE_EXECUTABLE, args: [env.OM_SERVER_ENTRY],
    cwd: root, env, stdio: ['ignore', 'pipe', 'ignore'] });
  let context;
  try {
    const url = await studioReady(owned);
    context = await chromium.launchPersistentContext(join(base, 'chromium'), { env, timeout: 30_000, viewport: { width: 1440, height: 900 } });
    const page = context.pages()[0];
    await restrictPages({ context, origin: url.origin });
    await page.goto(url.href);
    return { page, origin: url.origin, async close() {
      try { await context.close(); } finally { await owned.stop(); }
    } };
  } catch {
    try { await context?.close(); } finally { await owned.stop(); }
    throw infra({ message: 'Web launch or Studio bootstrap failed' });
  }
}

export async function restrictPages({ context, origin }) {
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin ? route.continue() : route.abort();
  });
}
