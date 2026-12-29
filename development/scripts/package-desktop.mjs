import { spawnSync } from 'node:child_process';
import { accessSync, constants, cpSync, existsSync, globSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { parseDocument } from 'yaml';
import { desktopBuilderConfig, electronDistPath, electronLicenses, macUpdateMinimumSystemVersion, releaseAssets } from '../../apps/desktop/electron-builder.config.mjs';

const manifest = ({ directory }) => JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));

/** Assert build inputs before deleting staging; filesystem errors abort packaging. */
function requirePath({ path }) {
 if (!existsSync(path)) throw new Error(`Missing packaging input: ${path}. Supply a coherent build snapshot first.`);
}

/** Node's upward lookup, adapted from Tovu apps/desktop/src/stage-payload-lib.ts.
 * stopAt prevents a staged lookup from borrowing dependencies from the checkout.
 */
function findPackageDir({ from, name, stopAt }) {
 for (let directory = from; ; directory = dirname(directory)) {
  const candidate = join(directory, 'node_modules', name);
  if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
  if (directory === stopAt || dirname(directory) === directory) return undefined;
 }
}

/** Preserve installed production and peer resolutions, including pnpm's Zod 3 peers.
 * Skip absent optional packages and the host's optional Electron peer. Missing required edges throw before builder runs.
 */
function dependencyEdges({ source }) {
 const pkg = manifest({ directory: source });
 const peers = { ...pkg.peerDependencies };
 // Electron ships as the desktop shell, and the Node sidecar uses the browser slide capture adapter.
 if (pkg.peerDependenciesMeta?.electron?.optional === true) delete peers.electron;
 const names = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(peers), ...Object.keys(pkg.optionalDependencies ?? {})]);
 const edges = [];
 for (const name of names) {
  const resolved = findPackageDir({ from: source, name });
  const optional = name in (pkg.optionalDependencies ?? {}) || pkg.peerDependenciesMeta?.[name]?.optional;
  if (resolved) edges.push({ name, source: resolved });
  else if (!optional) throw new Error(`Unresolved production dependency: ${pkg.name} -> ${name} (${source})`);
 }
 return edges;
}

/** Dereference installed packages; owned workspaces ship only their manifest and build.
 * Third-party notices are retained. No source node_modules tree is copied implicitly.
 */
function copyPackage({ source, target }) {
 const pkg = manifest({ directory: source });
 mkdirSync(target, { recursive: true });
 if (!pkg.om) {
  // node:fs filter is a foreign (source, destination) callback ABI.
  cpSync(source, target, { recursive: true, dereference: true, filter: path => basename(path) !== 'node_modules' });
  return;
 }
 requirePath({ path: join(source, 'dist') });
 cpSync(join(source, 'package.json'), join(target, 'package.json'));
 cpSync(join(source, 'dist'), join(target, 'dist'), { recursive: true, dereference: true });
}

/** Stage a production closure, hoisting the first installed instance and nesting conflicts.
 * Adapted from Tovu's declaredDependencies/findPackageDir/stageTransitiveDependencies.
 * @example stageTransitiveDependencies({ source: serverDir, outDir: stagedServerDir });
 * @returns void; throws on unresolved dependencies or copy failures. Mutates only outDir.
 * @complexity O(E * H + B) time for dependency edges E, lookup depth H and copied bytes B;
 * O(P) bookkeeping for staged package instances P. Ancestor reuse terminates cycles.
 */
export function stageTransitiveDependencies({ source, outDir }) {
 source = realpathSync(source);
 mkdirSync(outDir, { recursive: true });
 outDir = realpathSync(outDir);
 const sources = new Map([[outDir, source]]);
 const queue = [{ source, target: outDir }];
 for (let cursor = 0; cursor < queue.length; cursor += 1) {
  const dependent = queue[cursor];
  for (const edge of dependencyEdges({ source: dependent.source })) {
   const visible = findPackageDir({ from: dependent.target, name: edge.name, stopAt: outDir });
   if (sources.get(visible) === edge.source) continue;
   let target = join(outDir, 'node_modules', edge.name);
   if (sources.has(target)) target = join(dependent.target, 'node_modules', edge.name);
   copyPackage({ source: edge.source, target });
   sources.set(target, edge.source);
   queue.push({ source: edge.source, target });
  }
 }
}

/** Node runtime layout and provenance for a supported packaging host.
 * macOS ships bin/node from the darwin tarball; Windows ships node.exe from the win zip.
 * @example nodeProvenance({ platform: 'darwin', arch: 'arm64' }); // { expected: 'v24.2.0 arm64', executable: 'bin/node', staged: 'bin/node' }
 * @complexity O(1) fixed host check.
 */
