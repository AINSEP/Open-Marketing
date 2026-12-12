import { z } from "zod";
import { epochSchema, idSchema, scopeSchema } from "../values/index.js";
import type { Scope } from "../values/index.js";

export const teamRoleSchema = z.enum(["Owner", "Manager", "Member"]);
export const teamMemberSchema = z.strictObject({ scope: scopeSchema, userId: idSchema, role: teamRoleSchema });
export const teamInviteSchema = z.strictObject({
  scope: scopeSchema,
  id: idSchema,
  inviterId: idSchema,
  inviteeId: idSchema,
  role: teamRoleSchema,
  expiresAt: epochSchema,
  acceptedAt: epochSchema.optional(),
});

/** Current membership and settings resolved by the trusted answer caller. */
export const approverContextSchema = z.strictObject({
  member: teamMemberSchema,
  managersApproveSpend: z.boolean().optional(),
});

export type TeamRole = z.infer<typeof teamRoleSchema>;
export type TeamMember = z.infer<typeof teamMemberSchema>;
export type TeamInvite = z.infer<typeof teamInviteSchema>;
export type ApproverContext = z.infer<typeof approverContextSchema>;
export type ApprovalCardClass = "spend" | "post" | "send" | "delete" | "write" | "generation";

const managerCardClasses: ReadonlySet<ApprovalCardClass> = new Set(["spend", "post", "send", "delete"]);

/** Shared by Workspaces and Safety. Only the stored operation determines the card class. */
export function mayAnswerCard(required: {
  role: TeamRole;
  scope: Scope;
  cardScope: Scope;
  cardClass: ApprovalCardClass;
  managersApproveSpend?: boolean;
}): boolean {
  const { role, scope, cardScope, cardClass, managersApproveSpend = true } = required;
  if (scope.ownerId !== cardScope.ownerId || scope.workspaceId !== cardScope.workspaceId) return false;
  return role === "Owner" || (role === "Manager" && managersApproveSpend && managerCardClasses.has(cardClass));
}
