import { expect, it } from 'vitest';
import type { Outcome } from '@open-marketing/contracts';
import { createSharedReads } from '../src/shared/api/shared-reads.js';

function setup() {
  const runs: { signal?: AbortSignal; answer(input: { value: string }): void }[] = [];
  const reads = createSharedReads({ abort: () => new AbortController() });
  const read = ({ key = '/packages', signal }: { key?: string; signal?: AbortSignal } = {}) => reads.read<string>({ key, signal,
    run: input => new Promise<Outcome<string>>(resolve => runs.push({ signal: input.signal, answer: ({ value }) => resolve({ ok: true, value }) })) });
  return { reads, runs, read };
}

it('sends one request for callers that ask while it is on its way, and a new one afterwards', async () => {
  const { runs, read } = setup();
  const both = [read(), read({ signal: new AbortController().signal })];
  const other = read({ key: '/integrations' });
  expect(runs).toHaveLength(2);
  runs[0]!.answer({ value: 'packages' }); runs[1]!.answer({ value: 'integrations' });
  expect(await Promise.all(both)).toEqual([{ ok: true, value: 'packages' }, { ok: true, value: 'packages' }]);
  expect(await other).toEqual({ ok: true, value: 'integrations' });
  void read();
  expect(runs).toHaveLength(3);
});

it('keeps the request while one caller still waits, and cancels it when the last one leaves', async () => {
  const { runs, read } = setup();
  const first = new AbortController(); const second = new AbortController();
  const left = [read({ signal: first.signal }), read({ signal: second.signal })];
  first.abort();
  expect(await left[0]).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  expect(runs[0]!.signal?.aborted).toBe(false);
  second.abort();
  expect(await left[1]).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  expect(runs[0]!.signal?.aborted).toBe(true);
  void read();
  expect(runs).toHaveLength(2);
});

it('asks again after a change, even while the older request is on its way', async () => {
  const { reads, runs, read } = setup();
  const older = read();
  reads.clear();
  const newer = read();
  expect(runs).toHaveLength(2);
  runs[0]!.answer({ value: 'before' });
  expect(await older).toEqual({ ok: true, value: 'before' });
  const joined = read();
  expect(runs).toHaveLength(2);
  runs[1]!.answer({ value: 'after' });
  expect(await Promise.all([newer, joined])).toEqual([{ ok: true, value: 'after' }, { ok: true, value: 'after' }]);
});
