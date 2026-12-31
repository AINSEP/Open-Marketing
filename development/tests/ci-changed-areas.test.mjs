import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

function jobs({ name }) {
  return parse(readFileSync(new URL('../../.github/workflows/' + name + '.yml', import.meta.url), 'utf8')).jobs;
}

const tests = jobs({ name: 'tests' });
function changed({ files }) {
  const { run } = jobs({ name: 'changed-areas' }).diff.steps.find(step => step.id === 'paths');
  const script = run.slice(run.indexOf('const files ='), run.lastIndexOf('\nJS'));
  let output;
  runInNewContext(script, {
    process: { env: {} },
    execFileSync: () => files.join('\0'),
    appendFileSync: (_path, text) => { output = text; },
  });
  return Object.fromEntries(output.trim().split('\n').map(line => line.split('=')));
}

it('selects the server and its disk-read catalog test for a shipped connector change', () => {
  const result = changed({ files: ['content/connector-servers/10-notion.json'] });
  expect(result.server).toBe('true');
  expect(JSON.parse(result.unit_dirs)).toEqual(['apps/server']);
  expect(result.connectors).toBe('true');
  const catalog = tests.unit.steps.find(step => step.run?.includes('connectors-catalog.test.ts'));
  expect(catalog.if).toContain('needs.changes.outputs.connectors');
  expect(catalog.run).not.toContain('--changed');
});

it.each([
  ['checks', 'Lint changed packages'],
  ['checks', 'Lint'],
  ['unit', 'Test with coverage'],
  ['plugins', 'Agent plugin tests with coverage'],
])('%s still runs %s after an earlier step fails', (job, name) => {
  const step = tests[job].steps.find(item => item.name === name);
  expect(step.if ?? '').toContain('!cancelled()');
  expect(step['continue-on-error']).toBeUndefined();
});

it('checks every selected package after the first type error', () => {
  const step = tests.checks.steps.find(item => item.name === 'Typecheck changed packages');
  expect(step.run).toContain('--no-bail');
});
