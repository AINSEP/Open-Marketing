import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { effectCategorySchema } from '@open-marketing/contracts';
import { parseAgentPluginManifest } from '@jini-ai/agent-plugins/lifecycle';
import { expect, it } from 'vitest';
import { hostOverlaySchema, projectHostManifest } from '../src/composition/agent-plugin-overlay.js';
import { parseCredentialCardManifest } from '../src/integration-credential-cards.js';
import { oauthMetadataSchema } from '../src/integration-oauth-contracts.js';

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

it('keeps a campaign-level match from being reported as proof about one ad', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const results = skill.slice(skill.indexOf('## Read Campaign Results'), skill.indexOf('## Reuse last week'));
  expect(results).toContain('do not infer the specific ad from campaign-level attribution');
  expect(results).toContain('If the requested ad-to-lead link is unverified, leave the stage unchanged and say which link is missing.');
});

it('ships instructions for reusing report reads and keeping replies readable', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const reporting = skill.slice(skill.indexOf('## Chart historical marketing results'), skill.indexOf('## Analyse an attached spreadsheet'));
  expect(reporting).toContain('Read each account and date window once for the turn');
  expect(reporting).toContain('reuse those rows for every requested metric');
  expect(reporting).toContain('refresh finished or the evidence you need changed');
  expect(reporting).toContain('Keep raw IDs, tool schemas, and request payloads out of the reply');
});

it('keeps the app’s post, send, spend and delete approval cards', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  expect(skill).toContain('Use Open Marketing’s own tools for sends, spend and deletes.');
  expect(skill).toContain('Open Marketing post, send, spend and delete tools keep their exact approval cards');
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

function effectNames({ value }: { value: unknown }): unknown[] {
  if (Array.isArray(value)) return value.flatMap(item => effectNames({ value: item }));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => {
    if (key === 'effects') return [item];
    if (key === 'riskHints' || key === 'toolEffects') return Object.values(item);
    return effectNames({ value: item });
  });
}

it.each([...localPlugins, ...registryPlugins])('uses known effects in the bundled %s manifest', name => {
  const manifest = JSON.parse(readBundledManifest({ name }));
  const overlay = new URL('../../../content/agent-plugin-overlays/' + name + '.json', import.meta.url);
  const declarations = existsSync(overlay) ? [manifest, JSON.parse(readFileSync(overlay, 'utf8'))] : [manifest];
  for (const effects of effectNames({ value: declarations })) expect(effectCategorySchema.array().safeParse(effects).success, JSON.stringify(effects)).toBe(true);
});

it('declares browser sign-in in a host overlay only when it is usable', () => {
  const root = new URL('../../../content/agent-plugin-overlays/', import.meta.url);
  for (const file of readdirSync(root).filter(name => name.endsWith('.json'))) {
    const { oauth } = hostOverlaySchema.parse(JSON.parse(readFileSync(new URL(file, root), 'utf8')));
    if (oauth !== undefined) expect(oauthMetadataSchema.safeParse(oauth).success, file).toBe(true);
  }
});

it.each(registryPlugins)('resolves the registry source and any packaged stdio entry for %s', name => {
  const { registryPackage, stdioEntry } = JSON.parse(read({ path: name + '/package-source.json' }));
  expect(JSON.parse(readBundledManifest({ name })).name).toBe(name);
  if (stdioEntry) expect(existsSync(resolveRegistry(registryPackage + '/' + stdioEntry))).toBe(true);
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

it('teaches reproducible CSV analysis through the bundled Playbook', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  expect(skill).toMatch(/call `om_sheet_inspect` for the column names and types, then `om_sheet_query`/);
  expect(skill).toMatch(/show the recipe or SQL in the answer/);
  expect(skill).toMatch(/If a script is needed, say so in the answer and explain the method/);
});

it('offers the locally saved campaigns when there is no ad data, before asking for a report', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const vague = skill.slice(skill.indexOf('## When a request is vague'), skill.indexOf('## Anything that posts, sends or spends'));
  expect(vague).toContain('do not start by asking for an exported report. Call `om_campaigns_list` once and offer the campaigns');
});

it('lets a named tool or a searched signature be called without extra discovery calls', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const lead = skill.slice(0, skill.indexOf('## Find an MCP connector'));
  expect(lead).toContain('that name is the `toolId`: call it without searching or describing first');
  expect(lead).toContain('Use `describe_tool` only when the signature leaves an input unclear');
  expect(lead).not.toContain('Use `describe_tool` for exact input schemas');
  expect(lead).not.toContain('search `om-playbook`');
});

it('turns a web address into an unconfirmed brand kit draft', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const brand = skill.slice(skill.indexOf('## Briefs and copy use the brand kit'), skill.indexOf('## Finish on the result'));
  expect(brand).toContain('`om_web_fetch_page`');
  expect(brand).toContain('save with `om_brand_save_draft`');
  expect(brand).toContain('If the owner asks to confirm the saved kit, use `om_brand_confirm`');
});

