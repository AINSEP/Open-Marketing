import type { CredentialSqlPort } from '@open-marketing/credentials';
import type { CallContext } from '@open-marketing/contracts';

export type ReadAddonChoices = (input: { context: CallContext; digests: readonly string[] }) => Promise<readonly string[]>;

/** Choose only the latest intent of each possible value. General audit pagination can exhaust
 * its limit on unrelated activity before reaching a single add-on toggle. */
export function readSqlAddonChoices({ db }: { db: CredentialSqlPort }): ReadAddonChoices {
    return async ({ context, digests }) => {
        const rows = await db.query({ text: `SELECT arguments_digest FROM audit_entry
            WHERE owner_id=$1 AND workspace_id=$2 AND kind='intent'
            AND arguments_digest IN (SELECT value FROM json_each($3))
            GROUP BY arguments_digest ORDER BY MAX(sequence)`,
            values: [context.scope.ownerId, context.scope.workspaceId, JSON.stringify(digests)] });
        return rows.rows.flatMap(row => typeof row.arguments_digest === 'string' ? [row.arguments_digest] : []);
    };
}
