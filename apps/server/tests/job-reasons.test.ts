/** A failed job says what went wrong: every job kind saves a code and a reason, never just "JobError". */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createNoopTracker } from '@jini-ai/diagnostics/observability';
import type { CallContext, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { createSqlJobRepo, type JobRequest } from '@open-marketing/jobs';
import { digestArguments } from '@open-marketing/safety';
import { ALERT_EMAIL_DEFINITION_DIGEST, alertEmailJob, alertEvaluationJob, budgetPauseJob, weeklyReportJob } from '../src/alerts/index.js';
import { leadAlertJob } from '../src/alerts/new-lead.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { formJobDigest, formRetryPolicy } from '../src/composition/forms.js';
import { reviewJob } from '../src/composition/organic-schedule-types.js';
import { privacyJob } from '../src/composition/privacy-jobs.js';
import { reportingJob } from '../src/composition/reporting.js';
import { createFormWorkers, jobKinds } from '../src/composition/workers.js';
import { maskedErrors } from '../src/observability/error-text.js';
import { createTiming } from '../src/observability/timing.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'reason-correlation', traceId: 'reason-trace', runId: 'reason-run' };
const start = Date.parse('2026-10-03T12:00:00Z');
const digest = 'a'.repeat(64);
const refused = { ok: false as const, error: { code: 'forbidden' as const, message: 'Fixture refusal', retryable: false } };
const invalid = { ok: false as const, error: { ...refused.error, code: 'invalid_input' as const } };
type Conversions = NonNullable<Parameters<typeof createFormWorkers>[0]['conversions']>;

function stopJob(): JobRequest {
    const payload = { pluginId: 'fixture-ads', request: { operationId: 'stop-one', scope: context.scope, connectionId: 'fixture-connection',
        adAccountId: 'fixture-account', entityIds: ['campaign-one'], action: 'pause' as const, haltId: 'halt-one', haltEpoch: 1,
        pluginDigest: digest, bindingId: 'binding-one', argumentsDigest: digest } };
    const summed = digestArguments({ arguments: payload });
    if (!summed.ok) throw new Error(summed.error.code);
    return { handler: 'agent-plugin.halt-stop', operationId: 'stop-one', idempotencyKey: 'halt-stop:stop-one', argumentsDigest: summed.value, payload };
}

const submission = { publicationId: 'publication-one', submissionId: 'submission-one' };
const conversionJob: JobRequest = { handler: 'measure.conversion', operationId: 'conversion-one', idempotencyKey: 'conversion-one',
    argumentsDigest: digest, payload: { subjectId: 'subject-one', eventId: 'event-one', deliveryId: 'delivery-one' } };

/** One failing run of each job kind, and what its record must say. */
const cases: Record<string, { job: () => JobRequest; code: string; reason: string }> = {
    'forms.accept': { code: 'forbidden', reason: 'Fixture refusal', job: () => ({ handler: 'forms.accept', operationId: submission.submissionId,
        idempotencyKey: submission.submissionId, argumentsDigest: formJobDigest(submission), payload: submission }) },
    'creative.generate': { code: 'forbidden', reason: 'Fixture refusal', job: () => ({ handler: 'creative.generate', operationId: 'generation-one',
        idempotencyKey: 'creative:generation-one', argumentsDigest: digest, payload: { generationId: 'generation-one' } }) },
    'agent-plugin.halt-stop': { code: 'forbidden', reason: 'Fixture refusal', job: stopJob },
    'alerts.evaluate': { code: 'invalid_input', reason: 'Evaluation is not due',
        job: () => alertEvaluationJob({ context, slot: 1_000_000_000 }) },
    'alerts.email': { code: 'not_implemented', reason: 'Alert email sender not bound', job: () => alertEmailJob({ context,
        payload: { noticeId: 'notice-one', definitionDigest: ALERT_EMAIL_DEFINITION_DIGEST, senderConnectionId: 'sender-one' } }) },
    'alerts.weekly_report': { code: 'invalid_input', reason: 'Weekly report is not due', job: () => weeklyReportJob({ context,
        target: { pluginId: 'fixture-ads', connectionId: 'fixture-connection', accountId: 'fixture-account' }, slot: 1_000_000 }) },
    'alerts.new_lead': { code: 'unavailable', reason: 'Leads operation unavailable', job: () => leadAlertJob({ context, leadId: 'lead-one' }) },
    'alerts.pause': { code: 'forbidden', reason: 'Fixture refusal', job: () => budgetPauseJob({ context,
        payload: { campaign: { pluginId: 'fixture-ads', accountId: 'fixture-account', vendorCampaignId: 'campaign-one' }, localDay: '2026-10-01' } }) },
    'privacy.advance': { code: 'unavailable', reason: 'The clock could not be read.', job: () => privacyJob({ context, requestId: 'request-one' }) },
    'organic.review': { code: 'forbidden', reason: 'Fixture refusal', job: () => reviewJob({ key: { scheduleId: 'schedule-one', revision: 1 } }) },
    'measure.sync_metrics': { code: 'invalid_input', reason: 'Fixture refusal', job: () => reportingJob({ context, request: {
        syncId: 'sync-one', pluginId: 'fixture-ads', connectionId: 'fixture-connection', accountId: 'fixture-account',
        input: { grain: 'campaign', days: { start: '2026-10-01', end: '2026-10-02' } } } }) },
    'measure.conversion': { code: 'forbidden', reason: 'Fixture refusal', job: () => conversionJob },
};

/** Queue one job, run it once with every dependency refusing, and return what was saved about it. */
async function savedFor({ job }: { job: JobRequest }, { conversions }: { conversions?: Conversions } = {}) {
    const native = new Database(':memory:');
    native.exec(readFileSync(new URL('../../../features/jobs/migrations/0001_jobs.sql', import.meta.url), 'utf8'));
    const observer = { observe() {} };
    const database = bindServerDatabase({ native, observer, context });
    // An erasure step records only what is thrown, so the clock fails once its request has been read.
    let clockFails = false, sequence = 0;
    const watched = (session: SqlSession): SqlSession => ({
        query: input => { clockFails ||= input.text.includes('privacy_request'); return session.query(input); },
        transaction: input => session.transaction(input),
    });
    const unit: UnitOfWork = { transaction: ({ work }) => database.unit.transaction({ work: ({ session }) => work({ session: watched(session) }) }) };
    const clock = { now: () => {
        if (!clockFails) return start;
        clockFails = false;
        throw Object.assign(new Error('The clock could not be read.'), { code: 'unavailable' });
    } };
    const ids = { next: () => 'reason-fixture-' + String(++sequence).padStart(4, '0') };
    const reportError = vi.fn();
    const port = maskedErrors({ port: { ...createNoopObservabilityPort({}), reportError } });
    const worker = createFormWorkers({ context, clock, ids, observer, unit,
        jobSpan: createTiming({ tracker: createNoopTracker({}), port }).job,
        forms: { async accept() { return refused; } },
        schedule() { throw new Error('Unexpected worker scheduling'); },
        creative: { async dispatchQueued() { return refused; }, service: {} as never },
        halt: { async dispatch() { return refused; } },
        alerts: { async sources() { return refused; } },
        budgetPause: { async run() { return refused; } },
        reporting: { async sync() { return invalid; }, results: {} as never },
        conversions: conversions ?? { async dispatch() { throw new Error('Unexpected conversion'); }, async load() { return refused; } },
        organicSchedules: { async offerReview() { return refused; } },
        privacy: { async advance() { return refused; } },
    });
    const queued = await createSqlJobRepo({ database: unit, clock, ids, retryPolicy: formRetryPolicy }).enqueue({ context, job });
    if (!queued.ok) throw new Error(queued.error.code);
    // Some failures also leave the job for recovery, which processOne reports by throwing.
    await worker.processOne().catch(() => undefined);
    await worker.stop({});
    native.close();
    return reportError.mock.calls.map(([report]) => ({ kind: report.context.label,
        code: report.context.attributes['om.code'], reason: report.error.message }));
}

it('saves a code and a reason for a failure of every job kind', async () => {
    expect(Object.keys(cases).sort()).toEqual([...jobKinds].sort());
    for (const [kind, { job, code, reason }] of Object.entries(cases))
        expect(await savedFor({ job: job() })).toEqual([{ kind, code, reason }]);
});

it.each([
    { outcome: { status: 'not_sent' as const, reason: 'forbidden' as const }, code: 'forbidden', reason: 'The conversion was not sent to the platform.' },
    { outcome: { status: 'unknown' as const }, code: 'unavailable',
        reason: 'The platform did not confirm the conversion. Check the platform before sending it again.' },
])('says why a settled conversion was not confirmed: $outcome.status', async ({ outcome, code, reason }) => {
    const saved = await savedFor({ job: conversionJob }, { conversions: {
        async load() { return { ok: true, value: {} as never }; },
        async dispatch() { return { ok: true, value: outcome }; },
    } });
    expect(saved).toEqual([{ kind: 'measure.conversion', code, reason }]);
});
