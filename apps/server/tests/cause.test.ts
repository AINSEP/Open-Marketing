import { evidence } from '../src/observability/evidence.js';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { timeDatabase } from '../src/observability/database-timing.js';
import { bindOwnerLanguage } from '../src/owner-language.js';

it('keeps the original language failure even if recording breaks', async () => {
 const error = new Error('private');
 const record = vi.fn(() => { throw Error('offline'); });
 const language = bindOwnerLanguage({ db: { query: async () => { throw error; } }, reporter: { record } });
 const scope = { ownerId: 'owner', workspaceId: 'workspace' };
 expect((await language.read({ scope })).ok).toBe(false);
 expect((await language.write({ scope, locale: 'en' })).ok).toBe(false);
 expect(record.mock.calls).toEqual([[expect.objectContaining({ error, step: 'read' })], [expect.objectContaining({ error, step: 'write' })]]);
});

it('keeps only static database names on prepare and execution errors', () => {
 const native = new Database(':memory:');
 const reportError = vi.fn();
 const port = { ...createNoopObservabilityPort({}), reportError };
 timeDatabase({ native, sink: () => {}, reporter: evidence({ port }) });
 native.exec('CREATE TABLE om_owner_settings (key TEXT UNIQUE)');
 expect(() => native.prepare('SELECT value_json FROM om_owner_settings')).toThrow();
 expect(() => native.prepare('SELECT private FROM om_owner_settings')).toThrow();
 const insert = native.prepare('INSERT INTO om_owner_settings(key) VALUES (?)');
 insert.run('private');
 expect(() => insert.run('private')).toThrow();
 native.close();
 expect(reportError).toHaveBeenCalledTimes(3);
 expect(reportError.mock.calls.map(([row]) => row.error.message)).toEqual([
  'prepare: no such column: value_json', 'prepare: message withheld', 'run: UNIQUE constraint failed: om_owner_settings.key',
 ]);
});

it('keeps fixed failure codes and rejects invented database codes', () => {
 const reportError = vi.fn();
 const reporter = evidence({ port: { ...createNoopObservabilityPort({}), reportError } });
 reporter.record({ operation: 'media.cleanup', step: 'unlink', error: Object.assign(Error('private'), { code: 'EACCES' }) });
 reporter.record({ operation: 'db.query', step: 'run', error: Object.assign(Error('private'), { code: 'SQLITE_PRIVATE' }) });
 expect(reportError.mock.calls.map(([row]) => row.error.code)).toEqual(['EACCES', undefined]);
});
