import { describe, expect, it } from "vitest";
import { fixture, invocation } from "./fixtures.js";
import type { HubspotCommand } from "../src/index.js";

async function run(required: { command: HubspotCommand; f?: ReturnType<typeof fixture> }) {
  const f = required.f ?? fixture();
  return { f, result: await f.adapter.invoke(invocation({ command: required.command })) };
}
describe("reads", () => {
  it("lists contacts with a cursor and bearer auth", async () => {
    const { f, result } = await run({ command: { kind: "contacts_list", limit: 1 } });
    expect(result.ok && result.value.records.map(r => r.properties.email)).toEqual(["ada@example.test"]);
    expect(result.ok && result.value.nextCursor).toBe("100");
    expect(f.fake.state.calls[0]).toMatchObject({ method: "GET", authorized: true });
    expect(f.gated[0]!.effect.effects).toEqual(["read"]);
    expect(f.gated[0]!.approval).toBe("none");
  });
  it("searches contacts and lists deals", async () => {
    const search = await run({ command: { kind: "contacts_search", query: "hopper", limit: 10 } });
    expect(search.result.ok && search.result.value.records).toHaveLength(1);
    const deals = await run({ command: { kind: "deals_list", limit: 10 } });
    expect(deals.result.ok && deals.result.value.records[0]!.properties.dealname).toBe("Fixture renewal");
  });
});
describe("writes", () => {
  it("creates, updates and logs a note without a card", async () => {
    const f = fixture();
    const created = await run({ f, command: { kind: "contact_create", properties: { email: "new@example.test", firstname: "New" } } });
    const id = created.result.ok ? created.result.value.records[0]!.id : "";
    expect(f.fake.state.contacts.get(id)?.properties.email).toBe("new@example.test");
    await run({ f, command: { kind: "contact_update", contactId: id, properties: { hs_lead_status: "QUALIFIED" } } });
    expect(f.fake.state.contacts.get(id)?.properties.hs_lead_status).toBe("QUALIFIED");
    await run({ f, command: { kind: "deal_update", dealId: "102", properties: { dealstage: "closedwon" } } });
    expect(f.fake.state.deals.get("102")?.properties.dealstage).toBe("closedwon");
    const note = await run({ f, command: { kind: "note_log", body: "Called back", contactId: id, dealId: "102" } });
    expect(note.result.ok).toBe(true);
    expect(f.fake.state.notes[0]!.associations).toEqual([
      { to: { id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] },
      { to: { id: "102" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 214 }] }]);
    expect(f.fake.state.notes[0]!.properties.hs_timestamp).toBe(new Date(1791849600000).toISOString());
    expect(f.gated.map(g => g.approval)).toEqual(["none", "none", "none", "none"]);
    expect(f.gated.every(g => g.effect.effects[0] === "write")).toBe(true);
  });
  it("maps a duplicate create to conflict", async () => {
    const { result } = await run({ command: { kind: "contact_create", properties: { email: "ada@example.test" } } });
    expect(result).toMatchObject({ ok: false, error: { code: "conflict" } });
  });
});
describe("bulk writes and deletes", () => {
  it("require the exact card and run only after the gateway allows", async () => {
    const f = fixture();
    const bulk: HubspotCommand = { kind: "contacts_bulk_upsert", contacts: [{ email: "ada@example.test", properties: { hs_lead_status: "CUSTOMER" } }, { email: "zed@example.test" }] };
    const upsert = await run({ f, command: bulk });
    expect(upsert.result.ok && upsert.result.value.records).toHaveLength(2);
    expect(f.fake.state.contacts.get("100")?.properties.hs_lead_status).toBe("CUSTOMER");
    const removed = await run({ f, command: { kind: "contact_delete", contactId: "101" } });
    expect(removed.result.ok).toBe(true);
    expect(f.fake.state.contacts.has("101")).toBe(false);
    expect(f.gated.map(g => g.approval)).toEqual(["card", "card"]);
    expect(f.gated[1]!.effect.effects).toEqual(["destructive"]);
  });
  it("makes zero vendor calls when the gateway denies the card", async () => {
    const f = fixture();
    f.state.allow = false;
    const { result } = await run({ f, command: { kind: "contact_delete", contactId: "100" } });
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(f.fake.state.calls).toHaveLength(0);
    expect(f.fake.state.contacts.has("100")).toBe(true);
  });
});
describe("boundary", () => {
  it("rejects bad input before any I/O", async () => {
    for (const command of [{ kind: "contact_delete", contactId: "../x" }, { kind: "note_log", body: "x" }, { kind: "contact_update", contactId: "1", properties: {} },
      { kind: "contacts_bulk_upsert", contacts: [] }, { kind: "raw", path: "/x" }]) {
      const f = fixture();
      const result = await f.adapter.invoke(invocation({ command: command as unknown as HubspotCommand }));
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(f.gated).toHaveLength(0);
      expect(f.fake.state.calls).toHaveLength(0);
    }
  });
  it("maps a wrong token to unauthenticated and never echoes it", async () => {
    const f = fixture({ token: "wrong-token" });
    const { result } = await run({ f, command: { kind: "contacts_list", limit: 1 } });
    expect(result).toMatchObject({ ok: false, error: { code: "unauthenticated" } });
    expect(JSON.stringify(f.observations)).not.toContain("wrong-token");
  });
  it("refuses a foreign scope", async () => {
    const f = fixture();
    const input = invocation({ command: { kind: "contacts_list", limit: 1 } });
    const result = await f.adapter.invoke({ ...input, context: { ...input.context, scope: { ownerId: "other", workspaceId: "workspace" } } });
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
});
