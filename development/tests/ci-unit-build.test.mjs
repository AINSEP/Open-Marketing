import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const read = ({ path }) => parse(readFileSync(join(repo, path), 'utf8'));
const { jobs } = read({ path: '.github/workflows/tests.yml' });
const e2e = read({ path: '.github/workflows/e2e.yml' }).jobs;
const action = read({ path: '.github/actions/build-apps/action.yml' });
const build = action.runs.steps.find(({ name }) => name === 'Build apps and packages');

// Regression: the plugin catalog test boots the real server, so a changed-only run that selected
// the plugins feature failed with a server package that was never built.
it('builds the server packages for every run that unpacks the shared build', () => {
  const args = runBuild();
  for (const app of ['server', 'studio', 'agent', 'desktop']) expect(args).toContain('@open-marketing/' + app + '...');
  expect(args).toContain('--no-bail');
});

it.each([{ name: 'unit' }, { name: 'plugins' }])('$name unpacks the shared build instead of building its own', ({ name }) => {
  const { needs, steps } = jobs[name];
  expect(needs).toContain('build');
  const commands = steps.map(({ run = '' }) => run);
  expect(commands).toContain('tar -xzf e2e-dist.tgz');
  expect(commands.join('\n')).not.toMatch(/pnpm (?!exec|--dir)[^\n]*\bbuild/);
});

// Root: three workflows each grew their own copy of the build, because artifacts stop at a run's edge.
it('builds once in tests.yml, and calls e2e there so it can reuse that build', () => {
  const builds = Object.keys(jobs).filter(name => jobs[name].steps?.some(({ uses }) => uses === './.github/actions/build-apps'));
  expect(builds).toEqual(['build']);
  expect(jobs.e2e.uses).toBe('./.github/workflows/e2e.yml');
  expect(jobs.e2e.needs).toContain('build');
  const own = e2e.build.steps.filter(({ if: condition }) => condition !== "github.event_name == 'workflow_dispatch'");
  expect(own).toEqual([]);
  expect(Object.keys(read({ path: '.github/workflows/e2e.yml' }).on).sort()).toEqual(['workflow_call', 'workflow_dispatch']);
});

it('keeps the desktop build artifact name', () => {
  expect(action.runs.steps.map(({ with: input }) => input?.name)).toContain('desktop-dist-${{ github.sha }}');
});

// Root: the launcher finds the build by workflow name, and its own test faked that name, so removing
// desktop-build.yml stayed green while local starts could no longer find a cloud build.
it('the local launcher looks for the workflow that publishes the desktop build', () => {
  const launcher = readFileSync(join(repo, 'development/scripts/desktop.mjs'), 'utf8');
  const { name } = read({ path: '.github/workflows/tests.yml' });
  expect(launcher).toContain("candidate?.workflowName === '" + name + "'");
});

/** Run the real build step with a local replacement for pnpm that records its arguments. */
function runBuild() {
  const root = mkdtempSync(join(tmpdir(), 'om-unit-build-'));
  try {
    const log = join(root, 'args');
    writeFileSync(join(root, 'pnpm'), '#!/bin/bash\nprintf "%s\\n" "$@" > "$OM_BUILD_ARGS"\n');
    chmodSync(join(root, 'pnpm'), 0o700);
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', build.run], {
      cwd: repo, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, PATH: root + ':' + process.env.PATH, OM_BUILD_ARGS: log },
    });
    expect(result.status, result.stderr).toBe(0);
    return readFileSync(log, 'utf8').trimEnd().split('\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
}
