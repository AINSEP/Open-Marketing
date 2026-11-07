# PLAN v3: Jini agent plugins that run in any host (2026-11-06)

Replaces v1 and v2. A cloud session builds Round 1 from this file alone. Planning only: nothing was built, run or installed. Merge results come from `git merge-tree` dry runs.

Paths: **T** = Tovu `apps/website/src/`, **J** = Jini `packages/`, **OM** = Open Marketing, paths from its repo root.
Refs read: J `40d14a972` + `01490e122`; T `cdbc6ccef` + `1fe9318cd` + `origin/cloud/tests-tovu-site` `7f2314601`; OM `11ae89110` (`b0bfa1906` plus one plan file); 0.6.23 = J `ad4e836a9`.

## What changed from v2

OM corrections folded in 11-06 afternoon: base `om/cleanup-1025`, frozen lockfile in the packed proof, D14 on where OM tests run. OM's live workspace has one digest per plugin, so the seed bug should first appear at a pin bump (directory count, not run).

Codex check (plan-v3-check.md): APPROVED WITH CHANGES; its one must-change and corrections 2-4 are applied here.

1. **Round 1 is now Base and B0 only.** B1 and B3a moved to later rounds with Codex findings 3, 4, 5 and 11 recorded under them (§7).
2. **B0 now fixes the whole bug.** Narrowing the seed loop was not enough: restore and describe took the first digest on disk, so catalog and connection could disagree in either order.
3. **The two-test conflict is settled by source and history.** The tests were stale and `cloud/tests-tovu-site` already corrects them. No Round 1 agent decides expected values. The merge rule is exact (§3).
4. **The CMS peer mismatch goes away with Base.** `combine` removed the peer (`76ffad62a`). OM keeps its pin.
5. **"Second boot writes nothing" is gone.** Replaced by what's true, with normal restore writes counted separately.
6. **B0 split in two.** B0a works on 0.6.23 and can land now. B0b needs the new Jini and waits for the pin bump.
7. **Base is self-contained:** pinned tips, canary, commands, and what happens without OM access.
8. **Cut:** the packaging pin test (moves to B6a), the OM reconnect promise, all token figures from v2.
9. **Added to later rounds:** a host conformance check, and a rule that the next plugin OM needs picks what moves.

### Codex findings, verified in source

| # | Result |
|---|---|
| 1 | **Confirmed, and worse than stated.** See the table in §4 |
| 2 | **Confirmed.** Resolved in §3 |
| 3, 4, 5 | Recorded under B1/B3a (§7), not designed |
| 6 | **Confirmed:** 18/32 behind at those tips. One correction: OM's CMS pin is `apps/server/package.json:26`; `:23` is `agentic` |
| 7 | **Confirmed** (`external-mcp.ts:52,83`, `addons.ts:346-353`) |
| 8 | **Cost model adopted.** Partial disagreement: Round 1 counts reads per state check. The complete fake-call counter moves to B3a, because Round 1 adds nothing to the call path |
| 9 | **Adopted.** Re-derived in §5, and work may be unfinished at a cap. No second session is budgeted, because scope shrank instead |
| 10 | **Adopted.** Reworded in §4 under B0b |
| 11, 12 | **Adopted.** D10 restated; the OM diagnostics decision moved to the round that needs it (D12) |

No finding was rejected.

## 1. What the owner gets

**Plain words:**
- OM stops rewriting its Higgsfield connection on every boot after an update, and can no longer run an old plugin copy while showing the new one. This can land now.
- OM runs the shared Higgsfield plugin from the new Jini unchanged, with no fork and no re-sign-in, proven against a packed copy of the branch.
- The portable Jini and Tovu branches catch up with `combine`, and the two wrong Higgsfield tests stop failing.

**Not in Round 1:** the reconnect card, "why can't you use this tool?" answers, shared tools, or any new plugin in OM. v2 promised the first three; they now wait for a later round.

**When users see it:** only the seed fix, if you land it (D11). The rest waits for the Tovu release, merge, your `npm publish`, and the OM pin bump.

## 2. Fixed rules

- Tovu tests unedited, except the one merge rule in §3. Tool text, approvals and grants unchanged.
- Round 1 writes no Jini or Tovu source. Those repos get merges and a regenerated catalog only. New code is OM only.
- Bugs: failing test first, show it red, mutate to prove the test, then fix. Test changed files and the listed groups only. `vitest --maxWorkers=2`. No test process left running.
- API args `(requiredObj, optionalObj)`, deps as ports. No vendor code in Jini core. Plugins never import each other. Complexity under 11. Refactors move "why" comments, never delete them.
- Claude Cloud builds, Codex only checks. The owner runs `npm publish`. Nothing merges until after the Tovu release, except B0a if D11 says so.
- **Nothing about OM goes into Tovu or Jini:** no commits, reports or branch names describing OM's code. Paste this plan into the brief or keep it on an OM branch, never in a public repo.
- Minor findings are listed, not fixed. List every error; never counts only. Save raw output as `raw/<step>.txt` (`*.log` is dropped on push).

