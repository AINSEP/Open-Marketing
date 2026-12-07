import { afterEach, describe, expect, it } from "vitest";
import type { CallContext, Outcome } from "@open-marketing/contracts";
import type { BrandKit, BrandRepoPort, BrandRevision } from "../index.js";

export const context: CallContext = { scope: { ownerId: "owner", workspaceId: "workspace" }, principal: { kind: "owner", ownerId: "owner" }, correlationId: "correlation", traceId: "trace", runId: "run" };
const kit: BrandKit = { business: { name: "Acme", facts: ["Locally owned"] }, offers: [{ name: "Service", facts: ["Available online"] }], audience: { pains: ["Time"], goals: ["Simplicity"] }, voice: { use: ["Clear"], avoid: ["Miracle"] }, colours: [{ hex: "#00C896", role: "accent" }], fonts: [{ family: "Inter", role: "body" }], logoAssetIds: ["logo"], assetIds: ["photo"], prohibitedClaims: ["Guaranteed results"] };

/** Deterministic complete snapshots with no authority fields taken from kit content. */
export function record(required: { revision: number; status?: BrandRevision["status"]; context?: CallContext }): BrandRevision {
  const ctx = required.context ?? context;
  return { scope: ctx.scope, actor: ctx.principal, revision: required.revision, status: required.status ?? "draft", kit: structuredClone(kit), at: 123, correlationId: ctx.correlationId, traceId: ctx.traceId, runId: ctx.runId };
}
/** Fail fixture setup explicitly before asserting subsequent state. */
export function unwrap<T>(required: { result: Outcome<T> }): T {
  if (!required.result.ok) throw new Error(required.result.error.code);
  return required.result.value;
}

