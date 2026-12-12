import type { TeamRole } from "@open-marketing/contracts";

export { mayAnswerCard } from "@open-marketing/contracts";

export function mayManageTeam(required: { role?: TeamRole }): boolean {
  return required.role === "Owner";
}

export function inviteExpired(required: { expiresAt: number; now: number }): boolean {
  return required.expiresAt <= required.now;
}

export function wouldLoseLastOwner(required: { currentRole: TeamRole; nextRole?: TeamRole; ownerCount: number }): boolean {
  return required.currentRole === "Owner" && required.nextRole !== "Owner" && required.ownerCount <= 1;
}
