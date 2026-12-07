import { describe, expect, it } from "vitest";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteFixture } from "@open-marketing/om-db/testing";
import { createMemoryBrandRepo, createSqlBrandRepo } from "../index.js";
import { brandRepoSuite } from "@open-marketing/brand/testing";
import { context, record, unwrap } from "./repo-suite.js";

const migration = readFileSync(new URL("../migrations/0001_brand.sql", import.meta.url), "utf8");
brandRepoSuite({ name: "memory brand repository", create: () => ({ repo: createMemoryBrandRepo({}), close() {} }) });
brandRepoSuite({ name: "SQL brand repository", create: () => {
  const fixture = createSqliteFixture({ migrations: [migration] });
  return { repo: createSqlBrandRepo({ db: fixture.database }), close: fixture.close };
} });

describe("SQL faults and durability", () => {
  it("rolls back a failed projection write and a cancelled transaction", async () => {
    let failProjection = true;
    const controller = new AbortController(); let cancel = false;
    const fixture = createSqliteFixture({ migrations: [migration] }, { beforeQuery: input => {
      if (failProjection && input.text.includes("INSERT INTO brand_current")) throw new Error("disk fault");
      if (cancel && input.text.includes("INSERT INTO brand_current")) controller.abort();
    } });
    try {
      const repo = createSqlBrandRepo({ db: fixture.database });
      const input = { context, expectedRevision: 0, revision: record({ revision: 1 }) };
      expect(await repo.append(input)).toMatchObject({ ok: false, error: { code: "unavailable" } });
      expect(fixture.native.prepare("SELECT * FROM brand_revision").all()).toEqual([]);
      expect(fixture.native.prepare("SELECT * FROM brand_current").all()).toEqual([]);
      failProjection = false; cancel = true;
      expect(await repo.append(input, { signal: controller.signal })).toMatchObject({ ok: false, error: { code: "cancelled" } });
      expect(fixture.native.prepare("SELECT * FROM brand_revision").all()).toEqual([]);
      cancel = false;
      unwrap({ result: await repo.append(input) });
      expect(() => fixture.native.prepare("UPDATE brand_revision SET record_json = '{}' ").run()).toThrow();
      expect(() => fixture.native.prepare("DELETE FROM brand_revision").run()).toThrow();
    } finally { fixture.close(); }
  });
  it("fails closed on malformed or mismatched persisted records", async () => {
    const fixture = createSqliteFixture({ migrations: [migration] });
    try {
      const repo = createSqlBrandRepo({ db: fixture.database });
      fixture.native.prepare("INSERT INTO brand_revision VALUES (?, ?, ?, ?)").run("owner", "workspace", 1, "{bad");
      fixture.native.prepare("INSERT INTO brand_current VALUES (?, ?, ?, ?)").run("owner", "workspace", 1, 1);
      expect(await repo.read({ context })).toMatchObject({ ok: false, error: { code: "unavailable" } });
      expect(await repo.readConfirmed({ context })).toMatchObject({ ok: false, error: { code: "unavailable" } });
      fixture.native.prepare("INSERT INTO brand_revision VALUES (?, ?, ?, ?)").run("owner", "workspace", 2, JSON.stringify(record({ revision: 3 })));
      expect((await repo.read({ context, revision: 2 })).ok).toBe(false);
      fixture.native.prepare("INSERT INTO brand_revision VALUES (?, ?, ?, ?)").run("owner", "workspace", 3, JSON.stringify(record({ revision: 3 })));
      fixture.native.prepare("UPDATE brand_current SET latest_revision = 3, confirmed_revision = 3").run();
      expect((await repo.readConfirmed({ context })).ok).toBe(false);
    } finally { fixture.close(); }
  });
  it("reopens confirmed and draft state without applying migrations again", async () => {
    const directory = mkdtempSync(join(tmpdir(), "om-brand-")); const filename = join(directory, "brand.sqlite");
    const first = createSqliteFixture({ migrations: [migration] }, { filename });
    try {
      const repo = createSqlBrandRepo({ db: first.database });
      unwrap({ result: await repo.append({ context, expectedRevision: 0, revision: record({ revision: 1 }) }) });
      unwrap({ result: await repo.append({ context, expectedRevision: 1, revision: record({ revision: 2, status: "confirmed" }) }) });
      unwrap({ result: await repo.append({ context, expectedRevision: 2, revision: record({ revision: 3 }) }) });
      first.close();
      const reopened = createSqliteFixture({ migrations: [] }, { filename });
      try {
        const persisted = createSqlBrandRepo({ db: reopened.database });
        expect(unwrap({ result: await persisted.read({ context }) })?.revision).toBe(3);
        expect(unwrap({ result: await persisted.readConfirmed({ context }) })?.revision).toBe(2);
        expect(unwrap({ result: await persisted.read({ context, revision: 1 }) })?.status).toBe("draft");
      } finally { reopened.close(); }
    } finally { first.close(); rmSync(directory, { recursive: true, force: true }); }
  });
});