/** The same behavioral assertions exercise the in-memory double and real SQLite adapter. */
export function brandRepoSuite(required: { name: string; create: (required: Record<string, never>) => { repo: BrandRepoPort; close(): void } }): void {
  describe(required.name, () => {
    let harness: ReturnType<typeof required.create>;
    afterEach(() => harness?.close());
    it("keeps immutable history and confirmed projection across later drafts", async () => {
      harness = required.create({});
      const { repo } = harness;
      expect(unwrap({ result: await repo.read({ context }) })).toBeNull();
      expect(unwrap({ result: await repo.readConfirmed({ context }) })).toBeNull();
      const draft = record({ revision: 1 });
      const saved = unwrap({ result: await repo.append({ context, expectedRevision: 0, revision: draft }) });
      draft.kit.business.name = "Caller mutation";
      saved.kit.business.name = "Output mutation";
      expect(unwrap({ result: await repo.read({ context, revision: 1 }) })?.kit.business.name).toBe("Acme");
      expect(unwrap({ result: await repo.readConfirmed({ context }) })).toBeNull();
      unwrap({ result: await repo.append({ context, expectedRevision: 1, revision: record({ revision: 2, status: "confirmed" }) }) });
      const next = record({ revision: 3 }); next.kit.business.name = "New draft";
      unwrap({ result: await repo.append({ context, expectedRevision: 2, revision: next }) });
      const confirmed = unwrap({ result: await repo.readConfirmed({ context }) });
      expect(confirmed).toEqual(record({ revision: 2, status: "confirmed" }));
      confirmed!.kit.business.name = "Read mutation";
      expect(unwrap({ result: await repo.readConfirmed({ context }) })?.kit.business.name).toBe("Acme");
      expect(unwrap({ result: await repo.read({ context }) })).toEqual(next);
      expect(unwrap({ result: await repo.read({ context, revision: 1 }) })).toEqual(record({ revision: 1 }));
      expect(unwrap({ result: await repo.read({ context, revision: 99 }) })).toBeNull();
    });
    it("isolates both owner and workspace even when IDs contain separators", async () => {
      harness = required.create({});
      const scopes = [{ ownerId: "a:b", workspaceId: "c" }, { ownerId: "a", workspaceId: "b:c" }, { ownerId: "a:b", workspaceId: "d" }];
      for (const scope of scopes) {
        const ctx: CallContext = { ...context, scope, principal: { kind: "owner", ownerId: scope.ownerId } };
        expect(unwrap({ result: await harness.repo.read({ context: ctx }) })).toBeNull();
        unwrap({ result: await harness.repo.append({ context: ctx, expectedRevision: 0, revision: record({ revision: 1, context: ctx }) }) });
        expect(unwrap({ result: await harness.repo.read({ context: ctx }) })?.scope).toEqual(scope);
      }
      expect(unwrap({ result: await harness.repo.read({ context }) })).toBeNull();
    });
    it("arbitrates concurrent stale writers and preserves projection on rejection", async () => {
      harness = required.create({});
      const input = { context, expectedRevision: 0, revision: record({ revision: 1 }) };
      const results = await Promise.all([harness.repo.append(input), harness.repo.append(input)]);
      expect(results.filter(result => result.ok)).toHaveLength(1);
      expect(results.find(result => !result.ok)).toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(await harness.repo.append({ context, expectedRevision: 0, revision: record({ revision: 2, status: "confirmed" }) })).toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(unwrap({ result: await harness.repo.read({ context }) })?.revision).toBe(1);
      expect(unwrap({ result: await harness.repo.readConfirmed({ context }) })).toBeNull();
    });
    it("persists the scoped agent as the actor of a confirmed draft", async () => {
      harness = required.create({});
      const caller: CallContext = { ...context, principal: { kind: "agent", agentInstanceId: "fixture", runId: "run" } };
      const { repo } = harness;
      unwrap({ result: await repo.append({ context, expectedRevision: 0, revision: record({ revision: 1 }) }) });
      const revision = record({ revision: 2, status: "confirmed", context: caller });
      unwrap({ result: await repo.append({ context: caller, expectedRevision: 1, revision }) });
      expect(await repo.readConfirmed({ context })).toEqual({ ok: true, value: revision });
    });
    it("rejects forged evidence, invalid versions, changed confirmation and reconfirmation", async () => {
      harness = required.create({}); const { repo } = harness;
      for (const revision of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) expect((await repo.read({ context, revision })).ok).toBe(false);
      const first = record({ revision: 1 });
      expect((await repo.append({ context, expectedRevision: 0, revision: record({ revision: 1, status: "confirmed" }) })).ok).toBe(false);
      for (const principal of [{ kind: "service", serviceId: "extractor" }, { kind: "agent", agentInstanceId: "extractor", runId: "run" }] as const) {
        const untrusted: CallContext = { ...context, principal };
        expect((await repo.append({ context: untrusted, expectedRevision: 0, revision: record({ revision: 1, status: "confirmed", context: untrusted }) })).ok).toBe(false);
      }
      expect((await repo.append({ context, expectedRevision: -1, revision: first })).ok).toBe(false);
      expect((await repo.append({ context, expectedRevision: 0, revision: { ...first, revision: 2 } })).ok).toBe(false);
      expect((await repo.append({ context, expectedRevision: 0, revision: { ...first, scope: { ...context.scope, workspaceId: "other" } } })).ok).toBe(false);
      expect((await repo.append({ context, expectedRevision: 0, revision: { ...first, actor: { kind: "service", serviceId: "extractor" } } })).ok).toBe(false);
      expect((await repo.append({ context, expectedRevision: 0, revision: { ...first, traceId: "forged" } })).ok).toBe(false);
      unwrap({ result: await repo.append({ context, expectedRevision: 0, revision: first }) });
      const changed = record({ revision: 2, status: "confirmed" }); changed.kit.business.name = "Injected fact";
      expect((await repo.append({ context, expectedRevision: 1, revision: changed })).ok).toBe(false);
      unwrap({ result: await repo.append({ context, expectedRevision: 1, revision: record({ revision: 2, status: "confirmed" }) }) });
      expect((await repo.append({ context, expectedRevision: 2, revision: record({ revision: 3, status: "confirmed" }) })).ok).toBe(false);
      expect(unwrap({ result: await repo.read({ context }) })?.revision).toBe(2);
    });
    it("cancels reads and appends without changing state", async () => {
      harness = required.create({}); const options = { signal: AbortSignal.abort() };
      expect(await harness.repo.read({ context }, options)).toMatchObject({ ok: false, error: { code: "cancelled" } });
      expect(await harness.repo.readConfirmed({ context }, options)).toMatchObject({ ok: false, error: { code: "cancelled" } });
      expect(await harness.repo.append({ context, expectedRevision: 0, revision: record({ revision: 1 }) }, options)).toMatchObject({ ok: false, error: { code: "cancelled" } });
      expect(unwrap({ result: await harness.repo.read({ context }) })).toBeNull();
    });
  });
}
