import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { awaitBootAlerts, checkpoint } from '../e2e/checkpoints.mjs';

const Database = createRequire(new URL('../../apps/server/package.json', import.meta.url))('better-sqlite3');

async function fixtureJobs({ state }) {
  const directory = await mkdtemp(join(tmpdir(), 'om-boot-alerts-'));
  const db = join(directory, 'om.sqlite');
  const native = new Database(db);
  native.exec('CREATE TABLE job (operation TEXT, state TEXT, available_at INTEGER)');
  native.prepare('INSERT INTO job VALUES (?, ?, ?)').run('alerts.evaluate', state, Date.now() - 1000);
  // The successor is due decades later and must not hold the scenario up.
  native.prepare('INSERT INTO job VALUES (?, ?, ?)').run('alerts.evaluate', 'pending', Date.now() * 2);
  return { native, ctx: { files: { db } }, async close() { native.close(); await rm(directory, { recursive: true, force: true }); } };
}

it.each(['pending', 'leased', 'dispatching', 'retry'])('holds a scenario until the %s boot alert evaluation ends', async state => {
  const jobs = await fixtureJobs({ state });
  try {
    let ended = false;
    const waiting = awaitBootAlerts({ ctx: jobs.ctx }).then(() => ended);
    await new Promise(resolve => { setTimeout(resolve, 250); });
    ended = true;
    jobs.native.prepare("UPDATE job SET state='succeeded' WHERE available_at<?").run(Date.now());
    expect(await waiting).toBe(true);
  } finally { await jobs.close(); }
});

it('fails the attempt instead of connecting accounts under an evaluation that never ends', async () => {
  const jobs = await fixtureJobs({ state: 'retry' });
  try {
    await expect(awaitBootAlerts({ ctx: jobs.ctx }, { timeoutMs: 200 })).rejects.toThrow('boot alert evaluation');
  } finally { await jobs.close(); }
});

it('waits for a retry that is due within the server retry backoff', async () => {
  const jobs = await fixtureJobs({ state: 'retry' });
  try {
    jobs.native.prepare("UPDATE job SET available_at=? WHERE state='retry'").run(Date.now() + 8000);
    await expect(awaitBootAlerts({ ctx: jobs.ctx }, { timeoutMs: 30 })).rejects.toThrow('boot alert evaluation');
  } finally { await jobs.close(); }
});

it('ignores an alert retry scheduled for later', async () => {
  const jobs = await fixtureJobs({ state: 'retry' });
  try {
    jobs.native.prepare("UPDATE job SET available_at=? WHERE state='retry'").run(Date.now() + 60_000);
    await expect(awaitBootAlerts({ ctx: jobs.ctx }, { timeoutMs: 30 })).resolves.toBeUndefined();
  } finally { await jobs.close(); }
});

it('preserves a query failure instead of calling it an alert timeout', async () => {
  const jobs = await fixtureJobs({ state: 'pending' });
  try {
    jobs.native.exec('DROP TABLE job');
    await expect(awaitBootAlerts({ ctx: jobs.ctx }, { timeoutMs: 30 })).rejects.toThrow('no such table: job');
  } finally { await jobs.close(); }
});

it('stops a checkpoint at its alert deadline before reading state', async () => {
  const jobs = await fixtureJobs({ state: 'leased' });
  const evaluate = vi.fn();
  const end = setTimeout(() => jobs.native.exec("UPDATE job SET state='succeeded'"), 200);
  try {
    const started = performance.now();
    await expect(checkpoint({ ctx: { ...jobs.ctx, session: { page: { evaluate } } } }, { timeoutMs: 1 }))
      .rejects.toThrow('checkpoint alert evaluation');
    expect(performance.now() - started).toBeLessThan(100);
    expect(evaluate).not.toHaveBeenCalled();
  } finally { clearTimeout(end); await jobs.close(); }
});

it('runs that wait before any scenario seed or step', async () => {
  const runner = await readFile(new URL('../e2e/run.mjs', import.meta.url), 'utf8');
  const exercise = runner.slice(runner.indexOf('async function exercise('), runner.indexOf('async function inspect('));
  expect(exercise).toMatch(/await awaitBootAlerts\(\{ ctx \}\);[\s\S]*await executeScenario\(\{ ctx \}\);/);
});
