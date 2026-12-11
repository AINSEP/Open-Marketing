PLAN ONLY: NO CODE

# Codex Cloud queue entry `plan-seo-data`: SEO data agent plugin: Search Console and PageSpeed under Insights (owner, 2026-12-10) (Open Marketing, 2026-12-10)

Environment: Codex Cloud "Open-Marketing AINSEP". Model: GPT-6.2 Sol High. This entry writes a plan for later review (Claude trims it, then Gemini checks any schema). It changes no code.

## Job card
- **Branch:** `om/plan-seo-data-1210`, from the latest `main`.
- **Depends on (queue entries):** 4 (Results provider blocks)
- **Output:** `development/queue-1210/plans/plan-seo-data.md` only.

## The gap

**Gap.** The owner wants real SEO numbers. Today `content/agent-plugins/seo` is skills-only: its `capabilities.json` lists no capabilities. So the AI can give SEO advice but can't read the site's search performance.

**This is an agent plugin, not a core feature.** Core gets at most one generic read capability. It never names Google, Search Console or PageSpeed.

**Plan scope:**
- **Plugin shape.** Either extend `content/agent-plugins/seo`, or add a sibling plugin `content/agent-plugins/google-search-console`. Recommend one and give the reason. The skills stay where they are either way.
- **Reads:**
  - Search Console: queries, clicks, impressions, CTR, average position and page indexing status.
  - PageSpeed Insights: the performance score and Core Web Vitals per URL.
  - Both go through the official REST API or an official **HTTP** MCP endpoint over `pace.fetch`. Never a stdio MCP server: plugin capabilities get only a guarded `fetch` / `pace.fetch` under a 30-second deadline (insights plan item 11). Bound the paging and say how.
- **One read-only generic capability, shown under Insights.** Propose for example `search.summary.v1`, with an exact zod sketch.
  - Follow the `traffic.summary.v1` rules (insights item 9):
    - `requiredEffects: readFloor`, never in `assistantWriteCapabilities`;
    - a `timeWindowSchema` bounded to 366 days;
    - output `timezone`, `observedAt`, `complete` / `truncated`;
    - capped and unique rows, plus provider totals that are never summed from rows;
    - one result per bound `(connectionId, accountId)`.
  - Say where Results/Insights shows it as a provider block chosen by capability (entry 4 builds those blocks), and how the AI reads it.
  - Flag the contract for a Gemini schema pass.
- **Connection.** Use the existing Google connection or credentials flow with read-only scopes, if it can carry them. If it can't, say so as a NEEDS; don't design a new sign-in.
- **Site edits.** Fixes such as titles, meta descriptions and redirects go only through the existing CMS plugins. The SEO plugin itself never writes.
  - Check Jini first, in the installed `@jini-ai/agent-plugins`. `wordpress` (0.7.11) is guidance-only, at maturity "soon". `shopify` ships an `mcp.json`.
  - Say what each one can edit today. Where neither can make an edit, it stays an AI suggestion the owner applies.
  - Any gap that is reusable goes to Jini as an ask (the Jini gap rule).
- **Tests to plan:**
  - fixture HTTP tests for each read;
  - one AI task: "Which searches bring people to my site?" answered from the capability with no card;
  - an empty state when nothing is connected.
- **Read first:**
  - `content/agent-plugins/seo/**`, `content/agent-plugins/google/**`;
  - an existing read provider's manifest in `content/agent-plugins`;
  - `packages/contracts/src/capabilities/index.ts`;
  - `apps/server/src/composition/agent-plugin-backends.ts` (`assistantCapability`, `PluginCapabilityDependencies`);
  - insights plan items 9-11 as embedded in `development/queue-1210/briefs/ins-j1-results.md`;
  - the installed `@jini-ai/agent-plugins` `wordpress`, `shopify` and `site-compliance`.

## Required plan output: `development/queue-1210/plans/plan-seo-data.md`, in this order
1. **Jini reuse and gaps.** For every Jini export you would use, give the installed `node_modules/@jini-ai/*` path where you verified it. Mark each gap ask-Jini-upstream or OM-only.
2. **Design.**
   - Screens and flows in plain words, for the novice owner.
   - The AI tools (name, read-only or which card, input and output).
   - The `om` CLI and HTTP parity.
   - The server card summary (`reviewCopy`).
3. **FILE LIST.** Every file to create, modify or delete, grouped by layer, with one line of purpose each.
4. **DATA / CONTRACT CHANGES.** New fields, capabilities and tables; prefer none. Flag each one for a Gemini schema review. Don't number migrations; the coordinator allocates versions.
5. **TEST LIST.** AI-task and E2E tests first. Give each test's file, whether it fails on current code, and the behaviour it proves.
6. **RISKS**, with mitigations.
7. **WHAT YOU CUT**, a net-line estimate, and a split into at most 2 build jobs.
8. **NEEDS** and owner questions: at most 3, and only if truly blocking.

