import assert from 'node:assert/strict';
import { globSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newestAttempts, toolCoverage } from './gate.mjs';

const here = 'development/e2e/tool-coverage';
const skill = 'content/agent-plugins/om-playbook/skills/om-playbook';
const playbook = join(skill, 'references');

function read({ path }) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function playbookClaims() {
  const refs = globSync('**/*.json', { cwd: playbook }).sort().flatMap(path => {
    /** @type {{ tools?: string[] }} */
    const reference = read({ path: join(playbook, path) });
    return (reference.tools ?? []).map(name => ({ surface: 'Playbook', action: path + ' → ' + name, tools: [name] }));
  });
  const guide = readFileSync(join(skill, 'SKILL.md'), 'utf8');
  const named = /`((?:om_|integrations_|page\.|assistant_|media_share|search_components|describe_component)[a-z\d_.]*)`/g;
  const ids = [...new Set([...guide.matchAll(named)].map(([, name]) => name))].sort();
  return [...refs, ...ids.map(name => ({ surface: 'Playbook', action: 'SKILL.md → ' + name, tools: [name] }))];
}

function evidence({ directory }) {
  const slices = newestAttempts({ names: readdirSync(directory) });
  const inSlices = ({ pattern }) => slices.flatMap(slice => globSync(slice + '/' + pattern, { cwd: directory }));
  const catalogs = inSlices({ pattern: '60-web/1/tool-catalog.json' });
  assert.equal(catalogs.length, 1, 'Expected one catalog from the fresh live fixture');
  const tested = new Set(inSlices({ pattern: '*/*/covered-tools.json' }).flatMap(path => read({ path: join(directory, path) })));
  const observed = inSlices({ pattern: '*/*/studio-actions.json' }).flatMap(path => read({ path: join(directory, path) }));
  return { catalog: read({ path: join(directory, catalogs[0]) }), tested, observed };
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
const { catalog, tested, observed } = evidence({ directory });
const result = toolCoverage({ catalog, tested, allowlist, base, capabilities: [...studio, ...observed, ...playbookClaims()] });
const markdown = summary({ result, allowlist });
writeFileSync(join(directory, 'tool-coverage.json'), JSON.stringify(result, null, 2) + '\n');
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, { flag: 'a' });
process.stdout.write(markdown);
process.exitCode = result.failures.length ? 1 : 0;
