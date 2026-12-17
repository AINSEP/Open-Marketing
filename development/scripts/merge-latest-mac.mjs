#!/usr/bin/env node
/** Merge the two per-architecture macOS update manifests into the one latest-mac.yml a release carries.
 * Each mac build job writes a latest-mac.yml naming only its own zip, and a release can hold one.
 * The merge rules (zips only, exactly one arm64 and one other, no conflicting checksums) are Jini's
 * `mergeMacManifests`; this script only reads, parses and writes YAML around it.
 * Usage: node development/scripts/merge-latest-mac.mjs <out.yml> <in-arm64.yml> <in-x64.yml>
 * Exit 0 when written; 1 on bad arguments, an unreadable input or a merge the rules refuse.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse, stringify } from 'yaml';
// Jini's devops package is a dependency of studio only, so reach it through studio's install rather than adding a root dependency.
import { mergeMacManifests } from '../../apps/studio/node_modules/@jini-ai/devops/dist/packaging/electron/entry.js';

/** Merge manifest texts into one YAML text.
 * @example mergeLatestMac({ inputs: [{ label: 'arm64', text }, { label: 'x64', text }] });
 * @throws {Error} when the rules refuse the merge. @complexity O(n) in manifest files.
 */
export function mergeLatestMac({ inputs }) {
 const merged = mergeMacManifests({ inputs: inputs.map(({ label, text }) => ({ label, manifest: parse(text) })) });
 return { merged, text: stringify(merged, { lineWidth: 0 }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
 const [out, ...files] = process.argv.slice(2);
 if (!out || files.length < 2) { console.error('usage: node development/scripts/merge-latest-mac.mjs <out.yml> <in-arm64.yml> <in-x64.yml>'); process.exit(1); }
 try {
  const { merged, text } = mergeLatestMac({ inputs: files.map(file => ({ label: file, text: readFileSync(file, 'utf8') })) });
  writeFileSync(out, text);
  console.log(`merge-latest-mac: wrote ${out} (${merged.version}: ${merged.files.map(entry => entry.url).join(', ')})`);
 } catch (error) {
  console.error(`merge-latest-mac: ${error.message}`);
  process.exit(1);
 }
}
