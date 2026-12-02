import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import type { AddonSummary, AddonUpload, CallContext } from "@open-marketing/contracts";
import { createMemoryPluginAudit, createMemoryPluginObserver, createMemoryPluginRepo, createPluginService } from "../index.js";
import type { AddonDependencies, AddonPackageAdapter } from "../index.js";
import { context } from "./fixtures/plugin.js";

const addon = { kind: "skill", id: "report-skill", name: "Reporting", description: "Reporting instructions",
  version: "1", revision: "revision-one", enabled: false } satisfies AddonSummary;
const upload: AddonUpload = { kind: "files", files: [{ path: "SKILL.md", base64: "YQ==" }] };
const selected = { kind: addon.kind, id: addon.id };
const invalid = { ok: false, error: { code: "invalid_input", message: "Add-on operation unavailable or denied", retryable: false } } as const;
const conflict = { ok: false, error: { code: "conflict", message: "Add-on operation unavailable or denied", retryable: false } } as const;

function correctScope(required: CallContext) {
  return required.scope.ownerId === context.scope.ownerId && required.scope.workspaceId === context.scope.workspaceId;
}

function setup() {
  const repo = createMemoryPluginRepo({});
  const audit = createMemoryPluginAudit({});
  const observer = createMemoryPluginObserver({});
  const runtime = new Map<string, { revision: string; enabled: boolean }>();
  const instructions = "Only generate the quarterly report from the approved source.";
  let operation = 0;
  const backend: AddonPackageAdapter = {
    async prepare(input) {
      if (!correctScope(input.context) || input.revision !== addon.revision || input.files.get("SKILL.md")?.[0] !== 97) throw new Error("Unsupported skill fixture");
      return { summary: addon, async commit() { runtime.set(addon.id, { revision: input.revision, enabled: false }); } };
    },
    async setEnabled(input) {
      const current = runtime.get(input.addon.id);
      if (!current || current.revision !== input.addon.revision || !correctScope(input.context)) throw new Error("Unknown installation");
      runtime.set(input.addon.id, { ...current, enabled: input.enabled });
    },
    async remove(input) {
      if (!correctScope(input.context) || runtime.get(input.addon.id)?.revision !== input.addon.revision) throw new Error("Unknown installation");
      runtime.delete(input.addon.id);
    },
    async describe(input) {
      const current = runtime.get(input.addon.id);
      if (!current?.enabled || current.revision !== input.addon.revision || !correctScope(input.context)) throw new Error("Skill is not active");
      return { instructions };
    },
  };
  const deps: AddonDependencies = {
    repo, audit, observer, packages: { plugin: backend, "agent-plugin": backend, skill: backend },
    ids: { next: () => "operation-" + ++operation },
    async decodeUpload(input) {
      const file = input.upload.kind === "files" && input.upload.files[0];
      if (!file || file.path !== "SKILL.md" || file.base64 !== "YQ==") return invalid;
      return { ok: true, value: { kind: addon.kind, files: new Map([[file.path, Uint8Array.of(97)]]), revision: addon.revision } };
    },
    async runningJobs(input) {
      if (!correctScope(input.context) || input.kind !== addon.kind || input.id !== addon.id) return invalid;
      return { ok: true, value: 0 };
    },
  };
  return { repo, audit, backend, deps, runtime, instructions, service: createPluginService(deps) };
}

function cursorFor(required: AddonSummary) {
  return required.kind + ":" + createHash("sha256").update(required.id).digest("hex");
}