## 3. Starting tips, canary, Base

### Tips, pinned at launch by the local coordinator

| Repo | Side A | Side B | New branch |
|---|---|---|---|
| Jini | `origin/cloud/plugins-anywhere` `40d14a972` | `origin/cloud/combine` tip, at least `01490e122` | `cloud/portable-r1` |
| Tovu | `origin/cloud/plugins-anywhere` `cdbc6ccef` | `origin/cloud/combine` tip, **must contain `a76bb010b`** | `cloud/portable-r1` |
| OM | `ainsep/om/cleanup-1025` `175bbfc7` (OM's working branch; contains `om/cloud-small-1106` and the Higgsfield merge). Line numbers here were read at `11ae89110`: re-find them before editing | none | `om/seed-fix-1106`, `om/portable-r1` |

**How Base picks the Tovu tip:** the coordinator runs `git merge-base --is-ancestor a76bb010b origin/cloud/combine` and writes the resulting SHA into the brief. Today it fails: `1fe9318cd` does not contain it, and `tests-tovu-site` must merge first. **Do not launch Base until it passes.** The session uses the SHAs in the brief and ignores later moves.

### Canary (first step, report-only until it passes; cap 30 min, 50k tokens)

1. **Repo access, before anything else:** `git ls-remote` on all three repos, and `git push --dry-run` to the new branch names.
   - **If OM is unreachable: stop and report in under 10 minutes.** Do not run Base, do not look for another way in, and do not copy OM code anywhere.
   - The coordinator then offers the owner two sessions: one with Jini and Tovu for Base, and one with OM that clones the pushed public Jini branch read-only for B0. The caps are shared.
   - UNVERIFIED that one session can hold all three repos. The plan session (session_01FiTZBnfre6EHShyC9bKR3B) had the private OM repo and read Tovu and Jini through shallow clones, which suggests OM as the session's repo with public clones works. OM's session expects this to fail, so the canary decides.
   - **Where OM tests run:** OM's rule is Codex Cloud, environment "Open-Marketing". See D14.
2. **Toolchain:** OM has `engine-strict=true`, Node exactly `24.2.0`, pnpm `10.24.0`. Jini wants Node `~24`, pnpm `10.33.2`. Tovu wants Node `>=24`. The image is Node 22 (measured 10-21), so install Node 24.2.0 from the nodejs.org tarball into `~/.local/node24`, then `corepack enable --install-directory ~/.local/node24/bin`.
3. **OM baseline:** `pnpm install --frozen-lockfile`, `pnpm --filter @open-marketing/server... build`, then `pnpm --filter @open-marketing/server exec vitest run tests/addons.test.ts tests/addon-federation.test.ts tests/cli/addons.test.ts --maxWorkers=2`. Save any red as baseline. Native `better-sqlite3` on Node 24.2.0 is UNVERIFIED; failing here ends the run.
4. **Jini:** `CI=true pnpm install --frozen-lockfile`, as the first Base step reuses it.
5. **Paths:** record each repo's absolute checkout root (it may be `/home/user/<repo>`, not `$HOME/...`), set the Node PATH, print each repo's Node and pnpm versions, and reuse those roots in every later step.

### Base (both public repos)

**Why the two tests fail.** T `features/agent-plugins/__tests__/manifest.default-tools-read.test.ts:57` and `unit/bundled-higgsfield-video-docs.unit.test.ts:19` expect `{ read: ["models_explore", "job_status"] }`. They date from October.

**What changed:**
- `09a36d561` (11-02): sign-in granted nothing, so owners could not generate. The plugin now declares `allow` and `write`.
- `84acf2139` (11-02): three more read tools.

**Which is right: the manifest.** T's `unit/bundled-higgsfield-media-package.unit.test.ts:101-108` pins the same 8/3/5 lists and cites the owner, 2026-11-02. J `higgsfield-media/__tests__/bundled-package.test.mjs:48` agrees, and `cloud/reports/full-tests.md:237,239` already lists both as failing. This is not a product choice: it is two old tests against a deliberate fix. No grant changes.

**The fix already exists:** `a76bb010b` on `cloud/tests-tovu-site` updates both tests to the exact 8/3/5 lists and also asserts them through the parser, so they become stricter. It meets `plugins-anywhere`, which renamed the keys, so Base gets exactly two textual conflicts.

**The only allowed test edit in Round 1 is this conflict rule, for those two files:**
- Keep from `tests-tovu-site`: the test title, the comment, and the 8/3/5 values.
- Keep from `plugins-anywhere`: `extensions.jini`, `defaultTools`, `authMode`.
- Change nothing else. Show `git diff <each parent> -- <file>` in the report.

**Steps, Jini:**
1. `git merge` side B into side A. The dry run is clean at `01490e122`.
2. `CI=true pnpm install --frozen-lockfile`, immediately after the merge and before any build. Combine adds `esbuild` (`packages/agent-plugins/package.json:322`), which its build script imports (`scripts/build-cloudflare.mjs:3`), so the canary's install is not enough.
3. `pnpm --filter @jini-ai/core run build`, then `pnpm --no-bail -r build`. Dependency order comes from pnpm.
4. `pnpm --filter @jini-ai/plugin-catalog generate`, and commit the result.
5. Run:
   ```
   pnpm --filter @jini-ai/plugin-catalog test
   pnpm exec vitest run scripts/__tests__/plugin-release-consistency.test.ts scripts/__tests__/check-package-layers.test.ts
   pnpm --filter @jini-ai/agent-plugins test src/lifecycle/__tests__/unit/portable-metadata.unit.test.ts src/lifecycle/__tests__/unit/manifest-extensions.unit.test.ts src/lifecycle/__tests__/unit/manifest-boundaries.unit.test.ts src/lifecycle/__tests__/unit/manifest-default-namespace.unit.test.ts src/lifecycle/__tests__/unit/installed-package-index.unit.test.ts src/lifecycle/__tests__/unit/plugins-host-neutrality.test.ts
   node --test --test-concurrency=1 packages/agent-plugins/cloudflare/__tests__/bundled-package.test.mjs packages/agent-plugins/higgsfield-media/__tests__/bundled-package.test.mjs
   pnpm --filter @jini-ai/agent-plugins run typecheck
   pnpm guard:plugins
   ```

**Steps, Tovu:**
1. `git merge` side B into side A and apply the conflict rule. Other overlap, `apps/admin/src/features/plugins/AgentPluginRow.tsx`, auto-merges.
2. `npm ci`, then `npm run build --workspace @tovu/sdk` **before** `JINI_PACKAGES_DIR=$HOME/Jini/packages npm run link:jini`, then `npm --prefix packages/contracts run build`.
3. Run with `--test-concurrency=1`, using `node --import tsx --import ./development/test-support/composed-bundle-env.ts --test --experimental-test-module-mocks`, all under `apps/website/src/features/agent-plugins/__tests__/`:
   - `manifest.default-tools-read.test.ts`
   - `unit/` files: `portable-readers`, `manifest`, `host-signals`, `plugin-credential-cards`, `identity`, `supersession`, `apply-connect-defaults`, `apply-tool-renames`, `connect-tool`, `grant-signed-in-defaults`, `federate-mcp`, `bundled-higgsfield-video-docs`, `bundled-higgsfield-media-package`, `bundled-deploy-package`, `portable-host-guidance`, each `.unit.test.ts`
4. `npx tsc -p tsconfig.json --noEmit`.

**Gate:**
- Both Higgsfield tests pass.
- The manifest's Higgsfield grants are byte-identical to side A.
- Every other red is listed, and marked pre-existing if it appears in `cloud/reports/full-tests.md`.
- `bundled-deploy-package` had two temp-path failures. Combine's bundled CMS reader probably fixes them (UNVERIFIED); list them if not.
- Fix only what the merge caused. Do not fix `connect-tool.api-connections` or other known reds here.

**Freeze:** the merged Tovu SHA is the frozen baseline for later rounds. Later rounds compare the tool catalog and `fixtures/tool-metadata.baseline.json` against it. No Tovu file changes after Base in Round 1.

**CMS peer, resolved:** `plugins-anywhere` peers `@jini-ai/cms ^0.6.22`, but `combine` dropped that peer and bundles the reader in `cloudflare/lib/cms-forms.mjs` (`76ffad62a`). The dry-run merged `package.json` has `cms` as a dev dependency only. OM's `cms` 0.6.19 stays as it is. Also, OM does not load Cloudflare in Round 1.

**Cost:** no runtime cost.

## 4. B0: OM runs the shared plugin (OM repo only)

### The bug

OM loops over every installed digest (`apps/server/src/composition/addons.ts:194-196`). The listing is unsorted on purpose, and digests are never deleted (J `lifecycle/installed-package-roots.ts:57`, `bundled-digests.ts:48-55`). Restore and describe then take the first one (`addons.ts:265-270`, used at `:348,:362`).

With old digest A and new digest B, on every boot:

| Disk order | Seed loop | Catalog ends on | Restore provisions | Connection and sessions run | Describe reads |
|---|---|---|---|---|---|
| A, B | rewrites to A, then B | B | A (first) | **A** | **A** |
| B, A | rewrites to B, then A | **A** | B (first) | B | B |

Either way the catalog and what runs disagree, with rows rewritten and sessions closed every boot. Each rewrite also drops `credentialConnectionId` (`external-mcp.ts:79`), but no production code sets it, so no live data is lost today, and Higgsfield finds its saved sign-in on every exchange (`addon-federation.ts:298-312`, tested at `tests/addon-federation.test.ts:298`).

UNVERIFIED whether any real workspace holds two digests today. OM pins one version, so it may first appear at a pin bump.

### B0a: seed and restore fix. Works on 0.6.23

Branch `om/seed-fix-1106`. Changes `addons.ts` only, about 12 lines net.

1. **Seed loop (`:194`):**
   ```ts
   const installed = lifecycle.preferBundledAgentPluginDigests({
     installed: await lifecycle.listInstalledPlugins({ workspaceRoot: world.root }),
     bundled: await lifecycle.readBundledAgentPluginDigests({ workspaceRoot: world.root }) });
   ```
   The ledger is written just before, at `:472`. Uploaded plugins and single digests pass through untouched (J `bundled-digests.ts:289-294,316`).
2. **`setEnabled` (`:346-354`):** resolve the catalog's exact revision, only when enabling:
   ```ts
   const installed = input.enabled ? await credentialPackage({ pluginId: input.addon.id, catalog: input.addon }) : undefined;
   ```
   Then provision and enable only if `installed`. Disabling no longer needs a package, so a missing digest cannot wedge the failure path at `:424-425`.
3. **`describe` (`:362`):** `credentialPackage({ pluginId: input.addon.id, catalog: input.addon })`.
4. **Delete `installedPlugin` (`:265-270`).** Move its comment onto `credentialPackage`. The service passes the catalog row at `features/plugins/src/service.ts:34,123,137`.

**Failing tests first, in `apps/server/tests/addons.test.ts`** (about 160 lines):
- **Setup:** two fixture payloads in `content/agent-plugins/` with different `version`, `mcp.json` URL and skill text. Effects wrap `filesystem.readdir` to sort `package/sha256` listings ascending or descending, with an assertion that the wrapper was called. Using both directions gives both digest orders whatever the hashes are. Wrap `db.query` to record writes and `sessions.reload` to record connections.
- **Upgrade, then restart, each in both orders, with the plugin enabled and again disabled.** After each boot assert agreement between:
  - catalog `revision`
  - connection row `revision` and URL (enabled case)
  - last `reload` connection
  - `agentPluginState().revision`
  - `describe` text (new skill marker)
  - `packageDirectory().rootDir`
- **Disabled cases differ:** state is null (`addons.ts:157`), describe refuses (`features/plugins/src/service.ts:33`) and no reload happens, so assert those. Check catalog, connection revision and package directory separately.
- **Also:** still enabled after upgrade, and no connection write or reload ever carries the old revision.
- **Restart writes:** zero `addon_package` writes, zero revision changes, and every `addon_external_mcp` write carries the current revision. **Normal restore writes are counted separately and expected:** each enabled row 2 writes, 1 close, 1 reload; each disabled row 1 write, 1 close (`external-mcp.ts:52-66`, `:83-93`). Do not optimize these.
- **Heals existing state:** catalog A + row A, and catalog B + row A, both with digests {A, B} and ledger B. All end on B after one boot.
- **Uploaded plugin:** with two digests it stays on its catalog revision.
- **Catalog revision missing on disk:** enable is refused, no other digest runs, and the catalog closes.

**Documented, expected:** when a revision moves, retained approvals reset, because tool revision includes the digest (`addon-federation.ts:204`). In-flight calls bound to the old digest are denied (`:67`). Both happen once per real change, not per boot.

**Gate:**
- Red shown first.
- Revert each of steps 1, 2 and 3 alone and show red.
- `tests/addons.test.ts`, `tests/addon-federation.test.ts`, `tests/cli/addons.test.ts` green.
- `pnpm --filter @open-marketing/server typecheck`, `pnpm om:lint`, `pnpm om:boundaries`. If a gate exceeds 10 minutes, stop it and report.

**Cost:** boot, once. Adds one small ledger read. Narrowing removes per-digest catalog and row rewrites (2 writes + 1 close per extra digest). Restore's package walk is unchanged per enabled plugin and removed for disabled ones.

### B0b: read the portable manifest. Needs the new Jini

Branch `om/portable-r1` = `om/seed-fix-1106` + this commit. **It does not typecheck against pinned 0.6.23, by design.** `readAgentPluginPortableExtension` is new. It is proven in the packed clone below and lands in one PR with the pin bump after your publish. If OM bumps without it, the overlay throws at `apps/server/src/composition/agent-plugin-overlay.ts:17`, on first card or state read.

**Change, about 25 lines:**
- `projectHostManifest` takes `mcpJson` as well.
- **Servers:** `parseAgentPluginMcpConfig({ value: mcpJson }, { pluginManifest: manifest })`, with no namespace. That selects `extensions.jini`, then legacy `extensions.tovu` (J `lifecycle/manifest.ts:580,595-601`, `core/identity-namespace.ts:14-24`) and returns `authMode` and `defaultTools`. Refuse when `serverIds.length` differs from the parsed server count, as `external-mcp.ts:73` does.
- **Cards:** `readAgentPluginPortableExtension({ value: manifest })?.credentialCards`, raw, exported at `manifest.ts:60`, then OM's own validation.
- **Why raw cards:** `parsePluginCredentialCards` returns `providerId` (`credential-card-metadata.ts:120`), while OM's `cardSchema` needs raw `target` and has different fields (`packages/contracts/src/addons/index.ts:174`). `plan-check.md` already allowed the shared selector, so this is not a disagreement.
- `credentialManifest` (`addons.ts:299-303`) reads `mcp.json` only when an overlay exists.
- Do not use `readAgentPluginMetadata` (advisory fields only), and add no Jini export.

**Tests, about 70 lines:**
- A legacy and a portable Higgsfield manifest project identically.
- Malformed portable metadata is refused, not silently replaced by legacy values.
- One `agentPluginState` makes exactly one `mcp.json` read for an overlay plugin and zero for a plugin without one.
- The B0a upgrade test run from the 0.6.23 Higgsfield payload to the packed payload: same checks, plus saved sign-in still found.
- Change `addons.test.ts:731`, which pins `version: '1.1.0'`, to read the packed manifest's version (merged is `1.1.1`). OM tests are not frozen.

**Packed consumer, in a throwaway clone so no `file:` path can be committed:**
1. Jini at the merged tip, already built: `pnpm --filter @jini-ai/agent-plugins pack --pack-destination ~/jini-tgz`, then `pnpm guard:plugins:packed`.
2. Check the tarball: no `workspace:` specifier; no `@jini-ai/cms` in `dependencies` or `peerDependencies`; contains `higgsfield-media/plugin.json`, `mcp.json`, `skills/`, `dist/lifecycle/`.
3. `git clone ~/Open-Marketing ~/om-packed`, check out `om/portable-r1`, `pnpm pkg set "pnpm.overrides.@jini-ai/agent-plugins=file:$HOME/jini-tgz/<file>.tgz"`, hand-edit the lockfile importer for that override and run `pnpm install --offline --frozen-lockfile`, then `pnpm --filter @open-marketing/server... build`. OM forbids non-frozen installs even in a throwaway clone: they re-resolve the mcp-ui zod peer, so the proof could run on a different dependency tree. If this can't be made to work, stop and report; don't fall back to a non-frozen install without the owner's OK.
4. From `apps/server`, `node -e` must import `readAgentPluginPortableExtension` and `parseAgentPluginMcpConfig` from `@jini-ai/agent-plugins/lifecycle`, and resolve `@jini-ai/agent-plugins/higgsfield-media`.
5. Run `tests/addons.test.ts tests/addon-federation.test.ts tests/addon-tools.test.ts tests/agent-plugin-backends.test.ts tests/cli/addons.test.ts`, then the server typecheck.
6. Delete `~/om-packed`.

**Other Jini packages:** only `agent-plugins` is overridden first. Its `@jini-ai/*` import set is unchanged since 0.6.23 (compared in source). UNVERIFIED that every named symbol still lines up with `core` 0.6.23 and `plugins` 0.6.19. If one fails, also pack `core`, then `platform`, then `plugins`, add overrides, and **report it**, because the real pin bump must bump the same set. Also list every OM `package.json` that pins `@jini-ai/agent-plugins`.

**Gate:** all of the above green. Installed Higgsfield bytes match the tarball (existing test at `addons.test.ts:741`).

**Cost:** per state check, one extra `mcp.json` read, overlay plugins only, capped at 64 KiB (`credentialFile` bound); Higgsfield's is 202 bytes. State checks run per admission and per HTTP exchange (`addon-federation.ts:96,125,135,302`), so cost is state-check count x MCP-file bytes; ordinary HTTP execution can approach (1 + 2 x exchanges) x 202 bytes, plus discovery. No cache and no new inventory walk.

**Existing cost, not changed here:** each state check already walks every installed digest (`addons.ts:279`), which grows with each release because digests are kept. Revisit if a later round adds state checks.

## 5. Order, size, tokens, caps

**Order:** canary → B0a and Base in parallel (different repos) → B0b → stop. One Codex check afterward, outside these caps. Base's failure blocks only B0b, so B0a is delivered either way.

**Push:** `om/seed-fix-1106`, `om/portable-r1`, and `cloud/portable-r1` in Jini and Tovu. No force push. Nothing to `main`. Reports: public-safe Base results in Tovu's `cloud/reports/portable-r1.md`, everything else in OM's `plan-input/portable-r1-report.md`.

| Piece | Prod lines (est.) | Test lines (est.) | Tokens: expected (range) | Wall-clock (est.) |
|---|---|---|---|---|
| Canary | 0 | 0 | 35k (25-50k) | 30 min |
| B0a | ~12 net | ~160 | 135k (100-200k) | 1.25 h |
| Base | 0 authored (merges: Jini +715/−60 measured; Tovu +2,145/−703 at `1fe9318cd`, more once it holds `tests-tovu-site`) | ~20 in the conflict rule; catalog regenerated | 95k (70-170k) | 1 h |
| B0b | ~25 | ~70, 1 changed | 135k (90-220k) | 1 h |
| Coordinator | | | 50k (40-80k) | |
| One follow-up, only if a batch fails its gate, only in its scope | | | up to 80k | 30 min |
| **Total** | **~37** | **~250 (~230 OM)** | **~450k; ~530k with follow-up; range 325-800k** | **~3 h; 3.5 h with follow-up** |

**Derivation (all estimates except measured file sizes):**
- "Tokens" means the sum of each agent's final context size, the same measure as the recorded subagent totals. It is not cumulative API usage, and I have no verified dollar rate.
- **B0a:** reads ~40k, measured as bytes/4 (`addons.ts` 12.6k, `addons.test.ts` 14.3k, `addon-federation.ts` 6.5k, `external-mcp.ts` 2.5k, Jini bits ~4k), x1.5 for rereads = 60k. Writes 170 lines x 16 x 2 = 5k. Brief and startup 25k. Command output 20k. Reasoning 25k.
- **B0b:** reads ~23k x 1.5 = 35k. Writes 3k. Brief 25k. Output 30k. Reasoning 20k. Integration failures 20k.
- **Base:** reads 5k, merge output 5k, brief 25k, test output 40k, triage 20k.
- **Cross-check:** the old cloud build ran ~8-10M over ~38 lots, 210-260k per lot. Three lots plus a follow-up at that rate is 840k-1.04M. Those lots were larger feature builds, but this is why the bottom-up number could be low by up to 2x.
- Rereads, reasoning and integration failures are guesses, not measurements.

**Weekly share (order of magnitude):** anchor ~16% for ~9M, so ~1.8% per 1M. Expected ~1%, at cap ~1.6%. Memory holds two anchor figures (12% and 16%), and it is unknown whether the anchor counts cached re-reads.

**Hard caps. On any cap: push, report, END. Unfinished work at a cap is an accepted outcome.**
- **Batches:** canary + 3 (B0a, Base, B0b) + 1 follow-up at most.
- **Tokens:** 900k across coordinator and subagents. Canary 50k.
- **Hours:** 4.
- **Each agent:** stops under 250k context; the rotation clause goes first in every brief.
- **New work:** no extra follow-up lots and no scope growth. Anything else goes in the report.
- **Running it:** the owner approves by name first. Hourly checks by the local coordinator. Stops verified on the session page.

If B0b does not finish, the owner still has B0a and Base. A second session is a new decision, not automatic.

## 6. Owner decisions

**Needed for Round 1:**

| # | Plain question | Recommendation | Blocks |
|---|---|---|---|
| D10 | Approve Round 1 (Base + B0 only) by name, with the §5 caps? Ask after Codex approves this version | Yes | Round 1 |
| D11 | Land the OM seed fix ahead of everything else? | **Yes.** It needs no Jini change: both functions are public in 0.6.23 (J `ad4e836a9` `lifecycle/index.ts:114,116`, the release-prep commit; OM's typecheck against the real package confirms). Safe: a single digest passes through unchanged. A workspace with two digests moves to the current one once, and its approvals reset once. No sign-in is lost. OM's session says branch `om/seed-fix-1106` from `om/cleanup-1025` at `175bbfc7`, landing only with the owner's OK. Earlier note: `om/cloud-small-1106`, which is ahead of this ref, does not touch these files. It can ship from Round 1, or alone in an OM-only session at about 170k tokens and 1.75 h | Landing only |
| D3 | Should OM read `extensions.jini` for Jini plugins? | Yes; OM's own plugins keep their key | B0b's pin bump |
| D14 | OM's rule says its tests run in Codex Cloud; this plan's build needs failing tests first in Claude Cloud | Builder runs only B0's focused tests while building; the full OM test run goes to Codex Cloud afterward, inside its check | Round 1 |

**Not an owner decision:** the two Higgsfield tests. The manifest is right and your 11-02 fix stands.

**Later rounds (unchanged, not needed now):** D1 raw requests with saved keys; D2 uploaded plugins running code; D4 and D7 keep `tovu-*.json` and `TOVU_*` wire names; D5 keep OM's connect path; D6 defer deploy, source control, backup, mail, DNS; D8 defer MCP store and OAuth move; D9 new credentials port.

**New, later:**

| # | Plain question | When |
|---|---|---|
| D12 | In OM, what does a tool's "status" and "why can't I use this" report, and do generic write approvals stay alongside the exact image card? (Codex finding 12) | Before B1/B3a run |
| D13 | Which plugin does OM need next? | Picks Round 2 |

## 7. Later rounds (not approved by Round 1)

**Rules for every later round:**
1. **The next plugin OM needs chooses what moves.** Name the plugin first (D13). Move only what it needs. **Prove it by running that plugin in OM**, a real tool through OM's dispatcher with a fake transport, then the owner's real sign-in. Loading is not proof.
2. Moves are shell file moves plus ports. Tool text and approvals byte-identical, Tovu tests unedited, old paths stay as thin re-exports.
3. Re-derive tokens when a batch is selected. The sizes below are old estimates and ignore rereads and failures (finding 9). Each round gets its own caps and approval.
4. `agent-plugins`, `mcp`, `integrations`, `devops`, `cms`, `daemon` and `plugins` are all layer 4 and may not import each other (`scripts/check-package-layers.ts:20-21,39,140`), so everything crossing goes through ports. A batch's gate is `check-package-layers` passing with no table edit. New `./tools` subpaths take permission names as required input.

**Host conformance check. Goes first in Round 2.**
- **What:** a shared check any host runs to show it supports plugins. `runAgentPluginHostConformance({ host })` in `@jini-ai/agent-plugins`, returning a failure list, no test-framework dependency, no vendor names.
- **The host adapter supplies:** install, restart, list, read cards, describe a skill, read the connection.
- **It checks:** manifest and skills load; cards read; MCP servers parse; after an upgrade and a restart, in both digest orders, catalog, connection and payload agree. B0a's tests are its source.
- **Size (est.):** ~120 prod, ~60 Jini self-test (extends the 54-line `plugins-host-neutrality.test.ts`, which only proves loading), ~40 per host adapter for OM and Tovu. About 120k tokens.
- **Why Round 2:** it needs a second real host to shape it. Once B1 lands, add "a tool runs."

**Recorded for B1 (OM tool adapter), Codex findings 4 and 11:**
- `ToolRegistration` (J `core/src/tool-registry.ts:228`) to `OmToolDefinition` (`apps/server/src/om-tool-types.ts:63`), following `integration-connection-card.ts:85-97`.
- Must define the mapping for policy, invocation schema and normalization; principal, run and signal; and error conversion.
- Test: denied before I/O, malformed input, one human card, ordinary write approval, cancellation.
- Only trusted host bindings may select `humanInteraction` (`om-tools.ts:444`).
- `search_status` cannot prove the card exception; prove it with moved tools, not a fixture.

**Recorded for B3a (shared MCP tools), Codex findings 3, 5, 8:**
- Moves `operations-tools.ts`, the reauth tool minus its card, and `ExternalMcpReauthRequiredError`. Moved-line estimate ~470 is too high, because exchange code stays in Tovu.
- OM exposes no admissions report (`addon-federation.ts:29`), reduces failures to generic text (`:169,229`), and its tool IDs differ (`:195`). Specify the report, the ID and status mapping, and expiry-to-reconnect guidance. Bind probe through the existing scope, admission, credential and cancellation guards. Prove with fake transports.
- `external-mcp-reauth-tool.ts:347-358` uses daemon exchanges outside the card block: exchange creation, acknowledgement and abort cleanup stay with the host. Give `showReauthNotice` exact request and result types. Keep old Tovu signatures through wrappers. Test the moved error's identity and exact text.
- Add read counters around a complete fake call. Add no new inventory walk.

**Other batches (estimates, moved / added):**

| Batch | Serves | Blocked by | Size |
|---|---|---|---|
| B4b1 `credential_save` + OM card mapper | Credentials, one card contract | | ~300 / +200 |
| B4b2 `custom_credential_*`, write-files validation only | Raw keys | D1, D9 | ~1,700 / +300 |
| B4c `provider_status`, write-note, ask-choice, `web_fetch_page` | Small tools | | ~120 / +150 |
| BA1 API runtime in `integrations`, with explicit `clientNamespace` | API connections | | ~600 / +100 |
| BA2 host assembly, OM records and callback | API connections | D2 | ~500 / OM +400 |
| B6a OM keeps contribution files. **Also pins the packaged file set** (cut from B0); Higgsfield digest unchanged | Google Workspace | D2 | OM +150 |
| B6b OM runs plugin tools: `sheets_get` with fake Google | Google Workspace | | OM +350 |
| B6c OM panels. UI: Opus + Chrome | Google Workspace | | OM +500 |
| B3b MCP store + OAuth | | D8 | ~2,100 / +200 |
| B4a full connect tool | | D5 | ~700 / +200 |
| B7 mail; B8a-c deploy; B9 DNS/TLS; B10 source control, static publish, backup, profile | | D6 | ~1,170; ~1,126; ~500; 3,000+ (not sized) |

**Plugins by what a host must supply:**
- Skills only (15): charts-echarts, charts-recharts, commerce, formspree, google-forms, jev, langfuse, shopify, site-compliance, site-import, slide-design, software-engineering, stripe, ui-ux-design, wordpress. UNVERIFIED in OM: `agentPluginState` throws with no OM extension (`addons.ts:166`), so each needs an overlay or that check relaxed.
- Hosted MCP (3): higgsfield-media, composio, supabase.
- Provider settings (3): posthog, sentry, opentelemetry.
- Contribution files (13): cloudflare, fly, github, github-pages, google-login, google-workspace, meilisearch, netlify, railway, render, resend, s3-compatible, vercel.

**Facts to keep:**
- Settings are already injected; no `readSetting` port needed (T `features/api-connections/host.ts:71`).
- Frozen wire names stay: `TOVU_FORMS*`, `/_tovu/*`, `_tovu_submission_id`, credential labels, `.tovu/managed-files.json`, `.tovu.zip`.
- `tovu-*.json` filenames stay.
- Parsers may move; hosts keep composing definitions, because `platform`, `devops` and `cms` cannot import from `agent-plugins`.
- Trusted-package scan runs per refresh, never per tool call. Tool catalog per turn stays byte-identical in Tovu. No whole-history reads on hot paths.

## 8. Check before merging plugins-anywhere (no live calls, after Round 1)

On copies of a real seeded Tovu workspace and OM's Higgsfield workspace:
1. Ledger names the new digests.
2. `activations.json` unchanged, except an untouched disabled seed may flip (J `lifecycle/activation.ts:643`).
3. Same tools register for every enabled plugin.
4. No `poisonedPluginIds` or "refusing to guess".
5. Tovu rows in use unchanged; a stale untouched row re-provisions as designed (T `features/agent-plugins/federate-mcp.ts:420-431,550-558`). OM: revision moves once, plugin stays enabled, sign-in found; on restart, no superseded revision and no catalog change; normal restore writes only.
6. Plugin memory readable.
7. Connect defaults neither re-applied nor lost.
8. Customized copies: a new-id fork keeps capabilities (T `features/agent-plugins/customize-tool.ts:11-18`); a same-id upload's selection is reported (J `bundled-digests.ts:294`).
9. Disk growth accepted, or prune with `retire-bundled.ts`.

Nobody has replayed all 34 plugins yet.

## 9. Risks and what remains UNVERIFIED

**Risks:**
- **OM bumps Jini without B0b:** first card or state read throws. One PR, enforced by the plan.
- **Merging `tests-tovu-site` changes the Tovu picture:** combine may gain conflicts or reds that are not in today's dry run. The pinned SHA and the gate catch it; it is not fixed in Round 1 unless the merge caused it.
- **Estimates too low:** caps end the run. Order protects B0a.

**UNVERIFIED:**
- One cloud session with all three repos; the OM checkout path (Claude Cloud pre-clones to `/home/user/<repo>`, measured for Jini and Tovu only).
- OM install and gate times in cloud; `better-sqlite3` on Node 24.2.0 there.
- The dry-run Tovu merge once combine holds `tests-tovu-site`. Measured only: side A + combine clean; side A + `tests-tovu-site` exactly two conflicts.
- Whether the packed `agent-plugins` runs against `core` 0.6.23 and `plugins` 0.6.19.
- Whether `ad4e836a9` is byte-identical to what npm published as 0.6.23.
- Whether any real OM workspace holds two digests today.
- All added-line, token and time figures are estimates. No figure here was measured from a run.
