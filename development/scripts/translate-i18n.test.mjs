import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { supportedLocales } from '../../packages/contracts/src/values/index.ts';

const script = fileURLToPath(new URL('./translate-i18n.mjs', import.meta.url));
const english = { 'Hello {name} {name}': 'Hello {name} {name}', Save: 'Save' };
const fake = `
import { appendFileSync, readFileSync } from 'node:fs';
const [log, mode] = process.argv.slice(2);
if (process.env.OM_I18N_TEST_PRIVATE) throw new Error('Child inherited private configuration');
const entries = JSON.parse(readFileSync(0, 'utf8').split('\\n').at(-1));
appendFileSync(log, JSON.stringify(entries) + '\\n');
if (mode === 'json') console.log('invalid');
else console.log(JSON.stringify(entries.map(({ id, english }) => ({
 id: mode === 'coverage' ? id + 1 : id, text: mode === 'placeholder' ? english.replace(' {name}', '') : 'ES ' + english
}))));
`;

function fixture({ spanish, metadata }) {
 const root = mkdtempSync(join(tmpdir(), 'om-i18n-test-'));
 const studio = join(root, 'apps/studio/src');
 const area = join(studio, 'shared/i18n/dictionaries/settings');
 mkdirSync(join(studio, 'pages/settings'), { recursive: true });
 mkdirSync(area, { recursive: true });
 writeFileSync(join(studio, 'pages/settings/text.tsx'), `// t('ignored')\nt({ key: "Hello {name} {name}" }); t('Save'); t(dynamic);`);
 const file = join(area, 'es.json'), sidecar = join(area, 'es.meta.json'), translator = join(root, 'fake.mjs'), log = join(root, 'calls');
 for (const locale of supportedLocales) writeFileSync(join(area, locale + '.json'), JSON.stringify(locale === 'es' ? spanish : english));
 if (metadata) writeFileSync(sidecar, JSON.stringify(metadata));
 writeFileSync(translator, fake);
 return { file, sidecar, log, close: () => rmSync(root, { recursive: true, force: true }),
  run({ mode = 'ok', check = false } = {}) {
   return spawnSync(process.execPath, check ? [script, '--check'] : [script], { cwd: root, encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, OM_I18N_TEST_PRIVATE: 'fixture', OM_I18N_TRANSLATOR: `"${process.execPath}" ./fake.mjs "${log}" ${mode}` } });
  } };
}

it('translates only the delta, tracks its provenance and makes an unchanged rerun a no-op', () => {
 const f = fixture({ spanish: { Save: 'Guardar' } });
 try {
  expect(f.run().status).toBe(0);
  const calls = readFileSync(f.log, 'utf8');
  expect(JSON.parse(calls)).toEqual([{ id: 1, english: 'Hello {name} {name}', context: 'pages/settings/text.tsx' }]);
  expect(JSON.parse(readFileSync(f.file, 'utf8'))).toEqual({ 'Hello {name} {name}': 'ES Hello {name} {name}', Save: 'Guardar' });
  expect(JSON.parse(readFileSync(f.sidecar, 'utf8'))).toEqual(['Hello {name} {name}']);
  const times = [f.file, f.sidecar].map(file => statSync(file).mtimeMs);
  expect(f.run().status).toBe(0);
  expect(readFileSync(f.log, 'utf8')).toBe(calls);
  expect([f.file, f.sidecar].map(file => statSync(file).mtimeMs)).toEqual(times);
 } finally { f.close(); }
});

it.each([{ mode: 'placeholder', message: /placeholders/ }, { mode: 'json', message: /Invalid JSON/ }, { mode: 'coverage', message: /ID coverage/ }])(
 'leaves the dictionary and sidecar intact for $mode output', ({ mode, message }) => {
  const f = fixture({ spanish: { Save: 'Guardar' }, metadata: ['Save'] });
  try {
   expect(f.run({ mode })).toMatchObject({ status: 1, stderr: expect.stringMatching(message) });
   expect(readFileSync(f.file, 'utf8')).toBe('{"Save":"Guardar"}');
   expect(readFileSync(f.sidecar, 'utf8')).toBe('["Save"]');
  } finally { f.close(); }
 });

it('checks missing, stale and broken values offline, then prunes and repairs them', () => {
 const f = fixture({ spanish: { Obsolete: 'Antiguo', 'Hello {name} {name}': 'Hola {name}' }, metadata: ['Obsolete'] });
 try {
  const before = readFileSync(f.file, 'utf8');
  expect(f.run({ check: true })).toMatchObject({ status: 1, stderr: expect.stringContaining('1 missing, 1 stale, 1 invalid or placeholder-broken') });
  expect(readFileSync(f.file, 'utf8')).toBe(before);
  expect(readFileSync(f.sidecar, 'utf8')).toBe('["Obsolete"]');
  expect(existsSync(f.log)).toBe(false);
  expect(f.run().status).toBe(0);
  expect(Object.keys(JSON.parse(readFileSync(f.file, 'utf8')))).toEqual(Object.keys(english));
  expect(JSON.parse(readFileSync(f.sidecar, 'utf8'))).toEqual(Object.keys(english));
  expect(f.run({ check: true }).status).toBe(0);
 } finally { f.close(); }
});
