import { execFileSync } from 'node:child_process';

const pluginRoot = 'content/plugins';
const git = ({ args }) => execFileSync('git', args, { encoding: 'utf8' });
const gitPaths = ({ args }) => git({ args }).split('\0').filter(Boolean);

function versionFolder({ path }) {
  return /^content\/plugins\/[^/]+\/\d+\.\d+\.\d+[^/]*\//.exec(path)?.[0];
}

function changedPublishedFolders({ base }) {
  const published = new Set(gitPaths({ args: ['ls-tree', '-rz', '--name-only', base, '--', pluginRoot] }).map(path => versionFolder({ path })).filter(Boolean));
  const changes = [
    ...gitPaths({ args: ['diff', '--no-renames', '--name-only', '-z', base, '--', pluginRoot] }),
    ...gitPaths({ args: ['diff', '--cached', '--no-renames', '--name-only', '-z', base, '--', pluginRoot] }),
    ...gitPaths({ args: ['ls-files', '--others', '--exclude-standard', '-z', '--', pluginRoot] }),
  ];
  return [...new Set(changes.map(path => versionFolder({ path })).filter(folder => published.has(folder)))].sort();
}

try {
  const base = process.env.OM_PR_BASE_SHA || git({ args: ['merge-base', 'HEAD', 'origin/main'] }).trim();
  for (const folder of changedPublishedFolders({ base })) {
    console.error(`Published plugin files changed in ${folder}. Create a new version folder with the updated files and matching manifest version, then restore the published folder.`);
    process.exitCode = 1;
  }
} catch {
  console.error('Could not check plugin versions. Fetch origin/main or set OM_PR_BASE_SHA to a local base commit.');
  process.exitCode = 1;
}
