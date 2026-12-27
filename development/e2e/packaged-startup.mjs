import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { isAbsolute, join } from 'node:path';
import { _electron } from 'playwright-core';
import { loopback, until } from './environment.mjs';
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
  // This region only mounts once the backend and tab state have loaded.
  await page.getByRole('region', { name: 'Open tabs', exact: true }).waitFor();
}

async function footer({ page }) {
  await openChat({ page });
  const picker = page.getByRole('button', { name: 'Choose agent', exact: true });
  await picker.click();
  await page.getByRole('dialog', { name: 'Choose agent' }).waitFor();
}

function launchEnvironment({ base, host, platform }) {
  const nativeKeys = ['LANG', 'DISPLAY', 'XAUTHORITY', 'SystemRoot', 'windir', 'COMSPEC', 'PATHEXT'];
  const native = Object.fromEntries(nativeKeys.map(key => [key, host[key]]).filter(([, value]) => value !== undefined));
  // Restrict discovery to system tools while retaining Windows OS utilities for child cleanup.
  const system = host.SystemRoot ?? host.SYSTEMROOT ?? host.windir;
  const systemPath = platform === 'win32' ? join(system, 'System32') : '/usr/bin:/bin';
  return { ...native, PATH: systemPath, HOME: base, CFFIXED_USER_HOME: base, USERPROFILE: base,
    APPDATA: join(base, 'config'), LOCALAPPDATA: join(base, 'data'), XDG_CONFIG_HOME: join(base, 'config'),
    XDG_DATA_HOME: join(base, 'data'), XDG_CACHE_HOME: join(base, 'cache'),
    CLAUDE_CONFIG_DIR: join(base, 'claude'), CODEX_HOME: join(base, 'codex'),
    OM_DESKTOP_DISABLE_UPDATER: '1' };
}

async function measure({ executablePath, probe, base }) {
  const started = performance.now();
  const app = await _electron.launch({ executablePath, args: ['--lang=en-US', '--user-data-dir=' + join(base, 'electron')],
    env: launchEnvironment({ base, host: process.env, platform: process.platform }), timeout: readinessTimeout });
  try {
    const identity = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, home: app.getPath('home'), version: app.getVersion() }));
    assert(identity.packaged, 'Expected a packaged executable');
    assert.equal(await realpath(identity.home), base, 'The desktop home must be isolated');
    const page = await until({ label: 'local workspace window', timeout: readinessTimeout,
      // The splash window is displayed before the bundled server accepts connections.
      check: () => app.windows().find(window => window.url().startsWith('http://127.0.0.1:')) });
    loopback({ address: page.url() });
    page.setDefaultTimeout(readinessTimeout);
    await page.locator('#studio-sidebar[data-connection-state="connected"]').waitFor();
    const connected = performance.now();
    await probe({ page });
    return { version: identity.version, launchToReadyMs: Math.round(performance.now() - started),
      connectedToReadyMs: Math.round(performance.now() - connected) };
  } finally { await app.close(); }
}

async function runProbe({ executablePath, milestone }) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'desktop-startup-'));
  try {
    // An early Electron exit can terminate Playwright's process. Keep the next launch independent.
    const worker = spawnSync(process.execPath, [process.argv[1], executablePath, milestone, base], { stdio: 'inherit' });
    if (worker.error) console.error(worker.error);
    return worker.status === 0;
  } finally { await rm(base, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); }
}

const probes = { keys, browser, footer };
const [executablePath, milestone, base] = process.argv.slice(2);
assert(executablePath && isAbsolute(executablePath), 'Supply the absolute path to an installed desktop executable');

if (base) {
  const result = await measure({ executablePath, probe: probes[milestone], base });
  console.log(JSON.stringify({ platform: process.platform, milestone, state: 'ready', ...result }));
} else {
  for (const name of Object.keys(probes)) {
    if (await runProbe({ executablePath, milestone: name })) continue;
    console.log(JSON.stringify({ platform: process.platform, milestone: name, state: 'failed' }));
    process.exitCode = 1;
  }
}
