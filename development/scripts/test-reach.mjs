// Which test files does automatic CI run? Read from the workflows and package scripts themselves,
// so a folder dropped from a job, or a test written outside every job's folders, is reported.
import { readFileSync } from 'node:fs';
import { matchesGlob, posix } from 'node:path';
import { parse } from 'yaml';

const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * @typedef {{ name?: string, scripts: Record<string, string> }} Manifest
 * @typedef {{ run?: string }} Step
 * @typedef {{ uses?: string, steps?: Step[], strategy?: { matrix: { project: { filter: string }[] } } }} Job
 * @typedef {{ on?: Record<string, unknown>, jobs: Record<string, Job> }} Workflow
 * @typedef {(candidate: { path: string }) => boolean} Matcher
 */

/**
 * Parsed workflows by file name and test scripts by package folder ('' is the root).
 * @param {{ root: string, files: string[] }} input
 */
export function loadRepo({ root, files }) {
  const read = ({ path }) => readFileSync(posix.join(root, path), 'utf8');
  const workflows = Object.fromEntries(files.filter(path => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path))
    .map(path => [posix.basename(path), parse(read({ path }))]));
  const packages = Object.fromEntries(files.filter(path => /(?:^|\/)package\.json$/.test(path)).map(path => {
    const { name, scripts = {} } = JSON.parse(read({ path }));
    return [path === 'package.json' ? '' : posix.dirname(path), { name, scripts }];
  }));
  return { workflows, packages };
}

/** @param {{ files: string[], workflows: Record<string, Workflow>, packages: Record<string, Manifest> }} input */
export function unreachedTests({ files, workflows, packages }) {
  const matchers = automaticJobs({ workflows }).flatMap(job => jobMatchers({ job, packages, files }));
  return files.filter(path => testFile.test(path) && !matchers.some(matches => matches({ path }))).sort();
}

/**
 * Jobs of push and pull_request workflows, and of the workflows those call.
 * @param {{ workflows: Record<string, Workflow> }} input
 */
function automaticJobs({ workflows }) {
  const queue = Object.values(workflows).filter(({ on }) => on && ('push' in on || 'pull_request' in on));
  const jobs = [];
  for (const workflow of queue) {
    for (const job of Object.values(workflow.jobs)) {
      jobs.push(job);
      const called = job.uses?.startsWith('./') ? workflows[posix.basename(job.uses)] : undefined;
      if (called && !queue.includes(called)) queue.push(called);
    }
  }
  return jobs;
}

/** @param {{ job: Job, packages: Record<string, Manifest>, files: string[] }} input @returns {Matcher[]} */
function jobMatchers({ job, packages, files }) {
  return (job.steps ?? []).flatMap(({ run }) => run ? [
    ...nodeTestMatchers({ run }),
    ...rootScriptMatchers({ run, packages }),
    ...matrixMatchers({ run, job, packages }),
    ...pluginMatchers({ run, packages }),
    ...standalonePluginMatchers({ run, packages, files }),
    ...chartMatchers({ run, packages }),
  ] : []);
}

/**
 * `node --test <paths or globs>`
 * @param {{ run: string }} input
 * @returns {Matcher[]}
 */
function nodeTestMatchers({ run }) {
  return [...run.matchAll(/\bnode --test ([^\n|;&]+)/g)].flatMap(match => match[1].trim().split(/\s+/)
    .map(arg => arg.replace(/^["']|["']$/g, ''))
    .filter(arg => !arg.startsWith('-'))
    .map(glob => ({ path }) => matchesGlob(path, glob)));
}

/**
 * Positional arguments of `vitest run` are substrings of the path below the folder it runs in.
 * @param {{ script: string | undefined, folder: string }} input
 * @returns {Matcher[]}
 */
function vitestMatchers({ script, folder }) {
  const found = /^vitest run\b(.*)$/.exec(script ?? '');
  if (!found) return [];
  const filters = found[1].trim().split(/\s+/).filter(arg => arg && !arg.startsWith('-'));
  const prefix = folder ? folder + '/' : '';
  return [({ path }) => path.startsWith(prefix) && (!filters.length || filters.some(filter => path.slice(prefix.length).includes(filter)))];
}

/** @param {{ run: string, packages: Record<string, Manifest> }} input */
function rootScriptMatchers({ run, packages }) {
  return Object.entries(packages['']?.scripts ?? {})
    .map(([name, script]) => ({ name, script }))
    .filter(({ name }) => new RegExp('\\bpnpm ' + name + '(?![\\w:-])').test(run))
    .flatMap(({ script }) => vitestMatchers({ script, folder: '' }));
}

/**
 * The unit matrix runs `test` in the packages its filters name.
 * @param {{ run: string, job: Job, packages: Record<string, Manifest> }} input
 */
function matrixMatchers({ run, job, packages }) {
  if (!run.includes('$PACKAGE_FILTER') || !/\brun test\b/.test(run)) return [];
  const filters = job.strategy.matrix.project.map(({ filter }) => filter);
  const selected = ({ folder, name }) => filters.some(filter => filter.startsWith('./')
    ? matchesGlob(folder, filter.slice(2)) : filter === name);
  return listPackages({ packages }).filter(selected)
    .flatMap(({ folder, scripts }) => vitestMatchers({ script: scripts.test, folder }));
}

/**
 * The plugins job loops over every agent plugin and runs its `test` script.
 * @param {{ run: string, packages: Record<string, Manifest> }} input
 */
function pluginMatchers({ run, packages }) {
  if (!run.includes('content/agent-plugins/*/') || !/\brun test\b/.test(run)) return [];
  return listPackages({ packages }).filter(({ folder }) => matchesGlob(folder, 'content/agent-plugins/*'))
    .flatMap(({ folder, scripts }) => vitestMatchers({ script: scripts.test, folder }));
}

/**
 * The plugins job also runs a plugin with no package when its extension folder holds runtime modules.
 * @param {{ run: string, packages: Record<string, Manifest>, files: string[] }} input
 * @returns {Matcher[]}
 */
function standalonePluginMatchers({ run, packages, files }) {
  if (!run.includes('compgen -G "$extension/*.mjs"') || !run.includes('vitest run --root "$dir"')) return [];
  const folders = files.filter(path => matchesGlob(path, 'content/agent-plugins/*/io.github.ainsep.openmarketing/*.mjs'))
    .map(path => path.split('/').slice(0, 3).join('/'));
  return [...new Set(folders)].filter(folder => !packages[folder])
    .map(folder => ({ path }) => path.startsWith(folder + '/'));
}

/** @param {{ packages: Record<string, Manifest> }} input */
function listPackages({ packages }) {
  return Object.keys(packages).map(folder => ({ folder, ...packages[folder] }));
}

/**
 * The charts job names its plugin folders.
 * @param {{ run: string, packages: Record<string, Manifest> }} input
 */
function chartMatchers({ run, packages }) {
  const listed = /\bdirectories=\(([^)$<]+)\)/.exec(run);
  if (!listed || !/\btest\b/.test(run)) return [];
  return listed[1].trim().split(/\s+/)
    .flatMap(folder => vitestMatchers({ script: packages[folder]?.scripts.test, folder }));
}
