import { describe, expect, it } from "vitest";
import { approverContextSchema, principalSchema } from "@open-marketing/contracts";
import { mayAnswerCard } from "../index.js";

const scope = { ownerId: "account", workspaceId: "workspace" };
const cards = ["spend", "post", "send", "delete"] as const;

describe("team card authority", () => {
  it.each(cards)("applies the Owner, Manager and Member matrix to %s", cardClass => {
    const card = { scope, cardScope: scope, cardClass };
    expect(mayAnswerCard({ ...card, role: "Owner", managersApproveSpend: false })).toBe(true);
    expect(mayAnswerCard({ ...card, role: "Manager" })).toBe(true);
    expect(mayAnswerCard({ ...card, role: "Manager", managersApproveSpend: false })).toBe(false);
    expect(mayAnswerCard({ ...card, role: "Member" })).toBe(false);
  });

  it("keeps other card classes Owner-only and denies cross-workspace claims", () => {
    const card = { scope, cardScope: scope, cardClass: "write" } as const;
    expect(mayAnswerCard({ ...card, role: "Owner" })).toBe(true);
    expect(mayAnswerCard({ ...card, role: "Manager" })).toBe(false);
    expect(mayAnswerCard({ ...card, role: "Owner", cardScope: { ...scope, workspaceId: "other" } })).toBe(false);
  });

  it("parses roles on the membership wrapper without extending principals", () => {
    const member = { scope, userId: "user", role: "Manager" };
    expect(approverContextSchema.parse({ member })).toEqual({ member });
    expect(principalSchema.safeParse({ kind: "owner", ownerId: scope.ownerId, role: "Owner" }).success).toBe(false);
    expect(principalSchema.safeParse({ kind: "member", userId: member.userId }).success).toBe(false);
  });
});
