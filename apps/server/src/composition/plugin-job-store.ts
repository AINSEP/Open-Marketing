import { observeFailureCause } from '../failure-detail.js';
import { boundedJsonSchema, campaignDeploymentReceiptSchema, idSchema, parseBoundary } from '@open-marketing/contracts';
import type { AddonKind, CallContext, CallOptions, CampaignDeploymentReceipt, ObserverPort, Outcome, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { jobTenant } from '@open-marketing/jobs';
import { effectRequestSchema, type EffectRequest } from '@open-marketing/safety';
import { z } from 'zod';
import { pluginOperationKey } from './campaign-activation-jobs.js';
import { localFailure } from './local-auth.js';

export const deploymentReferencesSchema = z.record(idSchema, idSchema).refine(refs => Object.keys(refs).length <= 500);
export const campaignJobPayloadSchema = z.object({ operationId: idSchema,
    payload: z.object({ pluginId: z.literal('om-campaigns'), input: z.object({ operationId: idSchema,
        arguments: z.object({ intent: z.literal('deploy-paused'), request: effectRequestSchema.passthrough() }) }) }) })
    .refine(job => job.operationId === job.payload.input.operationId && job.operationId === job.payload.input.arguments.request.envelope.operationId);
/** Exactly one stop scope: the halted ad account or the saved campaign paused by hand. */
const stopTargetKey = z.union([z.strictObject({ accountId: idSchema, campaignId: z.undefined() }), z.strictObject({ accountId: z.undefined(), campaignId: idSchema })]);
const campaignPageKeysSchema = z.array(z.strictObject({ campaignId: idSchema, draftOperationId: idSchema })).max(100);
export type CampaignDeploymentSummary = { campaignId: string; operationId: string; status: 'paused' | 'draft' | 'partial' | 'denied' | 'unknown'; references: string[] };
/** One remote campaign a saved deployment names, with the vendor connection and ad account it lives in. */
export type CampaignStopTarget = { readonly connectionId: string; readonly accountId: string; readonly campaignId: string };
/** Select a receipt, never its Outcome wrapper or malformed later evidence.
 * @complexity O(n*b) time, O(n+b) space; <=528 entries of <=64 KiB each, no I/O. */
export function latestDeploymentReceipt(required: { evidence: Record<string, unknown>[] }): z.infer<typeof campaignDeploymentReceiptSchema> | undefined {
    for (const entry of required.evidence.slice().reverse()) {
        const receipt = campaignDeploymentReceiptSchema.safeParse(entry.result);
        if (receipt.success) return receipt.data;
    }
    return undefined;
}
/** A saved receipt names the remote campaign a stop may target. An unknown (lost) deployment may
 * still be serving, so its reconciled campaign reference is a target too; a stop only reduces spend
 * and the plugin status read re-verifies ownership before any permit. */
function stopCampaignId({ receipt }: { receipt?: CampaignDeploymentReceipt }): string | undefined {
    if (!receipt) return undefined;
    const references = z.record(idSchema, idSchema).safeParse(receipt.references);
    if (references.success) return references.data.campaign;
    return receipt.status === 'acknowledged' ? receipt.entityIds[0] : undefined;
}
/** One saved deployment contributes the remote campaign IDs its receipts name, optionally for one account. */
async function jobStopTargets(required: { session: SqlSession; tenantId: string; jobId: string; payload: unknown; accountId?: string }): Promise<Outcome<readonly CampaignStopTarget[]>> {
    const payload = boundedJsonSchema.safeParse(required.payload);
    const job = payload.success ? campaignJobPayloadSchema.safeParse(payload.data) : undefined;
    if (!job?.success) return { ok: true, value: [] };
    const targets: CampaignStopTarget[] = [];
    for (const call of job.data.payload.input.arguments.request.pausedCampaignCalls ?? []) {
        const accountId = call.envelope.accountId;
        if (!accountId || (required.accountId !== undefined && accountId !== required.accountId)) continue;
        const journal = await jobEvidence({ session: required.session, tenantId: required.tenantId, jobId: required.jobId });
        if (!journal.ok) return journal;
        const campaignId = stopCampaignId({ receipt: latestDeploymentReceipt({ evidence: journal.value.filter(item => item.operationId === call.envelope.operationId) }) });
        if (campaignId) targets.push({ connectionId: call.envelope.connectionId, accountId, campaignId });
    }
    return { ok: true, value: targets };
}

export function savedDeploymentReferences(required: { evidence: Record<string, unknown>[] }): Record<string, string> {
    let checkpoint: Record<string, string> = {};
    for (const entry of required.evidence) {
        const parsed = deploymentReferencesSchema.safeParse(entry.references);
        if (parsed.success) checkpoint = parsed.data;
    }
    const receipt = deploymentReferencesSchema.safeParse(latestDeploymentReceipt(required)?.references);
    const references = new Map(Object.entries(checkpoint));
    for (const [step, id] of Object.entries(receipt.success ? receipt.data : {})) {
        references.delete(step);
        references.set(step, id);
    }
    const byVendorId = new Map([...references].map(([step, id]) => [id, [step, id]] as const));
    return Object.fromEntries(byVendorId.values());
}
/** Project both reconciliation and list summaries from the same bounded, ordered journal. */
export function savedCampaignEvidence(required: { request: EffectRequest; evidence: Record<string, unknown>[] }) {
    const calls = required.request.pausedCampaignCalls ?? [];
    const references = new Set<string>();
    const outcomes = calls.map(call => {
        const entries = required.evidence.filter(item => item.operationId === call.envelope.operationId);
        const receipt = latestDeploymentReceipt({ evidence: entries });
        const explicit = Array.isArray(receipt?.references) ? receipt.references : [];
        for (const id of [...(receipt?.entityIds ?? []), ...explicit, ...Object.values(savedDeploymentReferences({ evidence: entries }))]) references.add(id);
        return { operationId: call.envelope.operationId, tool: String(call.arguments.tool), connectionId: call.envelope.connectionId, accountId: call.envelope.accountId,
            result: receipt ?? { status: entries.some(item => item.status !== 'not_attempted') ? 'unknown' : 'not_attempted' } };
    });
    const entities = outcomes.flatMap(item => {
        const receipt = campaignDeploymentReceiptSchema.safeParse(item.result);
        if (!receipt.success || receipt.data.status !== 'acknowledged') return [];
        return receipt.data.entityIds.map(entityId => ({ operationId: item.operationId, entityId, state: receipt.data.state }));
    });
    const complete = entities.length > 0 && entities.length <= 500
        && outcomes.every(item => z.object({ status: z.literal('acknowledged'), entityIds: z.array(idSchema).min(1) }).safeParse(item.result).success);
    const verified = entities.every(entity => entity.state === 'paused') ? 'paused' : 'draft';
    const partial = references.size ? 'partial' : null;
    const status: CampaignDeploymentSummary['status'] | null = complete ? verified : partial;
    return { complete, entities, outcomes, status, references: [...references].slice(0, 8) };
}

/** Scoped immutable intent plus bounded append history for read-only recovery. No claim/replay. */
export async function history(input: { database: UnitOfWork; context: CallContext; operationId: string }): Promise<Outcome<{ jobId: string; state: string; payload: unknown; evidence: Record<string, unknown>[] }>> {
    return input.database.transaction({ work: async ({ session }) => {
        const found = await session.query({ text: "SELECT id,payload,state FROM job WHERE tenant_id=$1 AND idempotency_key=$2 AND operation='agent-plugin.invoke'", values: [jobTenant(input), pluginOperationKey(input)] });
        if (!found.rows[0]) return localFailure({ code: 'forbidden', message: 'Campaign job unavailable in scope' });
        const row = found.rows[0], jobId = String(row.id);
        const journal = await jobEvidence({ session, jobId, tenantId: jobTenant(input) });
        if (!journal.ok) return journal;
        return { ok: true, value: { jobId, state: String(row.state), payload: boundedJsonSchema.parse(JSON.parse(String(row.payload))), evidence: journal.value } };
    } });
}
/** One scoped lookup for at most 100 draft keys, then bounded journal reads for matching jobs.
 * Only stored evidence is used. Reading each journal in turn avoids buffering an entire page's attempts. */
export async function campaignDeployments(input: { database: UnitOfWork; context: CallContext; drafts: readonly { campaignId: string; draftOperationId: string }[] }, optional?: CallOptions): Promise<Outcome<CampaignDeploymentSummary[]>> {
    const page = parseBoundary({ schema: campaignPageKeysSchema, input: input.drafts });
    if (!page.ok) return page;
    if (optional?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Campaign list cancelled' });
    if (!page.value.length) return { ok: true, value: [] };
    const tenantId = jobTenant(input);
    return input.database.transaction({ work: async ({ session }) => {
        const rows = await session.query({ text: `WITH page AS (
            SELECT json_extract(value, '$.campaignId') AS campaign_id, json_extract(value, '$.draftOperationId') AS draft_operation_id FROM json_each($1)
        ), ranked AS (
            SELECT j.id, j.payload, j.state, j.idempotency_key, p.campaign_id,
                row_number() OVER (PARTITION BY p.campaign_id ORDER BY j.created_at DESC, j.id DESC) AS rank
            FROM job j JOIN page p
                ON json_extract(j.payload, '$.payload.input.arguments.request.arguments.input.campaignId') = p.campaign_id
                AND json_extract(j.payload, '$.payload.input.arguments.request.arguments.campaign.operationId') = p.draft_operation_id
            WHERE j.tenant_id=$2 AND j.operation='agent-plugin.invoke'
                AND json_extract(j.payload, '$.payload.pluginId')='om-campaigns'
                AND json_extract(j.payload, '$.payload.input.arguments.intent')='deploy-paused'
        ) SELECT id, payload, state, idempotency_key, campaign_id FROM ranked WHERE rank=1 LIMIT 100`, values: [JSON.stringify(page.value), tenantId] });
        const summaries: CampaignDeploymentSummary[] = [];
        for (const row of rows.rows) {
            const job = campaignJobPayloadSchema.parse(boundedJsonSchema.parse(JSON.parse(String(row.payload))));
            const { request } = job.payload.input.arguments;
            const operationId = request.envelope.operationId;
            if (row.idempotency_key !== pluginOperationKey({ operationId }))
                return localFailure({ code: 'conflict', message: 'Saved deployment operation mismatch' });
            const journal = await jobEvidence({ session, tenantId, jobId: String(row.id) });
            if (!journal.ok) return journal;
            const { references, status } = savedCampaignEvidence({ request, evidence: journal.value });
            const unresolved = row.state === 'denied' ? 'denied' : 'unknown';
            summaries.push({ campaignId: String(row.campaign_id), operationId, status: status ?? unresolved, references });
        }
        return { ok: true, value: summaries };
    } });
}
/** Remote campaign IDs named by saved deployment receipts (acknowledged or lost) for one ad
 * account (halt) or one saved campaign (hand pause). Reads only the existing immutable job
 * journal: no vendor call, new table or authority.
 * @complexity <=100 deployment jobs and <=528 evidence entries each, sequential.
 */
export async function campaignStopTargets(input: { database: UnitOfWork; context: CallContext; accountId?: string; campaignId?: string }, optional?: CallOptions): Promise<Outcome<readonly CampaignStopTarget[]>> {
    if (!stopTargetKey.safeParse({ accountId: input.accountId, campaignId: input.campaignId }).success) return localFailure({ code: 'invalid_input', message: 'Invalid stop account or campaign' });
    if (optional?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Stop target read cancelled' });
    const tenantId = jobTenant(input);
    return input.database.transaction({ work: async ({ session }) => {
        const rows = await session.query({ text: `SELECT id, payload FROM job
            WHERE tenant_id=$1 AND operation='agent-plugin.invoke'
                AND json_extract(payload, '$.payload.pluginId')='om-campaigns'
                AND json_extract(payload, '$.payload.input.arguments.intent')='deploy-paused'
                AND ($2 IS NULL OR json_extract(payload, '$.payload.input.arguments.request.arguments.input.campaignId')=$2)
            ORDER BY created_at DESC, id DESC LIMIT 100`, values: [tenantId, input.campaignId ?? null] });
        const targets = new Map<string, CampaignStopTarget>();
        for (const row of rows.rows) {
            const found = await jobStopTargets({ session, tenantId, jobId: String(row.id), payload: JSON.parse(String(row.payload)), accountId: input.accountId });
            if (!found.ok) return found;
            for (const target of found.value) targets.set(target.connectionId + ':' + target.accountId + ':' + target.campaignId, target);
        }
        return { ok: true, value: [...targets.values()] };
    } });
}
// Four launch targets can each contribute 128 records. Keep room for reconciliation observations.
const campaignJournalLimit = 528;
/** Bounded per-job journal shared by reconciliation and the list projection. */
export async function jobEvidence(required: { session: SqlSession; jobId: string; tenantId: string }): Promise<Outcome<Record<string, unknown>[]>> {
    const rows = await required.session.query({ text: "SELECT evidence_id FROM job_attempt WHERE job_id=$1 AND tenant_id=$2 AND event_type NOT IN ('inline_claim','inline_release') AND evidence_id IS NOT NULL ORDER BY sequence LIMIT $3", values: [required.jobId, required.tenantId, campaignJournalLimit + 1] });
    if (rows.rows.length > campaignJournalLimit) return localFailure({ code: 'limit_exceeded', message: 'Campaign history exceeds recovery bound' });
    return { ok: true, value: rows.rows.map(row => z.record(z.string(), boundedJsonSchema).parse(JSON.parse(String(row.evidence_id)))) };
}
/** Check the durable outbox, including reconciliation-only outcomes and nested deployments.
     * O(n+b), <=1000 rows and <=64 KiB each; oversized/unresolved linkage refuses cleanup.
     * Generation/conversion jobs currently lack a durable plugin pin: they conservatively block
     * cleanup rather than being mistaken for zero activity. No second activity registry is kept.
     */
export async function countAddonJobs(required: { unit: UnitOfWork; observer: ObserverPort; context: CallContext; kind: AddonKind; id: string }): Promise<Outcome<number>> {
    return pluginJobBoundary({ ...required, execute: () => required.unit.transaction({ work: async ({ session }) => {
            const rows = await session.query({ text: "SELECT operation,CASE WHEN length(CAST(payload AS BLOB)) <= 65536 THEN payload ELSE NULL END AS payload FROM job WHERE tenant_id=$1 AND state IN ('pending','leased','dispatching','retry','reconcile') ORDER BY id LIMIT 1001", values: [jobTenant(required)] });
            if (rows.rows.length > 1000) return localFailure({ code: 'limit_exceeded', message: 'Plugin activity exceeds cleanup bound' });
            let count = 0;
            for (const row of rows.rows) {
                const active = jobUsesAddon({ ...required, operation: z.string().parse(row.operation), raw: row.payload });
                if (!active.ok) return active;
                if (active.value) count++;
            }
            return { ok: true, value: count };
    } }) });
}

/** Parse every relevant intent before interpreting identity; an unresolved reference denies. */
function jobUsesAddon(required: { kind: AddonKind; id: string; operation: string; raw: unknown }): Outcome<boolean> {
    if (['forms.accept', 'alerts.evaluate', 'alerts.email', 'alerts.weekly_report', 'alerts.new_lead'].includes(required.operation)) return { ok: true, value: false };
    const raw = z.string().max(65536).parse(required.raw);
    const job = z.object({ handler: idSchema, payload: z.record(z.string(), boundedJsonSchema) }).parse(JSON.parse(raw));
    if (job.handler !== required.operation) throw new Error('Job handler mismatch');
    if (required.operation !== 'agent-plugin.invoke' && required.operation !== 'agent-plugin.halt-stop') {
        return localFailure({ code: 'unavailable', message: 'Outstanding external work has unresolved plugin linkage; finish or reconcile it before cleanup' });
    }
    const pluginId = idSchema.parse(job.payload.pluginId);
    if (required.kind !== 'agent-plugin') return { ok: true, value: true };
    if (pluginId !== 'om-campaigns') return { ok: true, value: pluginId === required.id };
    const deployment = z.object({ input: z.object({ arguments: z.object({ request: effectRequestSchema.passthrough() }) }) }).parse(job.payload);
    const calls = deployment.input.arguments.request.pausedCampaignCalls;
    if (!calls?.length) throw new Error('Unresolved campaign constituents');
    const names = calls.map(call => z.object({ tool: z.string().regex(/^vendor_[a-z0-9_]+_campaign_deploy_paused$/) }).parse(call.arguments).tool);
    return { ok: true, value: names.includes('vendor_' + required.id.replaceAll('-', '_') + '_campaign_deploy_paused') };
}

/** Storage exceptions are explicit failures; diagnostics contain only outcome and trace identity. */
export async function pluginJobBoundary<T>(required: { context: CallContext; observer: ObserverPort; execute(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
    let result: Outcome<T>;
    try { result = await required.execute(); }
    catch (error) {
        observeFailureCause({ ...required, operation: 'server.agent-plugin.jobs', error }, { classOnly: true });
        return localFailure({ message: 'Plugin outbox unavailable; reconcile any submitted operation' });
    }
    try { required.observer.observe({ operation: 'server.agent-plugin.jobs', outcome: result.ok ? 'ok' : result.error.code,
        correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId }); } catch { /* Diagnostics do not grant retries. */ }
    return result;
}
