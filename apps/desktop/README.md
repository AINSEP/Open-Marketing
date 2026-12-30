# Open Marketing desktop

## Cutting a release

Installers are built and published by `.github/workflows/desktop-release.yml`.

1. Set `version` in `apps/desktop/package.json` (for example `0.1.0`) and merge it to `main`.
2. Push a tag of the same version: `git tag desktop-v0.1.0 && git push origin desktop-v0.1.0`.
   The workflow refuses a tag that does not match the package version.
3. Three jobs build in parallel, each installs its own installer and checks that the app launches
   and its local server answers `/health`. If all three pass, the workflow creates (or updates) the
   GitHub Release for the tag and marks it latest.

To rehearse without publishing, run the workflow manually (Actions → desktop-release → Run workflow)
with the tag and `publish` set to false; installers stay available as run artifacts for 7 days.

| Platform | Release asset (fixed; the website links to these) |
| --- | --- |
| macOS Apple silicon | `Open-Marketing-mac-arm64.dmg` |
| macOS Intel | `Open-Marketing-mac-x64.dmg` |
| Windows x64 | `Open-Marketing-windows-x64.exe` |

macOS builds need **macOS 13 (Ventura) or later** (Electron 44 dropped macOS 12). The app bundle says so
(`LSMinimumSystemVersion` 13.0) and `latest-mac.yml` carries `minimumSystemVersion: 22.0.0` (the Darwin
version of macOS 13), so an older Mac is not offered the update and stays on the version it has.

Links of the form `https://github.com/AINSEP/Open-Marketing/releases/latest/download/<asset>` always
resolve to the newest release, so never rename an asset.

### Signing

Signing is optional. If all five repository secrets exist (`CSC_LINK`, `CSC_KEY_PASSWORD`,
`APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`) the macOS builds are Developer ID
signed and notarized by electron-builder; the P8 key is written to `$RUNNER_TEMP/AuthKey.p8` and
passed as `APPLE_API_KEY`. Without them the macOS builds are unsigned and the release still publishes.
Windows installers are unsigned for now.

### What an unsigned Mac build means for users

macOS Gatekeeper will not open an unsigned app by double-click the first time. Tell users to
open the DMG, drag Open Marketing to Applications, then **right-click the app and choose Open**,
and confirm **Open** in the dialog. macOS remembers the choice; later launches work normally.
Windows shows a SmartScreen warning for the unsigned installer: **More info → Run anyway**.

### Automatic updates

Packaged builds check GitHub Releases (AINSEP/Open-Marketing) at launch and every few hours, download in
the background, ask to restart when an update is ready and otherwise install on quit. **Check for Updates…**
is in the app menu (macOS) or Help menu (Windows). Dev launches, unsupported platforms and
`OM_DESKTOP_DISABLE_UPDATER=1` run no updater. The lifecycle is Jini's (`@jini-ai/desktop-host`); the binding is
`src/updates.ts`. macOS installs updates only from signed builds, so a release made without the signing secrets
cannot update a Mac. Each release carries the update zips, blockmaps, `latest.yml` and one merged `latest-mac.yml`.

### Local packaging

`corepack pnpm om:package -- --node-dir <dir>` builds the installer for the host platform and
architecture (macOS arm64/x64, Windows x64) from an already built snapshot; add `--sign` for a
signed build with the credentials in your environment. The electron-builder configuration is
`apps/desktop/electron-builder.config.mjs`; the staging script is `development/scripts/package-desktop.mjs`.
Run `node development/scripts/desktop-smoke.mjs --installer apps/desktop/release/<asset>` after packaging to install and launch it.
The release workflow runs the same check. It imports the server and agent with the packaged Node, starts the app
with a throwaway home, and fails unless health answers, Studio mounts without an uncaught exception, both processes
stay up (macOS and Linux; Windows has no process check) and no log names a missing module or a crash. A package
loaded only on demand (an `import()` or a worker) is not covered until something loads it. An unpacked Linux build
(`release/linux-unpacked`) can be checked under `xvfb-run -a`.

---

## Local unsigned Mac package (detail)

Build on a Mac, using Node 24.2.0/pnpm 10.24.0 and the installed
electron-builder 26.15.3 and Electron 45.8.2. Supply Node explicitly.
Builder configuration lives in `development/scripts/package-desktop.mjs`: `npmRebuild: true`
allows `beforeBuild: () => false` to disable installs and automatic dependency collection.
Staged Zod is explicitly mapped into the app; server/agent dependencies stay outside ASAR.
Tovu uses electron-builder; only its dependency-closure walk informed this script.
`@jini-ai/desktop-host` has no packaging helper; the staging script copies it and `electron-updater`, with their dependency closures, into the app's `node_modules`.

