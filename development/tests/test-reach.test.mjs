import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadRepo, unreachedTests } from '../scripts/test-reach.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
// Tracked and new, not-ignored files, so a test file is caught before it is committed.
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: repo, encoding: 'utf8' })
  .split('\0').filter(Boolean);
const model = loadRepo({ root: repo, files });

// Root: each job names its own folders, so a test written anywhere else ran in no job and nothing said so.
it('every test file in the repository is run by a CI job', () => {
  expect(unreachedTests({ files, ...model })).toEqual([]);
});

describe('the guard itself', () => {
  it.each([
    'tools/new.test.mjs',
    'development/e2e/seed/new.test.mjs',
    'apps/server/scripts/new.spec.ts',
    'content/agent-plugins/no-package/new.test.ts',
    'content/plugins/charts-new/tests/new.test.ts',
  ])('reports %s, which no job runs', path => {
    expect(unreachedTests({ files: [path], ...model })).toEqual([path]);
  });

  it.each([
    'development/tests/new.test.mjs',
    'apps/server/tests/new.test.ts',
    'features/leads/tests/nested/new.test.ts',
  ])('accepts %s', path => {
    expect(unreachedTests({ files: [path], ...model })).toEqual([]);
  });

  it('accepts a test of a plugin that has runtime modules and no package', () => {
    const folder = 'content/agent-plugins/standalone/io.github.ainsep.openmarketing';
    expect(unreachedTests({ files: [`${folder}/send.mjs`, `${folder}/tests/send.test.mjs`], ...model })).toEqual([]);
  });

  it('ignores a workflow that only runs by hand', () => {
    const workflows = { 'manual.yml': { on: { workflow_dispatch: {} }, jobs: { a: { steps: [{ run: 'node --test x.test.mjs' }] } } } };
    expect(unreachedTests({ files: ['x.test.mjs'], workflows, packages: {} })).toEqual(['x.test.mjs']);
  });

  it('follows a workflow that an automatic workflow calls', () => {
    const workflows = {
      'ci.yml': { on: { push: {} }, jobs: { a: { uses: './.github/workflows/called.yml' } } },
      'called.yml': { on: { workflow_call: {} }, jobs: { b: { steps: [{ run: 'node --test x.test.mjs' }] } } },
    };
    expect(unreachedTests({ files: ['x.test.mjs'], workflows, packages: {} })).toEqual([]);
  });
});
