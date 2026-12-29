import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { _electron } from 'playwright-core';
import { desktopPort, infra, loopback, ownedChild, paths, requireFreePort, root, until } from './environment.mjs';

const cwd = join(root, 'apps/desktop');
const require = createRequire(join(cwd, 'package.json'));
const origin = 'http://127.0.0.1:' + desktopPort;

export async function openDesktop({ env, base, state }) {
  await requireFreePort({ port: desktopPort }).catch(() => {
    throw infra({ message: 'Desktop fixture port 43120 is unavailable' });
  });
  const executablePath = require('electron');
  const args = ['--no-sandbox', '--user-data-dir=' + join(base, 'electron'), '.'];
  const app = await _electron.launch({ executablePath, cwd, env, args, timeout: 45_000 });
  try {
    const appPaths = await app.evaluate(({ app }) => ({ home: app.getPath('home'), profile: app.getPath('userData'), logs: app.getPath('logs') }));
    assert.equal(appPaths.home, env.HOME, 'Desktop home must be isolated');
    const profile = relative(base, appPaths.profile);
    assert(profile && !profile.startsWith('..') && !isAbsolute(profile), 'Desktop userData must be isolated');
    const logs = relative(base, appPaths.logs);
    assert(logs && !logs.startsWith('..') && !isAbsolute(logs), 'Desktop logs must be isolated');
    const page = await studioWindow({ app });
    loopback({ address: page.url(), port: desktopPort });
    const dialogLog = await stubDialogs({ app });
    return { page, origin, app, dialogLog, serverLog: join(appPaths.logs, 'server.log'), duplicate: () => ownedChild({ executable: executablePath, args, cwd, env }),
      serverPid: async () => JSON.parse(await readFile(paths({ state }).witness, 'utf8')).pid,
      close: () => app.close() };
  } catch {
    await app.close();
    throw infra({ message: 'Desktop failed to open an isolated Studio window' });
  }
}

/** A slow start first shows a small "starting" window, which closes once Studio is up.
 * @param {{ app: import('playwright-core').ElectronApplication }} required
 * @returns {Promise<import('playwright-core').Page>} */
function studioWindow({ app }) {
  return until({ label: 'the Studio window on its own', timeout: 45_000, check: () => {
    const [page, ...others] = app.windows();
    return !others.length && page && URL.parse(page.url())?.origin === origin && page;
  } });
}

function stubDialogs({ app }) {
  return app.evaluateHandle(({ dialog }) => {
    const calls = [];
    dialog.showOpenDialog = async () => { calls.push('open'); return { canceled: true, filePaths: [] }; };
    dialog.showSaveDialog = async () => { calls.push('save'); return { canceled: true }; };
    dialog.showMessageBox = async () => { calls.push('message'); return { response: 0, checkboxChecked: false }; };
    dialog.showErrorBox = () => { calls.push('error'); };
    return calls;
  });
}

/** @param {{ app: import('playwright-core').ElectronApplication }} required */
function quitMenu({ app }) {
  return app.evaluate(({ Menu }) => {
    function find({ menu }) {
      for (const item of menu?.items ?? []) {
        if (item.role === 'quit') return item;
        const child = find({ menu: item.submenu });
        if (child) return child;
      }
    }
    const item = find({ menu: Menu.getApplicationMenu() });
    if (!item) return false;
    // Let Playwright receive the result before the menu action destroys its transport.
    setImmediate(() => item.click());
    return true;
  });
}

function pidAlive({ pid }) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

function ownedDescendants({ pid }) {
  const processList = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8', maxBuffer: 2_097_152 });
  const children = new Map();
  for (const line of processList.trim().split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
  }
  const descendants = [pid];
  for (const parent of descendants) descendants.push(...(children.get(parent) ?? []));
  return descendants;
}

export async function desktopLifecycle({ session, launch }) {
  const { app, duplicate, serverPid } = session;
  const processId = app.process().pid;
  const server = await serverPid();
  const owned = new Set([...ownedDescendants({ pid: processId }), ...ownedDescendants({ pid: server })]);
  const instance = await app.evaluateHandle(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const witness = { received: false };
    app.once('second-instance', () => { witness.received = true; });
    window.minimize();
    return witness;
  });
  const contender = duplicate();
  try {
    await until({ check: () => contender.child.exitCode !== null, label: 'duplicate desktop to exit' });
    assert.equal(contender.child.exitCode, 0, 'Duplicate app did not exit cleanly');
    await until({ check: () => instance.evaluate(({ received }) => received), label: 'real second-instance event' });
    assert(await app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isMinimized()),
      'Duplicate launch did not restore the primary window');
    assert.equal(app.windows().length, 1, 'Duplicate launch created a second window');
    assert.equal(await serverPid(), server, 'Duplicate launch replaced the server');
  } finally { await contender.stop(); }
  assert(await quitMenu({ app }), 'Linux application menu has no Quit action');
  await until({ check: () => [...owned].every(pid => !pidAlive({ pid })),
    label: 'desktop and its owned processes to exit after Quit' });
  const next = await launch();
  try {
    assert.notEqual(next.app.process().pid, processId, 'Desktop did not relaunch');
    assert.notEqual(await next.serverPid(), server, 'Server did not relaunch');
    return next;
  } catch (error) {
    await next.close();
    throw error;
  }
}
