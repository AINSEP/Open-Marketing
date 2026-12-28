// May this commit be published? Only if the unit, lint, typecheck and end-to-end jobs all passed for
// exactly this commit, in the full runs a push to main starts. Missing, skipped, cancelled, failed and
// still-running jobs all count as not green. Reads GitHub only; publishes nothing.
import { pathToFileURL } from 'node:url';

/** An entry ending in ',' is a matrix leg whose full name GitHub completes with the leg's other values. */
export const required = [
  { workflow: 'tests.yml', jobs: [
    'build', 'checks', 'policy-mutation', 'plugins', 'charts',
    ...['server', 'studio', 'agent', 'desktop', 'features', 'packages'].map(leg => 'unit (' + leg + ','),
    'e2e / build', 'e2e / desktop', 'e2e / rehearsal', 'e2e / tool-coverage',
    ...[1, 2, 3, 4, 5, 6].map(shard => 'e2e / web (' + shard + ')'),
  ] },
  { workflow: 'react-hook-warnings.yml', jobs: ['react-hook-warnings'] },
];

/** Jobs of those workflows that are not release conditions: reports, and lanes only a person starts. */
export const notRequired = {
  'tests.yml': ['coverage', 'e2e / speed', 'e2e / live', 'e2e / photos', 'e2e / photos-report'],
};

function isFullRun({ run, sha }) {
  return run?.head_sha === sha && run.event === 'push' && run.head_branch === 'main';
}

function jobProblems({ wanted, jobs }) {
  const found = jobs.filter(({ name }) => wanted.endsWith(',') ? name.startsWith(wanted) : name === wanted);
  if (!found.length) return [wanted + ' is missing'];
  return found.filter(({ status, conclusion }) => status !== 'completed' || conclusion !== 'success')
    .map(({ status, conclusion }) => wanted + ' is ' + (conclusion ?? status));
}

/**
 * @param {{ results: Record<string, { run?: object, jobs: { name: string, status: string, conclusion: string | null }[] }>, sha: string }} input
 * @returns {string[]} every reason the commit is not green
 */
export function gateProblems({ results, sha }) {
  return required.flatMap(({ workflow, jobs }) => {
    const result = results[workflow];
    if (!isFullRun({ run: result?.run, sha })) return [workflow + ': no push run on main for ' + sha];
    return jobs.flatMap(wanted => jobProblems({ wanted, jobs: result.jobs })).map(problem => workflow + ': ' + problem);
  });
}

async function get({ fetch, env, path }, { missing } = {}) {
  const response = await fetch('https://api.github.com/repos/' + env.GITHUB_REPOSITORY + path, {
    headers: { accept: 'application/vnd.github+json', authorization: 'Bearer ' + env.GH_TOKEN },
    signal: AbortSignal.timeout(30_000),
  });
  if (missing?.includes(response.status)) return undefined;
  if (!response.ok) throw new Error('GitHub answered ' + response.status + ' for ' + path);
  return response.json();
}

async function workflowResult({ fetch, env, workflow }) {
  /** @type {{ workflow_runs: { id: number, run_number: number }[] }} */
  const listed = await get({ fetch, env, path: '/actions/workflows/' + workflow + '/runs?head_sha=' + env.GITHUB_SHA + '&event=push&branch=main&per_page=100' });
  const [run] = listed.workflow_runs.toSorted((left, right) => right.run_number - left.run_number);
  if (!run) return { jobs: [] };
  const { total_count: total, jobs } = await get({ fetch, env, path: '/actions/runs/' + run.id + '/jobs?filter=latest&per_page=100' });
  if (total > jobs.length) throw new Error(workflow + ' has more jobs than one page holds');
  return { run, jobs };
}

/** A dispatched release may name an existing tag; the release would carry this run's build under it. */
async function tagProblems({ fetch, env }) {
  const path = '/commits/refs/tags/' + encodeURIComponent(env.RELEASE_TAG);
  const commit = await get({ fetch, env, path }, { missing: [404, 422] });
  if (!commit || commit.sha === env.GITHUB_SHA) return [];
  return ['tag ' + env.RELEASE_TAG + ' is commit ' + commit.sha + ', but this run built ' + env.GITHUB_SHA];
}

export async function releaseGate({ env, fetch }) {
  const results = {};
  for (const { workflow } of required) results[workflow] = await workflowResult({ fetch, env, workflow });
  return [...await tagProblems({ fetch, env }), ...gateProblems({ results, sha: env.GITHUB_SHA })];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const problems = await releaseGate({ env: process.env, fetch: globalThis.fetch });
  for (const problem of problems) console.error('::error::Not green, so not publishing: ' + problem);
  if (problems.length) process.exitCode = 1;
  else console.log('Every unit, lint, typecheck and end-to-end job passed for ' + process.env.GITHUB_SHA);
}
