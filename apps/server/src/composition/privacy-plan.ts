import { createSubjectErasure, type ErasureLocator, type ErasureRecord, type ErasureRepo } from '@jini-ai/infra/subject-erasure';
import type { ClockPort, Outcome } from '@open-marketing/contracts';
import { phases, type ErasurePhasePlanPort, type ErasureRequest } from '@open-marketing/privacy';

const steps = phases.map(id => ({ id, version: 1 }));

/** OM's existing row is the phase ledger. Its durable phase identifies the committed revision. */
function phaseRecord(required: { request: ErasureRequest; locator: ErasureLocator }): ErasureRecord {
    const { request, locator } = required;
    if (request.status !== 'complete') return { locator, steps, revision: phases.indexOf(request.phase), receipt: null };
    return { locator, steps, revision: steps.length, receipt: {
        requestId: request.requestId, completedAtMs: request.attestedAt ?? 0, completedStepIds: phases,
    } };
}

/** Resume an already admitted request under the server's subject lane. No second ledger is written. */
export function bindErasurePhasePlan(required: { clock: ClockPort }): ErasurePhasePlanPort {
    return { async advance(input) {
        const { ownerId, workspaceId } = input.request.scope;
        const locator = { requestId: input.request.requestId, subject: {
            scope: JSON.stringify([ownerId, workspaceId]), id: input.request.subjectId,
        } };
        let committed = input.request;
        let result: Outcome<ErasureRequest> = { ok: true, value: committed };

        function read(candidate: ErasureLocator): ErasureRecord | null {
            const matches = candidate.requestId === locator.requestId && candidate.subject.id === locator.subject.id && candidate.subject.scope === locator.subject.scope;
            return matches ? phaseRecord({ request: committed, locator }) : null;
        }

        // This repository is authorized for exactly the already-admitted locator.
        const repo: ErasureRepo = {
            async intake({ locator: candidate }) { return read(candidate); },
            async read(candidate) { return read(candidate); },
            async scanUnfinished({ scope, limit, afterRequestId }) {
                const visible = scope === locator.subject.scope && committed.status !== 'complete';
                const after = afterRequestId === undefined || locator.requestId > afterRequestId;
                return visible && after && limit > 0 ? [locator] : [];
            },
            async checkpoint(checkpoint) {
                const current = read(checkpoint.locator);
                if (!current || current.receipt || current.revision !== checkpoint.expectedRevision || !result.ok) return null;
                const request = result.value;
                // A receipt is only issued for the last step. All earlier revisions have a following phase.
                result = await input.checkpoint(checkpoint.receipt ? { request, attestedAt: checkpoint.receipt.completedAtMs }
                    : { request, nextPhase: phases[checkpoint.expectedRevision + 1] });
                if (!result.ok) return null;
                committed = result.value;
                return phaseRecord({ request: committed, locator });
            },
        };
        const plan = createSubjectErasure({ repo, clock: { nowMs: () => required.clock.now({}) },
            withSubjectLane: ({ run }) => run(),
            participants: steps.map(step => ({ ...step, async run() {
                result = await input.run({ phase: step.id });
                if (!result.ok) return 'pending';
                const checkpoints = result.value.participants.filter(item => item.phase === step.id);
                return checkpoints.every(item => item.status === 'complete') ? 'completed' : 'pending';
            } })),
        });
        await plan.resume(locator);
        return result;
    } };
}
