import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = ({ path }: { path: string }) => readFileSync(new URL(path, import.meta.url), 'utf8');
const shared = read({ path: '../src/ui-standard.css' });
const global = read({ path: '../src/styles.css' });

it('loads the shared standard after the global styles', () => {
  expect(read({ path: '../src/main.ts' })).toMatch(/import "\.\/styles\.css";\nimport "\.\/ui-standard\.css";/);
});

it('draws no grey bar or curved underline on any tab row', () => {
  expect(global).toMatch(/\[role=tablist\] \{ display:flex; flex-wrap:wrap; gap:4px \}/);
  expect(global).toMatch(/\[role=tab\] \{ border-radius:0; box-shadow:none \}/);
});

it('ranks buttons with white text only on a fill deep enough to read', () => {
  expect(shared).toMatch(/--om-action-fill:var\(--jini-accent-strong\)/);
  expect(shared).toMatch(/\[data-color-scheme="dark"\] \{ --om-action-fill:var\(--jini-accent\) \}/);
  expect(shared).toMatch(/button\.om-minor-action[^{]*\{[^}]*text-decoration:underline/);
});

it('leaves an enabled Send button its own fill, so its white arrow can be seen', () => {
  expect(shared).not.toMatch(/\.jini-composer-send(?!:disabled)[^{}]*\{[^}]*background/);
});

it('caps form cards and fields', () => {
  expect(shared).toMatch(/\.settings-card:where\([^{]*\{ max-width:40rem \}/);
  expect(shared).toMatch(/select, \.jini-secret\) \{ max-width:min\(100%, 26\.25rem\) \}/);
  expect(shared).toMatch(/textarea \{ max-width:min\(100%, 40rem\) \}/);
});

it('gives fields and buttons on a page or dialog one height', () => {
  expect(shared).toMatch(/--om-control-height:2\.25rem/);
  expect(shared).toMatch(/block-size:var\(--om-control-height\)/);
  expect(shared).toMatch(/\.list-filter-search \.jini-findbar \{[^}]*block-size:var\(--om-control-height\)/);
});

it('draws Jini connector tabs like our own main tabs', () => {
  expect(shared).toMatch(/\.jini-connectors-tabs \{[^}]*background:none/);
  expect(shared).toMatch(/\.jini-connectors-tabs > \[role="tab"\]\[aria-selected="true"\] \{[^}]*border-block-end-color:var\(--jini-accent-strong\)/);
});

it('keeps text to four sizes and removes browser-default form boxes', () => {
  expect(shared).toMatch(/--jini-font-size-xs:\.75rem;\s*--jini-font-size-sm:\.875rem;/);
  expect(shared).toMatch(/--jini-font-size-xl:1\.25rem/);
  expect(shared).toMatch(/@layer host-base \{\s*:where\(fieldset\) \{[^}]*border:0/);
  expect(shared).toMatch(/input\[type="file"\]::file-selector-button \{[^}]*border:1px solid var\(--jini-control-border\)/);
});

it('puts the pause explanation above the account and button, and the result below', () => {
  expect(global).toMatch(/\.pause-ads-dialog form > :is\(div, p:not\(\[role=status\]\)\) \{ order:-1 \}/);
});

it('draws the sign-in links as links, and keeps the database storage block off the line above it', () => {
  expect(shared).toMatch(/\.save-failure > a, \.card-status > a \{ color:var\(--jini-accent-strong\); text-decoration:underline \}/);
  expect(shared).toMatch(/:root \.workspace-main p > a:not\(\[class\]\), \.package-connect > a,/);
  expect(shared).toMatch(/\.settings-card \.record-storage \{ margin-block-start:var\(--jini-space-5\) \}/);
});
