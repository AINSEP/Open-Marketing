/** What "the packaged app started" means, beyond the server answering: the shipped server and agent entry
 * points resolve their imports, both processes run, the Studio page mounts without an uncaught exception, and
 * no log records a missing module or a crash. Used by desktop-smoke.mjs; everything printed is redacted.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const serverEntry = 'om/apps/server/dist/composition/serve.js';
export const agentEntry = 'om/apps/agent/dist/composition/serve.js';
const outputTailChars = 64_000;
const printedTailChars = 6000;

const missingModule = /MODULE_NOT_FOUND|Cannot find (?:module|package)|ERR_DLOPEN_FAILED|Failed to (?:fetch dynamically imported module|resolve module specifier)/;
/** Lines the desktop writes to app.log when something it owns died (apps/desktop: boot-failure.ts, main.ts, om-server.ts). */
const appFailure = /boot failure \[|render-process-gone reason=(?!clean-exit)|OM server exited|OM server could not run/;

const labelledSecret = /((?:token|secret|passw(?:or)?d|api[_-]?key|authorization|bearer|cookie)["'\s:=]+(?:(?:bearer|basic)\s+)?)[^\s"'&,;]+/gi;
const urlValue = /([?&#][^=\s&#/]+=)[^\s&#"']+/g;
const opaqueWord = /[A-Za-z0-9_+=-]{40,}/g;
const secretName = /^(?:CSC_|APPLE_|ACTIONS_)|TOKEN|SECRET|PASSWORD|API_?KEY/i;

/** An error that waiting longer cannot fix. */
export function fatal({ message }) {
 return Object.assign(new Error(message), { fatal: true });
}

/** Remove sign-in links' values, labelled credentials and long opaque words. */
export function redact({ text }) {
 return text.replace(labelledSecret, '$1[redacted]').replace(urlValue, '$1[redacted]').replace(opaqueWord, '[redacted]');
}

/** The launched app gets a throwaway home and none of the release job's signing or repository secrets.
 * CFFIXED_USER_HOME is what moves macOS's NSHomeDirectory (Electron's home and logs); HOME alone does not.
 */
export function launchEnvironment({ env, home }) {
 const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !secretName.test(name) && name !== 'ELECTRON_RUN_AS_NODE'));
 return { ...kept, HOME: home, CFFIXED_USER_HOME: home, USERPROFILE: home,
  APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
  // The smoke launch is the self-test: it must never reach the update feed.
  OM_DESKTOP_DISABLE_UPDATER: '1' };
}

/** Test builds only run unpacked on Linux, where the CI container user cannot use Chromium's sandbox. */
export function launchArguments({ home, debugPort, platform }) {
 const extra = { darwin: ['--use-mock-keychain'], linux: ['--no-sandbox'] }[platform] ?? [];
 return [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${join(home, 'user-data')}`, ...extra];
}

/** Keep the newest output of a launched app, bounded.
 * @param {{ app: import('node:child_process').ChildProcess }} required
 */
export function captureOutput({ app }) {
 let text = '';
 for (const stream of [app.stdout, app.stderr]) stream?.on('data', chunk => { text = (text + chunk).slice(-outputTailChars); });
 return { text: () => text };
}

/** Import both shipped entry points with the shipped Node. Neither starts anything when imported
 * (`import.meta.main`), so this names a missing module even for the agent, whose stderr no log keeps.
 */
export function checkImports({ resources, home, platform }, { run = spawnSync } = {}) {
 const node = join(resources, 'node', platform === 'win32' ? 'node.exe' : join('bin', 'node'));
 const failures = [serverEntry, agentEntry].flatMap(entry => {
  const result = run(node, ['--input-type=module', '-e', 'await import(process.argv[1])', pathToFileURL(join(resources, entry)).href],
   { encoding: 'utf8', timeout: 120_000, cwd: home, env: launchEnvironment({ env: process.env, home }) });
  if (result.status === 0) return [];
  const detail = (result.stderr || result.error?.message || `signal ${result.signal}`).slice(0, printedTailChars);
  return [`${entry} does not load with the packaged Node:\n${redact({ text: detail })}`];
 });
 if (failures.length) throw fatal({ message: failures.join('\n') });
}

/** The .log files under a logs folder of the throwaway home. Chromium's own storage files also end in .log
 * and hold page data, so they are never read.
 */
export function readLogs({ home }) {
 if (!existsSync(home)) return [];
 return readdirSync(home, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.log'))
  .map(entry => join(entry.parentPath, entry.name))
  .filter(path => relative(home, path).split(sep).some(part => part.toLowerCase() === 'logs'))
  .map(path => ({ path, text: readFileSync(path, 'utf8') }));
}

/** Missing-module lines anywhere, plus the desktop's own crash lines in app*.log. */
export function findProblems({ logs, output }) {
 const sources = [...logs, { path: 'app output', text: output }];
 return sources.flatMap(({ path, text }) => {
  const isAppLog = /app(?:\.\d+)?\.log$/.test(path);
  return String(text).split('\n').filter(line => missingModule.test(line) || (isAppLog && appFailure.test(line)))
   .map(line => redact({ text: line }).slice(0, 2000));
 });
}

/** Fail at once when the app has died or has already recorded a failure. */
export function assertHealthy({ app, home, output }) {
 const problems = findProblems({ logs: readLogs({ home }), output });
 if (problems.length) throw fatal({ message: `The app reported:\n${problems.slice(0, 20).join('\n')}` });
 if (app.exitCode != null || app.signalCode != null) throw fatal({ message: `The app quit by itself (exit code ${app.exitCode}, signal ${app.signalCode})` });
}

/** Without these the launch used the wrong folders, and the log checks above read nothing.
 * Windows takes Electron's home folder from the account and ignores USERPROFILE, so there the data folder is
 * in the account's home. The logs follow --user-data-dir into the temporary home on every platform.
 */
export function assertIsolated({ home }, { platform = process.platform, accountHome = () => userInfo().homedir } = {}) {
 const [dataHome, where] = platform === 'win32' ? [accountHome(), "the account's home"] : [home, 'the temporary HOME'];
 if (!existsSync(join(dataHome, '.open-marketing'))) throw fatal({ message: `No data folder under ${where}: the app did not use it` });
 if (!readLogs({ home }).some(({ path }) => path.endsWith('app.log'))) throw fatal({ message: 'No app.log under the temporary HOME, so the app logs cannot be checked' });
}

/** Every process whose command line names this install, with the server and agent picked out.
 * Matching on the install folder's own name survives macOS resolving /var to /private/var.
 */
export function appProcesses({ listing, marker }) {
 const owned = String(listing).split('\n').map(line => /^\s*(\d+)\s+(.*)$/.exec(line)).filter(match => match?.[2].includes(marker))
  .map(match => ({ pid: Number(match[1]), command: match[2] }));
 const find = ({ entry }) => owned.find(({ command }) => command.includes('node') && command.endsWith(entry))?.pid;
 return { server: find({ entry: serverEntry }), agent: find({ entry: agentEntry }), all: owned.map(({ pid }) => pid) };
}

/** POSIX only: `ps` with full command lines. */
export function listProcesses({ marker }, { run = spawnSync } = {}) {
 const result = run('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
 if (result.status !== 0) throw new Error(`ps failed (status ${result.status})`);
 return appProcesses({ listing: result.stdout, marker });
}

/** The server runs in its own process group, so a force-killed app can leave it behind. */
export function killLeftovers({ marker }, { list = listProcesses, kill = process.kill.bind(process) } = {}) {
 for (const pid of list({ marker }).all) {
  if (pid === process.pid) continue;
  try { kill(pid, 'SIGKILL'); } catch { /* already gone */ }
 }
}

const mountedExpression = "document.readyState === 'complete' && (document.getElementById('root')?.childElementCount ?? 0) > 0";

/** Ask the Studio window, over its debugging socket, whether React mounted and what it threw.
 * `Runtime.enable` replays exceptions raised before we attached.
 */
export function inspectPage({ url }, { Socket = globalThis.WebSocket, timeoutMs = 10_000 } = {}) {
 return new Promise((resolve, reject) => {
  const socket = new Socket(url);
  const errors = [];
  const timer = setTimeout(() => finish({ error: new Error('The Studio window did not answer the debugger') }), timeoutMs);
  function finish({ error, value }) {
   clearTimeout(timer);
   socket.close();
   if (error) reject(error);
   else resolve(value);
  }
  socket.addEventListener('open', () => {
   socket.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }));
   socket.send(JSON.stringify({ id: 2, method: 'Runtime.evaluate', params: { expression: mountedExpression, returnByValue: true } }));
  });
  socket.addEventListener('error', () => finish({ error: new Error('Could not connect to the Studio window') }));
  socket.addEventListener('message', ({ data }) => {
   const message = JSON.parse(data);
   if (message.method === 'Runtime.exceptionThrown') errors.push(exceptionText(message.params.exceptionDetails));
   if (message.id === 2) finish({ value: { mounted: message.result?.result?.value === true, errors } });
  });
 });
}

function exceptionText({ text, url, exception }) {
 return redact({ text: `${exception?.description ?? exception?.value ?? text}${url ? ` (${url})` : ''}` }).slice(0, 2000);
}

/** Throw until the page has mounted; an uncaught exception never gets better. */
export function assertPage({ mounted, errors }) {
 if (errors.length) throw fatal({ message: `The Studio page threw:\n${errors.slice(0, 5).join('\n')}` });
 if (!mounted) throw new Error('The Studio page has not mounted');
}

/** The app's own words for a failed run, redacted and bounded. */
export function failureReport({ app, home, output }) {
 const sections = [{ path: 'app output', text: output }, ...readLogs({ home })].filter(({ text }) => text.trim());
 return [`App exitCode=${app?.exitCode} signalCode=${app?.signalCode}`,
  ...sections.map(({ path, text }) => `--- ${path}\n${redact({ text }).slice(-printedTailChars)}`)].join('\n');
}
