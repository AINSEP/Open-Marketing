import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseAgentPluginManifest } from '@jini-ai/agent-plugins/lifecycle';
import { expect, it } from 'vitest';
import { hostOverlaySchema, projectHostManifest } from '../src/composition/agent-plugin-overlay.js';
import { parseCredentialCardManifest } from '../src/integration-credential-cards.js';

const bundledRoot = new URL('../../../content/agent-plugins/', import.meta.url);
const topicPlugins = ['seo', 'email-lifecycle'];
const playbookSkills = ['ad-copy-variants', 'strategy-and-brief', 'analytics-attribution-basics', 'landing-page-cro', 'creative-fatigue-review', 'creative-test-plan'];
const commonRevision = '7868cb9251fad80a73d26e488a5ad5f6c4a9f335';
// Content fixtures only; Node and Vitest callbacks retain their native signatures.
const read = ({ path }: { path: string }): string => readFileSync(new URL(path, bundledRoot), 'utf8');

it('describes the Playbook enabled default in its main skill', () => {
  const manifest = JSON.parse(read({ path: 'om-playbook/plugin.json' }));
  expect(manifest.extensions['io.github.ainsep.openmarketing'].enabled).toBe(true);
  expect(read({ path: 'om-playbook/skills/om-playbook/SKILL.md' })).toContain('This package is enabled by default.');
});

it('sends OAuth sign-in to the owner\'s everyday browser, not OM\'s browser', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const connect = skill.slice(skill.indexOf('### Connect an account'), skill.indexOf('## Read Campaign Results'));
  expect(connect).toContain('opens in their everyday browser');
  expect(connect).not.toMatch(/integrations_oauth_start`\. Open the returned URL with `om_browser_tabs`/);
});

const bundledDirectories = readdirSync(bundledRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
const localPlugins = bundledDirectories.filter(name => existsSync(new URL(name + '/plugin.json', bundledRoot)));
const registryPlugins = bundledDirectories.filter(name => existsSync(new URL(name + '/package-source.json', bundledRoot)));
const resolveRegistry = createRequire(import.meta.url).resolve;

function readBundledManifest({ name }: { name: string }): string {
  if (localPlugins.includes(name)) return read({ path: name + '/plugin.json' });
  const { registryPackage } = JSON.parse(read({ path: name + '/package-source.json' }));
  return readFileSync(resolveRegistry(registryPackage), 'utf8');
}

it.each([...localPlugins, ...registryPlugins])('validates the bundled %s manifest and credential declarations', name => {
  const raw = readBundledManifest({ name });
  const manifest = JSON.parse(raw);
  const portable = parseAgentPluginManifest({ value: manifest }, { identityNamespace: 'io.github.ainsep.openmarketing' });
  expect(portable.ok).toBe(true);
  const overlay = new URL('../../../content/agent-plugin-overlays/' + name + '.json', import.meta.url);
  const projected = existsSync(overlay)
    ? JSON.stringify(projectHostManifest({ manifest, overlay: hostOverlaySchema.parse(JSON.parse(readFileSync(overlay, 'utf8'))) }))
    : raw;
  expect(parseCredentialCardManifest({ raw: projected, pluginId: name }).ok).toBe(true);
});

function expectAdmitted(required: { name: string; declaration: { admitted: boolean; capabilities?: Record<string, unknown> } }) {
  expect(required.declaration.admitted).toBe(true);
  for (const capability of Object.values(required.declaration.capabilities ?? {})) {
    if (typeof capability !== 'object' || !capability) continue;
    if ('admitted' in capability) expect(capability.admitted).toBe(true);
    if ('binding' in capability && typeof capability.binding === 'string') {
      expect(JSON.parse(read({ path: required.name + '/' + capability.binding })).admitted, capability.binding).toBe(true);
    }
  }
}

it.each(localPlugins)('ships %s enabled with its declared capabilities admitted', name => {
  const namespace = 'io.github.ainsep.openmarketing';
  const manifest = JSON.parse(read({ path: name + '/plugin.json' })).extensions[namespace];
  expect(manifest.enabled).toBe(true);
  expectAdmitted({ name, declaration: manifest });
  const path = name + '/' + namespace + '/capabilities.json';
  if (existsSync(new URL(path, bundledRoot))) expectAdmitted({ name, declaration: JSON.parse(read({ path })) });
});

/** Registry packages carry no OM namespace of their own; the host admits them only through an overlay or a trusted page.
 * Root: composio was listed from the registry with neither, so it seeded enabled but unadmitted and had no Connect control (e2e 01/53). */
function hostAdmission(required: { name: string }): boolean {
  const overlays = [new URL('../../../content/agent-plugin-overlays/' + required.name + '.json', import.meta.url), new URL(required.name + '/host-overlay.json', bundledRoot)];
  const overlay = overlays.find(path => existsSync(path));
  if (overlay) return hostOverlaySchema.parse(JSON.parse(readFileSync(overlay, 'utf8'))).admitted;
  return (JSON.parse(read({ path: required.name + '/package-source.json' })).pages ?? []).length > 0;
}

it.each(registryPlugins)('admits the registry package %s through a host overlay or trusted page', name => {
  expect(hostAdmission({ name })).toBe(true);
});

it('guides Meta account selection through saved connection IDs', () => {
  const skill = read({ path: 'meta-ads/skills/meta-ads/SKILL.md' });
  expect(skill).not.toContain('Only one Meta token is saved at a time');
  expect(skill).toContain('Separate Meta tokens can be saved under distinct connection IDs');
  expect(skill).toContain('Use `integrations_list` to find the saved `connectionId`');
  expect(skill).toContain('Use that same `connectionId` and the bound `accountId`');
});

it.each(topicPlugins)('keeps %s provenance reachable inside the installed skills tree', name => {
  const skillPath = `${name}/skills/${name}/SKILL.md`;
  const link = read({ path: skillPath }).match(/\[[^\]]+\]\(([^) ]*PROVENANCE\.md)\)/);
  expect(link, 'the skill must link to its retained provenance').not.toBeNull();
  const target = new URL(link![1]!, new URL(skillPath, bundledRoot));
  expect(target.href).toBe(new URL(`${name}/skills/${name}/PROVENANCE.md`, bundledRoot).href);
  const provenance = readFileSync(target, 'utf8');
  expect(provenance).toContain('## Immutable upstream sources');
  expect(provenance).toContain('bundled Add-ons catalog');
  expect(provenance).toContain('admitted by default');
  expect(provenance).not.toContain('Catalog inclusion and activation are not');
  expect(existsSync(new URL(`${name}/PROVENANCE.md`, bundledRoot))).toBe(false);
});

it.each(topicPlugins)('retains upstream and OM attribution under the %s MIT license', name => {
  const license = read({ path: `${name}/LICENSE` });
  const upstream = name === 'seo' ? 'agricidaniel' : 'jacquescorbytuech';
  expect(license).toContain(`Copyright (c) 2026 ${upstream}`);
  expect(license).toContain('Copyright (c) 2026 AINSEP');
  expect(license).toContain('Permission is hereby granted, free of charge');
  expect(license).toContain('The above copyright notice and this permission notice');
  expect(license).toContain('THE SOFTWARE IS PROVIDED "AS IS"');
  expect(JSON.parse(read({ path: `${name}/plugin.json` }))).toMatchObject({ license: 'MIT' });
});

it('acknowledges adapted MIT material in the playbook NOTICE', () => {
  const notice = read({ path: 'om-playbook/NOTICE' });
  expect(notice).toContain('MIT-licensed material adapted from coreyhaines31/marketingskills');
  expect(notice).toContain('skills/*/PROVENANCE.md');
  expect(notice).not.toContain('No vendor source copied');
});

it.each(playbookSkills)('retains %s source links and the upstream MIT notice', name => {
  const provenance = read({ path: `om-playbook/skills/${name}/PROVENANCE.md` });
  expect(read({ path: `om-playbook/skills/${name}/SKILL.md` })).toContain('(PROVENANCE.md)');
  expect(provenance).toMatch(/https:\/\/github\.com\/coreyhaines31\/marketingskills\/blob\/[a-f0-9]{40}\//);
  expect(provenance).toContain('Copyright (c) 2025 Corey Haines');
  expect(provenance).toContain('Permission is hereby granted, free of charge');
  expect(provenance).toContain('THE SOFTWARE IS PROVIDED "AS IS"');
});

it('keeps all six marketing adaptations on one source revision', () => {
  for (const name of playbookSkills) {
    const provenance = read({ path: `om-playbook/skills/${name}/PROVENANCE.md` });
    const links = provenance.matchAll(/marketingskills\/blob\/([a-f0-9]{40})\//g);
    const revisions = [...links].map(match => match[1]);
    expect(provenance).toContain(`\`${commonRevision}\``);
    expect(revisions.length).toBeGreaterThanOrEqual(2);
    expect(new Set(revisions)).toEqual(new Set([commonRevision]));
  }
  expect(read({ path: 'om-playbook/skills/ad-copy-variants/PROVENANCE.md' })).toContain(
    `https://raw.githubusercontent.com/coreyhaines31/marketingskills/${commonRevision}/LICENSE`,
  );
});

