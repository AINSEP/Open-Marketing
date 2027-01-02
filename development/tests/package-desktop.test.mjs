import { it, expect } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync, readFileSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { releaseAssets } from '../../apps/desktop/electron-builder.config.mjs';
import { parse } from 'yaml';
import { desktopBuildOptions, nodeProvenance, stageStudio, stageTransitiveDependencies, stampMacUpdateMinimum, stripShipped } from '../scripts/package-desktop.mjs';
import { mergeLatestMac } from '../scripts/merge-latest-mac.mjs';

it('disables builder dependency collection and explicitly includes staged shell dependencies', async () => {
 const { config, publish } = desktopBuildOptions({ desktop: '/fixture/apps/desktop' });
 expect(publish).toBe('never');
 expect(config.npmRebuild).toBe(true);
 expect(await config.beforeBuild()).toBe(false);
 expect(config.directories.app).toBe('staging/app');
 expect(config.files).toContain('dist/**/*.{js,cjs}');
 expect(config.files).toContainEqual({ from: 'node_modules', to: 'node_modules', filter: ['**/*'] });
 expect(config.extraResources).toEqual(expect.arrayContaining([
  { from: 'staging/om/apps/server/node_modules', to: 'om/apps/server/node_modules', filter: ['**/*'] },
  { from: 'staging/om/apps/agent/node_modules', to: 'om/apps/agent/node_modules', filter: ['**/*'] },
 ]));
});

const mac = ({ arch, sign = false }) => desktopBuildOptions({ desktop: '/fixture/apps/desktop', platform: 'darwin', arch, sign });

it('uses ad-hoc signing on unsigned arm64 and leaves unsigned x64 unsigned', () => {
 expect(mac({ arch: 'x64' }).config.mac).toMatchObject({ identity: null, notarize: false, hardenedRuntime: false });
 expect(mac({ arch: 'arm64' }).config.mac.identity).toBe('-');
});

it('signs and notarizes only when asked, leaving identity to builder discovery', () => {
 const { config } = mac({ arch: 'arm64', sign: true });
 expect(config.mac).toMatchObject({ hardenedRuntime: true, notarize: true });
 expect(config.mac).not.toHaveProperty('identity');
});

it('builds the zip Squirrel.Mac updates from, and points the packaged app at the GitHub release feed', () => {
 const { config, publish } = mac({ arch: 'arm64' });
 expect(config.mac.target).toEqual(expect.arrayContaining(['dmg', 'zip']));
 expect(config.publish).toEqual([{ provider: 'github', owner: 'AINSEP', repo: 'Open-Marketing' }]);
 expect(publish).toBe('never'); // the feed is written into app-update.yml; nothing uploads from the build
});

it('stages electron-updater and Jini desktop host into the shell, not electron or builder', async () => {
 const { shellRuntimePackages } = await import('../scripts/package-desktop.mjs');
 expect(shellRuntimePackages).toEqual(['zod', '@jini-ai/desktop-host', 'electron-updater']);
 const manifest = JSON.parse(readFileSync(new URL('../../apps/desktop/package.json', import.meta.url), 'utf8'));
 for (const name of shellRuntimePackages) expect(manifest.dependencies[name]).toBeTruthy();
});

