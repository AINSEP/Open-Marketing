import { z } from 'zod';
import { parseBoundary, postingAccountSchema, type BrowserDriverDescriptor, type CallContext, type Outcome, type PostingAccount, type SqlSession } from '@open-marketing/contracts';
import { browserSettingsSchema, defaultBrowserSettings, type BrowserSettings, type BrowserSettingsPort, type PostingAccountsPort } from '@open-marketing/browser';
import { localFailure } from './local-auth.js';

type Db = Pick<SqlSession, 'query'>;
type BackendValues = Record<string, string>;
const settingsKey = 'browser';
export const browserSelectionKey = 'browser.selection';
export const valuesKey = ({ pluginId }: { pluginId: string }) => 'browser.backend:' + pluginId;
function ok<T>({ value }: { value: T }): Outcome<T> { return { ok: true, value }; }
const invalid = (required: { message: string }) => localFailure<BackendValues>({ code: 'invalid_input', ...required });

export async function readSetting(required: { db: Db; context: CallContext; key: string }): Promise<Outcome<unknown>> {
    try {
        const result = await required.db.query({ text: 'SELECT value_json FROM om_owner_settings WHERE owner_id=$1 AND workspace_id=$2 AND key=$3',
            values: [required.context.scope.ownerId, required.context.scope.workspaceId, required.key] });
        const raw = result.rows[0]?.value_json;
        return ok({ value: typeof raw === 'string' ? JSON.parse(raw) as unknown : undefined });
    } catch { return localFailure({ message: 'Browser settings unavailable' }); }
}
async function writeSetting(required: { db: Db; context: CallContext; key: string; value: unknown }): Promise<Outcome<void>> {
    try {
        await required.db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
            ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=excluded.value_json`,
            values: [required.context.scope.ownerId, required.context.scope.workspaceId, required.key, JSON.stringify(required.value)] });
        return ok({ value: undefined });
    } catch { return localFailure({ message: 'Browser settings unavailable' }); }
}

const postingKey = 'posting.accounts';
const postingAccountsSchema = z.record(z.string(), postingAccountSchema);

function readPostingAccounts(required: { db: Db; context: CallContext }) {
    return readSetting({ ...required, key: postingKey }).then(stored =>
        stored.ok ? parseBoundary({ schema: postingAccountsSchema, input: stored.value ?? {} }) : stored);
}

async function setPostingAccount({ db, context, origin, account }: { db: Db; context: CallContext; origin: string; account: PostingAccount | null }): Promise<Outcome<void>> {
    if (context.principal.kind !== 'owner') return localFailure({ code: 'forbidden', message: 'The owner must confirm the posting account.' });
    try {
        await db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,json_patch('{}',$4))
            ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=json_patch(om_owner_settings.value_json,$4)`,
            values: [context.scope.ownerId, context.scope.workspaceId, postingKey, JSON.stringify({ [origin]: account })] });
        return ok({ value: undefined });
    } catch { return localFailure({ message: 'Could not update the posting account. Try again.' }); }
}