PLAN ONLY: write the plan file and nothing else. No code, test, contract or migration changes. Push the branch. CI must be green; it should be, since the change is docs only. Then follow the QUEUE.md runner steps and append a short report to LOG.md: PLAN FILE, SUMMARY (5 lines), JINI REUSE, NEEDS, RISKS.


## Owner rules (cite by number in the plan where they bind a decision)
Full contract, repeated UNCHANGED from development/COMMON.md (applies in full):

```
OM ENGINEERING CONTRACT

1. Feature slices live in top-level features/<name> workspace packages.
   External imports use ONLY @open-marketing/<name>, resolving to index.ts.
   No relative-to-index, alias, deep, dynamic, test or type-only bypass.
   Default feature-to-feature dependency is none; use caller-owned ports.
   Only safety and measure may import canonical policy gates.
   Relocation changes a folder and workspace glob, never consumer imports.

2. Replaceability is the primary architecture constraint.
   Keep core independent of vendor, driver, framework and transport.
   Preserve approved public contracts and mechanical replacement seams.

3. Inject all I/O and app-specific configuration:
   DB, fetch, clock, filesystem, MCP, secrets, logger, IDs and processes.
   One composition root per app; modules never construct dependencies.
   No hidden singleton or global runtime registry.
   Registry instances support unregister/reset/dispose.

4. Owned functions/factories/methods have at most two object parameters:
   fn(requiredArgsObject, optionalArgsObject?).
   Required dependencies/config belong in the first object.
   Foreign callback ABIs use narrow documented, tested wrappers.

5. Cognitive complexity <=10 and max nesting depth <=3 are ERRORS.
   sonarjs/cognitive-complexity is configured at 10.
   All first-party .ts/.tsx/.mts/.cts/.js/.jsx/.mjs/.cjs are covered.
   Cyclomatic complexity and NLOC are measured/reported, NEVER gated.
   A 14-arm exhaustive discriminated-union switch with never default passes.
   No warning downgrade, inline disable, extension escape or hidden source.

6. Separate decisions from effects; fail closed on irreversible actions.
   Module-boundary failures are explicit typed values.
   B1: every port's in-memory double and real adapter pass ONE shared suite.
   Tests live in module-level tests/, outside src/.
   Bug fixes require demonstrated red/green regression evidence.

7. React rule: no functions in .tsx component bodies.
   Inline JSX arrows, nested callbacks and effect functions count.
   Extract handlers/effects/derived logic into hooks/rules modules.
   Canonical rule: AI-Dev-Shop/framework/operations/react-skill-operations.md.

8. Library-first, simplicity and rule-of-two.
   No speculative abstraction or framework.
   Name a real second consumer or concrete replacement/test adapter.

9. Parse at boundaries.
   B3: schema-validate HTTP, MCP results, manifests, CLI and environment.
   Third-party output is tainted until validated.
   Bound inputs, batches, payloads, timeouts, retries and buffers.

10. One server-owned external-tool policy.
    Admitted read-only calls run; other calls use the generic exact card.
    Ad spend: exact confirmation for EVERY call, no budget envelope,
    no reallocation authority, no Always allow or chat-wide spend waiver.
    Destructive calls retain exact confirmation.
    Generation within the daily allowance uses normal write grants,
    including Always allow; default allowance is $10/day.
    Over-allowance or unknown-cost generation needs explicit spend approval,
    with no Always allow or chat-wide waiver.
    Halt allows only typed backend pause/stop calls after local halt.
    Conversions are typed server jobs under a narrow measurement grant,
    with dispatch-time consent recheck and egress audit.
    Plugins cannot weaken policy. Every dispatch rechecks current authority.
    Owner-approved amendment (2026-10-12): bounded unattended workflows
    (journeys, broadcasts, audience syncs, offline imports) run under a
    ServiceGrant approved ONCE on an exact versioned definition with caps.
    Consent and caps are rechecked at EVERY dispatch. Ad spend remains
    exact confirmation per call. Paid-sending (for example SMS) has a
    default allowance of $5/day through safety's allowance mechanism.
    Owner-approved amendment (2026-11-16, cut-only spend mandate):
    once the owner approves a SpendMandate on an exact ad-account scope,
    calls that only REDUCE spend run without a per-call card:
    pause or stop an ad, ad set or campaign; lower a budget or cap;
    pace down. Anything that adds spend keeps exact confirmation per call:
    activate or resume, new ads going live, raising a budget or cap,
    and moving money between objects (no reallocation authority).
    Only the owner grants or revokes a mandate, never an agent or plugin.
    Every dispatch rechecks it, and each mandated call is audited and
    reported to the owner.

11. Server owns vendor credentials, plugin/MCP configuration, safety,
    database and durable workers.
    Agent is a separate process; it talks only to server OM MCP/HTTP.
    No vendor credential/config, product DB, direct vendor egress,
    unrestricted shell or vendor tool exists in the agent.
    Production ad writes/conversions require always-on server.
    Desktop-only/local ad-account mode is sandbox or read-only.
    Vendor SDKs/codecs/OAuth/MCP/backend code stay in their Agent Plugin.
    Extension namespace: io.github.ainsep.openmarketing.

12. B2: external writes use stable idempotency keys and ONE jobs outbox.
    Domain intent and enqueue commit atomically.
    Unknown non-idempotent outcomes reconcile; never blindly retry.
    B4: irreversible actions fail closed; errors are explicit boundary values.
    B5: ledgers and audit append; corrections append linked records.
    B6: one composition root per app; no dependency construction in modules.
    B7: injected clock; no hidden time reads.
    B8: propagate run/correlation/trace IDs through logs, jobs and egress.

13. Simplicity rules (owner-adopted 2026-10-28):
    Every required factory dependency has a current read or effect;
    remove unused requirements through the integrator.
    Keep every required double and shared suite, but reuse structural
    doubles; a typed fixture function may implement a function-shaped port.
    A test adapter justifies a seam only when it enables a distinct
    behavior or fault scenario.
    Before accepting integration, identify the running implementation and
    retire any superseded implementation of the same responsibility.
    Business ports remain caller-owned; identical SQL/session/observer
    protocols reuse canonical pure contracts.
    Judge helpers by reduced caller knowledge and deleted branching;
    moving branches between functions is not simplification.
    Each shim names its replacement trigger; dependency upgrades
    explicitly re-evaluate that trigger.

DELIVERY
- Use Codex gpt-6.1-sol, high reasoning.
- Start from the preserve-only OM tree; no Open Design compatibility runtime.
- Preserve unrelated dirty/untracked work; do not reset it.
- Read OM/Tovu/Jini as needed; no sibling source dependency.
- Jini registry releases or documented removable local shims only.
- Root manifests, lockfile, contracts and composition have one integrator.
- Never edit another active job's files; report NEEDS.
- Never apply a live migration without its explicitly assigned operation.
- Run corepack pnpm om:check and matching package tests/builds/contracts.
- User-facing capabilities close HTTP + studio + om CLI together.
- No live spend/destructive provider effect/live migration in automated tests.
- Report CHANGED FILES, TESTS, CONTRACTS, MIGRATIONS, RISKS, NEEDS, HANDOFF.
```

