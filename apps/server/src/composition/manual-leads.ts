import { createHash, createHmac } from 'node:crypto';
import { normalizeEmail, normalizePhoneE164, createSqlContactRepo, type IdentifierInput } from '@open-marketing/contacts';
import { manualLeadAddSchema, parseBoundary, type CallContext, type CallOptions, type ManualLeadAdd, type Outcome, type SqlSession } from '@open-marketing/contracts';
import { createLeadsService, createSqlLeadsRepo, hasLeadForSubjects, type Lead } from '@open-marketing/leads';
import { bindIdentity, processingAllowed } from './identity.js';
import { findLeadSubjects } from './lead-identities.js';
import { localFailure } from './local-auth.js';

type Dependencies = Parameters<typeof bindIdentity>[0] & { reads: Parameters<typeof bindIdentity>[0]['unit'] };
type Entry = { context: CallContext; row: ManualLeadAdd; sourceId: string };
type ImportEntry = Entry & { tag?: string };
type StoredLead = { lead: Lead | null };
type Target = { context: CallContext; identifiers: IdentifierInput[]; digestKey: Uint8Array };
const unattributed = { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' } as const;

/** Bind local lead entry to existing identity, erasure and lead storage. An inbox declaration does
 * not create any canonical consent record. No contact address is stored in the lead projection. */
export function bindManualLeads(deps: Dependencies) {
    async function save(input: ImportEntry & { skipExisting: boolean }, options?: CallOptions): Promise<Outcome<StoredLead>> {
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
    async function add(input: Entry, options?: CallOptions): Promise<Outcome<Lead>> {
        const result = await save({ ...input, skipExisting: false }, options);
        if (!result.ok) return result;
        return result.value.lead ? { ok: true, value: result.value.lead } : localFailure({ code: 'conflict', message: 'The lead already exists.' });
    }
    async function inspect(input: { context: CallContext; row: ManualLeadAdd }, options?: CallOptions) {
        const identifiers = contactIdentifiers(input);
        if (!identifiers.ok) return identifiers;
        const target = { context: input.context, identifiers: identifiers.value, digestKey: deps.digestKey };
        return deps.reads.transaction({ work: async ({ session }) => {
            const roots = await findLeadSubjects({ ...target, unit: session }, options);
            if (!roots.ok) return roots;
            const existing = await hasExistingLead({ context: input.context, session, roots: roots.value }, options);
            return existing.ok ? { ok: true as const, value: { exists: existing.value, identifiers: identifiers.value, roots: roots.value } } : existing;
        } });
    }
    function previewSignature(input: { context: CallContext; manifest: string }) {
        const { scope, principal } = input.context;
        const caller = principal.kind === 'agent' ? principal.agentInstanceId : principal.kind;
        return createHmac('sha256', deps.digestKey).update(JSON.stringify(['lead-import-preview.v1', scope.ownerId, scope.workspaceId, caller, input.manifest])).digest('hex');
    }
    return { add, inspect, previewSignature, now: () => deps.clock.now({}),
        importRow: (input: ImportEntry, options?: CallOptions) => save({ ...input, skipExisting: true }, options) };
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

async function hasExistingLead(input: { context: CallContext; session: SqlSession; roots: string[] }, options?: CallOptions): Promise<Outcome<boolean>> {
    if (!input.roots.length) return { ok: true, value: false };
    const repo = createSqlContactRepo({ uow: input.session });
    const ids = new Set(input.roots);
    for (const subjectId of input.roots) {
        const result = await repo.get({ context: input.context, subjectId }, options);
        if (!result.ok) return result;
        for (const row of result.value?.lineage ?? []) ids.add(row.sourceSubjectId);
    }
    return { ok: true, value: await hasLeadForSubjects({ ...input, subjectIds: [...ids] }) };
}

type Capture = Target & ImportEntry & { session: SqlSession; deps: Dependencies; subjectIds: readonly string[]; skipExisting: boolean };
async function capture(input: Capture, options?: CallOptions): Promise<Outcome<StoredLead>> {
    const { deps, context, session, identifiers } = input;
    const current = await findLeadSubjects({ context, unit: session, digestKey: deps.digestKey, identifiers }, options);
    if (!current.ok) return current;
    if (current.value.some(id => !input.subjectIds.includes(id))) return localFailure({ code: 'conflict', message: 'Contact changed. Refresh the inbox before retrying.' });
    if (input.skipExisting) {
        const existing = await hasExistingLead({ context, session, roots: current.value }, options);
        if (!existing.ok) return existing;
        if (existing.value) return { ok: true, value: { lead: null } };
    }
    return captureNew(input, options);
}
async function captureNew(input: Capture, options?: CallOptions): Promise<Outcome<StoredLead>> {
    const { deps, context, session, identifiers } = input;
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
    const result = await leads.capture({ context, subjectId, source: { kind: 'manual', ref }, occurredAt: deps.clock.now({}),
        attribution: unattributed, manual: { name, source, consent } }, options);
    if (!result.ok) return result;
    if (input.tag) {
        const tagged = await leads.changeTag({ context, leadIds: [result.value.leadId], tag: input.tag, changeId: ref, present: true }, options);
        if (!tagged.ok) return tagged;
    }
    return { ok: true, value: { lead: result.value } };
}