The Coordinator must first supply one coherent build snapshot:
`corepack pnpm --filter @open-marketing/server... --filter @open-marketing/studio... --filter @open-marketing/agent... --filter @open-marketing/desktop... build`
then `corepack pnpm om:build-plugins`. Packaging consumes those outputs without rebuilding.
Download `node-v24.2.0-darwin-x64.tar.gz` and `SHASUMS256.txt` from
<https://nodejs.org/dist/v24.2.0/>. In the download directory, verify and extract:
`shasum -a 256 -c <(grep ' node-v24.2.0-darwin-x64.tar.gz$' SHASUMS256.txt)`
then `tar -xzf node-v24.2.0-darwin-x64.tar.gz`. Never supply Homebrew/system Node.

Electron provisions its native binary separately from the npm package. Verify
`electron-v45.8.2-darwin-x64.zip` against the release's `SHASUMS256.txt` and the
installed Electron wrapper's `checksums.json`. Run the installer on a network-enabled
host or preseed its Electron download cache with the verified ZIP for offline use.
[Electron 45.8.2 release assets](https://github.com/electron/electron/releases/tag/v45.8.2)

From the OM repository root after the frozen install, provision and verify the binary
before packaging or launching Desktop offline.

```sh
corepack pnpm --filter @open-marketing/desktop exec install-electron
corepack pnpm --filter @open-marketing/desktop exec electron --version
file apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
```

Expect `v45.8.2` and `x86_64`. Packaging uses this local Electron distribution.
If either license file is missing from an otherwise installed `dist`, restore it
from the verified ZIP.

`corepack pnpm om:package -- --node-dir /absolute/path/node-v24.2.0-darwin-x64`
Outputs: `apps/desktop/release/mac/Open Marketing.app` and
`apps/desktop/release/Open-Marketing-x64.dmg`. Staging/release are disposable and ignored.
The app bundles Node, server, agent, studio, SQL and plugin distributions outside ASAR.
State stays in `~/.open-marketing` to preserve existing data and sealed credentials.
Electron session data uses `~/Library/Application Support/Open Marketing`; the source-run
theme preference under `@open-marketing/desktop` does not carry over on the first launch.

Manual acceptance (Coordinator; use disposable state and fixtures, no live vendor calls):
- Copy the app out of the checkout; hide/rename the checkout and double-click from Finder.
- First unsigned launch: right-click → Open if macOS requires it; accept the system prompt.
- Confirm studio at `http://127.0.0.1:43120`, chat/agent reachable, and state persisted in `~/.open-marketing`.
- Quit and confirm no bundled Node server or agent process remains; relaunch to check persistence.
- On the owner's Retina + external display setup, launch from Finder without Terminal focus;
  record Displays arrangement and `osascript -e 'tell application "System Events" to tell process "Open Marketing" to get position of window 1'`.

Window hypothesis: x=-1365 (800pt width) and x=-1655 (1360pt width) both fit centering
on a left-hand ~1920pt external display. Cocoa's key-screen placement before U1 is the
likely cause; Retina pixels differ from DIP. U1 already recenters a truly off-screen
window. Minimal fix: retain U1 and verify the actual display geometry; no new bounds code.

NEEDS: Coordinator runs written fixtures, aggregate checks, packaging and acceptance.
Developer ID signing, hardened runtime/entitlements, notarization, DMG signing and
arm64/universal builds are deferred. arm64 needs ad-hoc `identity: "-"` or a real certificate.

## Desktop polish

- **Menu**: app menu on macOS (About, Settings…, Check for Updates…, Quit), Edit (undo/redo/cut/copy/paste/select all), View (reload, zoom; developer tools only when unpackaged), Window, Help (website, Open Logs Folder). `src/app-menu.ts`.
- **Window**: size and position are remembered (`window-bounds.json` in the user data folder, through Jini's bounds store); a saved position on a disconnected display falls back to the centered default, and an off-screen window is still rescued.
- **Links**: `target=_blank` and external http(s) links open in the default browser; same-origin navigation stays in the app (`src/links.ts`).
- **Lifecycle**: on macOS closing the last window keeps the app running and the dock icon reopens it; on Windows and Linux closing quits (`src/lifecycle.ts`). SIGTERM/SIGINT/SIGHUP go through Jini's `routeQuitSignals`.
- **Right-click** menu with copy/paste and spelling suggestions (Jini's `shell/spellcheck-menu`).
- **Logs, local only**: `app.log` (rotating, 1 MB x 4) in Electron's logs folder, including `render-process-gone` and `child-process-gone`. Nothing is sent anywhere. A failed start shows a small window with Open log folder and Quit (`src/boot-failure.ts`).
- **Release safety**: `build/entitlements.mac.plist` (hardened runtime), signed and notarized DMG, `SHA256SUMS.txt`, and a draft release that is published only after the macOS verify job passes (see `.github/workflows/desktop-release.yml`).
