# Open Marketing agent entry point

## Shared gotchas (TEMPORARY cross-product link, owner 2026-12-05; remove later)
Before debugging a CI, Codex, Jini-package, packaging or database problem, search the shared gotchas file for the symptom (don't read it whole): `rg -n "<error text>" /Users/la/Programming/Tovu/docs/gotchas.md`. When you hit something other apps' agents will likely hit, add an entry there in its format. This local path links products together on purpose for now; it is scheduled to be replaced, so don't build on it.

Read `AI-Dev-Shop/AGENTS.md` and the dispatched persona first. AI-Dev-Shop is a separate read-only repository.

Authoritative architecture: `ADS-memory/reports/2026-10-01-om-target-architecture-v2.md`.
Engineering contract: `development/COMMON.md` (repeat unchanged in every job brief).
Feature job ownership and commands: `development/JOBS.md`.

Do not use or index with codebase-memory-mcp (owner, 2026-12-03: off permanently; it re-indexed the repo on every edit). Use rg and direct source reading for discovery.

Four inert applications: studio (React/Vite), desktop (Electron host port), server (HTTP/DB/workers/plugin composition), agent (separate runtime port). A fifth, gateway (hosted edition only: master vendor keys, credit ledger, top-ups), is approved but not built yet; see architecture §13 (amendment 2026-11-30).
Features import only public `@open-marketing/<name>` packages; caller-owned ports adapt cross-feature needs. Only safety/measure may import policy pure gates. Contracts stay pure. Vendor implementation and configuration live in `content/agent-plugins`. Parked source is linted and stays outside runtime/workspaces.

Run `corepack pnpm om:check` and package-scoped test/build/typecheck. No inherited application commands, old UI, vendor spend, or live migrations. Imports/factories do not start services.
Preserve dirty/untracked work. Never edit another active job's files. Shared contracts/manifests/lockfile/composition have one integrator. Report NEEDS for collisions.
Commit only OM work when instructed; no co-author trailers. j00 is not authorized to commit or push.
