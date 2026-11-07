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
- 02:43Z | B0a WRITTEN, TESTS NOT RUN (owner rule) | tokens: coordinator ~95k + Base 128k + B0a 199k = ~422k of 900k | reds: none observed (none run)
  - Pushed `om/seed-fix-1106`: 75f7c2d (commit A, tests only, expected red), 1f90893 (commit B, addons.ts steps 1-4), 40c44c9 (test harness: readdir wrapper as Proxy, fixes 2 om/two-object-arguments lint errors at addons.test.ts:757,:776), d03e9f2 (test: listing probe counts only 64-hex dirs). Remote tip d03e9f2.
  - Diff 175bbfc..d03e9f2: `apps/server/src/composition/addons.ts` +9/-12; `apps/server/tests/addons.test.ts` +205/-1, 11 new tests (4 upgrade/restart both orders x enabled/disabled; 4 heal; 2 uploaded; 1 catalog revision missing on disk).
  - Note: `preferBundledAgentPluginDigests` is synchronous in 0.6.23 (typings dist/lifecycle/index.d.ts:130-139); code has no await on it.
  - Run (non-test): server typecheck exit 0 at A, B and HEAD; server build exit 0; `om:boundaries` PASS; `om:lint` exit 1 with 38 errors, all in files this branch does not touch (raw/b0a-om-lint-3.txt): apps/desktop/tests/electron-host.test.ts:124; apps/server/tests/owner-api.test.ts:332; apps/studio/tests/addons.test.ts:669; apps/studio/tests/browser-tools.test.ts:380; apps/studio/tests/media-library.test.ts:17,33,81; apps/server/src/composition/index.ts:279 (cognitive complexity 12); content/plugins/charts-chartjs/src/provider.ts:66,78,79,81,91,108,125; content/plugins/charts-chartjs/tests/provider.test.ts:13,18; content/plugins/charts-echarts/src/provider.ts:75,86,87,95,106x2,112x2,113,115,128,147; content/plugins/charts-echarts/tests/provider.test.ts:12; apps/studio/src/app/shell/Shell.tsx:43,53 (no-functions-in-component-body); content/agent-plugins/meta-ads/.../campaign-translation.ts:115 (cognitive complexity 24); apps/studio/src/widgets/workspace-canvas/ui/MediaLibrary.hooks.ts:129,133,144,145. All others om/two-object-arguments.
  - NOT RUN: red at A, green at HEAD, the 3 mutation checks, tests/addons.test.ts, tests/addon-federation.test.ts, tests/cli/addons.test.ts.
  - B0a gate: NOT REACHED (needs Codex test run). Static part: typecheck passed, boundaries passed, lint clean on changed files.
  - Open points: the "catalog B + row A" heal test may go red at its setup check rather than the main checks before the fix; missing-on-disk test expects start() ok:false (current behavior); heal tests cover enabled only; unverified until run that Jini keeps the old uploaded digest after update.

### Codex runbook for B0a (from repo root, branch om/seed-fix-1106)
Setup: `corepack pnpm install --frozen-lockfile && corepack pnpm --filter "@open-marketing/server..." build`
(a) Red: `git checkout 175bbfc -- apps/server/src/composition/addons.ts`, then in apps/server `npx vitest run tests/addons.test.ts --maxWorkers=2 --minWorkers=1 -t "ledger digest only|heals|uploaded plugin with two digests|missing on disk"`, then `git checkout HEAD -- apps/server/src/composition/addons.ts`. Expected red: 4 upgrade/restart, 4 heal, missing-on-disk, and 1 of 2 uploaded (old-digest-first order).
(b) Green: in apps/server `npx vitest run tests/addons.test.ts tests/addon-federation.test.ts tests/cli/addons.test.ts --maxWorkers=2 --minWorkers=1`. Only allowed red: pre-existing "refuses bundled Agent Plugin replacement before closing the enabled runtime".
(c) Mutations: apply each of raw/b0a/m1-seed-loop.patch, m2-set-enabled.patch, m3-describe.patch alone (`git apply`), run tests/addons.test.ts, expect red, undo with `git checkout -- apps/server/src/composition/addons.ts`.
(d) `corepack pnpm --filter @open-marketing/server typecheck`; `corepack pnpm om:lint` (expect only the 38 above); `corepack pnpm om:boundaries`.
(vitest 2.1.9 rejects --maxWorkers=2 alone; add --minWorkers=1.)

- 02:45Z | PAUSED: waiting for coordinator message lifting the no-OM-tests rule. B0b NOT STARTED. Gates: canary passed; Base passed; B0a not reached (written, not run); B0b not reached.
- 03:33Z | STOPPED BY OWNER ("not doing anything with open marketing right now"). Final token tally ~425k of 900k (coordinator ~98k, Base 128k, B0a 199k). No OM tests run after the 02:29Z baseline; B0b not started; no further builds. Gates: canary passed; Base passed; B0a not reached (written, pushed d03e9f2, tests not run); B0b not reached. All work pushed: Jini cloud/portable-r1 b747e4b8c; Tovu cloud/portable-r1 6a084b8db; OM om/seed-fix-1106 d03e9f2; om/portable-r1 not pushed (B0b not started). ROUND 1 STOPPED BY OWNER.
- 03:43Z | RESUMED by coordinator (owner: plugin work continues, no OM tests). B0b dispatched on om/portable-r1 from d03e9f2; OM tests will be written, not run; packed-clone proof limited to pack, tarball checks, guard:plugins:packed, frozen install, build, import checks, server typecheck. Tokens so far ~430k of 900k.
