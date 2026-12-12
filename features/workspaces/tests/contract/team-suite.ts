import type { ClockPort } from "@open-marketing/contracts";
import { describe, expect, it } from "vitest";
import type { TeamPort } from "../../index.js";
import { unwrap } from "../fixtures.js";

const scope = { ownerId: "account", workspaceId: "workspace" };
const outside = { ...scope, workspaceId: "other-workspace" };
const ownerUserId = "owner-user";
const inviterId = ownerUserId;
const invite = { scope, id: "invite", inviterId, inviteeId: "manager-user", role: "Manager", expiresAt: 200 } as const;

export function teamPortSuite(required: { create(input: { scope: typeof scope; ownerUserId: string; clock: ClockPort }): TeamPort }) {
  describe("TeamPort contract", () => {
    function setup() {
      let now = 100;
      const team = required.create({ scope, ownerUserId, clock: { now: () => now } });
      return { team, advanceTo(input: { now: number }) { now = input.now; } };
    }

    it("seeds the Owner and returns the current membership and workspace setting", async () => {
      const { team } = setup();
      expect(await team.getApproverContext({ scope, userId: ownerUserId })).toEqual({
        ok: true, value: { member: { scope, userId: ownerUserId, role: "Owner" }, managersApproveSpend: true },
      });
      unwrap({ result: await team.invite(invite) });
      unwrap({ result: await team.acceptInvite({ scope, inviteId: invite.id, userId: invite.inviteeId }) });
      expect(await team.setManagersApproveSpend({ scope, actorId: invite.inviteeId, enabled: false })).toMatchObject({
        ok: false, error: { code: "forbidden" },
      });
      unwrap({ result: await team.setManagersApproveSpend({ scope, actorId: ownerUserId, enabled: false }) });
      expect(await team.getApproverContext({ scope, userId: invite.inviteeId })).toEqual({
        ok: true, value: { member: { scope, userId: invite.inviteeId, role: "Manager" }, managersApproveSpend: false },
      });
    });

    it("denies workspace drift and binds acceptance to the invited user", async () => {
      const { team } = setup();
      const forbidden = { ok: false, error: { code: "forbidden" } };
      expect(await team.invite({ ...invite, scope: outside })).toMatchObject(forbidden);
      unwrap({ result: await team.invite(invite) });
      expect(await team.acceptInvite({ scope: outside, inviteId: invite.id, userId: invite.inviteeId })).toMatchObject(forbidden);
      expect(await team.acceptInvite({ scope, inviteId: invite.id, userId: "another-user" })).toMatchObject(forbidden);
      expect(await team.getApproverContext({ scope: outside, userId: ownerUserId })).toMatchObject(forbidden);
      expect(await team.getApproverContext({ scope, userId: invite.inviteeId })).toEqual({ ok: true, value: null });
      expect(await team.acceptInvite({ scope, inviteId: invite.id, userId: invite.inviteeId })).toMatchObject({ ok: true });
    });
  });
}
