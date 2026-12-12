import { expect, it } from 'vitest';
import * as summary from '../scripts/ci-coverage-summary.mjs';

it('counts cases across Vitest runs without counting test files or progress output', () => {
  const log = [
    ' Test Files  2 passed (2)',
    '\u001b[2m      Tests \u001b[22m  12 passed (12)',
    'features/audit test:      Tests  1 failed | 4 passed | 2 skipped (7)',
    'No test files found, exiting with code 0',
    '      Tests  no tests',
  ].join('\r\n');
  expect(summary.parseTestCounts({ log })).toEqual({ passed: 16, skipped: 2, failed: 1 });
});

function coverage({ covered, total }) {
  return { covered, total, pct: covered / total * 100 };
}

it('adds covered and total counts for each metric before calculating a repo percentage', () => {
  const reports = [
    { statements: coverage({ covered: 1, total: 1 }), branches: coverage({ covered: 0, total: 0 }),
      functions: coverage({ covered: 1, total: 1 }), lines: coverage({ covered: 2, total: 2 }) },
    { statements: coverage({ covered: 4, total: 9 }), branches: coverage({ covered: 3, total: 5 }),
      functions: coverage({ covered: 0, total: 2 }), lines: coverage({ covered: 4, total: 8 }) },
  ];
  expect(summary.coverageTotals({ reports })).toEqual({
    statements: { covered: 5, total: 10 }, branches: { covered: 3, total: 5 },
    functions: { covered: 1, total: 3 }, lines: { covered: 6, total: 10 },
  });
});

it('ranks up to 15 files by uncovered lines plus branch arms with deterministic ties', () => {
  const files = Array.from({ length: 17 }, (_, index) => ({
    path: `src/${String(index).padStart(2, '0')}.ts`,
    lines: coverage({ covered: 2, total: index === 16 ? 2 : 3 }),
    branches: coverage({ covered: 1, total: index === 16 ? 4 : 1 }),
  })).reverse();
  const ranked = summary.worstFiles({ files });
  expect(ranked).toHaveLength(15);
  expect(ranked[0]).toEqual({ path: 'src/16.ts', lines: 0, branches: 3 });
  expect(ranked[1].path).toBe('src/00.ts');
  expect(ranked.at(-1).path).toBe('src/13.ts');
});
