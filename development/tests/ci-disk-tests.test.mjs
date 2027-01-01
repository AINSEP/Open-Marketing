import { globSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { diskCommands, selectDiskTests } from '../scripts/disk-tests.mjs';
import inventory from '../disk-tests.json' with { type: 'json' };

const jobs = ({ name }) => parse(readFileSync(new URL('../../.github/workflows/' + name + '.yml', import.meta.url), 'utf8')).jobs;
const step = jobs({ name: 'changed-areas' }).diff.steps.find(({ id }) => id === 'paths');

function changed({ files, disk = [] }) {
  const script = step.run.slice(step.run.indexOf('const files ='), step.run.lastIndexOf('\nJS'));
  const appendFileSync = vi.fn();
  runInNewContext(script, {
    process: { env: { DISK_TESTS: JSON.stringify(disk) } },
    execFileSync: () => files.join('\0'),
    appendFileSync,
  });
  return Object.fromEntries(Array.from(appendFileSync.mock.calls[0][1].matchAll(/^([^=\n]+)=(.*)$/gm), ({ 1: key, 2: value }) => [key, value]));
}

it('selects the server and Studio for playbook data outside the import graph', () => {
  const paths = ['apps/server/tests/site-guide.test.ts', 'apps/studio/tests/playbook-route-references.test.ts'];
  const result = changed({ files: ['content/agent-plugins/om-playbook/skills/om-playbook/references/index.json'], disk: paths });
  expect(result.server).toBe('true');
  expect(result.studio).toBe('true');
  expect(JSON.parse(result.unit_dirs)).toEqual(['apps/server', 'apps/studio']);
  expect(JSON.parse(result.disk_tests)).toEqual(paths);
});

it('runs selected files independently of changed-only filtering', () => {
  const workflow = jobs({ name: 'tests' });
  for (const job of ['unit', 'plugins', 'checks', 'charts']) {
    const run = workflow[job].steps.find(({ run }) => run?.includes('disk-tests.mjs'));
    expect(run?.if).toContain('!cancelled()');
    expect(run.run).not.toContain('--changed');
  }
});

it.each([
  ['content/agent-plugins/om-playbook/skills/om-playbook/SKILL.md', 'server', 'apps/server', 'tests/chart-guidance.test.ts'],
  ['content/agent-plugins/om-playbook/skills/om-playbook/references/index.json', 'studio', 'apps/studio', 'tests/playbook-route-references.test.ts'],
  ['content/agent-plugin-overlays/higgsfield-media.json', 'server', 'apps/server', 'tests/addon-federation.test.ts'],
  ['content/agent-plugins/google/plugin.json', 'agent', 'apps/agent', 'tests/cli-runtime.test.ts'],
  ['content/agent-plugins/google/plugin.json', 'studio', 'apps/studio', 'tests/model-manifests.test.ts'],
  ['content/agent-plugins/meta-ads/plugin.json', 'plugins', 'content/agent-plugins/meta-ads', 'io.github.ainsep.openmarketing/tests/manifests.test.ts'],
  ['content/plugins/charts-chartjs/0.1.2/NOTICE', 'charts', 'content/plugins/charts-chartjs', 'tests/artifact-provenance.test.ts'],
  ['apps/studio/src/app/shell/i18n/words/fr.json', 'studio', 'apps/studio', 'tests/i18n.test.ts'],
  ['apps/server/tests/fixtures/tool-search-blind-dev.json', 'server', 'apps/server', 'tests/om-tool-search-blind.test.ts'],
  ['features/contacts/tests/golden/normalization.json', 'features', 'features/contacts', 'tests/golden/normalization.test.ts'],
  ['features/jobs/migrations/0001_jobs.sql', 'server', 'apps/server', 'tests/alerts-jobs.test.ts'],
  ['features/jobs/migrations/0001_jobs.sql', 'features', 'features/jobs', 'tests/contract/sql.test.ts'],
  ['development/app-weight-limits.json', 'checks', '.', 'development/tests/app-weight.test.mjs'],
])('selects %s for %s', (file, job, cwd, test) => {
  const files = [file];
  const result = changed({ files, disk: selectDiskTests({ files }) });
  const commands = diskCommands({ job, tests: JSON.parse(result.disk_tests) });
  expect(commands.find(command => command.cwd === cwd)?.args).toContain(test);
  if (job === 'charts') expect(JSON.parse(result.chart_dirs)).toContain(cwd);
  else expect(result[job === 'checks' ? 'tooling' : job]).toBe('true');
});

it('keeps the reader inventory resolvable and unrelated documents out of selection', () => {
  for (const { tests } of inventory) {
    for (const path of tests) expect(globSync(path), path).not.toHaveLength(0);
  }
  expect(selectDiskTests({ files: ['docs/notes.md'] })).toEqual([]);
  const files = ['content/agent-plugins/calendar/package-source.json', 'content/agent-plugin-overlays/higgsfield-media.json'];
  const tests = selectDiskTests({ files });
  expect(tests.filter(test => test.endsWith('/bundled-pages.test.ts'))).toHaveLength(1);
});
