# Portable plugins Round 1 report

Start: 2026-11-07T02:28:01Z. Cap: 06:28:01Z (4 h).

## Progress
- 02:30Z | canary | tokens ~45k (coordinator only) | reds: 1 OM baseline (pre-existing, see below)
  - Repo access: ls-remote OK on Jini, Tovu, Open-Marketing; push --dry-run OK for Jini/Tovu `cloud/portable-r1`, OM `om/seed-fix-1106`, `om/portable-r1`.
  - Pinned tips verified: Jini A 40d14a972 / B 7935d01e4; Tovu A cdbc6ccef / B 73fa8a730 (contains a76bb010b); OM 175bbfc7.
  - Toolchain: Node 24.2.0 from nodejs.org tarball at ~/.local/node24; pnpm via corepack (OM 10.24.0, Jini 10.33.2); Tovu npm 11.3.0.
  - Checkout roots: /home/user/Jini, /home/user/Tovu, /home/user/Open-Marketing.
  - OM: frozen install OK (12s), `@open-marketing/server...` build OK (29s); better-sqlite3 loads on Node 24.2.0.
  - OM baseline focused tests WERE RUN once at 02:29:33Z, before the coordinator correction (no OM tests in Claude Cloud) arrived. Result: 150 passed, 1 failed:
    - `tests/addons.test.ts > refuses bundled Agent Plugin replacement before closing the enabled runtime` (addons.test.ts:189): received row has extra `"builtIn": true`. Pre-existing on 175bbfc7. Raw: raw/canary-om-baseline-tests.txt.
  - Jini frozen install OK at side A. Raw: raw/canary-jini-install.txt.
  - Canary gate: PASSED.
- 02:31Z | correction received: no OM tests here until lifted. B0a will be written and pushed as NOT RUN; B0b not started; Base proceeds.
