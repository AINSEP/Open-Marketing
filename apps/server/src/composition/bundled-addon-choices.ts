import type { CredentialSqlPort } from '@open-marketing/credentials';
import type { CallContext } from '@open-marketing/contracts';
import { digestArguments } from '@open-marketing/safety';

export const addonOperatorPrefix = 'operator:';

function choiceDigests(required: { pluginIds: readonly string[] }) {
    const choices = new Map<string, { pluginId: string; enabled: boolean }>();
    for (const pluginId of required.pluginIds) {
        for (const enabled of [true, false]) {
            const operation = enabled ? 'enable.requested' : 'disable.requested';
            const digest = digestArguments({ arguments: { operation, pluginId } });
            if (digest.ok) choices.set(digest.value, { pluginId, enabled });
        }
    }
    return choices;
}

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

/** Recover explicit disables; an unavailable audit must not silently undo one. */
export async function legacyDisabledAddons({ context, pluginIds, readChoices }: { context: CallContext;
    pluginIds: readonly string[]; readChoices?: ReadAddonChoices }): Promise<ReadonlySet<string> | undefined> {
    if (!pluginIds.length) return new Set();
    if (!readChoices) return undefined;
    const choices = choiceDigests({ pluginIds });
    const history = await readChoices({ context, digests: [...choices.keys()] }).catch(() => { /* Unavailable history stays distinct from a history with no disables. */ return undefined; });
    if (!history) return undefined;
    const disabled = new Set<string>();
    for (const digest of history) {
        const choice = choices.get(digest);
        if (!choice) continue;
        if (choice.enabled) disabled.delete(choice.pluginId);
        else disabled.add(choice.pluginId);
    }
    return disabled;
}
