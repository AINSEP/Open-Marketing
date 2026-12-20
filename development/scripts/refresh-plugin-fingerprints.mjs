import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const extension = 'io.github.ainsep.openmarketing';
const [base, plugin, ...sources] = process.argv.slice(2);
if (!base || !/^[a-z0-9-]+$/.test(plugin ?? '') || !sources.length ||
    sources.some(source => !/^[a-z0-9-]+\.ts$/.test(source))) {
  throw new Error('Usage: node development/scripts/refresh-plugin-fingerprints.mjs <base> <plugin> <source.ts> [source.ts ...]');
}

const directory = `content/agent-plugins/${plugin}`;
const paths = sources.map(source => `${directory}/${extension}/src/${source}`);
const revision = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', base + '^{commit}'], { cwd: root, encoding: 'utf8' }).trim();
// Capability fingerprints hash the raw source bytes in the declared order.
const before = createHash('sha256');
const after = createHash('sha256');
const changed = [];
for (const path of paths) {
  const previous = execFileSync('git', ['cat-file', 'blob', `${revision}:${path}`], { cwd: root });
  const current = readFileSync(resolve(root, path));
  before.update(previous);
  after.update(current);
  if (!previous.equals(current)) changed.push(path);
}
if (!changed.length) throw new Error('The supplied source group contains no changes from the base revision');

const previous = before.digest('hex');
const current = after.digest('hex');
const oldFingerprint = new RegExp(`(?<prefix>"schemaFingerprint"\\s*:\\s*")${previous}"`, 'g');
const capabilities = `${directory}/${extension}/capabilities.json`;
const files = [`${directory}/plugin.json`, capabilities, ...globSync(`${directory}/${extension}/bindings/*.json`, { cwd: root })];
const updates = files.map(file => {
  const path = resolve(root, file);
  const text = readFileSync(path, 'utf8');
  const next = text.replace(oldFingerprint, `$<prefix>${current}"`);
  return { file, path, text, next };
});
for (const { file, next } of updates.slice(0, 2)) {
  if (!new RegExp(`"schemaFingerprint"\\s*:\\s*"${current}"`).test(next)) {
    throw new Error(`${file} has no declaration for the supplied source group`);
  }
}
for (const { file, path, text, next } of updates) {
  if (text === next) continue;
  writeFileSync(path, next);
  console.log(file);
}
console.log('Changed source files:', changed.join(', '));
