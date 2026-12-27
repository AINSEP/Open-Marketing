import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { isAbsolute, join } from 'node:path';
import { _electron } from 'playwright-core';
import { loopback, scratch, until } from './environment.mjs';
import { openChat } from './chat.mjs';
import { keysOpener } from './journeys.mjs';

const readinessTimeout = 45_000;

async function keys({ page }) {
  await openChat({ page });
  await keysOpener({ page }).click();
  const dialog = page.getByRole('dialog', { name: 'API keys' });
  await dialog.getByLabel('API key', { exact: true }).first().waitFor();
}

async function browser({ page }) {
  await page.getByRole('link', { name: 'Browser', exact: true }).click();
  await page.getByRole('region', { name: 'Browser status' }).waitFor();
}

async function footer({ page }) {
  await openChat({ page });
  const picker = page.getByRole('button', { name: 'Choose agent', exact: true });
  await picker.click();
  await page.getByRole('dialog', { name: 'Choose agent' }).waitFor();
}

async function measure({ executablePath, probe }) {
  const { base, env, remove } = await scratch();
  // Use the executable's bundled runtime instead of the source fixture.
  const { OM_NODE_EXECUTABLE, OM_SERVER_ENTRY, ...isolated } = env;
  try {
    const started = performance.now();
    const app = await _electron.launch({ executablePath, args: ['--user-data-dir=' + join(base, 'electron')],
      env: { ...isolated, USERPROFILE: env.HOME, APPDATA: env.XDG_CONFIG_HOME,
        LOCALAPPDATA: env.XDG_DATA_HOME, OM_DESKTOP_DISABLE_UPDATER: '1' }, timeout: readinessTimeout });
    try {
      assert(await app.evaluate(({ app }) => app.isPackaged), 'Expected a packaged executable');
      const page = await until({ label: 'local workspace window', timeout: readinessTimeout,
        // The splash window is displayed before the bundled server accepts connections.
        check: () => app.windows().find(window => window.url().startsWith('http://127.0.0.1:')) });
      loopback({ address: page.url() });
      page.setDefaultTimeout(readinessTimeout);
      await page.locator('#studio-sidebar[data-connection-state="connected"]').waitFor();
      const connected = performance.now();
      await probe({ page });
      return { launchToReadyMs: Math.round(performance.now() - started),
        connectedToReadyMs: Math.round(performance.now() - connected) };
    } finally { await app.close(); }
  } finally { await remove(); }
}

const [executablePath] = process.argv.slice(2);
assert(executablePath && isAbsolute(executablePath), 'Supply the absolute path to an installed desktop executable');
let failed = false;
for (const [milestone, probe] of Object.entries({ keys, browser, footer })) {
  try {
    console.log(JSON.stringify({ platform: process.platform, milestone, ...await measure({ executablePath, probe }) }));
  } catch (error) {
    // A failure in one fresh launch should still leave evidence for the other surfaces.
    console.error(error);
    console.log(JSON.stringify({ platform: process.platform, milestone, state: 'failed' }));
    failed = true;
  }
}
if (failed) process.exitCode = 1;
