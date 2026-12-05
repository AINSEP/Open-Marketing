import { expect, it } from "vitest";
import type { PostingAccountsPort } from "../index.js";
import type { CallContext, PostingAccount } from "@open-marketing/contracts";

export function memoryPostingAccounts(): PostingAccountsPort {
  const values = new Map<string, PostingAccount>();
  const key = ({ context, origin }: { context: CallContext; origin: string }) => JSON.stringify([context.scope.ownerId, context.scope.workspaceId, origin]);
  return {
    async get(input) { return { ok: true, value: values.get(key(input)) ?? null }; },
    async saveFirst(input) {
      if (input.context.principal.kind !== "owner") return { ok: false, error: { code: "forbidden", message: "Owner confirmation required", retryable: false } };
      const site = key(input);
      if (!values.has(site)) values.set(site, input.account);
      return { ok: true, value: undefined };
    },
  };
}

export function postingAccountSuite({ name, create }: { name: string; create(): PostingAccountsPort }) {
  it(`${name} preserves the first owner-confirmed account per site`, async () => {
    const store = create();
    const context: CallContext = { scope: { ownerId: "owner", workspaceId: "workspace" }, principal: { kind: "owner", ownerId: "owner" }, correlationId: "c", traceId: "t" };
    const site = { context, origin: "https://social.example" };
    const other = { context, origin: "https://other.example" };
    const account = { handle: "alice", label: "Alice" };
    const different = { handle: "bob", label: "Bob" };
    const agent: CallContext = { ...context, runId: "run", principal: { kind: "agent", agentInstanceId: "instance", runId: "run" } };
    expect(await store.get(site)).toEqual({ ok: true, value: null });
    expect(await store.saveFirst({ ...site, context: agent, account: different })).toMatchObject({ ok: false });
    await store.saveFirst({ ...site, account });
    await Promise.all([store.saveFirst({ ...site, account: different }), store.saveFirst({ ...other, account: different })]);
    expect(await store.get(site)).toEqual({ ok: true, value: account });
    expect(await store.get(other)).toEqual({ ok: true, value: different });
    expect(await store.get({ ...site, context: { ...context, scope: { ...context.scope, workspaceId: "other" } } })).toEqual({ ok: true, value: null });
  });
}
