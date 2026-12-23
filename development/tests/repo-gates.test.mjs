import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pluginFingerprintErrors } from '../scripts/refresh-plugin-fingerprints.mjs';
import { describe, it, expect } from 'vitest';
import { migrationEntries, migrationErrors, lockfileErrors, checkRepoGates } from '../scripts/repo-gates.mjs';

/** @param {{ versions: number[] }} required */
const entries = ({ versions }) => versions.map((version, at) => ({ version, id: `server-${at + 1}` }));

describe('migration number gate', () => {
  it('reads version and identity from the manifest source', () => {
    expect(migrationEntries({ source: "{ version: 2, feature: 'policy', local: 1, path: 'x.sql' }," })).toEqual([{ version: 2, id: 'policy-1' }]);
  });
  it('accepts new numbers that follow main', () => {
    expect(migrationErrors({ entries: entries({ versions: [1, 2, 3] }) }, { main: entries({ versions: [1, 2] }) })).toEqual([]);
  });
  it('names the gap and the branch a stacked pull request sits on', () => {
    const [error] = migrationErrors({ entries: entries({ versions: [1, 2, 4] }) }, { main: entries({ versions: [1, 2] }), base: 'feature/drafts' });
    expect(error).toMatch(/numbers 3 to 3 are missing/);
    expect(error).toMatch(/stacked on feature\/drafts/);
  });
  it('rejects a duplicate number', () => {
    expect(migrationErrors({ entries: entries({ versions: [1, 2, 2] }) })[0]).toMatch(/number 2 is used twice/);
  });
  it('rejects a branch that took a number main already uses', () => {
    const main = [{ version: 1, id: 'server-1' }, { version: 2, id: 'leads-1' }];
    expect(migrationErrors({ entries: entries({ versions: [1, 2] }) }, { main })[0]).toMatch(/number new migrations from 3/);
  });
});

describe('tsrs lockfile gate', () => {
  it('fails when a platform keeps only one of its two entries', () => {
    expect(lockfileErrors({ lockfile: "\n  '@tsrs/linux-x64-gnu@1.0.0':", version: '1.0.0' })[0]).toMatch(/linux-x64-gnu/);
  });
  it('passes on this repository', () => {
    expect(checkRepoGates({ root: process.cwd() }, { pullRequest: false })).toEqual([]);
  });
});

it('names the stale manifest and the exact refresh command after a shared source changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'om-fingerprints-'));
  const directory = 'content/agent-plugins/example';
  const namespace = 'io.github.ainsep.openmarketing';
  try {
    const script = 'development/scripts/refresh-plugin-fingerprints.mjs';
    await mkdir(join(root, 'development/scripts'), { recursive: true });
    await copyFile(new URL('../scripts/refresh-plugin-fingerprints.mjs', import.meta.url), join(root, script));
    await mkdir(join(root, directory, namespace, 'src'), { recursive: true });
    await writeFile(join(root, 'development/plugin-source-fingerprints.json'), JSON.stringify({
      example: { 'commands.ts reporting.ts': ['report.v1'] },
    }));
    await writeFile(join(root, directory, namespace, 'src/commands.ts'), 'commands');
    const source = join(root, directory, namespace, 'src/reporting.ts');
    await writeFile(source, 'reports');
    const schemaFingerprint = createHash('sha256').update('commandsreports').digest('hex');
    await writeFile(join(root, directory, 'plugin.json'), JSON.stringify({
      extensions: { [namespace]: { capabilities: [{ capabilityId: 'report.v1', schemaFingerprint }] } },
    }));
    expect(pluginFingerprintErrors({ root })).toEqual([]);
    await writeFile(source, 'new reports');
    expect(pluginFingerprintErrors({ root })).toEqual([
      'content/agent-plugins/example/plugin.json: stale fingerprint for commands.ts reporting.ts; run node development/scripts/refresh-plugin-fingerprints.mjs --registered example commands.ts reporting.ts',
    ]);
    execFileSync(process.execPath, [script, '--registered', 'example', 'commands.ts', 'reporting.ts'], { cwd: root });
    expect(pluginFingerprintErrors({ root })).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
