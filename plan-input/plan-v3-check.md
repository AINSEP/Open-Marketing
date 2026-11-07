Codex(Review): Loaded `/Users/la/Programming/Tovu/AI-Dev-Shop/agents/red-team/skills.md`.
VERDICT: APPROVED WITH CHANGES

Round 1 only. P = `portable-plugins-PLAN-v3.md`; J/T/OM paths use the supplied repositories and refs.

Must change before launch:

1. **Base must install after merging Jini.** P:77 installs before P:97’s merge, then P:98 builds immediately. Combine adds `esbuild` at J `packages/agent-plugins/package.json:322`; its new build script imports it at `scripts/build-cloudflare.mjs:3`. **Insert `CI=true pnpm install --frozen-lockfile` immediately after the merge, before either build.** Otherwise a fresh checkout can fail on the newly added dependency. V2 finding 6 remains partly unresolved until this changes.

Optional corrections:

2. **Correct the read multiplier.** P:223 understates frequency: OM `addon-federation.ts:135` checks admission before an exchange, and `:302` checks state for credentials. **Replace `(1 + exchanges) × 202` with `state-check count × MCP-file bytes`; ordinary HTTP execution can approach `(1 + 2 × exchanges) × 202`, plus discovery.** The 202-byte size is verified. No cache is warranted here.

3. **Clarify disabled-case assertions.** P:169–175 asks for state revision, describe text and last reload when disabled too. OM `addons.ts:157` returns null; `features/plugins/src/service.ts:33` refuses describe. **For disabled cases, assert null state, describe refusal and no reload; check catalog, connection revision and package directory separately.**

4. **Make checkout paths explicit.** P:75,112,214 assumes paths under `$HOME`, while P:364 acknowledges `/home/user/<repo>`. **Have the canary record absolute checkout roots, set the Node PATH, and print each repo’s Node/pnpm versions; reuse those roots.**

The other Round 1 decisions hold:

5. **V2 findings 1 and 7 are resolved by the proposed fix.** P:152–180 combines ledger selection with catalog-revision resolution for enable and describe. J’s selector removes superseded bundled digests independently of order; OM `addons.ts:275–282` resolves the catalog revision. **Keep all three changes and their mutation proofs.** The required APIs exist in 0.6.23 at J `lifecycle/index.ts:114,116`, so B0a can land early under D11’s existing gates. Normal restore writes remain correctly expected.

6. **V2 findings 2 and 10 are resolved.** P:81–94 correctly treats the tests as stale: J’s manifest declares 8/3/5, matching T’s existing package test and the deliberate November 2 changes. I inspected `a76bb010b`; its correction is real. **Keep the narrow conflict rule and ancestry wait.** Combine currently lacks that commit. P:199–200’s raw-card selection is also justified: J returns `providerId`; OM’s schema requires `target`.

7. **The handoff is otherwise workable.** P:69–76,96–123,211–219 supplies the canary, runners, build and packed-consumer gates. **Keep the immediate stop without private OM access and the separate-session fallback.** V2 finding 9 is adequately addressed: 900k tokens/4 hours are reasonable stopping limits, with unfinished work allowed. The ~450k estimate remains uncertain; final-context totals are not cumulative API usage or dollar cost.

8. **Deferred findings are preserved without obstructing Round 1.** P:299–310 records v2 findings 3,4,5,8, including policy mapping, diagnostics, host-owned exchanges and complete-call counters. **Keep those deferred.** No further Round 1 cut is needed. Optionally remove P:292’s mandatory generic conformance harness from Round 2 until the next selected plugin demonstrates its need.

Not checked: execution, merge simulation, installed npm/tarball contents, cloud access, native installation, live sign-in, or all 34 plugin upgrades. Source was read through git objects; graph tools were unavailable. No files changed; no tests, project builds, installs or servers ran.