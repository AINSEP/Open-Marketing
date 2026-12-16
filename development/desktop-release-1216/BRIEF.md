# Desktop release pipeline, 2026-12-16 (owner-approved; dispatched by open-marketing-70)

Goal: downloadable Open Marketing desktop installers on GitHub Releases of AINSEP/Open-Marketing (public repo), for:
- macOS Apple silicon (arm64) DMG
- macOS Intel (x64) DMG
- Windows x64 installer (NSIS .exe)

## Fixed asset names (the website links to these through /releases/latest/download/<name>; do not change them)
- Open-Marketing-mac-arm64.dmg
- Open-Marketing-mac-x64.dmg
- Open-Marketing-windows-x64.exe

## What to build
- Start from Savant's draft: branch savant/om-34-c1215 (PR #42, red on checks): development/ci/release-desktop.yml, development/scripts/package-desktop.mjs, dmg-smoke and their tests. Reuse what is good, rebase on latest main.
- Release workflow `.github/workflows/desktop-release.yml`: runs on tags `desktop-v*` and workflow_dispatch. Matrix: macos-14 (arm64), macos-13 (x64), windows-latest. Uses apps/desktop's electron-builder (already a devDependency) with an electron-builder config committed in apps/desktop. Packs the built server, studio, agent and plugins the way desktop-build.yml already builds them.
- Signing: OPTIONAL. If secrets CSC_LINK, CSC_KEY_PASSWORD, APPLE_API_KEY_P8, APPLE_API_KEY_ID, APPLE_API_ISSUER exist, sign and notarize exactly like AINSEP/Tovu's .github/workflows/desktop-release.yml (P8 written to $RUNNER_TEMP/AuthKey.p8, APPLE_API_KEY=<path>; electron-builder notarizes). If absent, build UNSIGNED (CSC_IDENTITY_AUTO_DISCOVERY=false) and still publish. Never echo secrets. Windows unsigned for now.
- Publish: create or update a GitHub Release for the tag with the three assets under the fixed names; mark it latest.
- A smoke step per OS: the packaged app launches and its local server answers health (headless/Xvfb where needed), timeout-limited.
- apps/desktop/README.md: how to cut a release (push tag desktop-vX.Y.Z), and what an unsigned Mac build means for users (right-click → Open the first time).
- Version: set apps/desktop version to 0.1.0 for the first release.

## Rules
- Read AGENTS.md and development/COMMON.md first. No co-author trailers. Frozen lockfile; only touch pnpm-lock.yaml if a dependency is truly needed.
- Do not touch the areas of the parallel cloud batch (branch om/cloud-1216: campaigns, reports, audience, HubSpot, chat, approvals, e2e lane). Stay in .github/workflows/desktop-release.yml, apps/desktop/**, development/scripts/package-desktop.mjs, dmg-smoke, and their tests.
- If pushing a file under .github/workflows is refused for lack of workflow scope, keep it at development/ci/desktop-release.yml and say so in the PR; open-marketing-70 will move it.
- Work on branch om/desktop-release-1216, open one PR to main, get CI green. Do not merge; do not push a tag. open-marketing-70 merges and tags desktop-v0.1.0.
