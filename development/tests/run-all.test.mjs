import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

/** Every check runs and reports, and the script still fails when any of them failed. */
const root = resolve(import.meta.dirname, '../..');
const runner = resolve(root, 'development/scripts/run-all.mjs');
const run = ({ commands }) => spawnSync(process.execPath, [runner, ...commands], { encoding: 'utf8' });
const say = ({ word, code }) => `node -e "console.log('${word}');process.exit(${code})"`;

it.each([
 { codes: [0, 0], status: 0 },
 { codes: [1, 0], status: 1 },
 { codes: [0, 2], status: 1 },
])('runs both checks and exits $status for exit codes $codes', ({ codes, status }) => {
 const result = run({ commands: [say({ word: 'first', code: codes[0] }), say({ word: 'second', code: codes[1] })] });
 expect(result.stdout).toContain('first');
 expect(result.stdout).toContain('second');
 expect(result.status).toBe(status);
});

it('fails when given nothing to run', () => {
 expect(run({ commands: [] }).status).toBe(1);
});

it('chains no checks with && in the package scripts CI calls', () => {
 const manifests = ['package.json', ...globSync('{apps,packages,features}/*/package.json', { cwd: root })];
 const chained = manifests.flatMap(file => Object.entries(JSON.parse(readFileSync(resolve(root, file), 'utf8')).scripts)
  .filter(([name, command]) => ['typecheck', 'om:typecheck', 'om:lint', 'om:boundaries', 'om:gate-tests'].includes(name) && command.includes('&&'))
  .map(([name]) => `${file}: ${name}`));
 expect(chained).toEqual([]);
});
