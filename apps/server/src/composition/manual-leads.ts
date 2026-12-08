import { createHash } from 'node:crypto';
import { normalizeEmail, normalizePhoneE164, type IdentifierInput } from '@open-marketing/contacts';
import { manualLeadAddSchema, parseBoundary, type CallContext, type CallOptions, type ManualLeadAdd, type Outcome, type SqlSession } from '@open-marketing/contracts';
import { createLeadsService, createSqlLeadsRepo, type Lead } from '@open-marketing/leads';
import { bindIdentity, processingAllowed } from './identity.js';
import { findLeadSubjects } from './lead-identities.js';
import { localFailure } from './local-auth.js';

type Dependencies = Parameters<typeof bindIdentity>[0] & { reads: Parameters<typeof bindIdentity>[0]['unit'] };
type Entry = { context: CallContext; row: ManualLeadAdd; sourceId: string };
const unattributed = { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' } as const;

/** Bind local lead entry to existing identity, erasure and lead storage. An inbox declaration does
 * not create any canonical consent record. No contact address is stored in the lead projection. */
export function bindManualLeads(deps: Dependencies) {
    async function add(input: Entry, options?: CallOptions): Promise<Outcome<Lead>> {
        const parsed = parseBoundary({ schema: manualLeadAddSchema, input: input.row });
        if (!parsed.ok) return parsed;
        const identifiers = contactIdentifiers({ row: parsed.value });
        if (!identifiers.ok) return identifiers;
        const target = { context: input.context, identifiers: identifiers.value, digestKey: deps.digestKey };
        const hints = await findLeadSubjects({ ...target, unit: deps.reads }, options);
        if (!hints.ok) return hints;
        return deps.subjectLane.run({ context: input.context, subjectIds: hints.value, work: held =>
            deps.unit.transaction({ work: ({ session }) => capture({ ...target, ...input, row: parsed.value, session, deps, ...held }, options) }) }, options);
    }
    return { add };
}

function contactIdentifiers({ row }: { row: ManualLeadAdd }): Outcome<IdentifierInput[]> {
    const identifiers: IdentifierInput[] = [];
    if (row.email) {
        const email = normalizeEmail({ raw: row.email });
        if (!email.ok) return email;
        identifiers.push({ kind: 'email', raw: email.value });
    }
    if (row.phone) {
        const phone = normalizePhoneE164({ raw: row.phone });
        if (!phone.ok) return phone;
        identifiers.push({ kind: 'phone', raw: phone.value });
    }
    return { ok: true, value: identifiers };
}

async function capture(input: Entry & { session: SqlSession; deps: Dependencies; identifiers: IdentifierInput[]; subjectIds: readonly string[] }, options?: CallOptions): Promise<Outcome<Lead>> {
    const { deps, context, session, identifiers } = input;
    const current = await findLeadSubjects({ context, unit: session, digestKey: deps.digestKey, identifiers }, options);
    if (!current.ok) return current;
    if (current.value.some(id => !input.subjectIds.includes(id))) return localFailure({ code: 'conflict', message: 'Contact changed. Refresh the inbox before retrying.' });
    const identity = bindIdentity({ ...deps, unit: session });
    const contact = await identity.contacts.upsert({ context, identifiers }, options);
    if (!contact.ok) return contact;
    const subjectId = contact.value.subjectId;
    const allowed = await processingAllowed({ policy: identity.policy, context, subjectId });
    if (!allowed.ok) return allowed;
    if (!allowed.value) return localFailure({ code: 'forbidden', message: 'Contact processing is blocked.' });
    const { name, source, consent } = input.row;
    const ref = createHash('sha256').update(input.sourceId).digest('hex');
    const leads = createLeadsService({ repo: createSqlLeadsRepo({ unitOfWork: session }), clock: deps.clock, ids: deps.ids });
    return leads.capture({ context, subjectId, source: { kind: 'manual', ref }, occurredAt: deps.clock.now({}),
        attribution: unattributed, manual: { name, source, consent } }, options);
}
