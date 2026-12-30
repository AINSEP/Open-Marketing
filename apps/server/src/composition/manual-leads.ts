import { createHash, createHmac } from 'node:crypto';
import { normalizeEmail, createSqlContactRepo, type IdentifierInput } from '@open-marketing/contacts';
import { manualLeadAddSchema, parseBoundary, phoneValidationReason, type CallContext, type CallOptions, type ManualLeadAdd, type Outcome, type SqlSession } from '@open-marketing/contracts';
import { createSqlLeadsRepo, hasLeadForSubjects, type Lead } from '@open-marketing/leads';
import { createSqlMetricsRepo } from '@open-marketing/measure';
import { bindIdentity, processingAllowed } from './identity.js';
import { findLeadSubjects } from './lead-identities.js';
import { captureLeadWithAlert, latestPaidTouch } from './forms.js';
import { workspacePhone } from '../owner-language.js';
import { localFailure } from './local-auth.js';

type Dependencies = Parameters<typeof bindIdentity>[0] & { reads: Parameters<typeof bindIdentity>[0]['unit']; language?: Parameters<typeof workspacePhone>[0]['language'] };
type Entry = { context: CallContext; row: ManualLeadAdd; sourceId: string };
type ImportEntry = Entry & { tag?: string; occurredAt?: number };
type PhoneWarning = { path: 'phone'; reason: typeof phoneValidationReason };
type StoredLead = { lead: Lead | null; warnings?: PhoneWarning[] };
type Target = { context: CallContext; identifiers: IdentifierInput[]; digestKey: Uint8Array };

/** Bind local lead entry to existing identity, erasure and lead storage. An inbox declaration does
 * not create any canonical consent record. No contact address is stored in the lead projection. */
export function bindManualLeads(deps: Dependencies) {
    async function save(input: ImportEntry & { skipExisting: boolean }, options?: CallOptions): Promise<Outcome<StoredLead>> {
        const parsed = parseBoundary({ schema: manualLeadAddSchema, input: input.row });
        if (!parsed.ok) return parsed;
        const { enquiredAt } = parsed.value;
        if (enquiredAt !== undefined && Date.parse(enquiredAt) > deps.clock.now({})) return localFailure({ code: 'invalid_input', message: 'The enquiry time cannot be in the future.' });
        const identifiers = await contactIdentifiers({ ...input, row: parsed.value, language: deps.language });
        if (!identifiers.ok) return identifiers;
        const target = { context: input.context, identifiers: identifiers.value.identifiers, digestKey: deps.digestKey };
        const hints = await findLeadSubjects({ ...target, unit: deps.reads }, options);
        if (!hints.ok) return hints;
        const result = await deps.subjectLane.run({ context: input.context, subjectIds: hints.value, work: held =>
            deps.unit.transaction({ work: ({ session }) => capture({ ...target, ...input, row: parsed.value, session, deps, ...held }, options) }) }, options);
        const { warnings } = identifiers.value;
        return result.ok && warnings ? { ok: true, value: { ...result.value, warnings } } : result;
    }
    async function add(input: Entry & { skipExisting?: boolean }, options?: CallOptions): Promise<Outcome<Lead & { warnings?: PhoneWarning[] }>> {
        const result = await save({ ...input, skipExisting: input.skipExisting ?? false }, options);
        if (!result.ok) return result;
        const { lead, warnings } = result.value;
        return lead ? { ok: true, value: warnings ? { ...lead, warnings } : lead } : localFailure({ code: 'conflict', message: 'The lead already exists.' });
    }
    async function inspect(input: { context: CallContext; row: ManualLeadAdd }, options?: CallOptions) {
        const identifiers = await contactIdentifiers({ ...input, language: deps.language });
        if (!identifiers.ok) return identifiers;
        const target = { context: input.context, identifiers: identifiers.value.identifiers, digestKey: deps.digestKey };
        return deps.reads.transaction({ work: async ({ session }) => {
            const roots = await findLeadSubjects({ ...target, unit: session }, options);
            if (!roots.ok) return roots;
            const existing = await hasExistingLead({ context: input.context, session, roots: roots.value }, options);
            return existing.ok ? { ok: true as const, value: { exists: existing.value, identifiers: identifiers.value.identifiers, roots: roots.value } } : existing;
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

async function contactIdentifiers({ row, context, language }: { row: ManualLeadAdd; context: CallContext; language?: Dependencies['language'] })
    : Promise<Outcome<{ identifiers: IdentifierInput[]; warnings?: PhoneWarning[] }>> {
    const identifiers: IdentifierInput[] = [];
    if (row.email) {
        const email = normalizeEmail({ raw: row.email });
        if (!email.ok) return email;
        identifiers.push({ kind: 'email', raw: email.value });
    }
    if (row.phone) {
        const phone = await workspacePhone({ raw: row.phone, path: 'phone', scope: context.scope, language });
        if (!phone.ok) return phone.error.code === 'invalid_input' && identifiers.length
            ? { ok: true, value: { identifiers, warnings: [{ path: 'phone', reason: phoneValidationReason }] } } : phone;
        identifiers.push({ kind: 'phone', raw: phone.value });
    }
    return { ok: true, value: { identifiers } };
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
    const identity = bindIdentity({ ...deps, unit: session }, { observedCampaigns: {
        observed: (i, o) => createSqlMetricsRepo({ database: session }).observedCampaigns(i, o),
    } });
    const contact = await identity.contacts.upsert({ context, identifiers }, options);
    if (!contact.ok) return contact;
    const subjectId = contact.value.subjectId;
    const allowed = await processingAllowed({ policy: identity.policy, context, subjectId });
    if (!allowed.ok) return allowed;
    if (!allowed.value) return localFailure({ code: 'forbidden', message: 'Contact processing is blocked.' });
    const { name, source, consent, kind = 'manual', enquiredAt } = input.row;
    const occurredAt = input.occurredAt ?? (enquiredAt === undefined ? deps.clock.now({}) : Date.parse(enquiredAt));
    const attribution = await enquiryAttribution({ identity, context, subjectId, kind, occurredAt }, options);
    const ref = createHash('sha256').update(input.sourceId).digest('hex');
    const result = await captureLeadWithAlert({ ...deps, session, capture: { context, subjectId,
        source: { kind, ref }, occurredAt, attribution, manual: { name, source, consent },
    } }, options);
    if (!result.ok) return result;
    if (input.tag) {
        const tagged = await createSqlLeadsRepo({ unitOfWork: session }).changeTag({ context, leadIds: [result.value.leadId], tag: input.tag, changeId: ref, present: true }, options);
        if (!tagged.ok) return tagged;
    }
    return { ok: true, value: { lead: result.value } };
}

/** A call or booking takes only this contact's own paid touch at or before the enquiry, from the 30
 * days before it. A manual entry, or a touch read that fails, stays unattributed. */
async function enquiryAttribution(required: { identity: ReturnType<typeof bindIdentity>; context: CallContext; subjectId: string;
    kind: NonNullable<ManualLeadAdd['kind']>; occurredAt: number }, options?: CallOptions) {
    const { identity, context, subjectId, kind, occurredAt } = required;
    if (kind === 'manual') return latestPaidTouch({ touches: [] });
    const touches = await identity.webEvents.touchesFor({ context, subjectId,
        window: { start: Math.max(0, occurredAt - 30 * 86400000), end: occurredAt + 1 }, limit: 100 }, options);
    return latestPaidTouch({ touches: touches.ok ? touches.value : [] });
}