/** Use the existing owner settings row. First-post confirmations preserve any saved account. */
export function createOwnerPostingAccounts({ db }: { db: Db }) {
    const port: PostingAccountsPort = {
        async get({ context, origin }) {
            const accounts = await readPostingAccounts({ db, context });
            return accounts.ok ? ok({ value: accounts.value[origin] ?? null }) : accounts;
        },
        async saveFirst({ context, origin, account }) {
            if (context.principal.kind !== 'owner') return localFailure({ code: 'forbidden', message: 'The owner must confirm the posting account.' });
            try {
                await db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
                    ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=json_patch(om_owner_settings.value_json,excluded.value_json)
                    WHERE NOT EXISTS (SELECT 1 FROM json_each(om_owner_settings.value_json) WHERE key=$5)`,
                    values: [context.scope.ownerId, context.scope.workspaceId, postingKey, JSON.stringify({ [origin]: account }), origin] });
                return ok({ value: undefined });
            } catch { return localFailure({ message: 'Could not save the posting account. Try again.' }); }
        },
    };
    return { ...port, list: ({ context }: { context: CallContext }) => readPostingAccounts({ db, context }),
        set: (input: Omit<Parameters<typeof setPostingAccount>[0], 'db'>) => setPostingAccount({ db, ...input }) };
}

/** The single `browser` owner setting; a stored value that no longer parses fails closed (it may hold the Stop-all latch).
 * @example createOwnerBrowserSettings({ db }).get({ context }) */
export function createOwnerBrowserSettings(required: { db: Db }): BrowserSettingsPort {
    return {
        async get(input) {
            const stored = await readSetting({ db: required.db, context: input.context, key: settingsKey });
            if (!stored.ok || stored.value === undefined) return stored.ok ? ok({ value: structuredClone(defaultBrowserSettings) }) : stored;
            return parseBoundary({ schema: browserSettingsSchema, input: stored.value });
        },
        async set(input) {
            const parsed = parseBoundary({ schema: browserSettingsSchema, input: input.value });
            return parsed.ok ? writeSetting({ db: required.db, context: input.context, key: settingsKey, value: parsed.value }) : parsed;
        },
    };
}

/** Owner-entered backend options checked against the plugin's declared fields; empty strings fall back to defaults. */
export function backendValues(required: { descriptor: BrowserDriverDescriptor; input: unknown }): Outcome<BackendValues> {
    const raw = z.record(z.string(), z.string().max(1024)).safeParse(required.input ?? {});
    if (!raw.success) return invalid({ message: 'browser.settings: values must be text' });
    const values: BackendValues = {};
    for (const field of required.descriptor.settings.fields) {
        const value = raw.data[field.name] || field.default;
        if (value === undefined && field.required) return invalid({ message: 'browser.settings: ' + field.label + ' is required' });
        if (value !== undefined && field.values && !field.values.includes(value)) return invalid({ message: 'browser.settings: ' + field.label + ' must be one of ' + field.values.join(', ') });
        if (value !== undefined) values[field.name] = value;
    }
    return ok({ value: values });
}

/** Save declared options and selection together, preserving the Stop-all latch. */
export function saveBrowserSelection(required: { db: SqlSession; context: CallContext; pluginId: string | null;
    descriptor?: BrowserDriverDescriptor; values?: BackendValues }): Promise<Outcome<BrowserSettings>> {
    return required.db.transaction({ work: async ({ session }) => {
        const { context, pluginId } = required;
        const settings = createOwnerBrowserSettings({ db: session });
        const current = await settings.get({ context });
        if (!current.ok) return current;
        const value = { ...current.value, backendPluginId: pluginId };
        const configured = await saveBackendValues({ ...required, db: session });
        if (!configured.ok) return configured;
        const selection = await writeSetting({ db: session, context, key: browserSelectionKey, value: true });
        if (!selection.ok) throw selection.error;
        const saved = await settings.set({ context, value });
        if (!saved.ok) throw saved.error;
        return ok({ value });
    } }).catch(() => localFailure<BrowserSettings>({ message: 'Browser settings unavailable' }));
}

async function saveBackendValues(required: { db: Db; context: CallContext; pluginId: string | null;
    descriptor?: BrowserDriverDescriptor; values?: BackendValues }): Promise<Outcome<void>> {
    const { db, context, pluginId, descriptor, values } = required;
    if (!pluginId || !descriptor) return ok({ value: undefined });
    const key = valuesKey({ pluginId });
    const input = await backendSelectionInput({ db, context, key, descriptor, values });
    if (!input.ok) return input;
    const checked = backendValues({ descriptor, input: input.value });
    if (!checked.ok) return checked;
    return values === undefined ? ok({ value: undefined }) : writeSetting({ db, context, key, value: checked.value });
}

/** Assistants may change enumerated preferences. Only an owner can supply executable paths and other free text. */
export async function backendSelectionInput({ db, context, key, descriptor, values }: {
    db: Db; context: CallContext; key: string; descriptor: BrowserDriverDescriptor; values?: BackendValues;
}): Promise<Outcome<unknown>> {
    if (values === undefined) return readSetting({ db, context, key });
    if (context.principal.kind === 'owner') return ok({ value: values });
    const fields = descriptor.settings.fields;
    if (Object.keys(values).some(name => !fields.some(field => field.kind === 'enum' && field.name === name)))
        return localFailure({ code: 'forbidden', message: 'Open Settings → Browser to edit text fields for a browser backend.' });
    const stored = await readSetting({ db, context, key });
    if (!stored.ok) return stored;
    const current = z.record(z.string(), z.string().max(1024)).safeParse(stored.value ?? {});
    return current.success ? ok({ value: { ...current.data, ...values } }) : invalid({ message: 'browser.settings: values must be text' });
}
