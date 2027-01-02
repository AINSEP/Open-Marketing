import type { Reporter } from '../src/observability/evidence.js';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { timeDatabase } from '../src/observability/database-timing.js';
import { bindOwnerLanguage } from '../src/owner-language.js';
import { openRecorder } from './recorder.fixture.js';

it('keeps the original language failure even if recording breaks', async () => {
 const error = new Error('private');
 const record = vi.fn(() => { throw Error('offline'); });
 const language = bindOwnerLanguage({ db: { query: async () => { throw error; } }, reporter: { record } });
 const scope = { ownerId: 'owner', workspaceId: 'workspace' };
 expect((await language.read({ scope })).ok).toBe(false);
 expect((await language.write({ scope, locale: 'en' })).ok).toBe(false);
 expect(record.mock.calls).toEqual([[expect.objectContaining({ error, step: 'read' })], [expect.objectContaining({ error, step: 'write' })]]);
});

type Kept = { message: string; code: string | undefined; stack: string };

/** What the local store holds after the app database failed in these ways. */
async function saved({ work }: { work(required: { native: Database.Database; reporter: Reporter }): void }): Promise<Kept[]> {
 const recorder = await openRecorder();
 const native = new Database(':memory:');
 try {
  timeDatabase({ native, sink: recorder.observability.timing.query, reporter: recorder.observability.reporter });
  work({ native, reporter: recorder.observability.reporter });
  return (await recorder.errors({})).map(row => ({ message: String(row.message), stack: String(row.stack ?? ''),
   code: (row.attributes as Record<string, string>)['om.code'] }));
 } finally { native.close(); await recorder.close({}); }
}
const attempt = ({ work }: { work(): unknown }) => { expect(work).toThrow(); };

it('keeps the schema names SQLite gives for any table, and where the call was made', async () => {
 const rows = await saved({ work({ native }) {
  native.exec('CREATE TABLE lead (email TEXT UNIQUE, name TEXT NOT NULL, age INTEGER CHECK (age > 0), PRIMARY KEY (name, age))');
  attempt({ work: () => native.prepare('SELECT phone FROM lead') });
  attempt({ work: () => native.prepare('SELECT 1 FROM lead_old') });
  const insert = native.prepare('INSERT INTO lead VALUES (?, ?, ?)');
  insert.run('person@example.test', 'Ada', 3);
  attempt({ work: () => insert.run('person@example.test', 'Bea', 4) });
  attempt({ work: () => insert.run('other@example.test', 'Ada', 3) });
  attempt({ work: () => insert.run('third@example.test', null, 3) });
  attempt({ work: () => insert.run('third@example.test', 'Cy', -1) });
 } });
 expect(rows.map(row => [row.message, row.code])).toEqual([
  ['prepare: no such column: phone', 'SQLITE_ERROR'], ['prepare: no such table: lead_old', 'SQLITE_ERROR'],
  ['run: UNIQUE constraint failed: lead.email', 'SQLITE_CONSTRAINT_UNIQUE'],
  ['run: UNIQUE constraint failed: lead.name, lead.age', 'SQLITE_CONSTRAINT_PRIMARYKEY'],
  ['run: NOT NULL constraint failed: lead.name', 'SQLITE_CONSTRAINT_NOTNULL'], ['run: CHECK constraint failed: age > 0', 'SQLITE_CONSTRAINT_CHECK'],
 ]);
 for (const row of rows) expect(row.stack).toContain('cause.test.ts');
 expect(JSON.stringify(rows)).not.toContain('example.test');
});

it('masks each part of the sentence that could be a value', async () => {
 const rows = await saved({ work({ native }) {
  native.exec('CREATE TABLE lead (email TEXT)');
  attempt({ work: () => native.prepare("SELECT 1 FROM lead WHERE email = 'O'Brien'") });
  attempt({ work: () => native.prepare('SELECT "Ada Lovelace" . x FROM lead') });
  attempt({ work: () => native.prepare('SELECT "Lovelace" FROM lead') });
  attempt({ work: () => native.exec('SELECT * FROM "Ada Lovelace"') });
 } });
 expect(rows).toHaveLength(4);
 expect(rows[0]!.message).toBe('prepare: near [value]: syntax error');
 expect(rows[3]!.message).toBe('exec: no such table: [value]');
 expect(JSON.stringify(rows)).not.toMatch(/Brien|Lovelace/);
});

it('records a failed batch and a failed row read, as it does any other statement', async () => {
 const rows = await saved({ work({ native }) {
  native.exec('CREATE TABLE lead (age INTEGER)');
  attempt({ work: () => native.exec('INSERT INTO missing VALUES (1)') });
  native.function('refuse', () => { throw new TypeError('no answer'); });
  attempt({ work: () => [...native.prepare('SELECT refuse()').iterate()] });
  attempt({ work: () => native.prepare('SELECT ?').iterate() });
 } });
 expect(rows.map(row => row.message)).toEqual(['exec: no such table: missing', 'iterate: no answer', expect.stringMatching(/^iterate: Too few parameter/)]);
});

it('keeps the masked message, code and stack of any other failure', async () => {
 const error = Object.assign(new TypeError('unlink refused for person@example.test'), { code: 'EACCES' });
 const rows = await saved({ work({ reporter }) {
  reporter.record({ operation: 'media.cleanup', step: 'unlink', error });
  reporter.record({ operation: 'model.catalog', step: 'list', error: Object.assign(Error('busy'), { code: 'RATE-7.b' }) });
  reporter.record({ operation: 'db.query', step: 'run', error: Object.assign(Error('broken'), { code: 'SQLITE_PRIVATE' }) });
 } });
 expect(rows.map(row => [row.message, row.code])).toEqual([['unlink: unlink refused for [REDACTED:email]', 'EACCES'], ['list: busy', 'RATE-7.b'], ['run: broken', undefined]]);
 expect(rows[0]!.stack).toMatch(/TypeError: unlink: unlink refused for \[REDACTED:email\]\n\s+at .*cause\.test\.ts/);
 expect(JSON.stringify(rows)).not.toContain('example.test');
});
