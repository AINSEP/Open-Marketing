import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('om:check rejects edits to an existing plugin version and accepts a new version folder', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'om-plugin-versions-'));
  const oldPath = 'content/plugins/sample/1.0.0/client.js';
  const newPath = 'content/plugins/sample/1.0.1/client.js';
  const git = ({ args }) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const add = ({ path, content }) => {
    mkdirSync(join(cwd, path, '..'), { recursive: true });
    writeFileSync(join(cwd, path), content);
  };
  try {
    git({ args: ['init', '-q'] });
    add({ path: oldPath, content: 'original bytes' });
    git({ args: ['add', '.'] });
    git({ args: ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'publish 1.0.0'] });
    const base = git({ args: ['rev-parse', 'HEAD'] });
    cpSync('development/scripts', join(cwd, 'development/scripts'), { recursive: true });
    add({ path: 'development/scripts/jini-first.mjs', content: '' });
    const { packageManager, scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    add({ path: 'package.json', content: JSON.stringify({ packageManager, scripts: {
      ...scripts, 'lint:ox': 'node --version', 'om:typecheck': 'node --version',
    } }) });
    const check = () => spawnSync('pnpm', ['om:check'], { cwd, encoding: 'utf8', env: { ...process.env, OM_PR_BASE_SHA: base } });
    add({ path: oldPath, content: 'replacement bytes' });
    const rejected = check();
    expect(rejected.stderr).toContain('Create a new version folder');
    expect(rejected.status).toBe(1);
    git({ args: ['restore', oldPath] });
    add({ path: newPath, content: 'replacement bytes' });
    const accepted = check();
    expect(accepted.status, accepted.stderr).toBe(0);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 15000);
