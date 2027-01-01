import { existsSync, readFileSync } from "node:fs";
import { createSqliteFixture } from "@open-marketing/om-db/testing";

const migrations = ["0001_jobs", "0002_terminal_reason"];

/** Disposable checked SQLite; the shared fixture owns binding, serialization and cleanup.
 * An existing file is already migrated, and adding a column twice fails, so reopening applies nothing. */
export function sqliteFixture(required: { path?: string }) {
    const pending = required.path && existsSync(required.path) ? [] : migrations;
    return createSqliteFixture({ migrations: pending.map(name => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8")) },
        { filename: required.path });
}
