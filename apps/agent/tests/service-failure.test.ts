import { expect, it, vi } from 'vitest';
import { cliFixture } from './support/cli.js';

const limit = "You've hit your limit · resets 5pm";

it('names a usage limit reported by a CLI error event and keeps its wording, with the reset time, as detail', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
    await f.runtime.startRun(f.request); await f.entered;
    await f.emitNative({ event: 'error', data: { message: limit, error: { code: 'rate_limit', message: limit } } });
    await f.ended;
    expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { code: 'unavailable', category: 'RATE_LIMITED', detail: 'error (RATE_LIMITED): ' + limit } });
  } finally { await f.close(); }
});

it('keeps a normal reply that quotes a limit sentence as a normal reply', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
    await f.runtime.startRun(f.request); await f.entered;
    await f.emitText({ text: limit });
    await f.finish({ code: 0 });
    await vi.waitFor(() => expect(f.publications.at(-1)).toMatchObject({ kind: 'ended' }));
    expect(f.publications.filter(({ kind }) => kind === 'error')).toEqual([]);
  } finally { await f.close(); }
});

it.each([
  { message: 'Claude AI usage limit reached|1760000000', category: 'RATE_LIMITED' },
  { message: 'The tool server closed the connection.', category: 'cli_failed' },
])('reads "$message" from a CLI error event as $category', async ({ message, category }) => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
    await f.runtime.startRun(f.request); await f.entered;
    await f.emitNative({ event: 'error', data: { message } });
    await f.ended;
    expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { code: 'unavailable', category, detail: `error (${category}): ${message}` } });
  } finally { await f.close(); }
});
