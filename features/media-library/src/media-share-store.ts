import { epochSchema, idSchema, mediaShareUrlSchema, type CallContext, type SqlSession } from '@open-marketing/contracts';
import { z } from 'zod';

const share = z.object({ provider: idSchema, connectionId: idSchema, operationId: idSchema,
    createdAt: epochSchema, expiresAt: epochSchema.nullable(), remoteRef: z.string().min(1).max(512).nullable(), url: mediaShareUrlSchema.nullable() });
type Share = z.infer<typeof share>;
type Target = { context: CallContext; mediaId: string; provider: string };
export type ShareReservation = Target & Pick<Share, 'connectionId' | 'operationId' | 'createdAt' | 'expiresAt'>;

function scope({ context, mediaId }: Omit<Target, 'provider'>) {
    return [context.scope.ownerId, context.scope.workspaceId, mediaId];
}
const scoped = 'owner_id=$1 AND workspace_id=$2 AND media_id=$3';
const projection = 'provider, connection_id AS "connectionId", operation_id AS "operationId", created_at AS "createdAt", expires_at AS "expiresAt", remote_ref AS "remoteRef", url';

export function createMediaShareStore({ db }: { db: Pick<SqlSession, 'query'> }) {
    return {
        async list(input: Omit<Target, 'provider'>) {
            const { rows } = await db.query({ text: 'SELECT ' + projection + ' FROM server_media_share WHERE ' + scoped + ' ORDER BY created_at LIMIT 10', values: scope(input) });
            return share.array().parse(rows);
        },
        async find(input: Target) {
            const { rows: [row] } = await db.query({ text: 'SELECT ' + projection + ' FROM server_media_share WHERE ' + scoped + ' AND provider=$4', values: [...scope(input), input.provider] });
            return row ? share.parse(row) : null;
        },
        async reserve(input: ShareReservation) {
            const result = await db.query({ text: 'INSERT INTO server_media_share (owner_id, workspace_id, media_id, provider, connection_id, operation_id, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING provider',
                values: [...scope(input), input.provider, input.connectionId, input.operationId, input.createdAt, input.expiresAt] });
            return result.rows.length === 1;
        },
        async uploaded(input: Target & Pick<Share, 'operationId' | 'remoteRef'>) {
            const result = await db.query({ text: 'UPDATE server_media_share SET remote_ref=$6 WHERE ' + scoped + ' AND provider=$4 AND operation_id=$5 RETURNING provider',
                values: [...scope(input), input.provider, input.operationId, input.remoteRef] });
            if (!result.rows.length) throw new Error('Media share reservation was lost');
        },
        async published(input: Target & Pick<Share, 'operationId' | 'url' | 'expiresAt'>) {
            const result = await db.query({ text: 'UPDATE server_media_share SET url=$6, expires_at=$7 WHERE ' + scoped + ' AND provider=$4 AND operation_id=$5 RETURNING provider',
                values: [...scope(input), input.provider, input.operationId, input.url, input.expiresAt] });
            if (!result.rows.length) throw new Error('Media share reservation was lost');
        },
        async remove(input: Target & Pick<Share, 'operationId'>) {
            await db.query({ text: 'DELETE FROM server_media_share WHERE ' + scoped + ' AND provider=$4 AND operation_id=$5',
                values: [...scope(input), input.provider, input.operationId] });
        },
    };
}
