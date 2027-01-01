import { report, type Reporter } from './observability/evidence.js';
import { localeSchema, parseBoundary, phoneValidationReason } from '@open-marketing/contracts';
import type { Locale, Outcome, Scope, SqlSession } from '@open-marketing/contracts';
import { normalizePhoneE164 } from '@open-marketing/contacts';
import { localFailure } from './composition/local-auth.js';

const key = 'core.language.locale';
type ScopedSettings = { reporter?: Reporter; db: Pick<SqlSession, 'query'>; scope: Scope };

function storedLocale({ raw }: { raw: unknown }): Locale {
 try {
  if (typeof raw !== 'string' || raw.length > 4096) return 'en';
  return localeSchema.safeParse(JSON.parse(raw)).data ?? 'en';
 } catch { /* English is the default when the workspace language cannot be read. */ return 'en'; }
}

export async function readOwnerLanguage({ db, reporter, scope }: ScopedSettings): Promise<Outcome<Locale>> {
 try {
  const result = await db.query({ text: 'SELECT value_json FROM om_owner_settings WHERE owner_id=$1 AND workspace_id=$2 AND key=$3',
   values: [scope.ownerId, scope.workspaceId, key] });
  return { ok: true, value: storedLocale({ raw: result.rows[0]?.value_json }) };
 } catch (error) { report({ reporter, error, operation: 'db.language', step: 'read' }); return localFailure({ message: 'Workspace language unavailable' }); }
}

export async function writeOwnerLanguage({ db, reporter, scope, locale }: ScopedSettings & { locale: unknown }): Promise<Outcome<Locale>> {
 const parsed = parseBoundary({ schema: localeSchema, input: locale });
 if (!parsed.ok) return parsed;
 try {
  await db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
   ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=excluded.value_json`,
   values: [scope.ownerId, scope.workspaceId, key, JSON.stringify(parsed.value)] });
  return parsed;
 } catch (error) { report({ reporter, error, operation: 'db.language', step: 'write' }); return localFailure({ message: 'Workspace language unavailable' }); }
}

/** Both the owner API and assistant context use the same workspace setting. */
export function bindOwnerLanguage({ db, reporter }: Pick<ScopedSettings, 'db' | 'reporter'>) {
 return {
  read: ({ scope }: { scope: Scope }) => readOwnerLanguage({ db, reporter, scope }),
  write: ({ scope, locale }: { scope: Scope; locale: Locale }) => writeOwnerLanguage({ db, reporter, scope, locale }),
 };
}

/** Interpret national phones with the persisted workspace language; bare English defaults to US. */
export async function workspacePhone({ raw, path, scope, language }: { raw: string; path: string; scope: Scope;
 language?: Pick<ReturnType<typeof bindOwnerLanguage>, 'read'> }): Promise<Outcome<string>> {
 const locale = await language?.read({ scope });
 if (locale && !locale.ok) return locale;
 const country = new Intl.Locale(locale?.value ?? 'en').maximize().region ?? 'US';
 const phone = normalizePhoneE164({ raw }, { country });
 return phone.ok ? phone : localFailure({ code: 'invalid_input', message: path + ': ' + phoneValidationReason });
}
