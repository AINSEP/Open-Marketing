// JINI gap: createLocalAccessModeStore has a synchronous checkpoint and cannot await OM's scoped SQL commit and private launch-seal rotation.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { LocalAccess, Outcome, Scope, SqlSession } from '@open-marketing/contracts';
import { join } from 'node:path';
import { localFailure, readLocalFile, type LocalFilesystem } from './local-auth.js';

const key = 'localAccess';
const keySchema = z.string().regex(/^[a-f0-9]{64}$/);
const sealedSetting = z.strictObject({ localAccess: z.enum(['open', 'locked']), seal: keySchema });
type Storage = { db: Pick<SqlSession, 'query'>; scope: Scope; ownerKey: string };
type SealFile = { read(): Promise<string | undefined>; rotate(): Promise<string> };

export function localAccessSealFile(required: { fs: LocalFilesystem; stateRoot: string; randomToken(required: Record<string, never>): string;
    write(required: { filePath: string; data: string }): Promise<void> }): SealFile {
    const filePath = join(required.stateRoot, 'local-access-seal.json');
    return {
        async read() {
            try {
                const bytes = await readLocalFile({ fs: required.fs, path: filePath, maxBytes: 128, private: true });
                return keySchema.parse(JSON.parse(bytes.toString('utf8')));
            } catch (error) {
                if (z.object({ code: z.literal('ENOENT') }).safeParse(error).success) return undefined;
                throw error;
            }
        },
        async rotate() {
            const secret = keySchema.parse(required.randomToken({}));
            await required.write({ filePath, data: secret });
            return secret;
        },
    };
}

export interface LocalAccessSettings {
    mode(): LocalAccess;
    set(required: { localAccess: LocalAccess }): Promise<Outcome<{ localAccess: LocalAccess }>>;
}

function seal({ ownerKey, scope, localAccess }: Pick<Storage, 'ownerKey' | 'scope'> & { localAccess: LocalAccess }): string {
    return createHmac('sha256', ownerKey).update(JSON.stringify(['om.localAccess.v1', scope.ownerId, scope.workspaceId, localAccess])).digest('hex');
}

function readMode({ raw, ...required }: Omit<Storage, 'db'> & { raw: unknown }): LocalAccess {
    if (typeof raw !== 'string' || raw.length > 256) return 'locked';
    try {
        const stored = sealedSetting.safeParse(JSON.parse(raw));
        if (!stored.success) return 'locked';
        const expected = seal({ ...required, localAccess: stored.data.localAccess });
        return timingSafeEqual(Buffer.from(expected), Buffer.from(stored.data.seal)) ? stored.data.localAccess : 'locked';
    } catch { return 'locked'; }
}

async function persist({ db, scope, ownerKey, localAccess }: Storage & { localAccess: LocalAccess }): Promise<void> {
    const value = JSON.stringify({ localAccess, seal: seal({ scope, ownerKey, localAccess }) });
    await db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
        ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=excluded.value_json`,
        values: [scope.ownerId, scope.workspaceId, key, value] });
}

/** Load once before listening. Only a successfully saved transition changes live admission. */
export async function bindLocalAccessSettings(required: Storage & { sealFile: SealFile }): Promise<LocalAccessSettings> {
    const { db, scope } = required;
    const result = await db.query({ text: 'SELECT value_json FROM om_owner_settings WHERE owner_id=$1 AND workspace_id=$2 AND key=$3',
        values: [scope.ownerId, scope.workspaceId, key] });
    const stored = result.rows[0];
    let launchSeal = await required.sealFile.read();
    const currentStorage = () => ({ ...required, ownerKey: required.ownerKey + (launchSeal ?? '') });
    let mode: LocalAccess = stored ? readMode({ ...currentStorage(), raw: stored.value_json }) : launchSeal ? 'locked' : 'open';
    if (!stored) await persist({ ...currentStorage(), localAccess: mode });

    let saving = false;
    return { mode: () => mode, async set({ localAccess }) {
        if (saving) return localFailure({ code: 'conflict', message: 'Local access is changing' });
        if (mode === localAccess) return { ok: true, value: { localAccess } };
        saving = true;
        try {
            // Rotating the private seal invalidates old open receipts before writing a new lock.
            if (localAccess === 'locked') launchSeal = await required.sealFile.rotate();
            await persist({ ...currentStorage(), localAccess });
            mode = localAccess;
            return { ok: true, value: { localAccess } };
        } catch { return localFailure({ message: 'Local access could not be saved' }); }
        finally { saving = false; }
    } };
}