it('imports at run time only what the packaged shell carries', async () => {
 const { shellRuntimePackages } = await import('../scripts/package-desktop.mjs');
 const src = fileURLToPath(new URL('../../apps/desktop/src', import.meta.url));
 const runtimeImport = /(?:^(?:import|export)\s+(?!type\b)(?:[^'"`;=]*?\sfrom\s+)?|\b(?:import|require)\()['"]([^'"]+)['"]/gm;
 const carried = ({ name }) => name.startsWith('.') || name.startsWith('node:') || name === 'electron'
  || shellRuntimePackages.some(pkg => name === pkg || name.startsWith(pkg + '/'));
 const missing = readdirSync(src, { recursive: true }).filter(file => /\.c?ts$/.test(file))
  .flatMap(file => [...readFileSync(join(src, file), 'utf8').matchAll(runtimeImport)].map(match => match[1]))
  .filter(name => !carried({ name }));
 expect(missing).toEqual([]);
});

it('selects the builder target and architecture per platform', () => {
 expect(mac({ arch: 'arm64' })).toMatchObject({ mac: [], arm64: true, publish: 'never' });
 expect(mac({ arch: 'x64' })).toMatchObject({ mac: [], x64: true });
 const win = desktopBuildOptions({ desktop: '/fixture/apps/desktop', platform: 'win32', arch: 'x64' });
 expect(win).toMatchObject({ win: ['nsis'], x64: true });
 expect(win).not.toHaveProperty('mac');
});

it('names installers exactly as the website links them', () => {
 const { config } = mac({ arch: 'x64' });
 expect(config.mac.artifactName).toBe('Open-Marketing-mac-${arch}.${ext}');
 expect(config.win.artifactName).toBe('Open-Marketing-windows-${arch}.${ext}');
 expect(Object.values(releaseAssets).sort()).toEqual(['Open-Marketing-mac-arm64.dmg', 'Open-Marketing-mac-x64.dmg', 'Open-Marketing-windows-x64.exe']);
});

it('accepts the three release hosts for the official Node runtime', () => {
 expect(nodeProvenance({ platform: 'darwin', arch: 'x64' })).toEqual({ expected: 'v24.2.0 x64', executable: 'bin/node', staged: 'bin/node' });
 expect(nodeProvenance({ platform: 'darwin', arch: 'arm64' }).expected).toBe('v24.2.0 arm64');
 expect(nodeProvenance({ platform: 'win32', arch: 'x64' })).toMatchObject({ executable: 'node.exe', staged: 'node.exe' });
 expect(() => nodeProvenance({ platform: 'linux', arch: 'x64' })).toThrow('macOS');
 expect(() => nodeProvenance({ platform: 'win32', arch: 'arm64' })).toThrow('Windows');
});

function fixturePackage({ directory, name, version = '1.0.0', dependencies = {}, optionalDependencies = {}, peerDependencies = {}, peerDependenciesMeta = {}, code = 'module.exports = "fixture";' }) {
 mkdirSync(directory, { recursive: true });
 writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, version, main: 'index.js', dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta }));
 writeFileSync(join(directory, 'index.js'), code);
}

it.each([true, false])('stages an installed Electron peer only when required (optional: %s)', (optional) => {
 const root = mkdtempSync(join(tmpdir(), 'om-packaging-'));
 try {
  const source = join(root, 'source');
  const outDir = join(root, 'staged');
  fixturePackage({ directory: source, name: 'server', dependencies: { office: '1.0.0', zod: '1.0.0' } });
  fixturePackage({ directory: join(source, 'node_modules/office'), name: 'office',
   peerDependencies: { electron: '1.0.0', zod: '1.0.0' }, peerDependenciesMeta: { electron: { optional }, zod: { optional: true } } });
  fixturePackage({ directory: join(source, 'node_modules/electron'), name: 'electron' });
  fixturePackage({ directory: join(source, 'node_modules/zod'), name: 'zod' });

  stageTransitiveDependencies({ source, outDir });

  expect(existsSync(join(outDir, 'node_modules/office/package.json'))).toBe(true);
  expect(existsSync(join(outDir, 'node_modules/zod/package.json'))).toBe(true);
  expect(existsSync(join(outDir, 'node_modules/electron/package.json'))).toBe(!optional);
 } finally { rmSync(root, { recursive: true, force: true }); }
});

/** Stage `source` after writing fixture packages under its node_modules, then report which names shipped. */
function stagedNames({ app, packages }) {
 const root = mkdtempSync(join(tmpdir(), 'om-packaging-'));
 try {
  const source = join(root, 'source');
  fixturePackage({ directory: source, name: 'server', ...app });
  for (const pkg of packages) fixturePackage({ directory: join(source, 'node_modules', pkg.name), ...pkg });
  stageTransitiveDependencies({ source, outDir: join(root, 'staged') });
  return packages.filter(({ name }) => existsSync(join(root, 'staged/node_modules', name))).map(({ name }) => name);
 } finally { rmSync(root, { recursive: true, force: true }); }
}

