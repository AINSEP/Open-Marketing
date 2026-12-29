import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { mergeLatestMac } from '../scripts/merge-latest-mac.mjs';

const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const manifest = ({ arch, version = '0.2.0', sha512 = arch.toUpperCase() }) => `version: ${version}
files:
  - url: Open-Marketing-mac-${arch}.zip
    sha512: ${sha512}
    size: 10
path: Open-Marketing-mac-${arch}.zip
sha512: ${sha512}
releaseDate: '2026-12-17T00:00:00.000Z'
`;

it('lists both the arm64 and the x64 zip in one manifest, with the legacy path on the x64 zip', () => {
 const { text } = mergeLatestMac({ inputs: [{ label: 'arm64', text: manifest({ arch: 'arm64' }) }, { label: 'x64', text: manifest({ arch: 'x64' }) }] });
 const merged = parse(text);
 expect(merged.files.map(({ url }) => url).sort()).toEqual(['Open-Marketing-mac-arm64.zip', 'Open-Marketing-mac-x64.zip']);
 expect(merged.version).toBe('0.2.0');
 expect(merged.path).toBe('Open-Marketing-mac-x64.zip');
});

it('refuses manifests that disagree on version, or two arm64 zips', () => {
 expect(() => mergeLatestMac({ inputs: [{ label: 'a', text: manifest({ arch: 'arm64' }) }, { label: 'b', text: manifest({ arch: 'x64', version: '0.3.0' }) }] })).toThrow('version mismatch');
 expect(() => mergeLatestMac({ inputs: [{ label: 'a', text: manifest({ arch: 'arm64' }) }, { label: 'b', text: manifest({ arch: 'arm64' }) }] })).toThrow('one arm64 zip and one x64 zip');
});

it('the command line writes the merged file and exits nonzero on a refused merge', () => {
 const dir = mkdtempSync(join(tmpdir(), 'om-merge-'));
 dirs.push(dir);
 const [arm, x64, out] = ['arm64.yml', 'x64.yml', 'latest-mac.yml'].map(name => join(dir, name));
 writeFileSync(arm, manifest({ arch: 'arm64' }));
 writeFileSync(x64, manifest({ arch: 'x64' }));
 const script = join(import.meta.dirname, '../scripts/merge-latest-mac.mjs');
 execFileSync(process.execPath, [script, out, arm, x64], { stdio: 'pipe' });
 expect(parse(readFileSync(out, 'utf8')).files).toHaveLength(2);
 expect(() => execFileSync(process.execPath, [script, out, arm, arm], { stdio: 'pipe' })).toThrow();
});

it('keeps the minimum system version the builds declare', () => {
 const inputs = ['arm64', 'x64'].map(arch => ({ label: arch, text: manifest({ arch }) + 'minimumSystemVersion: 22.0.0\n' }));
 expect(parse(mergeLatestMac({ inputs }).text).minimumSystemVersion).toBe('22.0.0');
});
