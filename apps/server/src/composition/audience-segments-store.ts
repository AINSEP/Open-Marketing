import { toolPage } from './tool-page.js';
import { z } from 'zod';
import { localFailure } from './local-auth.js';
import { idSchema, type CallContext, type Outcome, type SqlSession } from '@open-marketing/contracts';
import { leadStageSchema, leadTagSchema } from '@open-marketing/leads';

export const segmentRulesSchema = z.strictObject({
    stage: leadStageSchema.optional().describe('Only leads at this stage.'), tags: z.array(leadTagSchema).min(1).max(5).optional().describe('Tags a lead must all have to match.'),
    source: z.string().trim().min(1).max(200).optional().describe('Exact manual source to filter on.'), query: z.string().trim().min(1).max(100).optional().describe('Text to match against lead name or source.'),
    createdWithinDays: z.number().int().min(1).max(365).optional().describe('Only include leads created within this rolling number of days.'),
}).refine(rules => Object.keys(rules).length > 0, 'A segment needs at least one rule');
export const segmentKey = z.strictObject({ segmentId: idSchema.describe('ID of a segment returned by the segments list.'), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1).describe('Current revision of the selected segment.') });
export const saveInput = z.strictObject({ name: z.string().trim().min(1).max(120).regex(/^[^\r\n]+$/).describe('Name shown in the segments list.'), rules: segmentRulesSchema.describe('Lead filters to evaluate as this segment.'), edit: segmentKey.optional().describe('Existing segment and revision to change. Omit to create.') });
const stored = z.strictObject({ name: saveInput.shape.name, rules: segmentRulesSchema });
const row = z.strictObject({ segmentId: idSchema, revision: segmentKey.shape.revision, payload: z.string().max(8000) });

export type SegmentRules = z.infer<typeof segmentRulesSchema>;
export type Segment = z.infer<typeof stored> & { segmentId: string; revision: number };
type Scope = { context: CallContext };
type Query = Scope & { session: SqlSession };

const columns = 'segment_id AS segmentId, revision, payload';
const scopeValues = ({ context }: Scope) => [context.scope.ownerId, context.scope.workspaceId];
const stale = () => localFailure<never>({ code: 'conflict', message: 'This segment changed. List segments again and use its current revision.' });
export const missing = () => localFailure<never>({ code: 'unavailable', message: 'No audience segment with that ID in this workspace.' });

function readRow({ value }: { value: unknown }): Segment {
    const { payload, ...identity } = row.parse(value);
    return { ...identity, ...stored.parse(JSON.parse(payload)) };
}

export async function current(input: Query & { segmentId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_audience_segment WHERE owner_id=$1 AND workspace_id=$2 AND segment_id=$3',
        values: [...scopeValues(input), input.segmentId] });
    return result.rows[0] ? readRow({ value: result.rows[0] }) : null;
}

export async function save(input: Query & { value: z.infer<typeof saveInput>; operationId?: string }): Promise<Outcome<Segment>> {
    const { edit, ...data } = input.value;
    if (edit) {
        const result = await input.session.query({ text: 'UPDATE server_audience_segment SET revision=$4, payload=$5 WHERE owner_id=$1 AND workspace_id=$2 AND segment_id=$3 AND revision=$6 RETURNING revision',
            values: [...scopeValues(input), edit.segmentId, edit.revision + 1, JSON.stringify(data), edit.revision] });
        return result.rows.length ? { ok: true as const, value: { ...data, segmentId: edit.segmentId, revision: edit.revision + 1 } } : stale();
    }
    if (!input.operationId) return localFailure({ code: 'invalid_input', message: 'A stable segment operation ID is required.' });
    const result = await input.session.query({ text: 'INSERT INTO server_audience_segment(owner_id,workspace_id,segment_id,revision,payload) VALUES ($1,$2,$3,1,$4) ON CONFLICT DO NOTHING RETURNING revision',
        values: [...scopeValues(input), input.operationId, JSON.stringify(data)] });
    return result.rows.length ? { ok: true as const, value: { ...data, segmentId: input.operationId, revision: 1 } } : stale();
}

export async function list(input: Query & { cursor?: string; limit?: number }) {
    const limit = input.limit ?? 50;
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_audience_segment WHERE owner_id=$1 AND workspace_id=$2 AND segment_id>$3 ORDER BY segment_id LIMIT $4',
        values: [...scopeValues(input), input.cursor ?? '', limit + 1] });
    const records = result.rows.map(value => readRow({ value }));
    return { ok: true as const, value: toolPage({ rows: records, limit, cursorOf: ({ row }) => row.segmentId }) };
}

export async function remove(input: Query & { value: z.infer<typeof segmentKey> }) {
    const result = await input.session.query({ text: 'DELETE FROM server_audience_segment WHERE owner_id=$1 AND workspace_id=$2 AND segment_id=$3 AND revision=$4 RETURNING segment_id',
        values: [...scopeValues(input), input.value.segmentId, input.value.revision] });
    return result.rows.length ? { ok: true as const, value: { segmentId: input.value.segmentId, deleted: true } } : stale();
}

/** The leads list query for a segment; extra tags beyond the first are matched after the read. */
