import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/** Check edited handlers without turning unrelated old catches into new findings. */
export function changedCatches({ cwd, base = 'HEAD' }) {
 const ranges = {};
 const git = ({ args }) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
 const patch = git({ args: ['diff', '--no-ext-diff', '--unified=0', '--diff-filter=ACMR', '--end-of-options', base, '--'] });
 let file;
 for (const line of patch.split('\n')) {
  if (line.startsWith('+++ b/')) file = resolve(cwd, line.slice(6));
  const match = /^@@ -[0-9,]+ \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (!file || !match) continue;
  const first = Number(match[1]);
  (ranges[file] ??= []).push([first, first + Number(match[2] ?? 1) - 1]);
 }
 for (const path of git({ args: ['ls-files', '--others', '--exclude-standard', '-z'] }).split('\0')) {
  if (path) ranges[resolve(cwd, path)] = [[1, Number.MAX_SAFE_INTEGER]];
 }
 return ranges;
}
