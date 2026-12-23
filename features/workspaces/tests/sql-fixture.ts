import type Database from "better-sqlite3";
import { createSqliteFixture } from "@open-marketing/om-db/testing";
import { readFileSync } from "node:fs";
import { createSqlWorkspaceRepo } from "../index.js";
import type { AccountBindingLookupPort, WorkspaceSqlDatabase } from "../index.js";
import { connections, workspaces } from "./fixtures.js";

/** Workspace seeds over the shared checked SQLite fixture; callers dispose after awaited work. */
export function createSqlHarness(required: Record<string, never>): {
  repo: ReturnType<typeof createSqlWorkspaceRepo>;
  db: WorkspaceSqlDatabase;
  lookup: AccountBindingLookupPort;
  database: Database.Database;
  dispose(): void;
} {
  const fixture = createSqliteFixture({ migrations: [
    "../migrations/0001_workspaces.sql",
    "../../credentials/migrations/0001_credentials.sql",
    "../../../apps/server/migrations/0007_workspace_account_identity.sql",
    "../migrations/0002_binding_login_account.sql",
  ].map(path => readFileSync(new URL(path, import.meta.url), "utf8")) });
  const database = fixture.native;
  for (const scope of workspaces) database.prepare("INSERT INTO workspace (owner_id, workspace_id) VALUES (?, ?)").run(scope.ownerId, scope.workspaceId);
  for (const connection of connections) database.prepare("INSERT INTO workspace_connection_scope (owner_id, workspace_id, connection_id) VALUES (?, ?, ?)").run(connection.scope.ownerId, connection.scope.workspaceId, connection.connectionId);
  const db = fixture.database;
  const repo = createSqlWorkspaceRepo({ db });
  return { repo, db, lookup: repo, database, dispose: fixture.close };
}
