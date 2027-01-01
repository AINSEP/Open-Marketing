/** The usage switch and the random install ID, kept together in one owner setting. */
import { z } from 'zod';
import type { IdPort, ProductUsageSettings, Scope, SqlSession } from '@open-marketing/contracts';

const key = 'usage.sharing';
const storedSchema = z.strictObject({ enabled: z.boolean(), installationId: z.string().min(1).max(64) });
export type StoredUsage = z.infer<typeof storedSchema>;
/** What Settings and the assistant may do with the switch. */
export type UsageSwitch = {
    settings(required: Record<string, never>): ProductUsageSettings;
    setSettings(required: ProductUsageSettings): Promise<ProductUsageSettings>;
};
type Target = { db: Pick<SqlSession, 'query'>; scope: Scope };

export async function writeStoredUsage({ db, scope, value }: Target & { value: StoredUsage }): Promise<void> {
    await db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
        ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=excluded.value_json`,
        values: [scope.ownerId, scope.workspaceId, key, JSON.stringify(value)] });
}

function parseStored({ raw }: { raw: unknown }): StoredUsage | undefined {
    try { return storedSchema.safeParse(JSON.parse(String(raw))).data; }
    catch { /* Malformed preferences cannot establish permission to share usage. */ return undefined; }
}

/** The saved setting; the first run saves a new random ID with sharing on. */
export async function readStoredUsage({ db, scope, ids }: Target & { ids: IdPort }): Promise<StoredUsage> {
    const result = await db.query({ text: 'SELECT value_json FROM om_owner_settings WHERE owner_id=$1 AND workspace_id=$2 AND key=$3',
        values: [scope.ownerId, scope.workspaceId, key] });
    const stored = parseStored({ raw: result.rows[0]?.value_json });
    if (stored) return stored;
    const value = { enabled: true, installationId: ids.next({}) };
    await writeStoredUsage({ db, scope, value });
    return value;
}
