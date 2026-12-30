/** Lead inbox lifecycle and storage. Construction is inert; all I/O is injected. */
export { leadStageSchema, leadSourceSchema, leadAttributionSchema, leadSchema, leadStageResultSchema, leadStageEventSchema } from "./src/schemas.js";
export type { Lead, LeadStage, LeadSource, LeadAttribution, LeadStageResult, LeadStageEvent, LeadCohortInput, LeadCohortCounts } from "./src/schemas.js";
export type { LeadsRepoPort, LeadsService } from "./src/ports.js";
export { createLeadsService } from "./src/service.js";
export { createMemoryLeadsRepo } from "./src/memory.js";
export { createSqlLeadsRepo, hasLeadForSubjects } from "./src/sql.js";
export { stageSchema, getSchema, listSchema, historySchema, cohortSchema, leadCohortCountsSchema } from "./src/schemas.js";
export { renameSchema } from "./src/schemas.js";
export { changeTagSchema, undoTagSchema, leadTagSchema, inboxPageSchema } from "./src/schemas.js";
export { matchesCampaign } from "./src/lead-filters.js";
