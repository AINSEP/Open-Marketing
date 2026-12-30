export { createWorkspaceService } from "./src/service.js";
export type { SessionReference, AccountBinding, VerifiedIdentity, WorkspaceService } from "./src/types.js";
export type { WorkspaceRepoPort, IdentityPort, AccountBindingLookupPort, AccountBindingListPort } from "./src/ports.js";
export { createMemoryIdentity, createMemoryWorkspaceObserver } from "./src/memory.js";
export type { Outcome, CallContext, CallOptions, ClockPort, IdPort, Scope, ConfirmationCard, HaltStopRequest, HaltStopPermit, GenerationAllowanceSettings, GenerationCostQuote, GenerationApprovalRequirement, MeasurementGrant } from "@open-marketing/contracts";

export type { WorkspaceSqlDatabase, WorkspaceSqlSession } from "./src/sql.js";
export type { WorkspaceRecord, WorkspaceConnectionRecord, WorkspaceRepository } from "./src/store.js";
export type { MemorySession, MemoryIdentity } from "./src/memory.js";

export { createWorkspaceRecord } from "./src/store.js";
export { createMemoryWorkspaceRepo } from "./src/adapters/memory-store.js";
export { createSqlWorkspaceRepo, rememberWorkspaceConnection } from "./src/adapters/sql-store.js";

export { createSqlWorkspaceListing, createMemoryWorkspaceListing } from "./src/list.js";
export type { WorkspaceListing } from "./src/list.js";

export { createMemoryTeam } from "./src/team-memory.js";
export { mayAnswerCard } from "./src/team-rules.js";
export type { TeamPort } from "./src/team-ports.js";
export type { TeamActor, TeamInviteRequest } from "./src/team-types.js";

export { appendSwipeEntry, findSwipeEntries, swipeAddInput, swipeEntries, swipeEntryLimit, swipeRemoveInput, swipeSearchInput } from "./src/swipe-library.js";
export type { SwipeAddInput, SwipeEntry, SwipeSearchInput } from "./src/swipe-library.js";
