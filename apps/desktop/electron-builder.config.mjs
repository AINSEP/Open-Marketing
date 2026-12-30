/** Committed electron-builder configuration for the Open Marketing desktop installers.
 * Pure data; development/scripts/package-desktop.mjs stages the payload and calls the builder.
 * Release asset names are fixed: the website links to them through /releases/latest/download/.
 */
import { fileURLToPath } from 'node:url';

/** Absolute, so codesign reads it whatever the packager's working directory is. */
export const macEntitlements = fileURLToPath(new URL('./build/entitlements.mac.plist', import.meta.url));
export const electronDistPath = 'node_modules/electron/dist';
export const electronLicenses = [
 { from: 'LICENSE', to: 'licenses/LICENSE.electron.txt' },
 { from: 'LICENSES.chromium.html', to: 'licenses/LICENSES.chromium.html' },
];
/** Fixed GitHub Release asset names, keyed by `<platform>-<arch>`. */
export const releaseAssets = {
 'darwin-arm64': 'Open-Marketing-mac-arm64.dmg',
 'darwin-x64': 'Open-Marketing-mac-x64.dmg',
 'win32-x64': 'Open-Marketing-windows-x64.exe',
};

/** The oldest Mac offered an update. electron-updater compares latest-mac.yml's minimumSystemVersion with os.release(),
 * so this is the Darwin version (22 = macOS 13). app-builder-lib 26.15.3 has no configuration key for it (releaseInfo
 * refuses unknown keys), so package-desktop.mjs writes it into the manifest after the build.
 */
export const macUpdateMinimumSystemVersion = '22.0.0';

/** The GitHub Releases feed the packaged app polls for updates. */
export const updateFeed = { provider: 'github', owner: 'AINSEP', repo: 'Open-Marketing' };

/** Builder configuration for one host platform and architecture; no I/O.
 * npmRebuild must stay enabled so beforeBuild runs: app-builder-lib 26.15.3
 * out/packager.js:454-469 marks node_modules externally handled, and
 * out/platformPackager.js:366-368 then skips automatic dependency collection.
 * sign: true enables Developer ID signing and notarization (credentials come from the
 * environment); otherwise macOS is unsigned (arm64 ad-hoc, which Apple silicon requires).
 * @example desktopBuilderConfig({ electronDist: '/checkout/apps/desktop/node_modules/electron/dist', platform: 'darwin', arch: 'arm64', sign: false });
 * @complexity O(1) time and space; fixed file mappings only.
 */
export function desktopBuilderConfig({ electronDist, platform, arch, sign }) {
 return {
  appId: 'io.github.ainsep.openmarketing.desktop', productName: 'Open Marketing',
  directories: { app: 'staging/app', output: 'release' },
  electronVersion: '45.8.2', electronDist,
  npmRebuild: true,
  // Builder's context callback is intentionally ignored: staging owns every dependency.
  beforeBuild: () => false,
  asar: true,
  // The shell's runtime packages (zod, desktop-host, electron-updater and their closures) are staged into node_modules.
  files: ['dist/**/*.{js,cjs}', 'package.json', { from: 'node_modules', to: 'node_modules', filter: ['**/*'] }],
  // Where electron-updater looks for releases. The packager writes it into app-update.yml and, with the
  // zip target below, latest-mac.yml / latest.yml plus .blockmap files; publish stays 'never' so nothing uploads from here.
  publish: [{ ...updateFeed }],
  mac: {
   target: ['dmg', 'zip', 'dir'], hardenedRuntime: sign, notarize: sign,
   // One file for the app and its helpers: the renderer/GPU helpers run V8 and need allow-jit in their own right.
   entitlements: macEntitlements, entitlementsInherit: macEntitlements,
   // Hold-to-talk. macOS refuses (or kills) an app that asks for either without its sentence.
   extendInfo: {
    NSMicrophoneUsageDescription: 'Open Marketing uses the microphone while you hold to talk.',
    NSSpeechRecognitionUsageDescription: 'Open Marketing turns what you say into text on this Mac.',
   },
   ...(sign ? {} : { identity: arch === 'arm64' ? '-' : null }),
   // Electron 45 needs macOS 13. LSMinimumSystemVersion stops an older Mac launching it (see also macUpdateMinimumSystemVersion).
   minimumSystemVersion: '13.0',
   electronLanguages: ['en'], artifactName: 'Open-Marketing-mac-${arch}.${ext}', icon: 'build/icon.icns',
  },
  // dmg-builder signs the image only when this is literally true; a signed build ships a signed DMG.
  dmg: { sign },
  win: { target: [{ target: 'nsis', arch: ['x64'] }], artifactName: 'Open-Marketing-windows-${arch}.${ext}', icon: 'build/icon.png' },
  nsis: {
   oneClick: true, perMachine: false, runAfterFinish: false,
   createDesktopShortcut: true, createStartMenuShortcut: true, shortcutName: 'Open Marketing',
   // Uninstalling removes the app, never the user's data.
   deleteAppDataOnUninstall: false,
  },
  extraResources: [
   { from: 'staging/om', to: 'om', filter: ['**/*', '!**/node_modules/**'] },
   // Builder skips node_modules inside a parent resource; copy each root explicitly.
   { from: 'staging/om/apps/server/node_modules', to: 'om/apps/server/node_modules', filter: ['**/*'] },
   { from: 'staging/om/apps/agent/node_modules', to: 'om/apps/agent/node_modules', filter: ['**/*'] },
   { from: 'staging/node', to: 'node' },
   ...electronLicenses.map(({ from, to }) => ({ from: `${electronDistPath}/${from}`, to })),
  ],
 };
}
