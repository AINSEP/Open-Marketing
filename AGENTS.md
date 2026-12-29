# Open Marketing agent entry point

## Shared gotchas (TEMPORARY cross-product link, owner 2026-12-05; remove later)
Before debugging a CI, Codex, Jini-package, packaging or database problem, search the shared gotchas file for the symptom (don't read it whole): `rg -n "<error text>" /Users/la/Programming/Tovu/docs/gotchas.md`. When you hit something other apps' agents will likely hit, add an entry there in its format. This local path links products together on purpose for now; it is scheduled to be replaced, so don't build on it.

Read `AI-Dev-Shop/AGENTS.md` and the dispatched persona first. AI-Dev-Shop is a separate read-only repository.

Authoritative architecture: `ADS-memory/reports/2026-10-01-om-target-architecture-v2.md`.
Engineering contract: `development/COMMON.md` (repeat unchanged in every job brief).
Feature job ownership and commands: `development/JOBS.md`.

Do not use or index with codebase-memory-mcp (owner, 2026-12-03: off permanently; it re-indexed the repo on every edit). Use rg and direct source reading for discovery.

## Jini first (owner rule, 2026-12-19)
OM uses Jini; generic code belongs in Jini. Before building anything, check `Jini/CAPABILITIES.md`, the `@jini-ai/*` exports and `@jini-ai/agent-plugins`. That includes plugin hookup, pages, routes, tool search, file reading and connectors. Plugins load only through `jini.plugin.json` and the Jini lifecycle loader. Core code never names a plugin, vendor or provider id, and never reads a plugin's files by path. A real gap goes to Jini as an ask in `Jini/ADS-memory/shared-lessons/inbox.md`, never as OM's own generic version. Every plan and PR body carries a `Jini check:` line. CI enforces this: the `jini-first` workflow runs `development/scripts/jini-first.mjs`, and `development/jini-first-baseline.json` only shrinks. Rule text in `development/COMMON.md` §8.

Four inert applications: studio (React/Vite), desktop (Electron host port), server (HTTP/DB/workers/plugin composition), agent (separate runtime port). A fifth, gateway (hosted edition only: master vendor keys, credit ledger, top-ups), is approved but not built yet; see architecture §13 (amendment 2026-11-30).
Features import only public `@open-marketing/<name>` packages; caller-owned ports adapt cross-feature needs. Only safety/measure may import policy pure gates. Contracts stay pure. Vendor implementation and configuration live in `content/agent-plugins`. Parked source is linted and stays outside runtime/workspaces.

Run `corepack pnpm om:check` and package-scoped test/build/typecheck. No inherited application commands, old UI, vendor spend, or live migrations. Imports/factories do not start services.

## Save every bug fix in JPL (owner rule, 2026-12-24)
JPL is the private bug database shared by all our apps. When you fix a bug, save it in JPL in the same session, before you call it done: `root_cause` (why it happened, not the symptom), `fix` (what changed, with the commit or PR) and `verified_how`. Add `five_whys` when the cause was not obvious, the bug came back, or other apps could have it. If the bug has no row yet, add one. Test failures that are not product defects are not bug rows.
Command: `jpl update bug#N --status fixed --root-cause "…" --fix "…" --verified-how "…"` (`jpl columns bug` lists the fields). JPL is private: never copy its contents into this repo.

## Working rules
Preserve dirty/untracked work. Never edit another active job's files. Shared contracts/manifests/lockfile/composition have one integrator. Report NEEDS for collisions.
Commit only OM work when instructed; no co-author trailers. j00 is not authorized to commit or push.