it.each([
  {
    placement: 'Facebook feed image', guide: 'facebook-feed',
    fields: 'Rec: primary text 50–150; headline 27',
    caveats: 'Description guidance and character maximums: Unknown.',
    guidance: 'Recommended primary text: 50–150 characters; headline: 27 characters.',
  },
  {
    placement: 'Instagram feed image', guide: 'instagram-feed',
    fields: 'Rec: primary text 125; headline 40',
    caveats: 'Max: 30 hashtags. Description guidance and character maximums: Unknown.',
    guidance: 'Recommended primary text: 125 characters; headline: 40 characters. Maximum number of hashtags: 30.',
  },
])('retains cited recommendations and unresolved character maximums for $placement', ({ placement, guide, fields, caveats, guidance }) => {
  const skill = read({ path: 'om-playbook/skills/ad-copy-variants/SKILL.md' });
  const limits = read({ path: 'om-playbook/skills/ad-copy-variants/references/platform-limits.md' });
  expect(skill).toContain(`| ${placement} | ${fields} | ${caveats} |`);
  expect(limits).toContain(`https://www.facebook.com/business/ads-guide/update/image/${guide}`);
  expect(limits).toContain(guidance);
});

it('attributes Meta guidance to dated review evidence without stale access claims', () => {
  const skill = read({ path: 'om-playbook/skills/ad-copy-variants/SKILL.md' });
  const limits = read({ path: 'om-playbook/skills/ad-copy-variants/references/platform-limits.md' });
  expect(limits).toContain('Meta guidance verified by the **2026-10-26 re-review**');
  expect(limits).toContain('Description guidance and character maximums remain Unknown for both placements.');
  expect(skill + limits).not.toMatch(/login-blocked|redirect(?:ed)? to login|recommendations remain unverified|recommendations remain unresolved/i);
});

it.each(['om-playbook', 'strategy-and-brief', 'ad-copy-variants'])('tells %s writers to load the confirmed brand kit and never leave placeholders', name => {
  const skill = read({ path: 'om-playbook/skills/' + name + '/SKILL.md' });
  expect(skill).toContain('om_brand_confirmed');
  expect(skill).toMatch(/placeholder/i);
});
