import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../../content/agent-plugins/meta-ads/', import.meta.url);
const namespace = 'io.github.ainsep.openmarketing';
const campaignSources = {
  'campaign.create-paused.v1': 'campaign-deployment.ts',
  'campaign.activate-exact.v1': 'campaign-controls.ts',
  'campaign.cut.v1': 'campaign-controls.ts',
  'campaign.stop-only.v1': 'campaign-controls.ts',
  'campaign.activation-evidence.v1': 'campaign-activation-evidence.ts',
};

const fingerprints = new Map(Object.entries(campaignSources).map(([id, file]) => {
  const source = readFileSync(new URL(`${namespace}/src/${file}`, root));
  return [id, createHash('sha256').update(source).digest('hex')];
}));

/** Replace only the capabilities array so that inline tool examples remain formatted as authored. */
function refreshManifest({ path, indent }) {
  const url = new URL(path, root);
  const text = readFileSync(url, 'utf8');
  const manifest = JSON.parse(text);
  const { capabilities } = manifest.extensions?.[namespace] ?? manifest;
  for (const id of fingerprints.keys()) {
    if (capabilities.filter(({ capabilityId }) => capabilityId === id).length !== 1) {
      throw new Error(`${path} must declare exactly one ${id}`);
    }
  }
  const next = capabilities.map(({ ...capability }) => {
    const schemaFingerprint = fingerprints.get(capability.capabilityId);
    return schemaFingerprint ? { ...capability, schemaFingerprint } : capability;
  });
  const format = ({ entries }) => JSON.stringify(entries, null, 2).replaceAll('\n', `\n${indent}`);
  const previous = format({ entries: capabilities });
  if (!text.includes(previous)) throw new Error(`${path} has unexpected capabilities formatting`);
  return { path, url, text, updated: text.replace(previous, format({ entries: next })) };
}

const manifests = [
  refreshManifest({ path: 'plugin.json', indent: '      ' }),
  refreshManifest({ path: `${namespace}/capabilities.json`, indent: '  ' }),
];
const check = process.argv.includes('--check');
for (const { path, url, text, updated } of manifests) {
  if (updated === text) continue;
  if (check) {
    console.error(`content/agent-plugins/meta-ads/${path}: stale campaign fingerprint; run node development/scripts/refresh-meta-campaign-fingerprints.mjs`);
    process.exitCode = 1;
  } else writeFileSync(url, updated);
}
