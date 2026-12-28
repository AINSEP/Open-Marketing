import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

/** Builds and type checks compile with tsrs. This fails when any of them calls tsc again. */
const root = resolve(import.meta.dirname, '../..');
const self = 'development/tests/no-tsc.test.mjs';
// `tsc` as a command word, or the compiler entry inside the typescript package.
const command = /(?<![\w./-])tsc(?:\.cmd)?(?![\w./-])|typescript\/(?:bin\/tsc|lib\/_?tsc)/;
const quoted = /(['"`])(?:[^'"`\s]*\/)?tsc(?:\.cmd)?\1|(['"`])tsc\s|typescript\/(?:bin\/tsc|lib\/_?tsc)/;
const spawned = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\(\s*['"`][^'"`]*\btsc\b/;

const rules = [
 // Every command string in a package script.
 { files: /(^|\/)package\.json$/, find: ({ text }) => Object.entries(JSON.parse(text).scripts ?? {}).filter(([, run]) => command.test(run)).map(([name]) => name) },
 // Workflows, composite actions, git hooks and shell scripts run their text.
 { files: /^(\.github\/(workflows|actions)|\.githooks|\.husky)\/|\.sh$/, find: ({ text }) => lines({ text, pattern: command }) },
 // Build and check scripts name the compiler they spawn.
 { files: /(^development\/scripts\/|(^|\/)(scripts\/|build\.|esbuild\.config\.)).*\.[cm]?[jt]s$/, find: ({ text }) => lines({ text, pattern: quoted }) },
 // Tests may trap a `tsc` shim, but none may run the compiler.
 { files: /(^|\/)tests?\/.*\.[cm]?[jt]sx?$/, find: ({ text }) => lines({ text, pattern: spawned }) },
];

function lines({ text, pattern }) {
 return String(text).split('\n').flatMap((line, at) => !/^\s*(\/\/|\*|\/\*|#)/.test(line) && pattern.test(line) ? [`line ${at + 1}`] : []);
}

function tscCalls({ file, text }) {
 return rules.filter(rule => rule.files.test(file)).flatMap(rule => rule.find({ text })).map(where => `${file}: ${where}`);
}

it.each([
 ['package.json', '{"scripts":{"typecheck":"tsc --noEmit"}}'],
 ['apps/x/package.json', '{"scripts":{"build":"tsx a.ts && tsc -p tsconfig.json"}}'],
 ['.github/workflows/a.yml', '      - run: pnpm exec tsc --noEmit'],
 ['development/scripts/a.mjs', "const command = studio ? 'vite' : 'tsc';"],
 ['development/scripts/a.mjs', "spawnSync(process.execPath, ['node_modules/typescript/bin/tsc']);"],
 ['content/plugins/a/scripts/build-artifact.mjs', "run('tsc -p .');"],
 ['development/tests/a.test.mjs', "execFileSync('node_modules/.bin/tsc', []);"],
])('catches a tsc call in %s', (file, text) => {
 expect(tscCalls({ file, text })).toHaveLength(1);
});

it('allows tsrs, tsconfig files and the typescript library', () => {
 expect(tscCalls({ file: 'package.json', text: '{"scripts":{"typecheck":"tsrs -p tsconfig.tests.json"},"devDependencies":{"typescript":"5.9.3"}}' })).toEqual([]);
 expect(tscCalls({ file: 'development/scripts/a.mjs', text: "import ts from 'typescript';\n// tsc used to run here" })).toEqual([]);
});

it('no build or check calls tsc', () => {
 const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter(file => file && file !== self);
 const found = files.filter(file => rules.some(rule => rule.files.test(file)))
  .flatMap(file => tscCalls({ file, text: readFileSync(resolve(root, file), 'utf8') }));
 expect(found).toEqual([]);
});
