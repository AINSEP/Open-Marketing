import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { scratch } from '../e2e/environment.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const { jobs } = parse(readFileSync(join(repo, '.github/workflows/e2e.yml'), 'utf8'));
const { jobs: testsJobs } = parse(readFileSync(join(repo, '.github/workflows/tests.yml'), 'utf8'));
const installCommand = 'exec playwright-core install --with-deps chromium';

it.each([{ job: 'web' }, { job: 'live' }])('the $job job retries Chromium installation after a stalled mirror', ({ job }) => {
  const step = chromiumStep({ job });
  expect(step).toBeDefined();
  const result = runInstall({ command: step.run, failures: '1' });
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls).toEqual([installCommand, installCommand]);
  expect(step['timeout-minutes']).toBeGreaterThan(0);
  expect(step['timeout-minutes']).toBeLessThanOrEqual(16);
});

it.each([
  { failures: '0', status: 0, attempts: 1 },
  { failures: '3', status: 124, attempts: 3 },
])('reports status $status after $attempts Chromium attempts', ({ failures, status, attempts }) => {
  const step = chromiumStep({ job: 'web' });
  const result = runInstall({ command: step.run, failures });
  expect(result.status, result.stderr).toBe(status);
  expect(result.calls).toEqual(Array.from({ length: attempts }, () => installCommand));
});

it('bounds stalled APT transfers for the Chromium installs and Chrome fallback', () => {
  const unit = testsJobs.unit.steps.find(({ name }) => name === 'Install Chromium for browser tests');
  for (const job of ['web', 'rehearsal', 'live', 'speed', 'photos']) expect(chromiumStep({ job }).run).toBe(unit.run);
  for (const job of ['desktop', 'live']) {
    const chrome = jobs[job].steps.find(({ name }) => name === 'Record Google Chrome');
    expect(chrome.run).toContain(unit.run + ' chrome');
  }
  const result = runInstall({ command: unit.run + ' chrome', failures: '0' });
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls).toEqual(['exec playwright-core install --with-deps chrome']);
  for (const option of ['Acquire::http::Timeout "30";', 'Acquire::https::Timeout "30";',
    'Acquire::Retries "2";', 'DPkg::Lock::Timeout "300";']) expect(result.apt).toContain(option);
});

it.each(['OM_E2E_CHROMIUM', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'])(
  'passes an existing browser from %s to the isolated fixture',
  async key => {
    const isolated = await scratch({ host: { [key]: process.execPath } });
    try {
      expect(isolated.env.OM_E2E_CHROMIUM).toBe(process.execPath);
    } finally { await isolated.remove(); }
  },
);

it('rejects a relative browser override before starting the fixture', async () => {
  const attempt = scratch({ host: { OM_E2E_CHROMIUM: './browser' } }).then(isolated => isolated.remove());
  await expect(attempt)
    .rejects.toThrow('Chromium override must be an absolute executable path');
});

function chromiumStep({ job }) {
  return jobs[job].steps.find(({ name, run }) => name === 'Install Chromium and system dependencies' || run === 'pnpm ' + installCommand);
}

/** Use a real process deadline with shortened waits and a local replacement for the installer. */
function runInstall({ command, failures }) {
  const root = mkdtempSync(join(tmpdir(), 'om-chromium-install-'));
  try {
    const log = join(root, 'calls');
    const apt = join(root, 'apt.conf');
    writeFileSync(log, '');
    const fixtures = {
      pnpm: `echo "$*" >> "$OM_INSTALL_CALLS"
if [ "$(wc -l < "$OM_INSTALL_CALLS")" -le "$OM_INSTALL_FAILURES" ]; then
    exec /usr/bin/sleep 30
fi`,
      timeout: '[[ "$1" == --kill-after=10s && "$2" == 300s ]] || exit 125\nshift 2\nexec /usr/bin/timeout --kill-after=0.1s 0.4s "$@"',
      sleep: 'exit 0',
      // The script writes an apt setting as root; the test must not touch the machine.
      sudo: 'cat > "$OM_APT_CONFIG"',
    };
    for (const [name, source] of Object.entries(fixtures))
      writeFileSync(join(root, name), '#!/bin/bash\n' + source + '\n', { mode: 0o700 });
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', command], {
      cwd: repo, env: { ...process.env, PATH: root + ':' + process.env.PATH,
        OM_INSTALL_CALLS: log, OM_INSTALL_FAILURES: failures, OM_APT_CONFIG: apt },
      encoding: 'utf8', timeout: 3000,
    });
    return { status: result.status, stderr: result.stderr, apt: readFileSync(apt, 'utf8'), calls: readFileSync(log, 'utf8').trimEnd().split('\n') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
