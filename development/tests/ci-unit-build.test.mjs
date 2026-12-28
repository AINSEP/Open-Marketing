import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const { jobs } = parse(readFileSync(join(repo, '.github/workflows/tests.yml'), 'utf8'));
const build = jobs.unit.steps.find(({ name }) => name === 'Build workspace dependencies');

// Regression: the plugin catalog test boots the real server, so a changed-only run that selected
// the plugins feature failed with a server package that was never built.
it.each([
  { dirs: ['features/plugins'], server: true },
  { dirs: ['features/media-library'], server: false },
])('a changed-only build of $dirs builds the server packages: $server', ({ dirs, server }) => {
  const args = runBuild({ dirs });
  for (const dir of dirs) expect(args).toContain('{./' + dir + '}^...');
  expect(args.includes('@open-marketing/server^...')).toBe(server);
});

/** Run the real workflow script with a local replacement for pnpm that records its arguments. */
function runBuild({ dirs }) {
  const root = mkdtempSync(join(tmpdir(), 'om-unit-build-'));
  try {
    const log = join(root, 'args');
    writeFileSync(join(root, 'pnpm'), '#!/bin/bash\nprintf "%s\\n" "$@" > "$OM_BUILD_ARGS"\n');
    chmodSync(join(root, 'pnpm'), 0o700);
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', build.run], {
      cwd: repo, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, PATH: root + ':' + process.env.PATH, FULL: 'false', DIRS: JSON.stringify(dirs), OM_BUILD_ARGS: log },
    });
    expect(result.status, result.stderr).toBe(0);
    return readFileSync(log, 'utf8').trimEnd().split('\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
}
