import { parseBoundary, teamInviteSchema, teamMemberSchema, teamRoleSchema } from "@open-marketing/contracts";
import type { ClockPort, Outcome, Scope, TeamInvite, TeamRole } from "@open-marketing/contracts";
import { failure, sameScope } from "./rules.js";
import { inviteExpired, mayManageTeam, wouldLoseLastOwner } from "./team-rules.js";
import type { TeamPort } from "./team-ports.js";
import type { TeamActor } from "./team-types.js";

const inviteRequestSchema = teamInviteSchema.omit({ acceptedAt: true });

/** In-memory implementation of the same atomic commands a durable adapter would implement. */
export function createMemoryTeam(required: { scope: Scope; ownerUserId: string; clock: ClockPort }): TeamPort {
  const owner = teamMemberSchema.parse({ scope: required.scope, userId: required.ownerUserId, role: "Owner" });
  const scope = owner.scope;
  const roles = new Map<string, TeamRole>([[owner.userId, owner.role]]);
  const invites = new Map<string, TeamInvite>();
  let managersApproveSpend = true;

  function inScope(input: { scope: Scope }): boolean {
    return sameScope({ left: scope, right: input.scope });
  }

  function canManage(input: TeamActor): boolean {
    return inScope(input) && mayManageTeam({ role: roles.get(input.actorId) });
  }

  function updateMember(input: TeamActor & { userId: string; role?: TeamRole }): Outcome<void> {
    if (!canManage(input)) return failure({ code: "forbidden", message: "Team changes require an Owner in this workspace" });
    const currentRole = roles.get(input.userId);
    if (!currentRole) return failure({ code: "forbidden", message: "User is outside this team" });
    const ownerCount = [...roles.values()].filter(role => role === "Owner").length;
    if (wouldLoseLastOwner({ currentRole, nextRole: input.role, ownerCount })) {
      return failure({ code: "conflict", message: "The workspace must keep an Owner" });
    }
    if (input.role === undefined) roles.delete(input.userId);
    else roles.set(input.userId, input.role);
    return { ok: true, value: undefined };
  }

  function hasPendingInvite(input: { inviteeId: string; now: number }): boolean {
    return [...invites.values()].some(invite => invite.inviteeId === input.inviteeId
      && invite.acceptedAt === undefined && !inviteExpired({ expiresAt: invite.expiresAt, now: input.now }));
  }

  return {
    async getApproverContext(input) {
      if (!inScope(input)) return failure({ code: "forbidden", message: "Team belongs to another workspace" });
      const role = roles.get(input.userId);
      const member = role ? { userId: input.userId, scope: { ...scope }, role } : null;
      return { ok: true, value: member && { member, managersApproveSpend } };
    },
    async invite(input) {
      const parsed = parseBoundary({ schema: inviteRequestSchema, input });
      if (!parsed.ok) return parsed;
      const invite = parsed.value;
      if (!canManage({ scope: invite.scope, actorId: invite.inviterId })) {
        return failure({ code: "forbidden", message: "Inviting requires an Owner in this workspace" });
      }
      const now = required.clock.now({});
      if (inviteExpired({ expiresAt: invite.expiresAt, now })) return failure({ code: "expired", message: "Team invite expired" });
      if (roles.has(invite.inviteeId) || invites.has(invite.id) || hasPendingInvite({ inviteeId: invite.inviteeId, now })) {
        return failure({ code: "conflict", message: "A membership or invite already exists" });
      }
      invites.set(invite.id, invite);
      return { ok: true, value: structuredClone(invite) };
    },
    async acceptInvite(input) {
      if (!inScope(input)) return failure({ code: "forbidden", message: "Team belongs to another workspace" });
      const invite = invites.get(input.inviteId);
      if (!invite || invite.inviteeId !== input.userId) return failure({ code: "forbidden", message: "Invite is unavailable to this user" });
      const now = required.clock.now({});
      if (inviteExpired({ expiresAt: invite.expiresAt, now })) return failure({ code: "expired", message: "Team invite expired" });
      if (invite.acceptedAt !== undefined || roles.has(input.userId)) return failure({ code: "conflict", message: "Invite or membership already accepted" });
      if (!mayManageTeam({ role: roles.get(invite.inviterId) })) return failure({ code: "forbidden", message: "Inviter is no longer an Owner" });
      const member = { scope: { ...scope }, userId: invite.inviteeId, role: invite.role };
      roles.set(member.userId, member.role);
      invite.acceptedAt = now;
      return { ok: true, value: member };
    },
    async changeRole(input) {
      const parsed = parseBoundary({ schema: teamRoleSchema, input: input.role });
      if (!parsed.ok) return parsed;
      return updateMember({ ...input, role: parsed.value });
    },
    async removeMember(input) {
      return updateMember({ scope: input.scope, actorId: input.actorId, userId: input.userId });
    },
    async setManagersApproveSpend(input) {
      if (!canManage(input)) return failure({ code: "forbidden", message: "Approval settings require an Owner in this workspace" });
      managersApproveSpend = input.enabled;
      return { ok: true, value: undefined };
    },
  };
}
