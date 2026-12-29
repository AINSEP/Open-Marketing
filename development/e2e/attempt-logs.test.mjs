import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { keepServerLog } from './evidence.mjs';

it.each(['web', 'desktop'])('retains redacted server diagnostics from the %s attempt', async surface => {
  const base = await mkdtemp(join(tmpdir(), 'om-attempt-log-'));
  try {
    const destination = join(base, 'evidence');
    await mkdir(destination);
    const isolated = { log: join(base, 'web-server.log') };
    const session = surface === 'desktop' ? { serverLog: join(base, 'desktop-server.log') } : undefined;
    await writeFile(session?.serverLog ?? isolated.log, 'browser.launch failed: exit code 21 (fixture-private)\n');
    await keepServerLog({ isolated, session, destination, redact: ({ text }) => text.replace('fixture-private', '[redacted]') });
    expect(await readFile(join(destination, 'server.log'), 'utf8')).toBe('browser.launch failed: exit code 21 ([redacted])\n');
  } finally { await rm(base, { recursive: true, force: true }); }
});
