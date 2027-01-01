# Open Marketing

Preserve-only skeleton for an agent-native marketing application. It has four independently built application shells and twelve feature packages. Domain services explicitly return `not_implemented`; vendor plugins are disabled skeletons. This repository does not provide production marketing behavior yet.

Start with [START-HERE.md](START-HERE.md), [engineering rules](development/COMMON.md), [feature jobs](development/JOBS.md), and the [accepted v2 architecture](ADS-memory/reports/2026-10-01-om-target-architecture-v2.md).

Node 24.2.0, Corepack and pnpm 10.24.0 are pinned. Install using `corepack pnpm install`, then run `corepack pnpm om:check`. Package tests/builds remain package-scoped.

No vendor APIs, spend or live migrations are part of this skeleton. Migration history is preserved; its prior application status is unresolved.

## Optional DuckDB for spreadsheet SQL

The bundled spreadsheet connector uses Arquero for recipes and SQLite for SQL by default.
For a source checkout, run these commands at the repository root after the normal install.
They put the optional native peer in a local directory and link it where the connector worker resolves packages.
Leave any existing installation of the peer in place.

```sh
npm install --prefix .tmp/duckdb --ignore-scripts --no-audit --no-fund @duckdb/node-api@1.4.5-r.1
node -e "const fs=require('node:fs'); fs.mkdirSync('node_modules/@duckdb',{recursive:true}); fs.symlinkSync(require('node:path').resolve('.tmp/duckdb/node_modules/@duckdb/node-api'),'node_modules/@duckdb/node-api','junction')"
SPREADSHEET_SQL_ENGINE=duckdb corepack pnpm om:serve
```

Set the variable on the server process only. Restart with it unset to return to SQLite.
A clean dependency install may require recreating the link. Without the peer, explicitly selected DuckDB queries report that the engine is unavailable.
Use unique aliases and an explicit null order in portable SQL. The two engines suffix duplicate result labels differently.
