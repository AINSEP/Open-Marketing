import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { matchesGlob, relative } from 'node:path';
import inventory from '../disk-tests.json' with { type: 'json' };

/** A reader is selected when any changed file matches one of its declared inputs. */
function reads({ entry, files }) {
  for (const pattern of entry.inputs) {
    for (const file of files) if (matchesGlob(file, pattern)) return true;
  }
  return false;
}

/** Include readers reached through shared fixtures as well as tests that open data directly. */
export function selectDiskTests({ files }) {
  const tests = new Set();
  for (const entry of inventory) {
    if (entry.via === 'forceRerunTriggers' || !reads({ entry, files })) continue;
    for (const test of globSync(entry.tests)) tests.add(test);
  }
  return [...tests].sort();
}

function destination({ file }) {
  const [area, name, plugin] = file.split('/');
  if (area === 'development') return { job: 'checks', cwd: '.' };
  if (area === 'content') return { job: name === 'plugins' ? 'charts' : 'plugins', cwd: [area, name, plugin].join('/') };
  return { job: area === 'apps' ? name : area, cwd: [area, name].join('/') };
}

export function diskCommands({ job, tests }) {
  const groups = new Map();
  for (const file of tests) {
    const target = destination({ file });
    if (target.job !== job) continue;
    const paths = groups.get(target.cwd) ?? [];
    paths.push(relative(target.cwd, file));
    groups.set(target.cwd, paths);
  }
  return [...groups].map(([cwd, paths]) => ({
    cwd, args: ['exec', 'vitest', 'run', ...paths, ...(job === 'studio' ? ['--testTimeout=15000'] : [])],
  }));
}

/** Every directory runs even after a failure, so one run reports all of them. */
function runCommands({ commands }) {
  for (const { cwd, args } of commands) {
    console.log(cwd, ...args);
    const result = spawnSync('pnpm', args, { cwd, stdio: 'inherit' });
    if (result.error) console.error(result.error.message);
    if (result.status !== 0) process.exitCode = 1;
  }
}

if (import.meta.main) {
  const job = process.argv[2];
  if (job === 'select') {
    const files = readFileSync(0, 'utf8').split('\0').filter(Boolean);
    console.log(JSON.stringify(selectDiskTests({ files })));
  } else {
    runCommands({ commands: diskCommands({ job, tests: JSON.parse(process.env.DISK_TESTS) }) });
  }
}