Job-run rules, repeated unchanged from ADS-memory/.local-artifacts/codex-runs/2026-12-03-day/RULES.md:

```
# Rules for every Codex job in this run (repeat; the owner wants code that is EASY TO CHANGE LATER)
Engineering contract: development/COMMON.md applies in full.
Changeability first:
- One reason to change per file. Keep a file under about 300 lines. Code lives next to the feature it serves.
- No copy-paste. Extract a shared helper once, in the narrowest home that serves every caller.
- No speculative options, flags, layers or frameworks. Build the smallest design that meets the brief.
- Clear, literal names. A reader should find where a behaviour lives from its name.
- Single source of truth: the tool catalog (policy, ownerOnly, sideEffects) decides approval. Never duplicate a rule in Studio.
- Tests check behaviour through public entry points, not internals. A refactor should not force test rewrites.
- Prefer deleting code to adding it. Report the net line count.
Owner rules:
- No functions in .tsx bodies (handlers go in hooks/rules files).
- Cognitive complexity ≤10, max-depth 3.
- fn(required, optional?) object arguments.
- Features import only public @open-marketing/<name> packages.
- Core never names or branches on a vendor (vendors live in content/agent-plugins).
- Spend, post and send always produce a server approval card.
- Reuse before writing: /Users/la/Programming/Jini/CAPABILITIES.md (verify against the published dist in node_modules).
JINI FIRST (owner iron rule, 2026-12-03): before building any UI, control, dialog, hook or service, check what Jini ships (Jini/CAPABILITIES.md, the installed @jini-ai/* exports, and how Tovu uses them). Use it. Build in OM only when Jini has nothing, and justify that in the plan.

DEFAULTS ON (owner 2026-11-14, restated angrily 2026-12-03: "Most of the stuff should be defaulted to approved… The user is not going to know what it doesn't know"): everything ships enabled and approved, with working defaults. Never ship off-by-default, unapproved or unselected states that make a feature unusable until the user discovers a setting. Never ask the user for something OM can find itself (file paths, installed apps). Only OM approval cards for spend, post and send stay.

HARD RULES:
- Run NOTHING heavy on this machine (owner, 2026-12-03: "do it in the cloud"). No test suites, no typecheck (tsc / pnpm typecheck), no eslint, no boundaries/parity/i18n scripts, no builds. Cloud CI runs all of them. Just edit the code carefully and list in result.md what CI should catch.
- No installs. No indexing (no codebase-memory/CBM).
- Never write to the Tovu, Jini or AINSEP trees.
- Don't commit.

## REUSE BEFORE BUILDING (owner 2026-12-04, after a media job hand-built video support that Jini 0.7.5 already ships)
- The coordinator runs `ADS-memory/scripts/reuse-check.sh "<keywords>"` before EVERY brief that builds UI, a feature or an integration, asks tovu-22 when anything matches, and pastes both into the brief.
- Check the LATEST Jini (npm latest + the Jini source tree), not only the installed version. If Jini or Tovu has it: import it (upgrade Jini if needed) or copy Tovu's pattern. Never hand-roll.
- Codex: if you find yourself writing UI, upload, media, search, chat, OAuth, sharing or settings code, stop and check @jini-ai/* exports first. If Jini has it, use it and say so in result.md.

## IRON RULE: EVERY BUG GETS A REPRODUCING TEST FIRST (owner 2026-12-05)
- Any bug, whether AI behavior, end-to-end, UI or server: FIRST write a test that reproduces it (an AI task scenario or an E2E scenario under development/e2e/scenarios, or the closest unit or integration test when it isn't user-flow level). It must fail on the current code for the right reason. THEN fix. THEN the same test passes in cloud CI.
- result.md names the test (file:line) and says it failed before the fix. No test = not fixed. A fix that only edits an existing test's expectation needs the owner's rule cited.

## COPIES (owner 2026-12-05): keep at most 2 OM checkouts (main + wt-ui). A merge job removes each worktree it merged (`git worktree remove`, `git branch -d`) before it finishes.

- Browser work (owner, 2026-12-07): when the steps are known up front, batch serial browser calls in one browser_batch call (AINSEP or Claude in Chrome); only break out to check a result before branching.
- CI (2026-12-07): after every push, confirm runs exist for the new SHA within 5 min; if not, `gh workflow run <tests|desktop-build|e2e>.yml --repo AINSEP/Open-Marketing --ref <branch>`.
- Run Studio in a Chrome tab (`corepack pnpm dev`), not the desktop app, unless the check is desktop-specific.
- 5 Whys (owner, 2026-12-08): root-cause every AI-test failure, repeat or cross-app bug with 5 Whys, each why backed by evidence (log, tool call, file:line); "the model erred" is never a root. End with Root + Layer (app/Jini/template); fix Jini/shared causes once upstream. Fix commit carries a `Root: …` line; bug-inbox entries carry the 5 Whys field. Full rule: /Users/la/Programming/Jini/ADS-memory/shared-lessons/ai-app-template.md §12b; new bugs go to /Users/la/Programming/Jini/ADS-memory/shared-lessons/inbox.md.
```

