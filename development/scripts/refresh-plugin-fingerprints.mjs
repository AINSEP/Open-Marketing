import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const extension = 'io.github.ainsep.openmarketing';
const registryFile = 'development/plugin-source-fingerprints.json';
const refreshScript = 'development/scripts/refresh-plugin-fingerprints.mjs';

function definitionFiles({ root, plugin }) {
  const directory = `content/agent-plugins/${plugin}`;
  return [`${directory}/plugin.json`, `${directory}/${extension}/capabilities.json`,
    ...globSync(`${directory}/${extension}/bindings/*.json`, { cwd: root }).sort()];
}

function registeredGroups({ root }) {
  /** @type {Record<string, Record<string, string[]>>} */
  const registry = JSON.parse(readFileSync(resolve(root, registryFile), 'utf8'));
  return Object.entries(registry).flatMap(([plugin, groups]) => Object.entries(groups)
    .map(([sources, ids]) => ({ plugin, sources: sources.split(' '), ids })));
}

function sourceDigest({ root, plugin, sources }) {
  const hash = createHash('sha256');
  for (const source of sources)
    hash.update(readFileSync(resolve(root, 'content/agent-plugins', plugin, extension, 'src', source)));
  return hash.digest('hex');
}

/** @returns {Array<{ capabilityId: string, schemaFingerprint: string }>} */
function entries({ text }) {
  const manifest = JSON.parse(text);
  const body = manifest.extensions?.[extension] ?? manifest;
  if (Array.isArray(body.capabilities)) return body.capabilities;
  return body.capabilityId ? [body] : [];
}

function staleFiles({ root, group }) {
  const digest = sourceDigest({ root, ...group });
  const files = definitionFiles({ root, plugin: group.plugin });
  return files.filter(file => existsSync(resolve(root, file))).flatMap(file => {
    const text = readFileSync(resolve(root, file), 'utf8');
    const stale = entries({ text }).filter(entry => group.ids.includes(entry.capabilityId) && entry.schemaFingerprint !== digest);
    return stale.length ? [{ file, text, stale, digest }] : [];
  });
}

function refreshCommand({ plugin, sources }) {
  return `node ${refreshScript} --registered ${plugin} ${sources.join(' ')}`;
}

/** Registered source hashes are checked before builds. Schema-derived fingerprints keep their existing tests. */
export function pluginFingerprintErrors({ root }) {
  return registeredGroups({ root }).flatMap(group => staleFiles({ root, group }).map(({ file }) =>
    `${file}: stale fingerprint for ${group.sources.join(' ')}; run ${refreshCommand(group)}`));
}

function refreshRegistered({ plugin, sources }) {
  const group = registeredGroups({ root }).find(group => group.plugin === plugin && group.sources.join(' ') === sources.join(' '));
  if (!group) throw new Error('Unknown source group in ' + registryFile);
  const updates = staleFiles({ root, group }).map(updateFingerprintText);
  for (const { file, updated } of updates) {
    writeFileSync(resolve(root, file), updated);
    console.log(file);
  }
}

/** @param {{ file: string, text: string, stale: Array<{ capabilityId: string }>, digest: string }} input */
function updateFingerprintText({ file, text, stale, digest }) {
  const ids = new Set(stale.map(({ capabilityId }) => capabilityId));
  // Capability entries are flat objects in the published manifests. Keep their existing formatting.
  const updated = text.replace(/\{[^{}]*"capabilityId"\s*:\s*"([^"]+)"[^{}]*\}/g, (record, id) =>
    ids.has(id) ? record.replace(/(?<prefix>"schemaFingerprint"\s*:\s*")[a-f0-9]+"/, '$<prefix>' + digest + '"') : record);
  if (entries({ text: updated }).some(entry => ids.has(entry.capabilityId) && entry.schemaFingerprint !== digest))
    throw new Error(`${file}: could not update the registered capability fingerprint`);
  return { file, updated };
}

/** @param {{ base: string, paths: string[] }} input */
function compareSource({ base, paths }) {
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

  return { previous: before.digest('hex'), current: after.digest('hex'), changed };
}

/** @param {{ base: string, plugin: string, sources: string[] }} input */
function refreshFromBase({ base, plugin, sources }) {
  if (!base || !/^[a-z0-9-]+$/.test(plugin ?? '') || !sources.length ||
      sources.some(source => !/^[a-z0-9-]+\.ts$/.test(source))) {
    throw new Error('Usage: node development/scripts/refresh-plugin-fingerprints.mjs <base> <plugin> <source.ts> [source.ts ...]');
  }

  const directory = `content/agent-plugins/${plugin}`;
  const paths = sources.map(source => `${directory}/${extension}/src/${source}`);
  const { previous, current, changed } = compareSource({ base, paths });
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
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, plugin, ...sources] = process.argv.slice(2);
  if (mode === '--check') {
    const errors = pluginFingerprintErrors({ root });
    if (errors.length) console.error(errors.join('\n'));
    process.exitCode = errors.length ? 1 : 0;
  } else if (mode === '--registered') refreshRegistered({ plugin, sources });
  else refreshFromBase({ base: mode, plugin, sources });
}
