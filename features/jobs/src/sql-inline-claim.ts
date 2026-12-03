import type { CallContext, ClockPort, IdPort, Outcome, SqlSession, UnitOfWork } from "@open-marketing/contracts";
import { JobStoreError, jobFailure } from "./errors.js";
import { decodeRequest, jobTenant, storeFailure } from "./repository.js";
import { appendTransition, sqlJob } from "./sql-queries.js";
import { enqueueInlineJob, storeError } from "./sql.js";
import { isFenced, validateTime } from "./store.js";
import type { EnqueueResult, JobRequest, LeaseFence, OutboxJob } from "./types.js";

type Observation = "active" | "unchanged" | "unknown";
type Pair = { context: CallContext; parentId: string; childId: string };
type Journal = "claim" | "handoff" | "observation";

/** Only control events enter these indexed, tenant-scoped lookups. @complexity O(a) worst-case, a attempts for this job. */
async function latest(input: { session: SqlSession; job: OutboxJob; journal: Journal }): Promise<Readonly<Record<string, unknown>> | undefined> {
    const { session, job, journal } = input;
    const events = journal === "claim" ? "'inline_claim','inline_release'" : "'inline_" + journal + "'";
    const result = await session.query({ text: "SELECT event_type,evidence_id FROM job_attempt WHERE job_id=$1 AND tenant_id=$2 AND event_type IN (" + events + ") ORDER BY sequence DESC LIMIT 1",
        values: [job.id, job.tenantId] });
    return result.rows[0];
}

async function find(input: { session: SqlSession; tenantId: string; value: string; key: "id" | "idempotency_key" }): Promise<OutboxJob | null> {
    const result = await input.session.query({ text: "SELECT * FROM job WHERE tenant_id=$1 AND " + input.key + "=$2", values: [input.tenantId, input.value] });
    return result.rows[0] ? sqlJob({ row: result.rows[0] }) : null;
}

async function pair(input: Pair & { session: SqlSession }) {
    const tenantId = jobTenant(input);
    const parent = await find({ ...input, tenantId, key: "id", value: input.parentId });
    const child = await find({ ...input, tenantId, key: "id", value: input.childId });
    if (!parent || !child) return null;
    const current = await latest({ ...input, job: parent, journal: "claim" });
    return { parent, child, owns: current?.event_type === "inline_claim" && current.evidence_id === child.id };
}

/** Reconciliation fences the specific expired child before freeing its parent. */
async function fenceExpired(input: { session: SqlSession; job: OutboxJob; now: number }): Promise<boolean> {
    const { session, job, now } = input;
    if (job.leaseExpiresAt === null) return job.state !== "pending" && job.state !== "retry";
    if (job.leaseExpiresAt > now) return false;
    const result = await session.query({ text: "UPDATE job SET state='reconcile',lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND tenant_id=$2 AND lease_expires_at <= $3 RETURNING *",
        values: [job.id, job.tenantId, now] });
    if (!result.rows[0]) return false;
    await appendTransition({ session, job: sqlJob({ row: result.rows[0] }), event: "recovery", now });
    return true;
}

/** Inline claims use the existing job/attempt journal and require a serialized write transaction. */
export function createSqlInlineClaims(required: { database: UnitOfWork; clock: ClockPort; ids: IdPort }) {
    const { database, clock } = required;
    async function transact<T>(input: { work: (input: { session: SqlSession }) => Promise<Outcome<T>> }): Promise<Outcome<T>> {
        try { return await database.transaction(input); }
        catch (error) { return storeFailure({ error: storeError({ error }) ?? error }); }
    }
    const now = () => { const time = clock.now({}); validateTime({ now: time }); return time; };
    return {
        claim(input: { context: CallContext; parentId: string; job: JobRequest; leaseMs: number; validateParent(input: { session: SqlSession; job: JobRequest }): Promise<boolean> }) {
            return transact<EnqueueResult>({ work: async ({ session }) => {
                const parent = await find({ session, tenantId: jobTenant(input), key: "id", value: input.parentId });
                if (!parent)
                    return jobFailure({ code: "forbidden", message: "Parent job binding unavailable" });
                const child = await enqueueInlineJob({ ...required, ...input, database: session }, { async beforeInsert() {
                    if (!await input.validateParent({ session, job: decodeRequest({ request: parent }).job }))
                        throw new JobStoreError({ code: "forbidden", message: "Parent job binding unavailable" });
                    const current = await latest({ session, job: parent, journal: "claim" });
                    if (current?.event_type === "inline_claim") throw new JobStoreError({ code: "conflict", message: "Parent job already claimed" });
                } });
                if (child.ok && child.value.kind === "inserted")
                    await appendTransition({ session, job: parent, event: "inline_claim", evidenceId: child.value.job.id, now: now() });
                return child;
            } });
        },
        read(input: { context: CallContext; key: string; handler: string }) {
            return transact({ work: async ({ session }) => {
                const job = await find({ session, tenantId: jobTenant(input), key: "idempotency_key", value: input.key });
                if (!job || job.operation !== input.handler) return { ok: true as const, value: null };
                const handoff = await latest({ session, job, journal: "handoff" });
                return { ok: true as const, value: { jobId: job.id, request: decodeRequest({ request: job }).job, handedOff: !!handoff } };
            } });
        },
        handoff(input: Pair & { token: LeaseFence["token"]; first: boolean }) {
            return transact({ work: async ({ session }) => {
                const current = await pair({ ...input, session });
                if (!current?.owns) return jobFailure({ code: "conflict", message: "Inline claim lost" });
                const { child } = current;
                const marked = await latest({ session, job: child, journal: "handoff" });
                const time = now();
                if (input.first === !!marked || child.state !== "dispatching" || !isFenced({ job: child, fence: { id: child.id, tenantId: child.tenantId, token: input.token, now: time } }))
                    return jobFailure({ code: "conflict", message: "Inline handoff fence denied" });
                if (input.first) await appendTransition({ session, job: child, event: "inline_handoff", now: time, evidenceId: input.parentId });
                return { ok: true as const, value: undefined };
            } });
        },
        observe(input: Pair & { observation: Observation }) {
            return transact({ work: async ({ session }) => {
                const current = await pair({ ...input, session });
                if (!current) return jobFailure({ code: "forbidden", message: "Inline claim unavailable" });
                const { parent, child, owns } = current;
                const marked = !!await latest({ session, job: child, journal: "handoff" });
                const time = now();
                const release = !marked && owns && input.observation === "unchanged" && await fenceExpired({ session, job: child, now: time });
                const observation = input.observation === "unchanged" && (marked || (owns && !release)) ? "unknown" : input.observation;
                const prior = await latest({ session, job: child, journal: "observation" });
                if (prior?.evidence_id !== observation)
                    await appendTransition({ session, job: child, event: "inline_observation", evidenceId: observation, now: time });
                if (release)
                    await appendTransition({ session, job: parent, event: "inline_release", evidenceId: child.id, now: time });
                return { ok: true as const, value: observation };
            } });
        },
    };
}
