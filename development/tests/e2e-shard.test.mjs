import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseShard, shardCases } from '../e2e/shard.mjs';

const { jobs } = parse(readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8'));

// Root: one web job ran every scripted case in series, and the lane outgrew its 60-minute timeout.
it('splits a scripted lane into disjoint slices that together hold every case once', () => {
  const pairs = Array.from({ length: 7 }, (_, index) => ({ id: index }));
  const first = shardCases({ pairs, shard: parseShard({ value: '1/2' }) });
  const second = shardCases({ pairs, shard: parseShard({ value: '2/2' }) });
  expect(first.map(({ id }) => id)).toEqual([0, 2, 4, 6]);
  expect(second.map(({ id }) => id)).toEqual([1, 3, 5]);
  expect(shardCases({ pairs, shard: parseShard({ value: undefined }) })).toBe(pairs);
});

it('refuses malformed or out-of-range shards', () => {
  for (const value of ['0/2', '3/2', '1', '1/0', 'a/b']) expect(() => parseShard({ value })).toThrow();
});

it('runs every web slice in CI and hands each slice evidence to tool coverage', () => {
  const shards = jobs.web.strategy.matrix.shard;
  expect(shards).toEqual(Array.from({ length: shards.length }, (_, index) => index + 1));
  // The slice count comes from the job total, which equals the shard list only while it is the sole matrix axis.
  expect(Object.keys(jobs.web.strategy.matrix)).toEqual(['shard']);
  expect(jobs.web.steps.some(({ run }) => run?.includes('--shard ${{ matrix.shard }}/${{ strategy.job-total }} '))).toBe(true);
  const pattern = jobs['tool-coverage'].steps.find(({ with: options }) => options?.pattern)?.with.pattern;
  for (const shard of shards) expect(pattern).toContain('web-' + shard);
});

it('fails the coverage gate after a shard writes evidence and crashes', () => {
  const partial = spawnSync(process.execPath, ['-e', 'console.log("[]"); process.kill(process.pid, "SIGTERM")'], { encoding: 'utf8' });
  expect(partial.stdout.trim()).toBe('[]');
  expect(partial.signal).toBe('SIGTERM');
  const coverage = jobs['tool-coverage'];
  const step = coverage.steps.at(-1);
  expect(coverage.needs).toEqual(['web', 'desktop']);
  expect(step.if).toBe('${{ !cancelled() }}');
  expect(step.env).toEqual({ WEB_RESULT: '${{ needs.web.result }}', DESKTOP_RESULT: '${{ needs.desktop.result }}' });
  const web = partial.status === 0 ? 'success' : 'failure';
  expect(evidenceGate({ command: step.run, web, desktop: 'success' }).status).toBe(1);
  expect(evidenceGate({ command: step.run, web: 'success', desktop: 'cancelled' }).status).toBe(1);
  expect(evidenceGate({ command: step.run, web: 'success', desktop: 'success' }).status).toBe(0);
});

function evidenceGate({ command, web, desktop }) {
  return spawnSync('bash', ['-eo', 'pipefail', '-c', command], {
    env: { ...process.env, WEB_RESULT: web, DESKTOP_RESULT: desktop }, encoding: 'utf8', timeout: 3_000,
  });
}
