import { createRequire } from 'node:module';
import { it, expect } from 'vitest';
import { desktopBuildOptions } from '../scripts/package-desktop.mjs';

// The validator electron-builder runs before packaging, from the version apps/desktop installs.
const desktopRequire = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const builderRequire = createRequire(desktopRequire.resolve('electron-builder/package.json'));
const { validateConfiguration } = builderRequire('app-builder-lib/out/util/config/config');
const debugLogger = { isEnabled: false, add: () => {} };

const hosts = [{ platform: 'darwin', arch: 'arm64' }, { platform: 'darwin', arch: 'x64' }, { platform: 'win32', arch: 'x64' }];
const targets = hosts.flatMap(host => [{ ...host, sign: false }, { ...host, sign: true }]);

it('every installer configuration passes the schema electron-builder enforces', async () => {
 const results = await Promise.all(targets.map(async target => {
  const { config } = desktopBuildOptions({ desktop: '/fixture/apps/desktop', ...target });
  const refusal = await validateConfiguration(config, debugLogger).then(() => null).catch(({ message }) => message);
  return refusal && `${target.platform}-${target.arch} sign=${target.sign}: ${refusal}`;
 }));
 expect(results.filter(Boolean)).toEqual([]);
});