const optionalPeer = ({ name }) => ({ peerDependencies: { [name]: '1.0.0' }, peerDependenciesMeta: { [name]: { optional: true } } });

it('does not copy an installed optional peer that nothing on the runtime path declares', () => {
 expect(stagedNames({ app: { dependencies: { editor: '1.0.0' } }, packages: [{ name: 'editor', ...optionalPeer({ name: 'spreadsheet' }) }, { name: 'spreadsheet' }] }))
  .toEqual(['editor']);
});

it('copies an optional peer the app declares, or that a package on its runtime path declares', () => {
 const editor = { name: 'editor', ...optionalPeer({ name: 'spreadsheet' }) };
 expect(stagedNames({ app: { dependencies: { editor: '1.0.0', spreadsheet: '1.0.0' } }, packages: [editor, { name: 'spreadsheet' }] }))
  .toEqual(['editor', 'spreadsheet']);
 expect(stagedNames({ app: { dependencies: { editor: '1.0.0', reader: '1.0.0' } }, packages: [editor, { name: 'reader', dependencies: { spreadsheet: '1.0.0' } }, { name: 'spreadsheet' }] }))
  .toEqual(['editor', 'reader', 'spreadsheet']);
});

it('counts a declaration made by a package that is only reached through a declared optional peer', () => {
 expect(stagedNames({ app: { dependencies: { first: '1.0.0', second: '1.0.0' } }, packages: [
  { name: 'first', ...optionalPeer({ name: 'late' }) }, { name: 'second', ...optionalPeer({ name: 'middle' }) },
  { name: 'middle', dependencies: { late: '1.0.0' } }, { name: 'late' },
 ] })).toEqual(['first', 'second']);
 expect(stagedNames({ app: { dependencies: { first: '1.0.0', second: '1.0.0', middle: '1.0.0' } }, packages: [
  { name: 'first', ...optionalPeer({ name: 'late' }) }, { name: 'second', ...optionalPeer({ name: 'middle' }) },
  { name: 'middle', dependencies: { late: '1.0.0' } }, { name: 'late' },
 ] })).toEqual(['first', 'second', 'middle', 'late']);
});

it('copies an installed optionalDependency, which its own package declares, and skips an absent one', () => {
 expect(stagedNames({ app: { dependencies: { image: '1.0.0' } }, packages: [
  { name: 'image', optionalDependencies: { 'image-host': '1.0.0', 'image-other-host': '1.0.0' } }, { name: 'image-host' },
 ] })).toEqual(['image', 'image-host']);
});

