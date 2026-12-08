import { createSqlContactRepo, identifierDigest, type IdentifierInput } from '@open-marketing/contacts';
import type { CallContext, CallOptions, Outcome, UnitOfWork } from '@open-marketing/contracts';

/** Find prior subject roots before locking and recheck inside the transaction. At most two identifiers. */
export async function findLeadSubjects(required: {
    context: CallContext; identifiers: readonly IdentifierInput[]; unit: UnitOfWork; digestKey: Uint8Array;
}, options?: CallOptions): Promise<Outcome<string[]>> {
    const repo = createSqlContactRepo({ uow: required.unit });
    const subjects = new Set<string>();
    for (const { kind, raw } of required.identifiers) {
        const digest = identifierDigest({ kind, normalizedValue: raw, key: required.digestKey, keyVersion: 'local-v1' });
        if (!digest.ok) return digest;
        const found = await repo.findByDigest({ context: required.context, kind, identifierDigest: digest.value }, options);
        if (!found.ok) return found;
        if (found.value) subjects.add(found.value.subjectId);
    }
    return { ok: true, value: [...subjects] };
}
