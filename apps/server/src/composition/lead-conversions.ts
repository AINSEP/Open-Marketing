import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { CallContext, CallOptions, ClockPort, IdPort, MeasurementGrant, ObserverPort, Outcome, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { createLeadsService, createSqlLeadsRepo, type Lead, type LeadsService, type LeadStageResult } from '@open-marketing/leads';
import { createMeasureService, createMeasurementShareabilityAdapter, createSqlConversionDeliveryState, createSqlConversionVerification,
    createSqlMeasureAudit, createSqlMeasurementGrant, createSqlMeasureRepo, type MeasureTransactionalJobPort, type PlatformReportingPort, type TrackedLinkPort } from '@open-marketing/measure';
import { createSqlWorkspaceRepo } from '@open-marketing/workspaces';
import { createSqlJobRepo } from '@open-marketing/jobs';
import type { Integrations } from '../integrations.js';
import { readBoundedPages } from '../addon-tools.js';
import { readOwnerSetting, writeOwnerSetting } from '../storage/owner-settings-store.js';
import { formRetryPolicy } from './forms.js';
import { CONVERSION_PAYLOAD_SCHEMA } from './conversions.js';
import type { bindIdentity } from './identity.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import type { createFormWorkers } from './workers.js';
import { localFailure } from './local-auth.js';

const settingKey = 'measure.lead-outcomes';
const sourceId = 'lead-stage';
const stages = ['qualified', 'won'] as const;
type Stage = typeof stages[number];
type SettingInput = { context: CallContext; enabled?: boolean };
type Dependencies = { database: SqlSession; identity: ReturnType<typeof bindIdentity>; leads: LeadsService;
    clock: ClockPort; ids: IdPort; observer: ObserverPort;
    connections?: Pick<Integrations, 'list'>; links: TrackedLinkPort; reports: PlatformReportingPort; host?: Pick<ReturnType<typeof bindAgentPluginBackends>, 'conversions'> };
type Workers = NonNullable<Parameters<typeof createFormWorkers>[0]['conversions']>;

async function enabled({ db, scope }: { db: SqlSession; scope: CallContext['scope'] }) {
    const saved = await readOwnerSetting({ db, scope, key: settingKey });
    return saved?.value_json === 'true';
}

function authority(required: Dependencies & { db: SqlSession }) {
    const identity = required.identity.forTransaction({ unit: required.db });
    const store = { ...required, database: required.db };
    const evidence = identity.loadMeasurementEvidence;
    const loadEvidence: typeof evidence = async (input, options) => {
        if (!await enabled({ db: required.db, scope: input.context.scope })) return localFailure({ code: 'forbidden', message: 'Lead conversion sharing is off' });
        return evidence(input, options);
    };
    return { grants: createSqlMeasurementGrant(store), audit: createSqlMeasureAudit(store), loadEvidence };
}

function jobBinding(required: Dependencies & { db: SqlSession; grantId: string }): MeasureTransactionalJobPort {
    const jobs = createSqlJobRepo({ ...required, database: required.db, retryPolicy: formRetryPolicy });
    return { enqueue({ event, context }, options) {
        const deliveryId = createHash('sha256').update(JSON.stringify([context.scope.ownerId, context.scope.workspaceId, sourceId, event.eventId])).digest('hex');
        const payload = { subjectId: event.subjectId, eventId: event.eventId, deliveryId, grantId: required.grantId };
        const argumentsDigest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
        return jobs.enqueue({ context, job: { handler: 'measure.conversion', operationId: deliveryId,
            idempotencyKey: deliveryId, argumentsDigest, payload } }, options);
    } };
}

function inbox(required: Dependencies & { db: SqlSession; grantId?: string }) {
    return createSqlMeasureRepo({ database: required.db, jobs: required.grantId
        ? jobBinding({ ...required, grantId: required.grantId })
        : { async enqueue() { return localFailure({ code: 'forbidden', message: 'Conversion grant required' }); } } }, { observer: required.observer });
}

/** Account reads need an owner-shaped context for the already authenticated tool scope. */
function accountContext({ context }: { context: CallContext }): CallContext {
    return { ...context, principal: { kind: 'owner', ownerId: context.scope.ownerId } };
}

/** Match the attribution's account and plugin where available. Unattributed leads require
 * a single eligible destination to avoid sending them to an unrelated account. */
async function eligibleGrants(required: Dependencies & { db: SqlSession; context: CallContext; stage?: Stage; lead?: Lead }, options?: CallOptions) {
    const { context } = required;
    const grants = authority(required).grants;
    const listed = await readBoundedPages({ readPage: ({ query }, call) => grants.list({ context, query }, call) }, options);
    if (!listed.ok) return listed;
    const active = listed.value.filter(grant => applies({ ...required, grant }));
    const matches: MeasurementGrant[] = [];
    const bindings = createSqlWorkspaceRepo({ db: required.db });
    for (const grant of active) {
        const binding = await bindings.find({ context: accountContext({ context }), externalAccountId: grant.accountId, pluginId: grant.destination }, options);
        if (!binding.ok) return binding;
        if (binding.value?.connectionId === grant.connectionId) matches.push(grant);
    }
    return { ok: true as const, value: matches };
}

function applies({ grant, stage, lead, clock }: { grant: MeasurementGrant; stage?: Stage; lead?: Lead; clock: ClockPort }) {
    const campaign = lead?.attribution.campaign;
    return !grant.revoked && grant.expiresAt > clock.now({}) && grant.payloadSchema === CONVERSION_PAYLOAD_SCHEMA &&
        (stage ? grant.definitionIds.includes(stage) : stages.some(value => grant.definitionIds.includes(value))) &&
        (!campaign || (campaign.pluginId === grant.destination && campaign.accountId === grant.accountId));
}

type Sharing = NonNullable<LeadStageResult['conversionSharing']>;
type LeadOutcome = Dependencies & { db: SqlSession; context: CallContext; lead: Lead; stage: Stage; occurredAt: number };
const notShared = { ok: true, value: 'not_shared' } as const;
const queued = { ok: true, value: 'queued' } as const;

async function outcomeSharing(required: LeadOutcome & { mayQueue: boolean }, options?: CallOptions): Promise<Outcome<Sharing>> {
    const { context, lead, stage, db } = required;
    const saved = await inbox(required).readConversion({ context, sourceId, eventId: lead.leadId + ':' + stage }, options);
    if (!saved.ok) return saved;
    // Replays report the durable intent without rechecking consent or enqueuing a second delivery.
    // A new change never enqueues a second delivery either, so with sharing off it has nothing queued to report.
    if (saved.value) return !required.mayQueue || await enabled({ db, scope: context.scope }) ? queued : notShared;
    if (!required.mayQueue || !lead.subjectId || !await enabled({ db, scope: context.scope })) return notShared;
    return queueOutcome({ ...required, subjectId: lead.subjectId }, options);
}

async function queueOutcome(required: LeadOutcome & { subjectId: string }, options?: CallOptions): Promise<Outcome<Sharing>> {
    const { context, db } = required;
    const eligible = await eligibleGrants(required, options);
    if (!eligible.ok) return eligible;
    const [grant] = eligible.value;
    if (!grant || !unambiguous({ grants: eligible.value, grant })) return notShared;
    const projected = await required.identity.forTransaction({ unit: db }).identifiers.identifiersFor({
        context: { scope: context.scope, correlationId: context.correlationId, traceId: context.traceId, serviceId: sourceId },
        subjectId: required.subjectId, destination: grant.destination, purpose: grant.purpose,
    }, options);
    // A lead with no usable or shareable contact still changes stage; only the sharing is skipped.
    if (!projected.ok) return ['forbidden', 'unavailable', 'not_found'].includes(projected.error.code) ? notShared : projected;
    const result = await ingest({ ...required, grant, subjectId: projected.value.subjectId, identifierDigests: projected.value.identifierDigests }, options);
    return result.ok ? queued : result;
}

function unambiguous({ grants, grant }: { grants: MeasurementGrant[]; grant: MeasurementGrant }) {
    return grants.every(candidate => candidate.destination === grant.destination && candidate.accountId === grant.accountId &&
        candidate.connectionId === grant.connectionId && candidate.purpose === grant.purpose);
}

function ingest(required: Dependencies & { db: SqlSession; context: CallContext; lead: Lead; stage: Stage; occurredAt: number;
    grant: MeasurementGrant; subjectId: string; identifierDigests: Readonly<Record<string, string>> }, options?: CallOptions) {
    const { context, lead, grant, stage, occurredAt, subjectId, identifierDigests } = required;
    const source = { context, scope: context.scope, sourceId, authenticationRevision: 1 };
    // Only a successful scoped stage write can reach this source adapter.
    const service = createMeasureService({ ...required, repo: inbox({ ...required, grantId: grant.grantId }),
        policy: createMeasurementShareabilityAdapter({ clock: required.clock, loadEvidence: authority(required).loadEvidence }),
    }, { observer: required.observer, authentication: { async verify(input) {
        return { ok: true, value: { authenticated: isDeepStrictEqual(input.source, source) } };
    } } });
    return service.ingestLeadOutcome({ source, leadId: lead.leadId, event: { definitionId: stage, subjectId, occurredAt,
        destination: grant.destination, purpose: grant.purpose, identifierDigests } }, options);
}

function conversionWorker(required: Dependencies): Workers | undefined {
    const db = required.database;
    const current = authority({ ...required, db });
    const policy = createMeasurementShareabilityAdapter({ clock: required.clock, loadEvidence: current.loadEvidence });
    const dispatcher = required.host?.conversions({ ...current, policy, clock: required.clock, runtimeMode: 'production-server', payloadSchema: CONVERSION_PAYLOAD_SCHEMA,
        identifiers: required.identity.identifiers, verification: createSqlConversionVerification({ database: db }),
        ledger: createSqlConversionDeliveryState({ database: db }),
        authority: ({ unit }: { unit: UnitOfWork }) => authority({ ...required, db: sessionFor({ unit }) }),
    });
    if (!dispatcher) return;
    return { dispatch: dispatcher.dispatch, async load({ context, eventId, subjectId, grantId }, options) {
        if (!grantId) return localFailure({ code: 'forbidden', message: 'Conversion job grant missing' });
        const auditContext: CallContext = { scope: context.scope, correlationId: context.correlationId, traceId: context.traceId,
            principal: { kind: 'service', serviceId: context.serviceId } };
        const event = await inbox({ ...required, db }).readConversion({ context: auditContext, sourceId, eventId }, options);
        if (!event.ok) return event;
        if (event.value?.subjectId !== subjectId) return localFailure({ code: 'forbidden', message: 'Conversion event unavailable' });
        const grant = await current.grants.current({ context, grantId }, options);
        return grant.ok ? { ok: true, value: { grant: grant.value, event: event.value } } : grant;
    } };
}

function sessionFor({ unit }: { unit: UnitOfWork }): SqlSession {
    return 'query' in unit ? unit as SqlSession : { ...unit, query: input => unit.transaction({ work: ({ session }) => session.query(input) }) };
}

function leadService(required: Dependencies): LeadsService {
    return { ...required.leads, async setStage(input, options) {
        const stage = stages.find(value => value === input.to);
        if (!stage) return required.leads.setStage(input, options);
        if (!required.host) {
            const changed = await required.leads.setStage(input, options);
            return changed.ok ? { ok: true, value: { ...changed.value, conversionSharing: 'not_shared' } } : changed;
        }
        try {
            return await required.database.transaction({ work: ({ session: db }) => changeStage({ ...required, db, input, stage }, options) });
        } catch { return localFailure({ message: 'Lead stage change could not be saved' }); }
    } };
}

async function changeStage(required: Dependencies & { db: SqlSession; input: Parameters<LeadsService['setStage']>[0]; stage: Stage },
    options?: CallOptions): Promise<Outcome<LeadStageResult>> {
    const { db, input, stage } = required;
    const repo = createSqlLeadsRepo({ unitOfWork: db });
    const occurredAt = required.clock.now({});
    const service = createLeadsService({ ...required, repo, clock: { now: () => occurredAt } });
    const before = await service.get({ context: input.context, leadId: input.leadId }, options);
    if (!before.ok) return before;
    const changed = await service.setStage(input, options);
    if (!changed.ok) return changed;
    const mayQueue = before.value?.stage !== stage && changed.value.revision !== before.value?.revision;
    const result = await outcomeSharing({ ...required, context: input.context, lead: changed.value, occurredAt, mayQueue }, options);
    if (!result.ok && result.error.code !== 'forbidden') throw new Error('Conversion intent could not be saved');
    return { ok: true, value: { ...changed.value, conversionSharing: result.ok ? result.value : notShared.value } };
}

/** Read credential status without opening secrets or using a network probe. */
async function hasAccountAccess(required: Dependencies & { context: CallContext; grants: MeasurementGrant[] }, options?: CallOptions) {
    if (!required.host || !required.grants.length) return false;
    if (!required.connections) return true;
    const listed = await readBoundedPages({ readPage: ({ query }, call) => required.connections!.list({ context: accountContext(required), query }, call) }, options);
    return listed.ok && required.grants.some(grant => listed.value.some(connection => connection.status === 'saved' &&
        connection.pluginId === grant.destination && connection.connectionId === grant.connectionId));
}

/** One scoped preference controls new intents and final admission of already queued jobs. */
export function bindLeadConversions(input: Dependencies & { readOnly?: boolean }) {
    const required = { ...input, host: input.readOnly ? undefined : input.host };
    return { leads: leadService(required), worker: conversionWorker(required), async settings(input: SettingInput, options?: CallOptions) {
        try {
            const { context } = input;
            const status = await required.database.transaction({ work: async ({ session: db }) => {
                if (input.enabled !== undefined) await writeOwnerSetting({ db, scope: context.scope, key: settingKey, value: JSON.stringify(input.enabled) });
                return enabled({ db, scope: context.scope });
            } });
            const grants = await eligibleGrants({ ...required, context, db: required.database }, options);
            const access = grants.ok && await hasAccountAccess({ ...required, context, grants: grants.value }, options);
            return { ok: true as const, value: { enabled: status, hasAccountAccess: access } };
        } catch { return localFailure<{ enabled: boolean; hasAccountAccess: boolean }>({ message: 'Lead conversion settings unavailable' }); }
    } };
}
