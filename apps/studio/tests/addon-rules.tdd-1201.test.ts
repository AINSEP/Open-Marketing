import { expect, it } from 'vitest';
import { packageTree } from '../src/pages/addons/model/package-tree.rules.js';
import type { PackageFileNode } from '../src/pages/addons/model/package-tree.rules.js';
import { addonDescription, addonName } from '../src/pages/addons/model/presentation.rules.js';

function flatten({ nodes }: { nodes: readonly PackageFileNode[] }): string[] {
  return nodes.flatMap(node => node.folder ? flatten({ nodes: node.children }) : [node.path]);
}

it('R1 round-trips seeded file listings without duplicating leaves', () => {
  let state = 1201;
  expect(packageTree({ paths: [] })).toEqual([]);
  for (let batch = 1; batch <= 24; batch++) {
    const paths = Array.from({ length: batch * 3 }, (_, index) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return index % 4 === 0 ? `root-${state % 5}.md` : `folder-${(state >>> 6) % 4}/nested-${(state >>> 12) % 3}/file-${state % 9}.md`;
    });
    const tree = packageTree({ paths });
    expect(flatten({ nodes: tree }).sort()).toEqual([...new Set(paths)].sort());
    expect(tree.map(node => node.name)).toEqual([...new Set(paths.map(path => path.split('/')[0]))]);
  }
});

it('R2 keeps the same basename under the correct independent parents', () => {
  const first = { path: 'docs/en/readme.md', name: 'readme.md', folder: false, children: [] };
  const second = { path: 'docs/fr/readme.md', name: 'readme.md', folder: false, children: [] };
  expect(packageTree({ paths: [first.path, second.path] })).toEqual([{ path: 'docs', name: 'docs', folder: true, children: [
    { path: 'docs/en', name: 'en', folder: true, children: [first] },
    { path: 'docs/fr', name: 'fr', folder: true, children: [second] },
  ] }]);
});

it('R3 preserves the declared addon label verbatim', () => {
  expect(addonName({ id: 'fixture-tool', name: 'Fixture SDK v2 / EU' })).toBe('Fixture SDK v2 / EU');
});

it('R4 formats the identifier only when it is also the declared name', () => {
  const words = ['Forest', 'River', 'Harbour', 'Cloud'];
  let state = 1201;
  for (let sample = 0; sample < 24; sample++) {
    state = (Math.imul(state, 48271) + 1) >>> 0;
    const pair = [words[state % 4], words[(state >>> 6) % 4]];
    const id = pair.join(['-', '_-', '__'][sample % 3]).toLowerCase();
    expect(addonName({ id, name: id })).toBe(pair.join(' '));
  }
});

it('R5 removes rollout clauses and translates unavailable storage vocabulary', () => {
  expect(addonDescription({ description: 'Wiring pending on host. Read   reports. Unadmitted exports use R2. Keep consent enabled.' }))
    .toBe('Read reports. unavailable exports use storage. Keep consent enabled.');
});

it('R6 supplies capability guidance for rollout-only descriptions', () => {
  for (const description of ['', '   ', 'Disabled pending review.', 'Wiring pending.']) {
    expect(addonDescription({ description })).toBe('Additional tools and instructions for the assistant.');
  }
});

// Regression: a rollout sentence in the middle removed the separator between the surrounding capability statements.
it('R7 keeps the remaining capability sentences separate when removing rollout text', () => {
  expect(addonDescription({ description: 'Read reports. Wiring pending on host. Keep consent enabled.' }))
    .toBe('Read reports. Keep consent enabled.');
});

it('shows only the summary of a templated tool description on an add-on card', () => {
  expect(addonDescription({ description: 'Read the LINE Ads guide.\nUse when: setting up LINE Ads.\nReturns: Guide text.\nFails when: om_campaigns_list is unavailable.' }))
    .toBe('Read the LINE Ads guide.');
});

it('uses plain Studio copy for the bundled connectors plugin summary', () => {
  expect(addonDescription({ description: 'Find and connect MCP servers with owner selection.\nUse when: The owner wants to discover or install an MCP connector.' }))
    .toBe('Finds apps to connect and connects the one you choose.');
});
