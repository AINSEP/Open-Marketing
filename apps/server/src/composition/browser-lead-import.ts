import { timingSafeEqual } from 'node:crypto';
import { redactSecrets } from '@jini-ai/core';
import { epochSchema, manualLeadAddSchema, type CallContext, type CallOptions, type ManualLeadAdd, type Outcome } from '@open-marketing/contracts';
import { leadTagSchema } from '@open-marketing/leads';
import { z } from 'zod';
import type { bindManualLeads } from './manual-leads.js';
import { localFailure } from './local-auth.js';

type Manual = Pick<ReturnType<typeof bindManualLeads>, "inspect" | "previewSignature" | "now" | "importRow">;
const { name, email, phone, source } = manualLeadAddSchema.shape;
const browserRow = z.strictObject({ name, email, phone, source }).refine(row => !!row.email || !!row.phone, 'An observed email or international phone number is required.');
export const leadRowsSchema = z.strictObject({ rows: z.array(browserRow).min(1).max(1000).describe('Observed contact rows in their original order.'), tag: leadTagSchema.describe('Inbox tag to apply to newly saved leads.') });
const tokenSchema = z.string().max(8192).regex(/^[\w-]+\.[a-f0-9]{64}$/);
export const leadRowsCommitSchema = leadRowsSchema.extend({ previewToken: tokenSchema.describe('Unexpired token returned by the preview for these exact rows and tag.') });

const planSchema = z.strictObject({ expires: epochSchema, eligible: z.array(z.int().min(0).max(999)).max(1000) });
type Batch = z.infer<typeof leadRowsSchema> & { context: CallContext };
type Preview = z.infer<typeof planSchema>;

export function importRow(input: { row: { name?: string; source?: string; email?: string; phone?: string; consent?: string } }) {
    const { name, source, email, phone, consent } = input.row;
    return manualLeadAddSchema.safeParse({
        name: name && redactSecrets({ input: name }), source: source && redactSecrets({ input: source }),
        email, phone, consent: consent ?? 'unknown',
    });
}
function browserRowInput(input: { row: z.infer<typeof browserRow> }): ManualLeadAdd {
    // Fields are already parsed at the tool boundary. No source or page grants consent.
    const parsed = importRow(input);
    if (!parsed.success) throw new Error('Invalid browser lead row');
    return parsed.data;
}
async function plan(input: Batch & { manual: Manual }, options?: CallOptions): Promise<Outcome<number[]>> {
    const eligible: number[] = [], seen = new Set<string>();
    for (const [index, row] of input.rows.entries()) {
        const checked = await input.manual.inspect({ context: input.context, row: browserRowInput({ row }) }, options);
        if (!checked.ok) return checked;
        if (markFirst({ state: checked.value, seen })) eligible.push(index);
    }
    return { ok: true, value: eligible };
}
function markFirst({ state, seen }: { state: Extract<Awaited<ReturnType<Manual['inspect']>>, { ok: true }>['value']; seen: Set<string> }) {
    const keys = [...state.identifiers.map(identifier => JSON.stringify([identifier.kind, identifier.raw])),
        ...state.roots.map(id => JSON.stringify(['root', id]))];
    if (state.exists || keys.some(key => seen.has(key))) return false;
    for (const key of keys) seen.add(key);
    return true;
}

function signature(input: Batch & { manual: Manual; payload: string }) {
    return input.manual.previewSignature({ context: input.context,
        manifest: JSON.stringify([input.payload, input.tag, input.rows.map(row => browserRowInput({ row }))]) });
}
function encode(input: Batch & { manual: Manual; preview: Preview }) {
    const payload = Buffer.from(JSON.stringify(input.preview)).toString('base64url');
    return payload + '.' + signature({ ...input, payload });
}
function decode(input: Batch & { manual: Manual; previewToken: string }): Outcome<Preview> {
    try {
        const [payload, provided] = tokenSchema.parse(input.previewToken).split('.');
        const expected = signature({ ...input, payload });
        if (!timingSafeEqual(Buffer.from(expected), Buffer.from(provided))) return invalidPreview();
        const value = planSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
        return value.expires <= input.manual.now() ? invalidPreview() : { ok: true, value };
    } catch { return invalidPreview(); }
}
function invalidPreview() {
    return localFailure<never>({ code: 'forbidden', message: 'The Lead preview expired or changed. Preview these rows again before importing.' });
}

async function commit(input: Batch & { manual: Manual; previewToken: string; operationId: string }, options?: CallOptions) {
    const verified = decode(input);
    if (!verified.ok) return verified;
    let added = 0, skipped = input.rows.length - verified.value.eligible.length;
    const rejected: { row: number; reason: string }[] = [];
    for (const index of verified.value.eligible) {
        if (options?.signal?.aborted) break;
        const row = browserRowInput({ row: input.rows[index] });
        const result = await input.manual.importRow({ context: input.context, tag: input.tag, row,
            sourceId: JSON.stringify(['browser-lead-import', input.operationId, index]) }, options);
        if (!result.ok) rejected.push({ row: index + 1, reason: result.error.code });
        else if (result.value.lead) added++;
        else skipped++;
    }
    return { ok: true as const, value: { added, skipped, rejected, cancelled: options?.signal?.aborted === true } };
}
/** Browser rows are data. Preview stages a short-lived, signed eligible-row manifest;
 * commit can only process that same scoped selection and rechecks duplicate/erasure state. */
export function bindBrowserLeadImport({ manual }: { manual: Manual }) {
    return {
        async previewRows(input: Batch, options?: CallOptions) {
            const result = await plan({ ...input, manual }, options);
            if (!result.ok) return result;
            const rows = input.rows.length;
            const previewToken = encode({ ...input, manual, preview: { eligible: result.value, expires: manual.now() + 15 * 60_000 } });
            return { ok: true as const, value: { previewToken, rows, new: result.value.length, existing: rows - result.value.length, consent: 'unknown' } };
        },
        commitRows(input: Batch & { previewToken: string; operationId: string }, options?: CallOptions) {
            return commit({ ...input, manual }, options);
        },
    };
}
