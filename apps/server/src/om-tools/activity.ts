import { budgetAlertSettingsSchema, budgetAlertSwitchSchema, idSchema, pageQuerySchema } from '@open-marketing/contracts';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';
import { z } from 'zod';
import { alertQuerySchema } from '../alerts/index.js';
import { routes } from '../cli/http.js';
import { auditTitle } from '../audit-title.js';

export function auditDefinitions({ services }: { services: Pick<OmFeatureServices, 'audit'> }) {
    if (!services.audit) return [];
    return [
        { ...serviceDefinition({ name: 'om_audit_list', capability: `Read the workspace audit trail for recorded activity.
Use when: You need to inspect recorded changes or trace events from a particular operation.
Don't use when: You need the current state of a background job — use om_jobs_get instead.
Arguments: Omit operationId to browse all audit entries. Reuse the returned cursor for the next page.
Returns: A page of redacted entries with plain titles in items. Use cursor to continue the audit lookup.
Side effects: None; read-only.
Fails when: The page or cursor is invalid (invalid_input) or the audit store cannot return the page (unavailable)`, policy: 'read', schema: pageQuerySchema.extend({ operationId: idSchema.optional().describe('Filter audit entries to this operation ID.') }),
            invoke: async ({ context, value: query, signal }) => {
                const result = await services.audit!.list({ context, query }, { signal });
                if (!result.ok) return result;
                const items = result.value.items.map(entry => ({ ...entry, title: auditTitle({ entry }) }));
                return { ok: true, value: { ...result.value, items } };
            } }),
            search: { keywords: ['audit trail', 'change log', 'who changed'],
                queries: ['Who changed this campaign?', 'Show what happened during that operation.'] } },
    ];
}

export function alertDefinitions({ services }: { services: Pick<OmFeatureServices, 'alerts'> }) {
    if (!services.alerts) return [];
    return [
        { ...serviceDefinition({ name: 'om_alerts_list', capability: `Read workspace alerts and their acknowledgement status.
Use when: You want to review warnings and other notices, including ones already marked as seen.
Don't use when: You already know the notice and want to mark it as seen — use om_alerts_acknowledge instead.
Arguments: Use the returned cursor unchanged to continue through the feed.
Returns: A page of notices in items. Use noticeId to acknowledge one and acknowledgement to see whether it was seen.
Side effects: None; read-only.
Fails when: The alert cursor cannot be decoded (invalid_input) or the alert feed cannot be read (unavailable)`, policy: 'read', schema: alertQuerySchema,
            invoke: ({ context, value: query }) => services.alerts!.list({ context, query }) }),
            search: { keywords: ['warnings', 'notifications', 'alerts'],
                queries: ['Are there any warnings I should see?', 'What\'s in my alert feed?'] } },
        { ...serviceDefinition({ name: 'om_alerts_acknowledge', capability: `Mark one workspace alert as seen.
Use when: You have reviewed a notice and want to record its acknowledgement.
Don't use when: You need to identify which alert concerns you — use om_alerts_list instead.
Arguments: Use noticeId from om_alerts_list.
Returns: An object with status set to acknowledged. Reload om_alerts_list to inspect the recorded actor and time.
Side effects: Records the first acknowledgement. The notice stays in the alert feed.
Fails when: The alert is absent from the workspace or the caller is ineligible (forbidden), or the save fails (unavailable)`, policy: 'write', ownerRoute: 'acknowledgeAlert',
            schema: z.strictObject({ noticeId: idSchema.describe('Notice ID returned in the alert feed.') }), outputSchema: routes.acknowledgeAlert.schema,
            invoke: async ({ context, value }) => {
                const result = await services.alerts!.acknowledge({ context, ...value });
                return result.ok ? { ok: true, value: { status: 'acknowledged' } } : result;
            } }),
            search: { keywords: ['dismiss', 'mark read', 'acknowledge notification'],
                queries: ['Can you mark this warning as read?', 'Clear this alert from my unread list.'] } },
    ];
}

