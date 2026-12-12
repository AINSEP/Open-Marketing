import type { Scope, TeamInvite } from "@open-marketing/contracts";

/** IDs are resolved from trusted authentication by the caller. */
export type TeamActor = { scope: Scope; actorId: string };
export type TeamInviteRequest = Omit<TeamInvite, "acceptedAt">;
