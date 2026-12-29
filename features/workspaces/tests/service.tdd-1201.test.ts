import { expect, it } from "vitest";
import { createMemoryIdentity, createMemoryWorkspaceRepo, createWorkspaceService } from "../index.js";
import type { IdentityPort } from "../index.js";
import { binding as seed, connections, createIds, ownerScope, secondScope, sessions, unwrap, workspaces } from "./fixtures.js";

const resolveInput = { session: { sessionId: "session-a" }, workspaceId: ownerScope.workspaceId };
const binding = { ...seed, pluginId: "fixture-plugin" };

function setup(required: { identity?: IdentityPort } = {}) {
  const repo = createMemoryWorkspaceRepo({ workspaces, connections });
  const identity = required.identity ?? createMemoryIdentity({ sessions });
  const time = { now: 100 };
  const service = createWorkspaceService({ repo, identity, clock: { now: () => time.now }, ids: createIds({}) });
  return { repo, service, time };
}

it("requires a new context at expiry and lets that context bind", async () => {
  const { service, repo, time } = setup();
  const expired = unwrap({ result: await service.resolveContext(resolveInput) });
  time.now += 300_000;
  expect(await service.bindAccount({ context: expired, binding })).toEqual({
    ok: false, error: { code: "expired", message: "Resolve workspace context again", retryable: false },
  });
  expect(await repo.find({ context: expired, externalAccountId: binding.externalAccountId })).toEqual({ ok: true, value: null });
  const fresh = unwrap({ result: await service.resolveContext(resolveInput) });
  expect(await service.bindAccount({ context: fresh, binding })).toEqual({ ok: true, value: binding });
});

it("binds only within the resolved workspace when the owner has two workspaces", async () => {
  const { service, repo } = setup();
  const context = unwrap({ result: await service.resolveContext(resolveInput) });
  const foreign = { ...binding, scope: secondScope, connectionId: "connection-second" };
  expect(await service.bindAccount({ context, binding: foreign })).toEqual({
    ok: false, error: { code: "forbidden", message: "Account binding scope mismatch", retryable: false },
  });
  expect(await service.bindAccount({ context, binding })).toEqual({ ok: true, value: binding });
  const otherContext = unwrap({ result: await service.resolveContext({ ...resolveInput, workspaceId: secondScope.workspaceId }) });
  expect(await repo.find({ context: otherContext, externalAccountId: foreign.externalAccountId })).toEqual({ ok: true, value: null });
});

it("binds the validated account when caller input changes during verification", async () => {
  const identity = createMemoryIdentity({ sessions });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let holdVerification = false;
  const { service, repo } = setup({ identity: { async verify(input, options) {
    if (holdVerification) {
      entered.resolve();
      await resume.promise;
    }
    return identity.verify(input, options);
  } } });
  const context = unwrap({ result: await service.resolveContext(resolveInput) });
  const requested = { ...binding };
  holdVerification = true;
  const pending = service.bindAccount({ context, binding: requested });
  await entered.promise;
  requested.externalAccountId = "different-vendor-account";
  resume.resolve();
  expect(await pending).toEqual({ ok: true, value: binding });
  expect(await repo.find({ context, externalAccountId: requested.externalAccountId })).toEqual({ ok: true, value: null });
});

it("reports invalid injected trace IDs as unavailable and recovers on another resolution", async () => {
  const repo = createMemoryWorkspaceRepo({ workspaces, connections });
  const identity = createMemoryIdentity({ sessions });
  const ids = createIds({});
  let corrupt = true;
  const service = createWorkspaceService({ repo, identity, clock: { now: () => 100 }, ids: { next: () => corrupt ? "" : ids.next({}) } });
  expect(await service.resolveContext(resolveInput)).toEqual({
    ok: false, error: { code: "unavailable", message: "Workspace trace IDs invalid", retryable: true },
  });
  corrupt = false;
  expect(await service.resolveContext(resolveInput)).toEqual({
    ok: true, value: {
      scope: ownerScope, principal: { kind: "owner", ownerId: ownerScope.ownerId },
      correlationId: "00000000-0000-4000-8000-000000000001", traceId: "00000000-0000-4000-8000-000000000002",
    },
  });
});

it("keeps the binding uncommitted when the clock throws and accepts a retry", async () => {
  const repo = createMemoryWorkspaceRepo({ workspaces, connections });
  const identity = createMemoryIdentity({ sessions });
  let clockOffline = false;
  const service = createWorkspaceService({ repo, identity, ids: createIds({}), clock: { now() {
    if (clockOffline) throw new Error("private clock diagnostics");
    return 100;
  } } });
  const context = unwrap({ result: await service.resolveContext(resolveInput) });
  clockOffline = true;
  expect(await service.bindAccount({ context, binding })).toEqual({
    ok: false, error: { code: "unavailable", message: "Workspace clock unavailable", retryable: true, cause: "Error" },
  });
  expect(await repo.find({ context, externalAccountId: binding.externalAccountId })).toEqual({ ok: true, value: null });
  clockOffline = false;
  expect(await service.bindAccount({ context, binding })).toEqual({ ok: true, value: binding });
});

it("rejects a substituted session even when it belongs to the same owner", async () => {
  const original = createMemoryIdentity({ sessions });
  const alternate = createMemoryIdentity({ sessions: [{ ownerId: ownerScope.ownerId, sessionId: "another-session" }] });
  let substituted = false;
  const { service, repo } = setup({ identity: { verify(input, options) {
    return substituted && input.session.sessionId === resolveInput.session.sessionId
      ? alternate.verify({ session: { sessionId: "another-session" } }, options)
      : original.verify(input, options);
  } } });
  const context = unwrap({ result: await service.resolveContext(resolveInput) });
  substituted = true;
  expect(await service.bindAccount({ context, binding })).toEqual({
    ok: false, error: { code: "unauthenticated", message: "Identity changed since resolution", retryable: false },
  });
  expect(await repo.find({ context, externalAccountId: binding.externalAccountId })).toEqual({ ok: true, value: null });
});
