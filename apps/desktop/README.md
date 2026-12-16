# Unsigned Mac package

Build on a Mac (x64 or arm64), using Node 24.2.0/pnpm 10.24.0 and the installed
electron-builder 26.15.3 and Electron 43.8.13. Supply Node explicitly.
Apple silicon uses an ad-hoc signature (`identity: "-"`); Intel stays unsigned.
Builder configuration lives in `development/scripts/package-desktop.mjs`: `npmRebuild: true`
allows `beforeBuild: () => false` to disable installs and automatic dependency collection.
Staged Zod is explicitly mapped into the app; server/agent dependencies stay outside ASAR.
Tovu uses electron-builder; only its dependency-closure walk informed this script.
`@jini-ai/desktop-host` has no packaging helper and is unused by OM's desktop source.

The Coordinator must first supply one coherent build snapshot:
`corepack pnpm --filter @open-marketing/server... --filter @open-marketing/studio... --filter @open-marketing/agent... --filter @open-marketing/desktop... build`
then `corepack pnpm om:build-plugins`. Packaging consumes those outputs without rebuilding.
Download `node-v24.2.0-darwin-<arch>.tar.gz` and `SHASUMS256.txt` from
<https://nodejs.org/dist/v24.2.0/>. In the download directory, verify and extract:
`shasum -a 256 -c <(grep ' node-v24.2.0-darwin-<arch>.tar.gz$' SHASUMS256.txt)`
then `tar -xzf node-v24.2.0-darwin-<arch>.tar.gz`. Never supply Homebrew/system Node.

Electron provisions its native binary separately from the npm package. Verify
`electron-v43.8.13-darwin-<arch>.zip` against the release's `SHASUMS256.txt` and the
installed Electron wrapper's `checksums.json`. Run the installer on a network-enabled
host or preseed its Electron download cache with the verified ZIP for offline use.
[Electron 43.8.13 release assets](https://github.com/electron/electron/releases/tag/v43.8.13)

From the OM repository root after the frozen install, provision and verify the binary
before packaging or launching Desktop offline.

```sh
corepack pnpm --filter @open-marketing/desktop exec install-electron
corepack pnpm --filter @open-marketing/desktop exec electron --version
file apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
```

Expect `v43.8.13` and the host architecture (`x86_64` or `arm64`). Packaging uses this
local Electron distribution. If either license file is missing from an otherwise
installed `dist`, restore it from the verified ZIP.

`corepack pnpm om:package -- --node-dir /absolute/path/node-v24.2.0-darwin-<arch>`
Outputs: `apps/desktop/release/mac/Open Marketing.app` and
`apps/desktop/release/Open-Marketing-<arch>.dmg`. Staging/release are disposable and ignored.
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
universal builds are deferred.

CI release: `development/ci/release-desktop.yml` is the manually started macOS
workflow (dispatch, build, package, upload the DMG, smoke test). It stays outside
`.github/` because the automation token cannot push workflow files; an integrator
with the `workflows` permission installs it as
`.github/workflows/release-desktop.yml`. The smoke test is
`development/scripts/dmg-smoke.mjs`: it mounts the DMG, copies the app out, launches
it with a disposable home and a loopback debugger port, then checks the Studio
window title and `http://127.0.0.1:43120/health`.

Signing would need an Apple Developer account: a "Developer ID Application"
certificate (and a "Developer ID Installer" certificate for the DMG) with its
private key/password stored as CI secrets, hardened runtime plus the app's
entitlements, notarization through `notarytool` with the team ID and an
app-specific password (or an App Store Connect API key), and stapling the
notarization ticket to the DMG. Until then Gatekeeper needs right-click → Open.
