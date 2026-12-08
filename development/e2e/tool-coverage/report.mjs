import assert from 'node:assert/strict';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolCoverage } from './gate.mjs';

const here = 'development/e2e/tool-coverage';
const playbook = 'content/agent-plugins/om-playbook/skills/om-playbook/references';

function read({ path }) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function playbookClaims() {
  return globSync('**/*.json', { cwd: playbook }).sort().flatMap(path => {
    /** @type {{ tools?: string[] }} */
    const reference = read({ path: join(playbook, path) });
    return (reference.tools ?? []).map(name => ({ surface: 'Playbook', action: path + ' → ' + name, tools: [name] }));
  });
}

function evidence({ directory }) {
  const catalogs = globSync('*/60-web/1/tool-catalog.json', { cwd: directory });
  assert.equal(catalogs.length, 1, 'Expected one catalog from the fresh live fixture');
  const tested = new Set(globSync('*/*/*/covered-tools.json', { cwd: directory }).flatMap(path => read({ path: join(directory, path) })));
  return { catalog: read({ path: join(directory, catalogs[0]) }), tested };
}

/** @param {{ result: ReturnType<typeof toolCoverage>, allowlist: Record<string, string> }} required */
function summary({ result, allowlist }) {
  const lines = ['## Tool behavior coverage', '',
    result.covered.length + ' covered, ' + result.missing.length + ' without passing evidence, ' +
      Object.keys(allowlist).length + ' grandfathered, ' + result.unavailable.length + ' unavailable in the fixture.', '',
    '### Capability gaps', ''];
  for (const { surface, action } of result.gaps) lines.push('- ' + surface + ' — ' + action);
  if (!result.gaps.length) lines.push('None among declared actions and claims.');
  if (result.failures.length) lines.push('', '### Coverage failures', '', ...result.failures.map(failure => '- ' + failure));
  return lines.join('\n') + '\n';
}

const [directory, basePath] = process.argv.slice(2);
const allowlist = read({ path: join(here, 'allowlist.json') });
const studio = read({ path: join(here, 'studio-actions.json') });
const base = basePath ? read({ path: basePath }) : undefined;
const result = toolCoverage({ ...evidence({ directory }), allowlist, base, capabilities: [...studio, ...playbookClaims()] });
const markdown = summary({ result, allowlist });
writeFileSync(join(directory, 'tool-coverage.json'), JSON.stringify(result, null, 2) + '\n');
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, { flag: 'a' });
process.stdout.write(markdown);
process.exitCode = result.failures.length ? 1 : 0;
