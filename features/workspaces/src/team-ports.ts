import type { ApproverContext, Outcome, Scope, TeamInvite, TeamMember, TeamRole } from "@open-marketing/contracts";
import type { TeamActor, TeamInviteRequest } from "./team-types.js";

/** One workspace's membership and invites. Checks and writes form one atomic operation.
 * Callers supply authenticated user IDs and resolve a fresh approver context for each answer.
 */
export interface TeamPort {
  getApproverContext(required: { scope: Scope; userId: string }): Promise<Outcome<ApproverContext | null>>;
  invite(required: TeamInviteRequest): Promise<Outcome<TeamInvite>>;
  acceptInvite(required: { scope: Scope; inviteId: string; userId: string }): Promise<Outcome<TeamMember>>;
  changeRole(required: TeamActor & { userId: string; role: TeamRole }): Promise<Outcome<void>>;
  removeMember(required: TeamActor & { userId: string }): Promise<Outcome<void>>;
  setManagersApproveSpend(required: TeamActor & { enabled: boolean }): Promise<Outcome<void>>;
}