it("returns every scoped filtered installation once in stable cursor order", async () => {
  const { repo, service } = setup();
  let seed = 1201;
  const skills = Array.from({ length: 14 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return { ...addon, id: "skill-" + seed.toString(36) };
  });
  for (const skill of skills.toReversed()) await repo.save({ context, addon: skill });
  await repo.save({ context, addon: { ...addon, kind: "plugin" } });
  await repo.save({ context: { ...context, scope: { ...context.scope, workspaceId: "other" } }, addon });
  const ordered = skills.toSorted((left, right) => cursorFor(left).localeCompare(cursorFor(right)));
  for (let page = 0; page < 5; page += 1) {
    const start = 3 * page;
    const items = ordered.slice(start, start + 3);
    const input = { context, query: { limit: 3, kind: "skill" as const, ...(page === 0 ? {} : { cursor: cursorFor(ordered[start - 1]) }) } };
    const cursor = start + items.length < ordered.length ? cursorFor(items[items.length - 1]) : null;
    expect(await service.list(input)).toEqual({ ok: true, value: { items, cursor } });
  }
});

it("rejects a cursor from another workspace instead of restarting the page", async () => {
  const { repo, service } = setup();
  await repo.save({ context, addon });
  const other = { ...context, scope: { ...context.scope, workspaceId: "other" } };
  const foreign = { ...addon, id: "foreign-skill" };
  await repo.save({ context: other, addon: foreign });
  expect(await service.list({ context, query: { limit: 1, cursor: cursorFor(foreign) } })).toEqual(invalid);
});

it("does not publish uploaded skill bytes under a conflicting requested kind", async () => {
  const { repo, runtime, service } = setup();
  expect(await service.install({ context, request: { kind: "plugin", upload } })).toEqual(invalid);
  expect(await repo.list({ context })).toEqual([]);
  expect(runtime.get(addon.id)).toBeUndefined();
});

it("discards instructions when their installation is disabled during the read", async () => {
  const f = setup();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const skill: AddonPackageAdapter = { ...f.backend, async describe(input) {
    const read = await f.backend.describe(input);
    entered.resolve();
    await resume.promise;
    return read;
  } };
  const service = createPluginService({ ...f.deps, packages: { ...f.deps.packages, skill } });
  const enabled = { ...addon, enabled: true };
  expect(await service.install({ context, request: { upload } })).toEqual({ ok: true, value: addon });
  expect(await service.setEnabled({ context, request: { ...selected, enabled: true } })).toEqual({ ok: true, value: enabled });
  const request = { context, ...selected, revision: addon.revision };
  const pending = service.describe(request);
  await entered.promise;
  expect(await service.setEnabled({ context, request: { ...selected, enabled: false } })).toEqual({ ok: true, value: addon });
  expect(f.runtime.get(addon.id)).toEqual({ revision: addon.revision, enabled: false });
  resume.resolve();
  expect(await pending).toEqual(conflict);
});

it("reports reconciliation if removal commits but the completion audit times out", async () => {
  const f = setup();
  const service = createPluginService({ ...f.deps, audit: { record(input, options) {
    if (input.operation === "uninstall.completed") {
      return Promise.resolve({ ok: false, error: { code: "unavailable", message: "Audit timed out", retryable: true } });
    }
    return f.audit.record(input, options);
  } } });
  expect(await service.install({ context, request: { upload } })).toEqual({ ok: true, value: addon });
  const input = { context, request: selected };
  expect(await service.uninstall(input)).toEqual({
    ok: false, error: { code: "unavailable", message: "Add-on outcome uncertain; reconcile installation and runtime state before retrying", retryable: false },
  });
  expect(await f.repo.list({ context })).toEqual([]);
  expect(f.runtime.get(addon.id)).toBeUndefined();
  expect(await service.uninstall(input)).toEqual({ ok: true, value: { ...selected, removed: true } });
});

it("returns the installed instructions for the enabled revision", async () => {
  const { service, instructions, runtime } = setup();
  expect(await service.install({ context, request: { upload } })).toEqual({ ok: true, value: addon });
  expect(await service.setEnabled({ context, request: { ...selected, enabled: true } })).toEqual({
    ok: true, value: { ...addon, enabled: true },
  });
  expect(runtime.get(addon.id)).toEqual({ revision: addon.revision, enabled: true });
  expect(await service.describe({ context, ...selected, revision: addon.revision })).toEqual({
    ok: true, value: { instructions },
  });
});
