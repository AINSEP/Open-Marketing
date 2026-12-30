import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve, relative } from 'node:path';
import { compressAssets } from './compress-assets.mjs';
import { workspacePackages, sourceFiles } from './workspace.mjs';
import { sourceDigest } from './source-digest.mjs';
import { spawnFailure, toolSpawnOptions } from './tool-spawn.mjs';
/** Package-scoped compiler wrapper; receipts attest exactly the freshly generated output bytes. */
const root = resolve(import.meta.dirname, '../..');
const owner = workspacePackages({ root }).find(pkg => pkg.absolute === process.cwd());
if (!owner) throw new Error('Build cwd is not an active workspace package');
const command = owner.name === '@open-marketing/studio' ? 'vite' : 'tsrs';
const args = command === 'vite' ? ['build','--sourcemap','--emptyOutDir'] : ['-p','tsconfig.json','--listEmittedFiles'];
const env = command === 'vite' ? {
  ...process.env,
  NODE_OPTIONS: [process.env.NODE_OPTIONS, '--max-old-space-size=4096'].filter(Boolean).join(' '),
} : process.env;
const built = spawnSync(command, args, { encoding: 'utf8', env, ...toolSpawnOptions() });
if (built.status !== 0) { console.error(spawnFailure({ result: built })); process.exit(built.status ?? 1); }
if (command === 'vite') {
  console.log(built.stdout);
  console.log(`${compressAssets({ folder: resolve('dist/assets') }).length} files also saved compressed`);
}
// The receipt records what the tool that just ran reports, so a changed pin or TSRS_BINARY cannot misname it.
const reported = spawnSync(command, ['--version'], { encoding: 'utf8', env, ...toolSpawnOptions() });
if (reported.status !== 0) { console.error(spawnFailure({ result: reported })); process.exit(reported.status ?? 1); }
const digest = sourceDigest({ root, owner });
const emitted = new Set(built.stdout.split('\n').filter(line => line.startsWith('TSFILE: ')).map(line => relative(root,line.slice(8).trim()).replaceAll('\\','/')));
const files = sourceFiles({ root, includeOutput: true }).filter(file => file.startsWith(owner.path + '/dist/') && (command === 'vite' || emitted.has(file)));
if (files.length === 0 || process.versions.node !== '24.2.0') throw new Error('Build output or pinned Node provenance missing');
const outputs = Object.fromEntries(files.map(file => [file,createHash('sha256').update(readFileSync(resolve(root,file))).digest('hex')]));
for (const folder of new Set(files.map(file => dirname(resolve(root,file))))) writeFileSync(resolve(folder,'.om-generated.json'),JSON.stringify({ owner: owner.name, sourceDigest: digest, toolchain: 'Node24.2.0-pnpm10.24.0', compiler: command, compilerVersion: reported.stdout.trim(), outputs },null,2)+'\n');
// Keep the identity with the built server, so a cached build keeps its own revision.
if (owner.name === '@open-marketing/server') {
  const { version } = JSON.parse(readFileSync(resolve(root, 'apps/desktop/package.json'), 'utf8'));
  const commit = /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? '') ? process.env.GITHUB_SHA : undefined;
  writeFileSync(resolve('dist/composition/build-identity.json'), JSON.stringify({ version, commit }) + '\n');
}
console.log(`${owner.name}: ${files.length} freshly emitted executable/declaration outputs attested`);
