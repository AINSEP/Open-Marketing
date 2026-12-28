import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8');
const jobs = workflow.split('\njobs:\n')[1].split(/^  (?=[\w-]+:$)/m).filter(Boolean)
  .map(block => ({ name: block.slice(0, block.indexOf(':')), block }));
const afterBuild = jobs.filter(job => /^    needs: build$/m.test(job.block));

describe('e2e jobs that run after build', () => {
  // `build` needs `changes`, which only runs on pull requests. Without a status function GitHub
  // skips every later job whenever any job above it was skipped, and the run still ends green.
  it('finds the web, desktop and live lanes', () => {
    expect(afterBuild.map(job => job.name)).toEqual(expect.arrayContaining(['web', 'desktop', 'live', 'speed', 'photos']));
  });

  it.each(afterBuild)('$name still runs when changes was skipped', ({ block }) => {
    const condition = /^    if: (.*)$/m.exec(block)?.[1] ?? '';
    expect(condition).toContain('!cancelled()');
    expect(condition).toContain("needs.build.result == 'success'");
  });
});
