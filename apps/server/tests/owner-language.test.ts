import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindOwnerLanguage, readOwnerLanguage, writeOwnerLanguage } from '../src/owner-language.js';

it('defaults to English, validates saved values and scopes upserts by workspace and owner', async () => {
 const native = new Database(':memory:');
 native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
 const scope = { ownerId: 'owner', workspaceId: 'workspace' };
 const { workspace: db } = bindServerDatabase({ native, observer: { observe() {} },
  context: { scope, principal: { kind: 'owner', ownerId: scope.ownerId }, correlationId: 'lang', traceId: 'lang' } });
 try {
  const language = bindOwnerLanguage({ db });
  expect(await language.read({ scope })).toEqual({ ok: true, value: 'en' });
  native.prepare('INSERT INTO om_owner_settings VALUES (?, ?, ?, ?)').run('owner', 'workspace', 'core.language.locale', '"xx"');
  expect(await readOwnerLanguage({ db, scope })).toEqual({ ok: true, value: 'en' });
  expect(await writeOwnerLanguage({ db, scope, locale: 'xx' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(await language.write({ scope, locale: 'zh-TW' })).toEqual({ ok: true, value: 'zh-TW' });
  expect(await readOwnerLanguage({ db, scope })).toEqual({ ok: true, value: 'zh-TW' });
  expect(await language.read({ scope: { ...scope, workspaceId: 'other' } })).toEqual({ ok: true, value: 'en' });
  expect(await readOwnerLanguage({ db, scope: { ...scope, ownerId: 'other' } })).toEqual({ ok: true, value: 'en' });
 } finally { native.close(); }
});
