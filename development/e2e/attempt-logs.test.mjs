import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { keepServerLog } from './evidence.mjs';

for (const surface of ['web', 'desktop']) test(`retains redacted server diagnostics from the ${surface} attempt`, async () => {
  const base = await mkdtemp(join(tmpdir(), 'om-attempt-log-'));
  try {
    const destination = join(base, 'evidence');
    await mkdir(destination);
    const isolated = { log: join(base, 'web-server.log') };
    const session = surface === 'desktop' ? { serverLog: join(base, 'desktop-server.log') } : undefined;
    await writeFile(session?.serverLog ?? isolated.log, 'browser.launch failed: exit code 21 (fixture-private)\n');
    await keepServerLog({ isolated, session, destination, redact: ({ text }) => text.replace('fixture-private', '[redacted]') });
    assert.equal(await readFile(join(destination, 'server.log'), 'utf8'), 'browser.launch failed: exit code 21 ([redacted])\n');
  } finally { await rm(base, { recursive: true, force: true }); }
});