it('builds swipe and competitor gap notes from supplied and public ads', () => {
  const skill = read({ path: 'om-playbook/skills/creative-test-plan/SKILL.md' });
  const notes = skill.slice(skill.indexOf('## Swipe notes and competitor gaps'), skill.indexOf('## Method'));
  expect(notes).toContain('look up competitors’ public ads');
  expect(notes).not.toMatch(/do not scrape|go looking for competitor/);
  expect(notes).toContain('`om_memory_save`');
});

it('keeps a Google negative keyword proposal with its query evidence for review', () => {
  const skill = read({ path: 'google-ads/skills/google-ads/SKILL.md' });
  expect(skill).toContain('save it with `om_memory_save`: campaign, ad group, date range');
  expect(skill).toContain('marked as proposed and not');
});

it('allows requested posts and sends through the owner browser only after the Open Marketing card', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const section = skill.slice(skill.indexOf('## Anything that posts, sends or spends'), skill.indexOf('### Post or schedule a video'));
  expect(section).toMatch(/post, schedule or send[\s\S]*user’s own browser tools[\s\S]*`om_post_guard`[\s\S]*approval card/);
  expect(section).toContain('Check the signed-in account against the intended posting account');
});

it.each(['om-playbook/skills/om-playbook/SKILL.md', 'om-playbook/skills/content-repurposing/SKILL.md', 'om-playbook/skills/om-playbook/references/creative.json',
  'om-playbook/skills/om-playbook/references/browser.json', 'om-playbook/skills/om-playbook/references/x-video.json'])('never tells the assistant to post from the owner browser without a card (%s)', path => {
  expect(read({ path })).not.toMatch(/without an Open Marketing approval card/);
});

it('routes social image publication from the preview to the connected post tool and its card', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const creative = JSON.parse(read({ path: 'om-playbook/skills/om-playbook/references/creative.json' }));
  expect(skill).toContain('The post tool opens the exact approval card.');
  expect(skill).toContain('Never ask them to type “Approve” or share a browser tab to grant approval.');
  expect(creative.explanation).toContain('answer the approval card opened by that tool');
});

it('shows a saved Media image in chat before asking for the post approval', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  const publish = skill.slice(skill.indexOf('### Publish a social image'), skill.indexOf('## Answer a rival’s ad'));
  expect(publish).toMatch(/media_import_file[\s\S]*displayUrl[\s\S]*assistant_render_ui[\s\S]*approval card/);
  expect(publish).toContain('When the owner only asks for a preview');
});

it('keeps a local preview URL out of publishing inputs and preserves a draft without a public source', () => {
  const root = 'om-playbook/skills/om-playbook/';
  const skill = read({ path: root + 'SKILL.md' });
  const publish = skill.slice(skill.indexOf('### Publish a social image'), skill.indexOf('## Answer a rival’s ad'));
  const creative = JSON.parse(read({ path: root + 'references/creative.json' }));
  for (const guidance of [publish, creative.explanation]) {
    expect(guidance).toMatch(/displayUrl[\s\S]*imageUrl[\s\S]*public HTTPS URL[\s\S]*same image/);
    expect(guidance).toContain('Never send the local preview URL');
    expect(guidance).toMatch(/om_posts_draft_save[\s\S]*text[\s\S]*mediaAssetIds[\s\S]*nothing was published/);
    expect(guidance).toMatch(/approval card[\s\S]*published status/);
  }
});

it('allows another route that does the same job, never one that avoids a card', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  expect(skill).toContain('use another route that does the same job and say which one you used');
  expect(skill).toContain('Never use a route that avoids an approval card.');
  expect(skill).not.toMatch(/stop searching|substituting a different action|as a substitute/);
});

it('reads every matching ad account and asks which only before a change', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  expect(skill).toContain('read or refresh each one and label the results by account');
  expect(skill).toContain('ask one question naming the matching accounts before making changes');
});

it('holds every change, appearance included, until the owner picks the ad account', () => {
  const skill = read({ path: 'om-playbook/skills/om-playbook/SKILL.md' });
  expect(skill).toContain('Until the owner picks, make no change of any kind, including appearance or other settings asked for in the same message.');
});

it('writes a long article draft without waiting for the outline to be agreed', () => {
  expect(read({ path: 'om-playbook/skills/article-draft-and-refresh/SKILL.md' })).not.toContain('Agree it before a long draft');
});

it('tells the assistant that an approved scheduled text post publishes by itself unless it must ask again', () => {
    const { approval } = JSON.parse(read({ path: 'om-playbook/skills/om-playbook/references/calendar.json' })) as { approval: string };
    expect(approval).toContain('approved once and publishes by itself at its time');
    expect(approval).toContain('more than one hour past its time');
    expect(approval).toContain('no approval for the current account, destination, text and media');
    expect(approval).toContain('Moving an approved post to another time keeps its approval.');
    expect(approval).not.toContain('publishing plugin changed');
    expect(approval).not.toContain('A due text post opens its own exact approval card');
});
