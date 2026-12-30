import { expect, it } from "vitest";
import { agentContext, capSettings, context, createHarness, NOW, spendRequest, unwrap } from "../fixtures.js";

it("loads pre-mandate JSON and commits cut and cap changes with their SQL journal", async () => {
 const fixture = createHarness({ backend: "sql" });
 try {
  const { repo, sqlite } = fixture;
  const db = sqlite!.db;
  const seeded = unwrap({ outcome: await repo.halt({ context, adAccountId: "legacy-account" }) });
  const { payload } = db.prepare("SELECT payload FROM safety_state").get() as { payload: string };
  const { cutMandates: _mandates, adSpendCap: _cap, ...legacy } = JSON.parse(payload);
  db.prepare("UPDATE safety_state SET payload = ?").run(JSON.stringify(legacy));
  expect(await repo.listCutMandates({ context })).toEqual({ ok: true, value: [] });
  expect(await repo.getAdSpendCap({ context })).toEqual({ ok: true, value: null });

  const target = { connectionId: "connection", accountId: "account" };
  unwrap({ outcome: await repo.setCutMandate({ context, ...target, granted: true }) });
  unwrap({ outcome: await repo.useCutMandate({ context: agentContext, ...target, operationId: "lower-campaign-budget" }) });
  unwrap({ outcome: await repo.setCutMandate({ context, ...target, granted: false }) });
  unwrap({ outcome: await repo.setAdSpendCap({ context, settings: capSettings({ daily: 300, monthly: 600 }) }) });
  expect(db.prepare("SELECT kind, operation_id FROM safety_journal ORDER BY sequence").all()).toEqual([
   { kind: "account_halted", operation_id: seeded.haltId },
   { kind: "cut_mandate_granted", operation_id: "fixture-2" },
   { kind: "mandate_cut", operation_id: "lower-campaign-budget" },
   { kind: "cut_mandate_revoked", operation_id: "fixture-3" },
   { kind: "ad_spend_cap_changed", operation_id: "ad-spend-cap:1" },
  ]);
  const before = db.prepare("SELECT * FROM safety_state").all();
  const journal = db.prepare("SELECT * FROM safety_journal").all();
  expect(await repo.listCutMandates({ context })).toEqual({ ok: true, value: [] });
  expect(await repo.getAdSpendCap({ context })).toMatchObject({ ok: true, value: { revision: 1, usedToday: { minorUnits: 0 } } });
  unwrap({ outcome: await repo.assessAdSpend({ context, exposure: spendRequest({ now: NOW }).envelope.moneyExposure! }) });
  expect(db.prepare("SELECT * FROM safety_state").all()).toEqual(before);
  expect(db.prepare("SELECT * FROM safety_journal").all()).toEqual(journal);
 } finally { fixture.close(); }
});
