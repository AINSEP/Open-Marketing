// Two small release gates, run by the jini-first workflow. No dependencies so they run before install.
// 1. Migration numbers are 1..N with no gap or duplicate, and a pull request only adds after main's
//    highest number. The database refuses to start when a lower number is applied after a higher one.
// 2. pnpm-lock.yaml keeps every tsrs platform binary. A re-resolve on one machine can drop the others,
//    and the type check then fails in CI.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pluginFingerprintErrors } from './refresh-plugin-fingerprints.mjs';

const manifestPath = 'apps/server/src/composition/migrations.ts';
const tsrsPlatforms = ['darwin-arm64', 'darwin-x64', 'linux-arm64-gnu', 'linux-arm64-musl', 'linux-x64-gnu',
  'linux-x64-musl', 'win32-arm64', 'win32-x64'];

export function migrationEntries({ source }) {
  const pattern = /version:\s*(\d+),\s*feature:\s*'([^']+)',\s*local:\s*(\d+)/g;
  return [...source.matchAll(pattern)].map(([, version, feature, local]) => ({ version: Number(version), id: `${feature}-${local}` }));
}

/** @param {{ entries: Array<{ version: number, id: string }>, stacked: string }} required */
function sequenceError({ entries, stacked }) {
  const index = entries.findIndex((entry, at) => entry.version !== at + 1);
  if (index < 0) return undefined;
  const found = entries[index].version;
  const problem = found > index + 1 ? `numbers ${index + 1} to ${found - 1} are missing` : `number ${found} is used twice or out of order`;
  return `migrations: ${problem} (${entries[index].id}).${stacked} If another open pull request holds the lower numbers, `
    + 'base this branch on it or merge it first; otherwise take the next free number.';
}

/** @param {{ entries: Array<{ version: number, id: string }>, main: Array<{ version: number, id: string }> }} required */
function mainError({ entries, main }) {
  const changed = main.find((entry, at) => entries[at]?.id !== entry.id || entries[at]?.version !== entry.version);
  if (!changed) return undefined;
  return `migrations: main has ${changed.id} as number ${changed.version}, this branch does not. Main ends at ${main.at(-1).version}; `
    + `merge main and number new migrations from ${main.at(-1).version + 1}.`;
}

/** `main` is main's entry list on a pull request, and empty elsewhere. `base` is the branch a pull request targets. */
export function migrationErrors({ entries }, { main = [], base = 'main' } = {}) {
  if (!entries.length) return [`migrations: no entries read from ${manifestPath}; update development/scripts/repo-gates.mjs.`];
  const stacked = base === 'main' ? '' : ` This pull request is stacked on ${base}.`;
  return [mainError({ entries, main }), sequenceError({ entries, stacked })].filter(Boolean);
}

export function lockfileErrors({ lockfile, version }) {
  const missing = tsrsPlatforms.filter(platform => lockfile.split(`\n  '@tsrs/${platform}@${version}':`).length < 3);
  if (!missing.length) return [];
  return [`lockfile: pnpm-lock.yaml lost tsrs ${version} platform entries (${missing.join(', ')}). `
    + 'Restore them from the previous lockfile and check with a frozen install.'];
}

function read({ root, path }) { return readFileSync(join(root, path), 'utf8'); }

/** Reads main's manifest from the remote; a failed fetch fails the gate rather than passing it unchecked. */
function mainEntries({ root }) {
  const git = ({ args }) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git({ args: ['fetch', '--no-tags', '--depth=1', 'origin', 'main'] });
  return migrationEntries({ source: git({ args: ['show', `FETCH_HEAD:${manifestPath}`] }) });
}

export function checkRepoGates({ root = process.cwd() } = {}, { pullRequest = Boolean(process.env.OM_PR_NUMBER), base = process.env.GITHUB_BASE_REF || 'main' } = {}) {
  const version = JSON.parse(read({ root, path: 'package.json' })).devDependencies.tsrs;
  return [
    ...migrationErrors({ entries: migrationEntries({ source: read({ root, path: manifestPath }) }) },
      { main: pullRequest ? mainEntries({ root }) : [], base }),
    ...lockfileErrors({ lockfile: read({ root, path: 'pnpm-lock.yaml' }), version }),
    ...pluginFingerprintErrors({ root }),
  ];
}