export function nodeProvenance({ platform, arch }) {
 if (!(`${platform}-${arch}` in releaseAssets)) throw new Error('Packaging supports macOS (x64, arm64) and Windows (x64) hosts only.');
 const executable = platform === 'win32' ? 'node.exe' : 'bin/node';
 return { expected: `v24.2.0 ${arch}`, executable, staged: executable };
}

/** Validate the supplied official Node directory; never substitute a system Node. */
function validateNode({ nodeDirectory }) {
 const { expected, executable } = nodeProvenance({ platform: process.platform, arch: process.arch });
 requirePath({ path: join(nodeDirectory, 'LICENSE') });
 const binary = join(nodeDirectory, executable);
 accessSync(binary, constants.X_OK);
 const checked = spawnSync(binary, ['-p', "process.version+' '+process.arch"], { encoding: 'utf8', timeout: 10000 });
 if (checked.status !== 0 || checked.stdout.trim() !== expected) throw new Error(`Provide the checksum-verified official Node v24.2.0 ${process.platform}-${process.arch} directory via --node-dir.`);
}

/** Collect runtime inputs without loading server code or starting services. */
function runtimeInputs({ repoRoot }) {
 const required = ['apps/desktop/dist/main.js', 'apps/desktop/dist/folder-preload.cjs', 'apps/server/dist/composition/serve.js', 'apps/agent/dist/composition/serve.js', 'apps/studio/dist/index.html'];
 const pluginFiles = globSync(['content/agent-plugins/*/plugin.json', 'content/agent-plugins/*/package-source.json'], { cwd: repoRoot });
 const plugins = [...new Set(pluginFiles.map(path => dirname(path)))];
 for (const plugin of plugins) {
  if (existsSync(join(repoRoot, plugin, 'package.json'))) required.push(`${plugin}/io.github.ainsep.openmarketing/dist/index.mjs`);
 }
 const builtCharts = globSync('content/plugins/*/0.1.2/jini.plugin.json', { cwd: repoRoot }).map(path => dirname(path));
 for (const chart of builtCharts) {
  const chartManifest = JSON.parse(readFileSync(join(repoRoot, chart, 'jini.plugin.json'), 'utf8'));
  required.push(...Object.keys(chartManifest.integrity).map(path => `${chart}/${path}`));
 }
 // A declared chart plugin ships its declaration; its files come with the server's registry dependencies.
 const charts = [...builtCharts, ...globSync('content/plugins/*/package-source.json', { cwd: repoRoot }).map(path => dirname(path))];
 for (const path of [...required, 'content/connector-servers']) requirePath({ path: join(repoRoot, path) });
 return { plugins, charts };
}

/** Runtime packages the Electron shell imports: staged with their closures into the app's node_modules. */
export const shellRuntimePackages = ['zod', '@jini-ai/desktop-host', 'electron-updater'];

/** Write the isolated Electron shell so builder never traverses desktop's pnpm links. */
function stageShell({ desktop, staging }) {
 const target = join(staging, 'app');
 mkdirSync(target, { recursive: true });
 const { version, dependencies } = manifest({ directory: desktop });
 const runtime = Object.fromEntries(shellRuntimePackages.map(name => [name, dependencies[name]]));
 writeFileSync(join(target, 'package.json'), JSON.stringify({ name: 'open-marketing-desktop', productName: 'Open Marketing', version, main: 'dist/main.js', type: 'module', dependencies: runtime }, null, 2));
 for (const path of globSync('dist/**/*.{js,cjs}', { cwd: desktop })) {
  mkdirSync(dirname(join(target, path)), { recursive: true });
  cpSync(join(desktop, path), join(target, path));
 }
 // The staged manifest lists only runtime packages, so electron and builder tooling never ship.
 stageTransitiveDependencies({ source: target, outDir: target });
}

/** Stage existing outputs only; no builds, installs, migrations or vendor calls. */
function stageRuntime({ repoRoot, staging, nodeDirectory, inputs }) {
 const { staged } = nodeProvenance({ platform: process.platform, arch: process.arch });
 rmSync(staging, { recursive: true, force: true });
 stageShell({ desktop: join(repoRoot, 'apps/desktop'), staging });
 const om = join(staging, 'om');
 for (const app of ['server', 'agent']) {
  const source = join(repoRoot, 'apps', app);
  const outDir = join(om, 'apps', app);
  copyPackage({ source, target: outDir });
  stageTransitiveDependencies({ source, outDir });
 }
 cpSync(join(repoRoot, 'apps/studio/dist'), join(om, 'apps/studio/dist'), { recursive: true, dereference: true });
 cpSync(join(repoRoot, 'content/connector-servers'), join(om, 'content/connector-servers'), { recursive: true, dereference: true });
 for (const path of globSync(['features/*/migrations/*.sql', 'apps/server/migrations/*.sql'], { cwd: repoRoot })) {
  mkdirSync(dirname(join(om, path)), { recursive: true });
  cpSync(join(repoRoot, path), join(om, path));
 }
 for (const path of [...inputs.plugins, ...inputs.charts]) {
  cpSync(join(repoRoot, path), join(om, path), { recursive: true, dereference: true, filter: source => !['src', 'tests', 'node_modules'].includes(basename(source)) });
 }
 mkdirSync(dirname(join(staging, 'node', staged)), { recursive: true });
 cpSync(join(nodeDirectory, staged), join(staging, 'node', staged));
 cpSync(join(nodeDirectory, 'LICENSE'), join(staging, 'node/LICENSE'));
}

