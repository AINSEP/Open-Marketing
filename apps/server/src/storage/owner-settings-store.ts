import type { Scope, SqlSession } from '@open-marketing/contracts';

type Setting = { db: Pick<SqlSession, 'query'>; scope: Scope; key: string };
type SettingValue = Setting & { value: string };
type SettingEntry = Setting & { entry: string; value: unknown };

export async function readOwnerSetting({ db, scope, key }: Setting) {
    const result = await db.query({ text: 'SELECT value_json FROM om_owner_settings WHERE owner_id=$1 AND workspace_id=$2 AND key=$3',
        values: [scope.ownerId, scope.workspaceId, key] });
    return result.rows[0];
}

export async function writeOwnerSetting({ db, scope, key, value }: SettingValue): Promise<void> {
    await db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
        ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=excluded.value_json`,
        values: [scope.ownerId, scope.workspaceId, key, value] });
}

export async function patchOwnerSettingEntry({ db, scope, key, entry, value }: SettingEntry): Promise<void> {
    await db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,json_patch('{}',$4))
        ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=json_patch(om_owner_settings.value_json,$4)`,
        values: [scope.ownerId, scope.workspaceId, key, JSON.stringify({ [entry]: value })] });
}

/** Atomically save the first account for an origin, without overwriting a concurrent confirmation. */
export async function saveFirstOwnerSettingEntry({ db, scope, key, entry, value }: SettingEntry): Promise<void> {
    await db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
        ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=json_patch(om_owner_settings.value_json,excluded.value_json)
        WHERE NOT EXISTS (SELECT 1 FROM json_each(om_owner_settings.value_json) WHERE key=$5)`,
        values: [scope.ownerId, scope.workspaceId, key, JSON.stringify({ [entry]: value }), entry] });
}