export function budgetAlertDefinitions({ services }: { services: Pick<OmFeatureServices, 'budgetAlerts'> }) {
    if (!services.budgetAlerts) return [];
    return [
        { ...serviceDefinition({ name: 'om_budget_alerts_get', capability: `Show whether campaigns pause on overspend and whether a notification link is saved.
Use when: You need to know what happens when a campaign spends past its budget.
Don't use when: You want to know why a campaign was paused — use om_alerts_list instead.
Arguments: None.
Returns: pauseOnAlert, and linkConfigured. The saved link itself is never returned.
Side effects: None; read-only.
Fails when: The settings cannot be read (unavailable) or the caller is ineligible (forbidden)`, policy: 'read', schema: z.strictObject({}),
            invoke: ({ context }) => services.budgetAlerts!.get({ context }) }),
            search: { keywords: ['auto pause', 'overspend', 'budget alert settings'],
                queries: ['Will my campaigns pause if they overspend?', 'Is a Slack link saved for budget alerts?'] } },
        { ...serviceDefinition({ name: 'om_budget_alerts_set', capability: `Turn automatic pausing of overspending campaigns on or off.
Use when: The user asks to stop or restart automatic pausing when a campaign spends past its budget.
Don't use when: You want to add the Slack or Discord link — the user enters it in Settings.
Arguments: pauseOnAlert true pauses, false only records an alert.
Returns: pauseOnAlert, and linkConfigured.
Side effects: Saves the switch. It does not pause or resume any campaign now.
Fails when: The settings cannot be saved (unavailable) or the caller is ineligible (forbidden)`, policy: 'write', schema: budgetAlertSwitchSchema,
            outputSchema: budgetAlertSettingsSchema, invoke: ({ context, value }) => services.budgetAlerts!.setSwitch({ context, ...value }) }),
            search: { keywords: ['auto pause', 'overspend', 'stop pausing campaigns'],
                queries: ['Stop pausing my campaigns automatically.', 'Pause campaigns when they go over budget.'] } },
    ];
}

export function jobDefinitions({ services }: { services: Pick<OmFeatureServices, 'jobs'> }) {
    const jobId = z.strictObject({ jobId: idSchema.describe('Background job ID from the scheduling result or jobs list.') });
    if (!services.jobs) return [];
    return [
        { ...serviceDefinition({ name: "om_jobs_get", capability: `Check the progress of one background job.
Use when: You know the job ID and want to see its state, attempts or next available time.
Don't use when: You need to find a job ID first — use om_jobs_list instead.
Arguments: Use jobId from a scheduling result or om_jobs_list.
Returns: A job summary or null for an unknown ID. Read state and attempts to see what has happened so far.
Side effects: None; read-only.
Fails when: The job lookup input is invalid (invalid_input) or the lookup was cancelled (cancelled)`, policy: "read", schema: jobId,
            invoke: ({ context, value, signal }) => services.jobs!.get({ context, ...value }, { signal }) }),
            search: { keywords: ['job progress', 'finished', 'task status'],
                queries: ['Did that background task finish?', 'Can you check on this job?'] } },
        { ...serviceDefinition({ name: "om_jobs_list", capability: `List background jobs in the current workspace.
Use when: You want an overview of queued, active or finished work or need a job ID.
Don't use when: You already have the ID and only need one job — use om_jobs_get instead.
Arguments: Use the returned cursor unchanged to continue. Jobs are ordered by ID.
Returns: A page of scheduling summaries in items. Use jobId and state to identify and follow up on one job.
Side effects: None; read-only.
Fails when: The jobs page request is invalid (invalid_input) or the workspace job store is inaccessible (unavailable)`, policy: "read", schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => services.jobs!.list({ context, query }, { signal }) }),
            search: { keywords: ['queue', 'background tasks', 'pending jobs', 'running jobs'],
                queries: ['What\'s running in the background?', 'Show me the recent jobs.'] } },
        { ...serviceDefinition({ name: "om_jobs_cancel", capability: `Cancel a queued background job before its first attempt.
Use when: You want to remove pending work from the queue before a worker claims it.
Don't use when: You need to see why a job is still running — use om_jobs_get instead.
Arguments: Use the target jobId from om_jobs_list or the original job result.
Returns: An object with cancelled. False means no untouched pending job was cancelled.
Side effects: Changes a pending, never-attempted job to cancelled. Active work and external effects are left alone.
Fails when: The cancel request itself is interrupted (cancelled) or the job store cannot persist the change (unavailable)`, policy: "write", schema: jobId,
            invoke: ({ context, value, signal }) => services.jobs!.cancel({ context, ...value }, { signal }) }),
            search: { keywords: ['stop task', 'cancel job', 'remove queued work'],
                queries: ['Can you cancel the job I just queued?', 'Take that task out of the job queue.'] } },
    ];
}
