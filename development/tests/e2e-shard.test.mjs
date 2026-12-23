import { expect, it } from 'vitest';
import { parseShard, shardCases } from '../e2e/shard.mjs';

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

it('runs every web slice in CI and hands each slice evidence to tool coverage', async () => {
  const { readFileSync } = await import('node:fs');
  const { parse } = await import('yaml');
  const { jobs } = parse(readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8'));
  const shards = jobs.web.strategy.matrix.shard;
  expect(shards).toEqual(Array.from({ length: shards.length }, (_, index) => index + 1));
  // The slice count comes from the job total, which equals the shard list only while it is the sole matrix axis.
  expect(Object.keys(jobs.web.strategy.matrix)).toEqual(['shard']);
  expect(jobs.web.steps.some(({ run }) => run?.includes('--shard ${{ matrix.shard }}/${{ strategy.job-total }} '))).toBe(true);
  const pattern = jobs['tool-coverage'].steps.find(({ with: options }) => options?.pattern)?.with.pattern;
  for (const shard of shards) expect(pattern).toContain('web-' + shard);
});