Owner rules to cite explicitly, in addition to the above:
- Feature slices (features/campaigns owns campaign logic; Studio and server import only `@open-marketing/campaigns`); DI everywhere, composition root only in apps; `fn(required, optional?)` object arguments; cognitive complexity <=10, depth <=3; no functions in .tsx bodies (handlers/effects in `.hooks.ts` / `.rules.ts`).
- ONE approval rule: server-owned policy via the tool catalog; Studio shows the existing card, never its own.
- No hard-coded vendors in core: campaigns code never names Meta/Google/etc.; vendor behavior stays in content/agent-plugins.
- Defaults on: no new off-by-default switch or consent gate; only spend/post/send/delete cards stay.
- Tooltips only when needed (icon-only buttons or genuinely extra info; never repeat visible text).
- Novice UX (grading target: user with IQ 80-85; hypercritical): plain words, big obvious buttons, visible status, one primary action per screen, clear "why" on every refusal, no jargon (say "daily limit", not "cap"; "paused" explained once).
- IRON RULE: every bug AND feature gets a reproducing AI/E2E test FIRST (AI task scenario or E2E scenario under development/e2e/scenarios, or closest unit/integration test), written to fail on current code for the right reason, then the implementation. Tests run ONLY in Codex Cloud, never locally; the plan lists them and which fail today.
- B1: every port's in-memory double and real adapter pass ONE shared suite (memory-repo + SQL adapter under features/campaigns).
- 5 Whys + `Root:` line in the future fix commit; bug-inbox entry format in /Users/la/Programming/Jini/ADS-memory/shared-lessons/inbox.md (do not write it now; draft the entry text in the plan).
- Check Jini first (section above).
- Reduce, don't add: prefer deleting code; report estimated net line count. Files under ~300 lines.