function writeFiles({ root, files }) {
 for (const [path, text] of Object.entries(files)) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
 }
}
const listFiles = ({ root }) => readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
 .map(entry => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();

it('ships no source maps, type declarations or other platforms\' prebuilds', () => {
 const root = mkdtempSync(join(tmpdir(), 'om-packaging-'));
 try {
  writeFiles({ root, files: {
   'dist/a.js': '', 'dist/a.js.map': '', 'dist/a.css.map.br': '', 'dist/data.map': '',
   'node_modules/native/package.json': '{"name":"native"}', 'node_modules/native/index.d.ts': '', 'node_modules/native/index.js.map': '',
   'node_modules/native/binding.gyp': '', 'node_modules/native/prebuilds/darwin-arm64.node': '', 'node_modules/native/prebuilds/win32-x64.node': '',
  } });
  stripShipped({ outDir: root, platform: 'darwin', arch: 'arm64' });
  expect(listFiles({ root })).toEqual(['dist/a.js', 'dist/data.map', 'node_modules/native/package.json', 'node_modules/native/prebuilds/darwin-arm64.node']);
 } finally { rmSync(root, { recursive: true, force: true }); }
});

it('ships only the Studio files index.html reaches, not leftovers from earlier builds', () => {
 const root = mkdtempSync(join(tmpdir(), 'om-packaging-'));
 try {
  const source = join(root, 'dist');
  writeFiles({ root: source, files: {
   'index.html': '<script src="/assets/index-aaaaaaaa.js"></script><link href="/assets/index-bbbbbbbb.css">',
   'assets/index-aaaaaaaa.js': 'import("./page-cccccccc.js")', 'assets/index-aaaaaaaa.js.br': '', 'assets/index-aaaaaaaa.js.map': '',
   'assets/index-bbbbbbbb.css': 'src:url(/assets/font-dddddddd.woff2)', 'assets/page-cccccccc.js': '', 'assets/font-dddddddd.woff2': '',
   'assets/index-old00000.js': 'import("./page-old00000.js")', 'assets/index-old00000.js.br': '', 'assets/page-old00000.js': '',
   'assets/.om-generated.json': '{}',
  } });
  stageStudio({ source, target: join(root, 'staged') });
  expect(listFiles({ root: join(root, 'staged') })).toEqual(['assets/font-dddddddd.woff2', 'assets/index-aaaaaaaa.js', 'assets/index-aaaaaaaa.js.br',
   'assets/index-bbbbbbbb.css', 'assets/page-cccccccc.js', 'index.html']);
 } finally { rmSync(root, { recursive: true, force: true }); }
});

it('hoists the first version, nests the conflicting version, and resolves both after relocation', () => {
 const root = mkdtempSync(join(tmpdir(), 'om-packaging-'));
 try {
  const source = join(root, 'source');
  const outDir = join(root, 'staged');
  fixturePackage({ directory: source, name: 'server', dependencies: { zod: '4.1.13', consumer: '1.0.0' } });
  fixturePackage({ directory: join(source, 'node_modules/zod'), name: 'zod', version: '4.1.13', code: 'module.exports = "zod4";' });
  fixturePackage({ directory: join(source, 'node_modules/consumer'), name: 'consumer', dependencies: { zod: '3.25.76' }, code: 'module.exports = require("zod");' });
  fixturePackage({ directory: join(source, 'node_modules/consumer/node_modules/zod'), name: 'zod', version: '3.25.76', code: 'module.exports = "zod3";' });
  stageTransitiveDependencies({ source, outDir });
  const relocated = join(root, 'relocated');
  renameSync(outDir, relocated);
  rmSync(source, { recursive: true });
  const require = createRequire(join(relocated, 'entry.cjs'));
  expect(require('zod')).toBe('zod4');
  expect(require('consumer')).toBe('zod3');
  const nested = JSON.parse(readFileSync(join(relocated, 'node_modules/consumer/node_modules/zod/package.json'), 'utf8'));
  expect(nested.version).toBe('3.25.76');
 } finally { rmSync(root, { recursive: true, force: true }); }
});

it('throws with the dependent and missing production package', () => {
 const root = mkdtempSync(join(tmpdir(), 'om-packaging-'));
 try {
  const source = join(root, 'source');
  fixturePackage({ directory: source, name: 'server', dependencies: { 'om-fixture-missing-production-dep': '1.0.0' } });
  expect(() => stageTransitiveDependencies({ source, outDir: join(root, 'staged') })).toThrow('Unresolved production dependency: server -> om-fixture-missing-production-dep');
 } finally { rmSync(root, { recursive: true, force: true }); }
});

it('gives the hardened-runtime build entitlements for V8 and signs the DMG only when signing', () => {
 const plist = readFileSync(new URL('../../apps/desktop/build/entitlements.mac.plist', import.meta.url), 'utf8');
 for (const key of ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory']) expect(plist).toMatch(new RegExp(`<key>${key}</key>\\s*<true/>`));
 expect(plist).not.toMatch(/<key>com\.apple\.security\.cs\.disable-library-validation<\/key>\s*<true/);
 const signed = mac({ arch: 'arm64', sign: true }).config;
 // codesign runs from the repo root, so a relative path failed there with "cannot read entitlement data".
 expect(isAbsolute(signed.mac.entitlements)).toBe(true);
 expect(signed.mac.entitlements.endsWith(join('apps', 'desktop', 'build', 'entitlements.mac.plist'))).toBe(true);
 expect(existsSync(signed.mac.entitlements)).toBe(true);
 expect(signed.mac.entitlementsInherit).toBe(signed.mac.entitlements);
 expect(signed.dmg.sign).toBe(true);
 expect(mac({ arch: 'x64' }).config.dmg.sign).toBe(false);
});

it('installs Windows shortcuts named Open Marketing and keeps user data on uninstall', () => {
 const { config } = desktopBuildOptions({ desktop: '/fixture/apps/desktop', platform: 'win32', arch: 'x64', sign: false });
 expect(config.nsis).toMatchObject({ createDesktopShortcut: true, createStartMenuShortcut: true, shortcutName: 'Open Marketing', deleteAppDataOnUninstall: false });
});

it('pins one Electron version for the app and the packager', () => {
 const manifest = JSON.parse(readFileSync(new URL('../../apps/desktop/package.json', import.meta.url), 'utf8'));
 expect(mac({ arch: 'arm64' }).config.electronVersion).toBe(manifest.dependencies.electron);
});

it('keeps a Mac older than macOS 13 from launching or being offered the update', () => {
 for (const arch of ['arm64', 'x64']) {
  const { config } = mac({ arch });
  expect(config.mac.minimumSystemVersion).toBe('13.0');
  expect(config.releaseInfo).toBeUndefined();
 }
});

it('carries the Darwin minimum from each build\'s latest-mac.yml into the merged one', () => {
 const dir = mkdtempSync(join(tmpdir(), 'om-stamp-'));
 try {
  const inputs = ['arm64', 'x64'].map(arch => {
   const url = `Open-Marketing-mac-${arch}.zip`;
   writeFileSync(join(dir, 'latest-mac.yml'), `version: 0.2.0\nfiles:\n  - url: ${url}\n    sha512: ${arch}\n    size: 10\npath: ${url}\nsha512: ${arch}\nreleaseDate: '2026-12-17T00:00:00.000Z'\n`);
   stampMacUpdateMinimum({ releaseDir: dir });
   return { label: arch, text: readFileSync(join(dir, 'latest-mac.yml'), 'utf8') };
  });
  // electron-updater compares this with os.release(), so it is the Darwin version: macOS 13 is Darwin 22.
  for (const { text } of inputs) expect(parse(text).minimumSystemVersion).toBe('22.0.0');
  expect(parse(mergeLatestMac({ inputs }).text)).toMatchObject({ minimumSystemVersion: '22.0.0', version: '0.2.0' });
 } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('ships the assistant engine with the agent: its native program for this platform and its plugin package', () => {
 const root = mkdtempSync(join(tmpdir(), 'om-agent-stage-'));
 try {
  // The agent's own manifest and installed packages, without the workspace packages: those ship their build, which this test does not need.
  const agent = fileURLToPath(new URL('../../apps/agent', import.meta.url));
  const manifest = JSON.parse(readFileSync(join(agent, 'package.json'), 'utf8'));
  const dependencies = Object.fromEntries(Object.entries(manifest.dependencies).filter(([, version]) => !version.startsWith('workspace:')));
  const source = join(root, 'agent'); const outDir = join(root, 'staged');
  mkdirSync(source);
  writeFileSync(join(source, 'package.json'), JSON.stringify({ ...manifest, dependencies }));
  symlinkSync(join(agent, 'node_modules'), join(source, 'node_modules'), 'junction');
  stageTransitiveDependencies({ source, outDir });
  stripShipped({ outDir });
  const packages = join(outDir, 'node_modules');
  const [engine, ...others] = readdirSync(packages).filter(name => /^opencode-(?:darwin|linux|windows)/.test(name));
  expect(others).toEqual([]);
  const program = statSync(join(packages, engine, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode'));
  expect(program.size).toBeGreaterThan(100_000_000);
  if (process.platform !== 'win32') expect(program.mode & 0o111).toBeTruthy();
  for (const name of ['@opencode-ai/plugin', '@opencode-ai/sdk', '@jini-ai/agent-harness']) expect(existsSync(join(packages, name, 'package.json'))).toBe(true);
 } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
