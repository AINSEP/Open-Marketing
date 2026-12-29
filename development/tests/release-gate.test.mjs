import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { gateProblems, notRequired, releaseGate, required } from '../scripts/release-gate.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
/** @returns {{ jobs: Record<string, { uses?: string, strategy?: { matrix: { project: { name: string }[], shard: number[] } } }> }} */
const read = ({ file }) => parse(readFileSync(join(repo, '.github/workflows', file), 'utf8'));
const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const green = ({ name }) => ({ name, status: 'completed', conclusion: 'success' });
/** The job names GitHub reports when everything required ran and passed. */
const passing = () => Object.fromEntries(required.map(({ workflow, jobs }) => [workflow, {
  run: { id: workflow, run_number: 7, head_sha: sha, event: 'push', head_branch: 'main' },
  jobs: jobs.map(name => green({ name: name.endsWith(',') ? name + ' @open-marketing/x)' : name })),
}]));
const change = ({ name, patch }) => {
  const results = passing();
  const { jobs } = results['tests.yml'];
  jobs.splice(jobs.findIndex(job => job.name.startsWith(name)), 1, ...patch);
  return gateProblems({ results, sha });
};

describe('the decision', () => {
  it('passes when every required job passed for the commit', () => {
    expect(gateProblems({ results: passing(), sha })).toEqual([]);
  });

  it.each([
    { label: 'missing', patch: [] },
    { label: 'skipped', patch: [{ name: 'checks', status: 'completed', conclusion: 'skipped' }] },
    { label: 'cancelled', patch: [{ name: 'checks', status: 'completed', conclusion: 'cancelled' }] },
    { label: 'failed', patch: [{ name: 'checks', status: 'completed', conclusion: 'failure' }] },
    { label: 'still running', patch: [{ name: 'checks', status: 'in_progress', conclusion: null }] },
    { label: 'queued', patch: [{ name: 'checks', status: 'queued', conclusion: null }] },
  ])('refuses a $label job', ({ patch }) => {
    expect(change({ name: 'checks', patch })).toEqual([expect.stringContaining('tests.yml: checks')]);
  });

  it('refuses one missing end-to-end shard and one missing unit leg', () => {
    expect(change({ name: 'e2e / web (6)', patch: [] })).toEqual(['tests.yml: e2e / web (6) is missing']);
    expect(change({ name: 'unit (studio,', patch: [] })).toEqual(['tests.yml: unit (studio, is missing']);
  });

  it.each(required)('refuses when $workflow has no run for the commit', ({ workflow }) => {
    const results = passing();
    delete results[workflow];
    expect(gateProblems({ results, sha })).toEqual([workflow + ': no push run on main for ' + sha]);
  });

  it.each([{ head_sha: other }, { event: 'pull_request' }, { head_branch: 'topic' }])('does not count a run with %o', patch => {
    const results = passing();
    Object.assign(results['tests.yml'].run, patch);
    expect(gateProblems({ results, sha })).toEqual(['tests.yml: no push run on main for ' + sha]);
  });
});

// A new job in a required workflow must be classified here, so it cannot silently escape the gate.
describe('the required list matches the workflows', () => {
  /** @param {{ name: string, job: ReturnType<typeof read>['jobs'][string] }} input */
  const legs = ({ name, job }) => {
    if (name === 'unit') return job.strategy.matrix.project.map(leg => 'unit (' + leg.name + ',');
    if (job.strategy?.matrix.shard && name === 'web') return job.strategy.matrix.shard.map(shard => 'web (' + shard + ')');
    return [name];
  };
  const jobsOf = ({ file, prefix = '' }) => Object.entries(read({ file }).jobs).flatMap(([name, job]) => {
    if (job.uses === './.github/workflows/changed-areas.yml') return [];
    if (job.uses) return jobsOf({ file: job.uses.slice('./.github/workflows/'.length), prefix: name + ' / ' });
    return legs({ name, job }).map(leg => prefix + leg);
  });

  it.each(required)('$workflow', ({ workflow, jobs }) => {
    expect([...jobs, ...(notRequired[workflow] ?? [])].sort()).toEqual(jobsOf({ file: workflow }).sort());
  });
});

/** A local stand-in for the GitHub API; nothing leaves the machine. @returns {typeof fetch} */
function fakeGitHub({ tagSha, results = passing(), asked = [] }) {
  return /** @type {typeof fetch} */ (async input => {
    const url = String(input);
    asked.push(url);
    const reply = ({ ...body }) => ({ ok: true, status: 200, json: async () => body });
    if (url.includes('/commits/')) return tagSha ? reply({ sha: tagSha }) : { ok: false, status: 422, json: async () => ({}) };
    const listed = /workflows\/([^/]+)\/runs/.exec(url);
    if (listed) return reply({ workflow_runs: results[listed[1]] ? [{ ...results[listed[1]].run, run_number: 6, id: 'old' }, results[listed[1]].run] : [] });
    const id = /runs\/([^/]+)\/jobs/.exec(url)[1];
    const jobs = results[id]?.jobs ?? [];
    return reply({ total_count: jobs.length, jobs });
  });
}
const env = { GITHUB_REPOSITORY: 'owner/name', GITHUB_SHA: sha, RELEASE_TAG: 'desktop-v1.2.3', GH_TOKEN: 'fixture' };

describe('reading GitHub', () => {
  it('passes on the newest push run of the built commit, tagged or not yet tagged', async () => {
    const asked = [];
    expect(await releaseGate({ env, fetch: fakeGitHub({ tagSha: sha, asked }) })).toEqual([]);
    expect(asked.filter(url => url.includes('/runs?'))).toEqual(required.map(({ workflow }) =>
      'https://api.github.com/repos/owner/name/actions/workflows/' + workflow + '/runs?head_sha=' + sha + '&event=push&branch=main&per_page=100'));
    expect(await releaseGate({ env, fetch: fakeGitHub({}) })).toEqual([]);
  });

  it('refuses a tag that points at another commit than the one built', async () => {
    expect(await releaseGate({ env, fetch: fakeGitHub({ tagSha: other }) })).toEqual([
      'tag desktop-v1.2.3 is commit ' + other + ', but this run built ' + sha]);
  });

  it('fails closed when GitHub cannot be read', async () => {
    const fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    await expect(releaseGate({ env, fetch })).rejects.toThrow('GitHub answered 500');
  });
});

it('requires the desktop release gate to run successfully before publishing', () => {
  const { jobs } = parse(readFileSync(join(repo, '.github/workflows/desktop-release.yml'), 'utf8'));
  expect(jobs.publish.needs).toContain('gate');
  expect(jobs.gate['continue-on-error']).toBeUndefined();
  expect(jobs.gate.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ run: 'node development/scripts/release-gate.mjs' }),
  ]));
  // With no explicit status function, Actions applies success() to a job's condition.
  expect(jobs.publish.if).not.toMatch(/\b(?:always|cancelled|failure)\s*\(/u);
  expect(jobs.publish.if).toBe(jobs.gate.if);
});