/** Return builder API options for an absolute desktop directory; no I/O.
 * The configuration itself is committed in apps/desktop/electron-builder.config.mjs.
 * @example desktopBuildOptions({ desktop: '/checkout/apps/desktop', platform: 'win32', arch: 'x64' });
 * @complexity O(1) time and space.
 */
export function desktopBuildOptions({ desktop, platform = process.platform, arch = process.arch, sign = false }) {
 const target = platform === 'win32' ? { win: ['nsis'] } : { mac: [] };
 return {
  projectDir: desktop, ...target, [arch]: true, publish: 'never',
  config: desktopBuilderConfig({ electronDist: join(desktop, electronDistPath), platform, arch, sign }),
 };
}

/** Write the oldest supported Darwin version into the latest-mac.yml the builder just produced.
 * @example stampMacUpdateMinimum({ releaseDir: '/checkout/apps/desktop/release' });
 * @throws {Error} when the manifest is missing or unreadable. @complexity O(n) in manifest size.
 */
export function stampMacUpdateMinimum({ releaseDir }) {
 const path = join(releaseDir, 'latest-mac.yml');
 const document = parseDocument(readFileSync(path, 'utf8'));
 if (document.errors.length) throw new Error(`Unreadable update manifest ${path}: ${document.errors[0].message}`);
 document.set('minimumSystemVersion', macUpdateMinimumSystemVersion);
 writeFileSync(path, document.toString({ lineWidth: 0 }));
}

/** Fail before staging if the local Electron runtime or its license files need provisioning. */
function validateElectronDist({ electronDist, electronVersion }) {
 const provision = `Provision Electron ${electronVersion} with corepack pnpm --filter @open-marketing/desktop exec install-electron. See apps/desktop/README.md.`;
 const binary = process.platform === 'win32' ? 'electron.exe' : 'Electron.app/Contents/MacOS/Electron';
 const requiredFiles = ['version', binary, ...electronLicenses.map(({ from }) => from)];
 for (const file of requiredFiles) {
  const path = join(electronDist, file);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`Missing Electron file: ${path}. ${provision}`);
 }
 const installedVersion = readFileSync(join(electronDist, 'version'), 'utf8').trim().replace(/^v/, '');
 if (installedVersion !== electronVersion) throw new Error(`Electron dist at ${electronDist} reports "${installedVersion}". ${provision}`);
}

/** CLI boundary: validate and stage before awaiting builder; failures reject to the CLI.
 * Writes staging/release and logs artifact paths. Explicit Node input is required.
 */
async function main({ args }) {
 if (args[0] === '--') args = args.slice(1);
 const { values } = parseArgs({ args, options: { 'node-dir': { type: 'string' }, sign: { type: 'boolean' } }, strict: true });
 if (!values['node-dir']) throw new Error('Usage: corepack pnpm om:package -- --node-dir <checksum-verified-node-v24.2.0-directory> [--sign]');
 const nodeDirectory = resolve(values['node-dir']);
 validateNode({ nodeDirectory });
 const repoRoot = resolve(import.meta.dirname, '../..');
 const desktop = join(repoRoot, 'apps/desktop');
 const options = desktopBuildOptions({ desktop, sign: values.sign === true });
 validateElectronDist(options.config);
 const inputs = runtimeInputs({ repoRoot });
 const staging = join(desktop, 'staging');
 stageRuntime({ repoRoot, staging, nodeDirectory, inputs });
 const { build } = createRequire(join(desktop, 'package.json'))('electron-builder');
 await build(options);
 if (process.platform === 'darwin') stampMacUpdateMinimum({ releaseDir: join(desktop, 'release') });
 console.log(join(desktop, 'release', releaseAssets[`${process.platform}-${process.arch}`]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
 try { await main({ args: process.argv.slice(2) }); }
 // process.exit, not exitCode: after a builder failure something still ended the run with status 0, so CI passed a failed package.
 catch (error) { console.error(`Packaging failed: ${error.message}`); process.exit(1); }
}
