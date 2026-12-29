import { describe, expect, it } from "vitest";
import { createMemoryIdentity, createMemoryWorkspaceRepo, createSqlWorkspaceRepo, createWorkspaceService, createWorkspaceRecord, rememberWorkspaceConnection } from "../index.js";
import type { WorkspaceSqlDatabase } from "../index.js";
import { binding as legacyBinding, ownerScope, otherScope, connections, createIds, ownerContext, sessions, unwrap, workspaces } from "./fixtures.js";
import { createSqlHarness } from "./sql-fixture.js";

const binding = { ...legacyBinding, pluginId: "fixture-plugin" };

describe("adapter failure boundaries", () => {
  it("empty doubles fail explicitly and cannot grant authority", async () => {
    expect(await createMemoryIdentity({}).verify({ session: { sessionId: "missing" } })).toMatchObject({ ok: false, error: { code: "unauthenticated" } });
    expect(await createMemoryWorkspaceRepo({}).hasWorkspace({ scope: ownerScope })).toEqual({ ok: true, value: false });
    expect(await createMemoryWorkspaceRepo({}).hasWorkspace({ scope: { ...ownerScope, workspaceId: "missing" } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
  it("invalid and duplicated seed configuration is rejected", () => {
    expect(() => createMemoryIdentity({ sessions: [sessions[0], sessions[0]] })).toThrow("Duplicate identity session seed");
    expect(() => createMemoryWorkspaceRepo({ workspaces: [workspaces[0], workspaces[0]] })).toThrow("Duplicate workspace seed");
    expect(() => createMemoryWorkspaceRepo({ connections })).toThrow("Connection workspace missing");
    expect(() => createMemoryWorkspaceRepo({ workspaces, connections, bindings: [{ ...binding, connectionId: "missing" }] })).toThrow("Invalid account binding seed");
    expect(() => createMemoryIdentity({ sessions: [{ ownerId: "owner-a", sessionId: "x".repeat(257) }] })).toThrow();
  });
  it("identity expiration has no hidden clock fallback", async () => {
    const session = { ownerId: "owner-a", sessionId: "expires", expiresAt: 100 };
    expect(await createMemoryIdentity({ sessions: [session] }).verify({ session: { sessionId: "expires" } })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const badClock = createMemoryIdentity({ sessions: [session], clock: { now() { throw new Error("clock-failed"); } } });
    expect(await badClock.verify({ session: { sessionId: "expires" } })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
  it("SQL exceptions and malformed database rows return typed unavailable", async () => {
    const db: WorkspaceSqlDatabase = { async query() { throw new Error("secret-db-detail"); }, async transaction({ work }) { return work({ session: this }); } };
    const repo = createSqlWorkspaceRepo({ db });
    expect(await repo.hasWorkspace({ scope: ownerScope })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const malformed: WorkspaceSqlDatabase = { async query<Row extends Record<string, unknown>>() { return { rows: [{ found: "unexpected" }] as unknown as Row[], rowCount: null }; }, async transaction({ work }) { return work({ session: this }); } };
    const invalid = createSqlWorkspaceRepo({ db: malformed });
    expect(await invalid.hasWorkspace({ scope: ownerScope })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const context = { scope: binding.scope, principal: { kind: "owner" as const, ownerId: binding.scope.ownerId }, correlationId: "c", traceId: "t" };
    expect(await repo.bind({ context, binding })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await repo.find({ context, externalAccountId: "vendor-42" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await invalid.find({ context, externalAccountId: "vendor-42" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
  it("SQL foreign keys prevent assigning an account to an unowned connection", () => {
    const harness = createSqlHarness({});
    try {
      expect(() => harness.database.prepare("INSERT INTO workspace_account_binding (id, owner_id, workspace_id, connection_id, external_account_id) VALUES (?, ?, ?, ?, ?)").run("forged", "owner-a", ownerScope.workspaceId, "connection-b", "vendor-42")).toThrow();
      expect(harness.database.prepare("SELECT COUNT(*) AS count FROM workspace_account_binding").get()).toEqual({ count: 0 });
    } finally { harness.dispose(); }
  });
  it("SQL account identity contains full scope and stores suspicious IDs as literal data", async () => {
    const harness = createSqlHarness({});
    try {
      const context = ownerContext({ scope: ownerScope });
      const literal = { ...binding, externalAccountId: "x'; DROP TABLE workspace; --" };
      expect(await harness.repo.bind({ context, binding: literal })).toEqual({ ok: true, value: literal });
      expect(await harness.repo.find({ context, externalAccountId: literal.externalAccountId })).toEqual({ ok: true, value: literal });
      expect(harness.database.prepare("SELECT COUNT(*) AS count FROM workspace").get()).toEqual({ count: 3 });
    } finally { harness.dispose(); }
  });
  it("reconstructing the SQL adapter preserves persisted bindings", async () => {
    const harness = createSqlHarness({});
    try {
      const context = ownerContext({ scope: ownerScope });
      expect(await harness.repo.bind({ context, binding })).toEqual({ ok: true, value: binding });
      const rebuilt = createSqlWorkspaceRepo({ db: harness.db });
      const restoredContext = ownerContext({ scope: ownerScope });
      expect(await rebuilt.find({ context: restoredContext, externalAccountId: "vendor-42" })).toEqual({ ok: true, value: binding });
    } finally { harness.dispose(); }
  });
  it("observer errors cannot turn a committed write into a failure", async () => {
    const identity = createMemoryIdentity({ sessions });
    const repo = createMemoryWorkspaceRepo({ workspaces, connections });
    const service = createWorkspaceService({ repo, identity, ids: createIds({}), clock: { now() { return 10; } } }, { observer: { observe() { throw new Error("observer-down"); } } });
    const context = unwrap({ result: await service.resolveContext({ session: { sessionId: "session-a" }, workspaceId: ownerScope.workspaceId }) });
    expect(await service.bindAccount({ context, binding })).toEqual({ ok: true, value: binding });
    expect(await repo.find({ context, externalAccountId: "vendor-42" })).toEqual({ ok: true, value: binding });
  });
});

describe("global workspace identity", () => {
  it("generates canonical UUIDs using only the injected port", () => {
    const ids = createIds({});
    expect(createWorkspaceRecord({ ownerId: "owner-a", ids })).toEqual({ ok: true, value: { ownerId: "owner-a", workspaceId: "00000000-0000-4000-8000-000000000001" } });
    expect(createWorkspaceRecord({ ownerId: "owner-b", ids })).toEqual({ ok: true, value: { ownerId: "owner-b", workspaceId: "00000000-0000-4000-8000-000000000002" } });
    expect(createWorkspaceRecord({ ownerId: "owner-a", ids: { next() { return ownerScope.workspaceId.toUpperCase(); } } })).toEqual({ ok: true, value: ownerScope });
  });
  it("rejects invalid IDs and owner input and maps ID-port failures", () => {
    expect(createWorkspaceRecord({ ownerId: "owner-a", ids: { next() { return "workspace-a"; } } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(createWorkspaceRecord({ ownerId: "", ids: { next() { throw new Error("must not call"); } } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(createWorkspaceRecord({ ownerId: "owner-a", ids: { next() { throw new Error("port unavailable"); } } })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
  it("rejects cross-owner UUID reuse including casing aliases in memory and SQL", () => {
    expect(() => createMemoryWorkspaceRepo({ workspaces: [ownerScope, { ownerId: "owner-b", workspaceId: ownerScope.workspaceId.toUpperCase() }] })).toThrow("Duplicate workspace seed");
    expect(() => createMemoryWorkspaceRepo({ workspaces: [{ ...ownerScope, workspaceId: "old-id" }] })).toThrow();
    const harness = createSqlHarness({});
    try {
      expect(() => harness.database.prepare("INSERT INTO workspace (owner_id, workspace_id) VALUES (?, ?)").run("owner-b", ownerScope.workspaceId)).toThrow();
      expect(harness.database.prepare("SELECT COUNT(*) AS count FROM workspace").get()).toEqual({ count: 3 });
    } finally { harness.dispose(); }
  });
  it("canonicalizes workspace UUIDs and rejects legacy literals before lookup", async () => {
    const harness = createSqlHarness({});
    try {
      expect(await harness.repo.hasWorkspace({ scope: { ...ownerScope, workspaceId: ownerScope.workspaceId.toUpperCase() } })).toEqual({ ok: true, value: true });
      expect(await harness.repo.hasWorkspace({ scope: { ...ownerScope, workspaceId: "old-id" } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    } finally { harness.dispose(); }
  });
});

describe("manager account on a link", () => {
  it("stores it, and a later link of the same account sets or clears it", async () => {
    const harness = createSqlHarness({});
    try {
      const repo = createSqlWorkspaceRepo({ db: harness.db });
      const context = ownerContext({ scope: ownerScope });
      const linked = { ...binding, connectionId: "manager-connection", externalAccountId: "vendor-client" };
      const find = () => repo.find({ context, externalAccountId: linked.externalAccountId, pluginId: linked.pluginId });
      await rememberWorkspaceConnection({ db: harness.db, scope: ownerScope, connectionId: linked.connectionId });
      await repo.bind({ context, binding: { ...linked, loginAccountId: "manager-1" } });
      expect(await find()).toEqual({ ok: true, value: { ...linked, loginAccountId: "manager-1" } });
      await repo.bind({ context, binding: linked });
      expect(await find()).toEqual({ ok: true, value: linked });
    } finally { harness.dispose(); }
  });
});

describe("rememberWorkspaceConnection", () => {
  it("lets a proved connection bind once, and repeats harmlessly", async () => {
    const harness = createSqlHarness({});
    try {
      const repo = createSqlWorkspaceRepo({ db: harness.db });
      const context = ownerContext({ scope: ownerScope });
      const proved = { ...binding, connectionId: "proved-connection", externalAccountId: "vendor-proved" };
      expect(await repo.bind({ context, binding: proved })).toMatchObject({ ok: false, error: { code: "forbidden" } });
      await rememberWorkspaceConnection({ db: harness.db, scope: ownerScope, connectionId: proved.connectionId });
      await rememberWorkspaceConnection({ db: harness.db, scope: ownerScope, connectionId: proved.connectionId });
      expect(await repo.bind({ context, binding: proved })).toEqual({ ok: true, value: proved });
    } finally { harness.dispose(); }
  });
});
