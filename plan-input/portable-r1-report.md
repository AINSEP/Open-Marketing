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
- 02:39Z | Base DONE | tokens: coordinator ~75k + Base 128k = ~203k | reds below
  - Gate: PASSED (all 5 items). Public-safe report: Tovu `cloud/reports/portable-r1.md` @ 6a084b8db.
  - Pushed: Jini `cloud/portable-r1` 7b162ec98 (merge 7935d01e4 into 40d14a972, clean), b747e4b8c (catalog regen: cloudflare digests only). Tovu `cloud/portable-r1` f85923a7e (merge 73fa8a730 into cdbc6ccef, exactly the 2 expected conflicts, conflict rule applied; FROZEN Tovu SHA), 6a084b8db (report + raw).
  - Higgsfield grants byte-identical to side A (plugin.json/mcp.json diff empty; mcpServers.higgsfield hash equal).
  - Reds, none merge-caused, none fixed:
    - Jini `scripts/__tests__/plugin-release-consistency.test.ts` > "imports the release preparation path in Node without running a release": SyntaxError, no export `preparePluginRelease` (tsx loads publish-pending.ts as CJS from stdin). Files unchanged from side A.
    - Tovu `unit/bundled-higgsfield-media-package.unit.test.ts`: "SKILL.md forbids inventing a cause for an absent or refused federated tool"; "SKILL.md is honest that the cold start leaves chat — the enable step, and TOVU_PUBLIC_URL"; "SKILL.md forbids the two wrong recoveries — silent media_generate_asset, and re-attaching by hand". Side A's Jini SKILL.md lacks the strings; side B's has them. Fails on unmerged side A too. Not in full-tests.md.
  - Deviation: vitest 2.1.9 refuses `--maxWorkers=2` alone (minThreads/maxThreads conflict); Base added `--minWorkers=1`.
