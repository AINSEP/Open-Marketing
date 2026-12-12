import type { ApprovalResponse, ApproverContext, EffectCategory, TeamRole } from "@open-marketing/contracts";
import { describe, expect, it } from "vitest";
import { createMemoryConfirmationExchange } from "../index.js";
import { agentContext, approver, context, spendRequest, timing, unwrap } from "./fixtures.js";

const user = { kind: "jini_user", userId: "team-user" } as const;
const forbidden = { ok: false, error: { code: "forbidden" } };

function teamContext(required: { role: TeamRole; managersApproveSpend?: boolean }): ApproverContext {
  return { member: { scope: context.scope, userId: user.userId, role: required.role }, managersApproveSpend: required.managersApproveSpend };
}

async function present(required: { effect?: EffectCategory } = {}) {
  const time = timing();
  const port = createMemoryConfirmationExchange(time);
  const seed = spendRequest();
  const request = required.effect
    ? { ...seed, envelope: { ...seed.envelope, effects: [required.effect], moneyExposure: null, requiredLimit: null } }
    : seed;
  const card = unwrap({ outcome: await port.present({ context, request }) });
  const { cardId, operationId, argumentsDigest } = card;
  const response: ApprovalResponse = { cardId, operationId, argumentsDigest, choice: "allow" };
  return { time, port, card, response, request };
}

describe("approval answers with workspace roles", () => {
  it("keeps the no-role local-token path and exact card binding", async () => {
    const { port, response, request, card, time } = await present();
    expect(await port.confirm({ context, approver, response: { ...response, operationId: "different" } })).toMatchObject(forbidden);
    expect(await port.confirm({ context, approver, response: { ...response, argumentsDigest: "b".repeat(64) } })).toMatchObject(forbidden);
    expect(await port.confirm({ context, approver, response })).toEqual({ ok: true, value: undefined });
    expect(await port.verify({ context, request: { ...request, approvalId: card.cardId, policyRevision: 0 }, classification: card.classification }))
      .toEqual({ ok: true, value: undefined });
    expect(time.answers).toHaveLength(1);
  });

  it("refuses a Member and leaves the card pending for an Owner", async () => {
    const { port, card, response, time } = await present();
    const answer = { context, approver: user, response };
    expect(await port.confirm({ ...answer, team: teamContext({ role: "Member" }) })).toMatchObject(forbidden);
    expect(unwrap({ outcome: await port.list({ context, query: { limit: 10 } }) }).items).toEqual([card]);
    expect(time.answers).toHaveLength(0);
    expect(await port.confirm({ ...answer, team: teamContext({ role: "Owner" }) })).toEqual({ ok: true, value: undefined });
  });

  it("checks the current role after display", async () => {
    let role: TeamRole = "Owner";
    const currentApproverContext = () => teamContext({ role });
    const atDisplay = currentApproverContext();
    const { port, card, response } = await present();
    expect(unwrap({ outcome: await port.get({ context, cardId: card.cardId }) })).toEqual(card);
    expect(atDisplay.member.role).toBe("Owner");
    role = "Member";
    expect(await port.confirm({ context, approver: user, response, team: currentApproverContext() })).toMatchObject(forbidden);
  });

  it("refuses an agent principal carrying an Owner role", async () => {
    const { port, response, time } = await present();
    expect(await port.confirm({ context: agentContext, approver: user, response, team: teamContext({ role: "Owner" }) })).toMatchObject(forbidden);
    expect(time.answers).toHaveLength(0);
  });

  it.each(["post", "publish", "send", "destructive"] as const)("uses the stored %s effect for a Manager", async effect => {
    const { port, response } = await present({ effect });
    const answer = { context, approver: user, response };
    expect(await port.confirm({ ...answer, team: teamContext({ role: "Manager", managersApproveSpend: false }) })).toMatchObject(forbidden);
    expect(await port.confirm({ ...answer, team: teamContext({ role: "Manager" }) })).toEqual({ ok: true, value: undefined });
  });

  it("keeps expiry binding for an eligible Manager", async () => {
    const { port, response, card, time } = await present();
    time.setNow({ now: card.expiresAt });
    expect(await port.confirm({ context, approver: user, response, team: teamContext({ role: "Manager" }) }))
      .toMatchObject({ ok: false, error: { code: "expired" } });
  });

  it("rejects a role from another workspace or belonging to another user", async () => {
    const { port, response } = await present();
    const team = teamContext({ role: "Owner" });
    const answer = { context, approver: user, response };
    expect(await port.confirm({ ...answer, team: { member: { ...team.member, scope: { ...context.scope, workspaceId: "another" } } } }))
      .toMatchObject(forbidden);
    expect(await port.confirm({ ...answer, team: { member: { ...team.member, userId: "another" } } })).toMatchObject(forbidden);
  });
});
