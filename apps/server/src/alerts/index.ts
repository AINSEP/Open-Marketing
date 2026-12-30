/** Server-local alerts public API; construction and imports perform no I/O. */
export { alertCandidates, accountLocalDay, dailyPacingEvidence, lifetimePacingEvidence } from './rules.js';
export { budgetPausePayloadSchema, budgetPauseJob, readPauseOnBudget, writePauseOnBudget, readPauseSent, writePauseSent } from './budget-pause-job.js';
export type { BudgetPausePayload } from './budget-pause-job.js';
export { runBudgetPause } from './budget-pause.js';
export type { BudgetPausePorts, CampaignPacingReading } from './budget-pause.js';
export type { AlertEvidence, AlertCandidate, PacingEvidence } from './rules.js';
export { listAlerts, appendAlerts, acknowledgeAlert, redactAlert, alertQuerySchema } from './store.js';
export type { AlertNotice } from './store.js';
export { alertCandidateSchema } from './rules.js';
export { ALERT_EVALUATION_INTERVAL_MS, alertEvaluationPayloadSchema, alertEvaluationJob, enqueueAlertEvaluation, evaluateAlerts } from './jobs.js';
export { weeklyReportPayloadSchema, weeklyReportSlot, weeklyReportDays, weeklyReportJob, enqueueWeeklyReport, generateWeeklyReport } from './jobs.js';
export { ALERT_EMAIL_DEFINITION_DIGEST, alertEmailPayloadSchema, alertEmailJob, dispatchAlertEmail, enqueueAlertEmail, reserveAlertEmail } from './email.js';
export type { AlertEmailDependencies, AlertMailPort } from './email.js';
export { getMailProviderSettings, putMailProviderSettings, resolveAlertSender } from './provider-settings.js';
export type { ProviderReaders } from './provider-settings.js';
