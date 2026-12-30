import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { liveRunBlocker } from '../e2e/live-request.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const { jobs } = parse(readFileSync(join(repo, '.github/workflows/e2e.yml'), 'utf8'));
const [check] = jobs.live.steps;
const absent = { OM_E2E_MODEL_KEY: '', SUBQ_API_KEY: '' };
const lanes = [
  { runtime: 'http', name: 'OM_E2E_MODEL_KEY' },
  { runtime: 'opencode', name: 'SUBQ_API_KEY' },
];

/** Run the real workflow step in an empty folder. Its "key" is a placeholder that nothing calls out with. */
function runCheck({ env }) {
  const directory = mkdtempSync(join(tmpdir(), 'om-live-check-'));
  try {
    const summary = join(directory, 'summary');
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', check.run], {
      cwd: directory, encoding: 'utf8', timeout: 10_000,
      env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: join(directory, 'output'), ...env },
    });
    return { status: result.status, output: result.stdout + result.stderr };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

// Root: "the key is missing" was treated like "nobody asked for a live run", so it ended green with nothing run.
it.each(lanes)('a requested $runtime live run without $name fails in the first step and says why', ({ runtime, name }) => {
  const { status, output } = runCheck({ env: { ...absent, RUNTIME: runtime } });
  expect(status).not.toBe(0);
  expect(output).toContain('Live run requested, but the ' + name + ' secret is missing');
});

it.each(lanes)('the $runtime check passes when its key is set', ({ runtime, name }) => {
  expect(runCheck({ env: { ...absent, RUNTIME: runtime, [name]: 'fixture-not-a-key' } }).status).toBe(0);
});

// The runner itself imports built packages, which the gate-test job does not build, so test its decision.
it.each(lanes)('the runner refuses a requested $runtime live run without $name', ({ runtime, name }) => {
  const options = runtime === 'http' ? { live: true } : { liveCli: true };
  expect(liveRunBlocker({ options, env: { ...absent, CI: 'true' } })).toContain(name + ' is missing');
  expect(liveRunBlocker({ options, env: { CI: 'true', [name]: 'fixture-not-a-key' } })).toBeUndefined();
});

it('lets scripted runs and a local signed-in CLI run without a key', () => {
  expect(liveRunBlocker({ options: {}, env: { ...absent, CI: 'true' } })).toBeUndefined();
  expect(liveRunBlocker({ options: { liveCli: true }, env: absent })).toBeUndefined();
});

it('runs the live job only when a person asks for it', () => {
  expect(jobs.live.if).toContain("github.event_name == 'workflow_dispatch' && !inputs.photos && !inputs.speed");
  expect(check.if).toBeUndefined();
});
