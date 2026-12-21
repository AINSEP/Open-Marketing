import { execFileSync } from 'node:child_process';

const pluginRoot = 'content/plugins';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
const paths = output => output.split('\0').filter(Boolean);

function versionFolder(path) {
  return /^content\/plugins\/[^/]+\/\d+\.\d+\.\d+[^/]*\//.exec(path)?.[0];
}

function changedPublishedFolders({ base }) {
  const published = new Set(paths(git('ls-tree', '-rz', '--name-only', base, '--', pluginRoot)).map(versionFolder).filter(Boolean));
  const changes = [
    ...paths(git('diff', '--no-renames', '--name-only', '-z', base, '--', pluginRoot)),
    ...paths(git('diff', '--cached', '--no-renames', '--name-only', '-z', base, '--', pluginRoot)),
    ...paths(git('ls-files', '--others', '--exclude-standard', '-z', '--', pluginRoot)),
  ];
  return [...new Set(changes.map(versionFolder).filter(folder => published.has(folder)))].sort();
}

try {
  const base = process.env.OM_PR_BASE_SHA || git('merge-base', 'HEAD', 'origin/main');
  for (const folder of changedPublishedFolders({ base })) {
    console.error(`Published plugin files changed in ${folder}. Create a new version folder with the updated files and matching manifest version, then restore the published folder.`);
    process.exitCode = 1;
  }
} catch {
  console.error('Could not check plugin versions. Fetch origin/main or set OM_PR_BASE_SHA to a local base commit.');
  process.exitCode = 1;
}
