#!/usr/bin/env node
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const metrics = ['statements', 'branches', 'functions', 'lines'];

/** @typedef {{ covered: number, total: number }} Counts */
/** @typedef {{ statements: Counts, branches: Counts, functions: Counts, lines: Counts }} Coverage */

export function parseTestCounts({ log }) {
  const counts = { passed: 0, skipped: 0, failed: 0 };
  const summaries = stripVTControlCharacters(log).matchAll(/^[ \t]*(?:[^\r\n]* test:)?[ \t]*Tests[ \t]+(\d[^\r\n]*)/gm);
  for (const [, summary] of summaries) {
    for (const [, count, status] of summary.matchAll(/(\d+) (passed|skipped|failed)\b/g)) {
      counts[status] += Number(count);
    }
  }
  return counts;
}

/** @param {{ reports: Coverage[] }} required */
export function coverageTotals({ reports }) {
  return Object.fromEntries(metrics.map(metric => [metric, reports.reduce((sum, report) => ({
    covered: sum.covered + report[metric].covered,
    total: sum.total + report[metric].total,
  }), { covered: 0, total: 0 })]));
}

/** @param {{ files: (Coverage & { path: string })[] }} required */
export function worstFiles({ files }) {
  return files.map(({ path, lines, branches }) => ({
    path, lines: lines.total - lines.covered, branches: branches.total - branches.covered,
  })).filter(file => file.lines + file.branches > 0)
    .sort((a, b) => (b.lines + b.branches) - (a.lines + a.branches) || a.path.localeCompare(b.path))
    .slice(0, 15);
}

/** @param {{ root: string }} required */
function readCoverage({ root }) {
  const reports = globSync('**/coverage/coverage-summary.json', {
    cwd: root, exclude: ['**/node_modules/**'],
  });
  return reports.map(report => {
    const packagePath = dirname(dirname(report));
    const { total, ...files } = /** @type {Record<string, Coverage>} */ (JSON.parse(readFileSync(join(root, report), 'utf8')));
    return {
      packagePath, total,
      files: Object.entries(files).map(([path, counts]) => {
        const packageStart = path.lastIndexOf('/' + packagePath + '/');
        return { path: path.slice(packageStart + 1), ...counts };
      }),
    };
  });
}

function formatCoverage({ covered, total }) {
  if (total === 0) return '— (0/0)';
  const percent = (covered / total * 100).toFixed(2);
  return `${percent}% (${covered}/${total})`;
}

function coverageRow({ label, total }) {
  return `| ${label} | ${metrics.map(metric => formatCoverage(total[metric])).join(' | ')} |`;
}

/** @param {{ title: string, roots: string[], rank: boolean }} required */
function printSummary({ title, roots, rank }) {
  const packages = roots.flatMap(root => readCoverage({ root }))
    .sort((a, b) => a.packagePath.localeCompare(b.packagePath));
  const log = roots.map(root => join(root, 'test.log')).filter(file => existsSync(file))
    .map(file => readFileSync(file, 'utf8')).join('\n');
  const { passed, skipped, failed } = parseTestCounts({ log });
  const total = coverageTotals({ reports: packages.map(pkg => pkg.total) });

  console.log(`### Coverage for ${title}\n`);
  console.log(passed + skipped + failed > 0
    ? `Tests — **${passed} passed**, **${skipped} skipped**, **${failed} failed**\n`
    : 'No test counts found in the available logs.\n');
  if (packages.length === 0) {
    console.log('No coverage reports were available.');
    return;
  }
  console.log('| Package | Statements | Branches | Functions | Lines |\n| --- | --- | --- | --- | --- |');
  console.log(coverageRow({ label: '**Total**', total }));
  for (const pkg of packages) console.log(coverageRow({ label: '`' + pkg.packagePath + '`', total: pkg.total }));

  if (rank) printWorstFiles({ files: packages.flatMap(pkg => pkg.files) });
}

function printWorstFiles({ files }) {
  console.log('\n#### Worst files by uncovered lines plus branches\n');
  console.log('| File | Uncovered lines | Uncovered branches | Combined |\n| --- | ---: | ---: | ---: |');
  for (const { path, lines, branches } of worstFiles({ files })) {
    console.log(`| \`${path}\` | ${lines} | ${branches} | ${lines + branches} |`);
  }
}

if (import.meta.main) {
  const [title = 'coverage', ...roots] = process.argv.slice(2);
  printSummary({ title, roots: roots.length > 0 ? roots : ['.'], rank: roots.length > 0 });
}
